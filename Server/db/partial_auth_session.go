package db

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"log/slog"
	"time"

	"github.com/J3vb/OwnCord/Server/db/dbgen"
)

// ClaimPartialAuthSession deletes the live login challenge under challengeHash and inserts the
// session it completes under sessionHash, bound to the challenge's user, device and IP, in one
// writer transaction (auth.PartialAuthSessionClaimer). found is false, and nothing is written, when
// the challenge is gone or expired. On any error the transaction rolls back, so the challenge stays
// as it was: a store fault never spends it, and nothing has to put it back. A purge of the user's
// challenges commits wholly before this (found is false) or after it (the session exists when the
// revocation that follows the purge runs).
func (d *DB) ClaimPartialAuthSession(ctx context.Context, challengeHash, sessionHash string, now time.Time) (userID int64, device, ip string, found bool, err error) {
	tx, err := d.writer.BeginTx(ctx, nil)
	if err != nil {
		return 0, "", "", false, fmt.Errorf("ClaimPartialAuthSession begin: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	q := d.q.WithTx(tx)

	row, err := q.GetPartialAuthChallenge(ctx, challengeHash)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, "", "", false, nil
	}
	if err != nil {
		return 0, "", "", false, fmt.Errorf("ClaimPartialAuthSession read: %w", err)
	}
	exp, err := parseSecondFactorTime(row.ExpiresAt)
	if err != nil {
		return 0, "", "", false, fmt.Errorf("ClaimPartialAuthSession: %w", err)
	}
	if !now.Before(exp) {
		return 0, "", "", false, nil
	}
	res, err := q.DeletePartialAuthChallenge(ctx, challengeHash)
	if err != nil {
		return 0, "", "", false, fmt.Errorf("ClaimPartialAuthSession delete: %w", err)
	}
	if n, rowsErr := res.RowsAffected(); rowsErr != nil {
		return 0, "", "", false, fmt.Errorf("ClaimPartialAuthSession delete rows: %w", rowsErr)
	} else if n == 0 {
		return 0, "", "", false, nil
	}

	// The session cap is best effort here, as in CreateSession.
	if evictErr := q.EvictOldestSessions(ctx, dbgen.EvictOldestSessionsParams{
		UserID: row.UserID,
		Offset: maxSessionsPerUser - 1,
	}); evictErr != nil {
		slog.Warn("session cap: failed to evict oldest sessions", "user_id", row.UserID, "err", evictErr)
	}
	if _, err := insertSession(ctx, q, row.UserID, sessionHash, row.Device, row.IpAddress, true); err != nil {
		return 0, "", "", false, fmt.Errorf("ClaimPartialAuthSession: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return 0, "", "", false, fmt.Errorf("ClaimPartialAuthSession commit: %w", err)
	}
	return row.UserID, row.Device, row.IpAddress, true, nil
}
