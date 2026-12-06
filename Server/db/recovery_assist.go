package db

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"

	"github.com/J3vb/OwnCord/Server/db/dbgen"
	"github.com/J3vb/OwnCord/Server/dbtime"
)

// RecoveryAssist is the server's whole knowledge of an owner-issued recovery
// credential: an argon2id verifier, its issuer, how the person was verified, and its
// expiry.
type RecoveryAssist struct {
	UserID       int64
	Verifier     string `json:"-"`
	IssuedBy     int64
	Verification string
	CreatedAt    string
	ExpiresAt    string
}

// Live reports whether the credential can still be redeemed at now.
func (a *RecoveryAssist) Live(now time.Time) bool {
	exp, err := time.Parse(dbtime.ISOLayout, a.ExpiresAt)
	return err == nil && now.UTC().Before(exp)
}

// ErrRecoveryAssistSpent is RedeemRecoveryAssist finding no live credential.
var ErrRecoveryAssistSpent = errors.New("recovery credential spent, expired or absent")

// UpsertRecoveryAssist stores a new credential's verifier, replacing any outstanding one.
func (d *DB) UpsertRecoveryAssist(ctx context.Context, userID int64, verifier string, issuedBy int64, verification string, expiresAt time.Time) error {
	if err := d.q.UpsertRecoveryAssist(ctx, dbgen.UpsertRecoveryAssistParams{
		UserID:       userID,
		Verifier:     verifier,
		IssuedBy:     issuedBy,
		Verification: verification,
		CreatedAt:    time.Now().UTC().Format(dbtime.ISOLayout),
		ExpiresAt:    expiresAt.UTC().Format(dbtime.ISOLayout),
	}); err != nil {
		return fmt.Errorf("UpsertRecoveryAssist: %w", err)
	}
	return nil
}

// GetRecoveryAssist returns the account's credential row, live or expired, or nil when none is
// outstanding.
func (d *DB) GetRecoveryAssist(ctx context.Context, userID int64) (*RecoveryAssist, error) {
	row, err := d.q.GetRecoveryAssist(ctx, userID)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("GetRecoveryAssist: %w", err)
	}
	return &RecoveryAssist{
		UserID: row.UserID, Verifier: row.Verifier, IssuedBy: row.IssuedBy,
		Verification: row.Verification, CreatedAt: row.CreatedAt, ExpiresAt: row.ExpiresAt,
	}, nil
}

// DeleteRecoveryAssist withdraws an outstanding credential.
func (d *DB) DeleteRecoveryAssist(ctx context.Context, userID int64) error {
	if err := d.q.DeleteRecoveryAssist(ctx, userID); err != nil {
		return fmt.Errorf("DeleteRecoveryAssist: %w", err)
	}
	return nil
}

// RedeemRecoveryAssist is RedeemRecoveryKit for an owner-issued credential:
// delete the credential, replace the password, revoke every session and API
// token and write the audit row in one transaction, or none of it. The consume
// is conditional on the credential being live and being the very row the caller
// verified (its verifier), so concurrent redemptions admit at most one, an
// expired one admits none, and a replaced one cannot spend its replacement; the
// loser gets ErrRecoveryAssistSpent.
func (d *DB) RedeemRecoveryAssist(ctx context.Context, userID int64, verifier, newPasswordHash, auditAction, auditDetail string) (sessionsRevoked int64, err error) {
	tx, err := d.writer.BeginTx(ctx, nil)
	if err != nil {
		return 0, fmt.Errorf("RedeemRecoveryAssist begin: %w", err)
	}
	defer tx.Rollback()
	q := d.q.WithTx(tx)

	now := time.Now().UTC().Format(dbtime.ISOLayout)
	res, err := q.ConsumeRecoveryAssist(ctx, dbgen.ConsumeRecoveryAssistParams{UserID: userID, Verifier: verifier, ExpiresAt: now})
	if err != nil {
		return 0, fmt.Errorf("RedeemRecoveryAssist consume: %w", err)
	}
	if n, err := res.RowsAffected(); err != nil {
		return 0, fmt.Errorf("RedeemRecoveryAssist consume rows: %w", err)
	} else if n == 0 {
		return 0, ErrRecoveryAssistSpent
	}
	if _, err := tx.ExecContext(ctx, `UPDATE users SET password = ? WHERE id = ?`, newPasswordHash, userID); err != nil {
		return 0, fmt.Errorf("RedeemRecoveryAssist password: %w", err)
	}
	revoked, err := tx.ExecContext(ctx, `DELETE FROM sessions WHERE user_id = ?`, userID)
	if err != nil {
		return 0, fmt.Errorf("RedeemRecoveryAssist sessions: %w", err)
	}
	sessionsRevoked, _ = revoked.RowsAffected()
	tokens, err := q.RevokeUserAPITokens(ctx, userID)
	if err != nil {
		return 0, fmt.Errorf("RedeemRecoveryAssist api tokens: %w", err)
	}
	tokensRevoked, _ := tokens.RowsAffected()
	if err := q.DeleteUserPartialAuthChallenges(ctx, userID); err != nil {
		return 0, fmt.Errorf("RedeemRecoveryAssist partial auth: %w", err)
	}
	if _, err := q.DeleteUserUnboundPushSubscriptions(ctx, userID); err != nil {
		return 0, fmt.Errorf("RedeemRecoveryAssist push subscriptions: %w", err)
	}
	if err := q.LogAudit(ctx, dbgen.LogAuditParams{
		ActorID: userID, Action: auditAction, TargetType: "user", TargetID: userID,
		Detail: fmt.Sprintf("%s (%d sessions, %d API tokens revoked)", auditDetail, sessionsRevoked, tokensRevoked),
	}); err != nil {
		return 0, fmt.Errorf("RedeemRecoveryAssist audit: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return 0, fmt.Errorf("RedeemRecoveryAssist commit: %w", err)
	}
	return sessionsRevoked, nil
}

// RecoveryAssistGrant is one audited issuance of a recovery credential: the verifier to store, who issued it
// and how they were verified, when it expires, the audit row, and optionally one persisted rate-limit lockout
// to drop with it.
type RecoveryAssistGrant struct {
	UserID       int64
	Verifier     string `json:"-"`
	IssuedBy     int64
	Verification string
	ExpiresAt    time.Time
	ClearLockout string
	AuditAction  string
	AuditDetail  string
}

// IssueRecoveryAssistAudited stores the credential, drops g.ClearLockout when set, and writes the audit row in
// one transaction, or none of it, so a credential never exists without its audit row.
func (d *DB) IssueRecoveryAssistAudited(ctx context.Context, g RecoveryAssistGrant) error {
	tx, err := d.writer.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("IssueRecoveryAssistAudited begin: %w", err)
	}
	defer tx.Rollback()
	q := d.q.WithTx(tx)

	if err := q.UpsertRecoveryAssist(ctx, dbgen.UpsertRecoveryAssistParams{
		UserID:       g.UserID,
		Verifier:     g.Verifier,
		IssuedBy:     g.IssuedBy,
		Verification: g.Verification,
		CreatedAt:    time.Now().UTC().Format(dbtime.ISOLayout),
		ExpiresAt:    g.ExpiresAt.UTC().Format(dbtime.ISOLayout),
	}); err != nil {
		return fmt.Errorf("IssueRecoveryAssistAudited store: %w", err)
	}
	if g.ClearLockout != "" {
		if err := q.DeleteLockout(ctx, g.ClearLockout); err != nil {
			return fmt.Errorf("IssueRecoveryAssistAudited lockout: %w", err)
		}
	}
	if err := q.LogAudit(ctx, dbgen.LogAuditParams{
		ActorID: g.IssuedBy, Action: g.AuditAction, TargetType: "user", TargetID: g.UserID, Detail: g.AuditDetail,
	}); err != nil {
		return fmt.Errorf("IssueRecoveryAssistAudited audit: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("IssueRecoveryAssistAudited commit: %w", err)
	}
	return nil
}
