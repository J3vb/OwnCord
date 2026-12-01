package service

import (
	"context"
	"errors"
	"sync"
	"testing"
	"time"

	"github.com/J3vb/OwnCord/Server/auth"
	"github.com/J3vb/OwnCord/Server/db"
)

// signInOrderStore wraps the real database: it records the order of the challenge purge and the
// session revocation, can fail every purge, and can run a hook inside the claim step.
type signInOrderStore struct {
	*db.DB
	mu          sync.Mutex
	calls       []string
	failPurge   bool
	beforeClaim func()
	afterClaim  func()
	claimErr    error
}

func (s *signInOrderStore) record(call string) {
	s.mu.Lock()
	s.calls = append(s.calls, call)
	s.mu.Unlock()
}

func (s *signInOrderStore) DeleteUserPartialAuthChallenges(ctx context.Context, userID int64) error {
	s.record("purge")
	if s.failPurge {
		return errors.New("challenge table locked")
	}
	return s.DB.DeleteUserPartialAuthChallenges(ctx, userID)
}

func (s *signInOrderStore) DeleteOtherSessions(ctx context.Context, userID, keepSessionID int64) (int64, error) {
	s.record("sessions")
	return s.DB.DeleteOtherSessions(ctx, userID, keepSessionID)
}

func (s *signInOrderStore) ClaimPartialAuthSession(ctx context.Context, challengeHash, sessionHash string, now time.Time) (int64, string, string, bool, error) {
	if s.beforeClaim != nil {
		s.beforeClaim()
	}
	if s.claimErr != nil {
		return 0, "", "", false, s.claimErr
	}
	uid, device, ip, found, err := s.DB.ClaimPartialAuthSession(ctx, challengeHash, sessionHash, now)
	if s.afterClaim != nil {
		s.afterClaim()
	}
	return uid, device, ip, found, err
}

func (s *signInOrderStore) order() []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]string(nil), s.calls...)
}

// signInFixture is a 2FA account with one kept session, a challenge Login issued, and a code for it.
type signInFixture struct {
	database *db.DB
	st       *signInOrderStore
	svc      *AuthService
	users    *UserService
	uid      int64
	keptID   int64
	partial  string
	code     string
}

func newSignInFixture(t *testing.T, name string) *signInFixture {
	t.Helper()
	ctx := context.Background()
	database := newTestDB(t)
	hash, err := auth.HashPassword(kitPassword)
	mustDo(t, "HashPassword", err)
	uid := mustCreateUser(t, database, name, hash, 4)
	keptID := mustCreateSession(t, database, uid, name+"-kept", "laptop", "10.0.0.1")
	key := make([]byte, 32)
	secret := enrollTOTPForTest(t, ctx, database, uid, key)

	st := &signInOrderStore{DB: database}
	svc := NewAuthService(st, auth.NewRateLimiter(), key, nil)
	res, err := svc.Login(ctx, LoginInput{Username: name, Password: kitPassword, Device: "phone", IP: "198.51.100.7"})
	mustDo(t, "Login", err)
	if !res.Requires2FA || res.PartialToken == "" {
		t.Fatalf("Login = %+v, want a second-factor challenge", res)
	}
	code, err := auth.GenerateTOTPCode(secret, time.Now().UTC())
	mustDo(t, "GenerateTOTPCode", err)
	return &signInFixture{
		database: database, st: st, svc: svc, users: NewUserService(st),
		uid: uid, keptID: keptID, partial: res.PartialToken, code: code,
	}
}

func (f *signInFixture) otherSessions(t *testing.T) int {
	t.Helper()
	sessions, err := f.database.ListUserSessions(context.Background(), f.uid)
	mustDo(t, "ListUserSessions", err)
	n := 0
	for _, s := range sessions {
		if s.ID != f.keptID {
			n++
		}
	}
	return n
}

// changePassword returns a hook that changes the account's password, keeping only the kept session.
func (f *signInFixture) changePassword(t *testing.T) func() {
	return func() {
		if _, err := f.users.ChangePassword(context.Background(), f.uid, "newhash", f.keptID, false); err != nil {
			t.Errorf("ChangePassword: %v", err)
		}
	}
}

func (f *signInFixture) challengeLive(t *testing.T) bool {
	t.Helper()
	_, _, _, _, _, found, err := f.database.GetPartialAuth(context.Background(), auth.HashToken(f.partial))
	mustDo(t, "GetPartialAuth", err)
	return found
}

// A password change whose purge lands before the sign-in's claim leaves nothing to claim.
func TestVerifyTOTP_PasswordChangeBeforeClaimRefusesSignIn(t *testing.T) {
	t.Parallel()
	f := newSignInFixture(t, "order-before")
	f.st.beforeClaim = f.changePassword(t)
	if _, err := f.svc.VerifyTOTP(context.Background(), f.partial, f.code); !errors.Is(err, ErrTOTPChallengeInvalid) {
		t.Fatalf("VerifyTOTP after a password change = %v, want ErrTOTPChallengeInvalid", err)
	}
	if n := f.otherSessions(t); n != 0 {
		t.Fatalf("sessions besides the kept one = %d, want 0", n)
	}
}

// A password change that runs right after the claim committed revokes the session it stored.
func TestVerifyTOTP_PasswordChangeAfterClaimRevokesItsSession(t *testing.T) {
	t.Parallel()
	f := newSignInFixture(t, "order-after")
	f.st.afterClaim = f.changePassword(t)
	if _, err := f.svc.VerifyTOTP(context.Background(), f.partial, f.code); err != nil {
		t.Fatalf("VerifyTOTP: %v", err)
	}
	if n := f.otherSessions(t); n != 0 {
		t.Fatalf("sessions besides the kept one after the password change = %d, want 0", n)
	}
	if got := f.st.order(); len(got) < 2 || got[0] != "purge" || got[len(got)-1] != "sessions" {
		t.Fatalf("ChangePassword call order = %v, want the challenge purge before the session revocation", got)
	}
}

// A failed session store writes nothing: the challenge is never put back behind a purge that
// ran meanwhile.
func TestVerifyTOTP_FailedSessionStoreNeverRevivesPurgedChallenge(t *testing.T) {
	t.Parallel()
	f := newSignInFixture(t, "order-fault")
	f.st.claimErr = errors.New("database is locked")
	f.st.beforeClaim = func() {
		mustDo(t, "purge", f.database.DeleteUserPartialAuthChallenges(context.Background(), f.uid))
	}
	if _, err := f.svc.VerifyTOTP(context.Background(), f.partial, f.code); !errors.Is(err, ErrSessionIssue) {
		t.Fatalf("VerifyTOTP with a failing session store = %v, want ErrSessionIssue", err)
	}
	if f.challengeLive(t) {
		t.Fatal("the purged challenge was written back after a failed session store")
	}
	if n := f.otherSessions(t); n != 0 {
		t.Fatalf("sessions besides the kept one = %d, want 0", n)
	}
}

// A failed session store without a purge leaves the challenge live, so a retry completes.
func TestVerifyTOTP_FailedSessionStoreKeepsChallengeForRetry(t *testing.T) {
	t.Parallel()
	f := newSignInFixture(t, "order-retry")
	f.st.claimErr = errors.New("database is locked")
	if _, err := f.svc.VerifyTOTP(context.Background(), f.partial, f.code); !errors.Is(err, ErrSessionIssue) {
		t.Fatalf("VerifyTOTP with a failing session store = %v, want ErrSessionIssue", err)
	}
	if !f.challengeLive(t) {
		t.Fatal("a failed session store spent the challenge")
	}
	f.st.claimErr = nil
	if _, err := f.svc.VerifyTOTP(context.Background(), f.partial, f.code); err != nil {
		t.Fatalf("retried VerifyTOTP: %v", err)
	}
	if n := f.otherSessions(t); n != 1 {
		t.Fatalf("sessions besides the kept one after the retry = %d, want 1", n)
	}
}

// Racing a sign-in against a password change never leaves a session the change did not revoke.
func TestVerifyTOTP_RacingPasswordChangeLeavesNoSession(t *testing.T) {
	t.Parallel()
	for i := range 20 {
		f := newSignInFixture(t, "order-race-"+string(rune('a'+i)))
		var wg sync.WaitGroup
		wg.Add(2)
		go func() {
			defer wg.Done()
			_, _ = f.svc.VerifyTOTP(context.Background(), f.partial, f.code)
		}()
		change := f.changePassword(t)
		go func() {
			defer wg.Done()
			change()
		}()
		wg.Wait()
		if n := f.otherSessions(t); n != 0 {
			t.Fatalf("iteration %d: sessions besides the kept one = %d, want 0", i, n)
		}
		if f.challengeLive(t) {
			t.Fatalf("iteration %d: the challenge outlived the password change", i)
		}
	}
}

// A challenge purge that keeps failing is logged; the sessions were revoked, so neither path
// reports them unrevoked.
func TestChallengePurgeFailure_DoesNotFlagSessionRevocation(t *testing.T) {
	t.Parallel()

	t.Run("change_password", func(t *testing.T) {
		t.Parallel()
		ctx := context.Background()
		database := newTestDB(t)
		uid := mustCreateUser(t, database, "purge-fail-pw", "oldhash", 4)
		st := &signInOrderStore{DB: database, failPurge: true}
		res, err := NewUserService(st).ChangePassword(ctx, uid, "newhash", 0, false)
		mustDo(t, "ChangePassword", err)
		if res.RevokeFailed {
			t.Fatal("RevokeFailed set when only the challenge purge failed")
		}
		assertPurgeRetriedThenRevoked(t, st)
	})

	t.Run("two_factor_change", func(t *testing.T) {
		t.Parallel()
		ctx := context.Background()
		database := newTestDB(t)
		uid := mustCreateUser(t, database, "purge-fail-2fa", "oldhash", 4)
		mustCreateSession(t, database, uid, "purge-fail-other", "phone", "10.0.0.2")
		st := &signInOrderStore{DB: database, failPurge: true}
		svc := NewAuthService(st, auth.NewRateLimiter(), make([]byte, 32), nil)
		revoked, failed := svc.revokeOtherSessionsAfterAuthChange(ctx, uid, 0, "totp enable")
		if failed {
			t.Fatal("failed set when only the challenge purge failed")
		}
		if revoked != 1 {
			t.Fatalf("revoked = %d, want 1", revoked)
		}
		assertPurgeRetriedThenRevoked(t, st)
	})
}

// assertPurgeRetriedThenRevoked checks a failing purge was retried once before the sessions went.
func assertPurgeRetriedThenRevoked(t *testing.T, st *signInOrderStore) {
	t.Helper()
	if got := st.order(); len(got) != 3 || got[0] != "purge" || got[1] != "purge" || got[2] != "sessions" {
		t.Fatalf("call order = %v, want [purge purge sessions] (one retry, then the revocation)", got)
	}
}
