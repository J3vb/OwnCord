package service

import (
	"context"
	"errors"
	"fmt"
	"path/filepath"
	"strings"
	"time"

	"github.com/J3vb/OwnCord/Server/auth"
	"github.com/J3vb/OwnCord/Server/db"
	"github.com/J3vb/OwnCord/Server/permissions"
)

// The offline owner recovery: `chatserver owner-recovery`, run on the server's host while the server is
// stopped, issues the owner a single-use recovery credential. It redeems through the public recovery route
// like an owner-issued one. Access to the host's shell and database is the proof, recorded as the fixed
// verification OwnerRecoveryVerification.
const (
	// OwnerRecoveryTTL is longer than the in-app credential's 15 minutes: the owner still has to start the
	// server before redeeming it.
	OwnerRecoveryTTL = time.Hour
	// OwnerRecoveryVerification is the verification recorded with an offline issuance. It is not one of
	// RecoveryVerifications, so the panel's route cannot issue it.
	OwnerRecoveryVerification = "host_shell"
	ownerRecoveryAuditAction  = "owner_recovery_issued"
)

var (
	ErrOwnerRecoveryNoOwner  = errors.New("no owner account exists yet")
	ErrOwnerRecoveryNotOwner = errors.New("that account does not hold the Owner role")
	// ErrOwnerRecoveryNoUsableOwner: with no name given, the highest-ranked account that can sign in is not an
	// owner, so every Owner-role account is banned, deleted or waiting for approval.
	ErrOwnerRecoveryNoUsableOwner = errors.New("no account with the Owner role can sign in")
	ErrOwnerRecoveryUnusable      = errors.New("that account is banned, pending approval or deleted, so it cannot be recovered")
	// ErrOwnerRecoveryRestorePending: the next start replaces the database, and a credential with it.
	ErrOwnerRecoveryRestorePending = errors.New("a restore is waiting to finish")
	// ErrOwnerRecoveryMigrationsPending: writing before the server migrates would skip its pre-migration backup.
	ErrOwnerRecoveryMigrationsPending = errors.New("the database needs updates from this version")
)

type ownerRecoveryStore interface {
	GetOwnerUser(ctx context.Context) (*db.User, error)
	GetUserByUsername(ctx context.Context, username string) (*db.User, error)
	GetMemberRoles(ctx context.Context, userID int64) (*db.MemberRoles, error)
	IssueRecoveryAssistAudited(ctx context.Context, g db.RecoveryAssistGrant) error
}

// OwnerRecoveryService issues the offline owner recovery credential. It is built by the CLI, never by New:
// the running server has no route to it.
type OwnerRecoveryService struct {
	st  ownerRecoveryStore
	now func() time.Time
}

func NewOwnerRecoveryService(st ownerRecoveryStore) *OwnerRecoveryService {
	return &OwnerRecoveryService{st: st, now: time.Now}
}

// OpenOwnerRecovery opens the database at dbPath for the offline command. The caller already holds the
// database's process lock at every path a running server may use, so the handle skips it. It refuses a
// database a staged restore will replace and one this version has not migrated yet.
func OpenOwnerRecovery(dbPath string) (svc *OwnerRecoveryService, closeDB func(), err error) {
	resolved := dbPath
	if p, evalErr := filepath.EvalSymlinks(dbPath); evalErr == nil {
		resolved = p
	}
	if pendingErr := errors.Join(db.RestorePending(dbPath), db.RestorePending(resolved)); pendingErr != nil {
		return nil, nil, fmt.Errorf("%w: %w", ErrOwnerRecoveryRestorePending, pendingErr)
	}
	database, err := db.OpenShared(dbPath)
	if err != nil {
		return nil, nil, fmt.Errorf("open database: %w", err)
	}
	closeDB = func() { _ = database.Close() }
	pending, err := db.PendingMigrations(database)
	if err != nil {
		closeDB()
		return nil, nil, fmt.Errorf("check migrations: %w", err)
	}
	if len(pending) > 0 {
		closeDB()
		return nil, nil, fmt.Errorf("%w (%d pending)", ErrOwnerRecoveryMigrationsPending, len(pending))
	}
	return NewOwnerRecoveryService(database), closeDB, nil
}

// Issue mints the credential for the named owner account, or for the highest-ranked unbanned account when
// username is empty. The credential, the dropped per-account recovery lockout and the audit row commit
// together; only the argon2id verifier is stored and the credential is returned exactly once.
func (s *OwnerRecoveryService) Issue(ctx context.Context, username string) (*RecoveryAssistIssue, error) {
	user, err := s.ownerAccount(ctx, username)
	if err != nil {
		return nil, err
	}
	shown, canonical, err := auth.GenerateRecoveryAssistSecret()
	if err != nil {
		return nil, fmt.Errorf("%w: generate the credential: %w", ErrInternal, err)
	}
	verifier, err := auth.HashRecoveryKitSecret(canonical)
	if err != nil {
		return nil, fmt.Errorf("%w: hash the credential: %w", ErrInternal, err)
	}
	expires := s.now().Add(OwnerRecoveryTTL)
	if err := s.st.IssueRecoveryAssistAudited(ctx, db.RecoveryAssistGrant{
		UserID:       user.ID,
		Verifier:     verifier,
		IssuedBy:     user.ID,
		Verification: OwnerRecoveryVerification,
		ExpiresAt:    expires,
		// A lockout left by earlier failed attempts would otherwise refuse the new credential until it ends.
		ClearLockout: newRecoveryAttempt(RecoverInput{Username: user.Username}).userLock,
		AuditAction:  ownerRecoveryAuditAction,
		AuditDetail: fmt.Sprintf("verification: %s; issued offline from the server's command line; single use, expires in %d minutes",
			OwnerRecoveryVerification, int(OwnerRecoveryTTL.Minutes())),
	}); err != nil {
		return nil, fmt.Errorf("%w: store the credential: %w", ErrInternal, err)
	}
	return &RecoveryAssistIssue{
		Credential:   shown,
		ExpiresAt:    expires.UTC().Format(time.RFC3339),
		Username:     user.Username,
		Verification: OwnerRecoveryVerification,
	}, nil
}

func (s *OwnerRecoveryService) ownerAccount(ctx context.Context, username string) (*db.User, error) {
	var (
		user *db.User
		err  error
	)
	if username == "" {
		user, err = s.st.GetOwnerUser(ctx)
	} else {
		user, err = s.st.GetUserByUsername(ctx, username)
	}
	if err != nil {
		return nil, fmt.Errorf("%w: look up the account: %w", ErrInternal, err)
	}
	if user == nil {
		if username != "" {
			return nil, fmt.Errorf("no account named %q%.0w", username, ErrNotFound)
		}
		return nil, ErrOwnerRecoveryNoOwner
	}
	notOwner := ErrOwnerRecoveryNotOwner
	if username == "" {
		// GetOwnerUser skips banned and deleted accounts, so it can fall through to an account below the owner.
		notOwner = ErrOwnerRecoveryNoUsableOwner
	}
	if user.IsSystemAccount() {
		return nil, notOwner
	}
	held, err := s.st.GetMemberRoles(ctx, user.ID)
	if err != nil {
		return nil, fmt.Errorf("%w: read the account's roles: %w", ErrInternal, err)
	}
	if held == nil || !permissions.IsOwner(held.Top.ID, held.Top.Position) {
		return nil, notOwner
	}
	if auth.IsEffectivelyBanned(user) || user.PendingApproval() || strings.HasPrefix(user.Username, "[") {
		return nil, ErrOwnerRecoveryUnusable
	}
	return user, nil
}
