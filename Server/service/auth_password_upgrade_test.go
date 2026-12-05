package service

import (
	"context"
	"errors"
	"strings"
	"sync"
	"testing"
	"time"

	"golang.org/x/crypto/bcrypt"

	"github.com/J3vb/OwnCord/Server/auth"
	"github.com/J3vb/OwnCord/Server/db"
)

const upgradePassword = "legacy password 1"

func newUpgradeFixture(t *testing.T) (*AuthService, *db.DB, int64, string) {
	t.Helper()
	database := newTestDB(t)
	legacy, err := bcrypt.GenerateFromPassword([]byte(upgradePassword), bcrypt.MinCost)
	mustDo(t, "bcrypt", err)
	uid := mustCreateUser(t, database, "legacy-user", string(legacy), 4)
	svc := NewAuthService(database, auth.NewRateLimiter(), make([]byte, 32), nil)
	return svc, database, uid, string(legacy)
}

func upgradeLogin(svc *AuthService, password string) (*AuthResult, error) {
	return svc.Login(context.Background(), LoginInput{
		Username: "legacy-user", Password: password, Device: "test", IP: "203.0.113.20",
	})
}

// A sign-in on an older hash stores an argon2id one, and the account keeps signing in.
func TestLogin_UpgradesLegacyHash(t *testing.T) {
	svc, database, uid, legacy := newUpgradeFixture(t)

	if _, err := upgradeLogin(svc, upgradePassword); err != nil {
		t.Fatalf("first login: %v", err)
	}
	upgraded := mustGetUserByID(t, database, uid).PasswordHash
	if upgraded == legacy || !strings.HasPrefix(upgraded, "$argon2id$") {
		t.Fatalf("stored hash after login = %q, want an argon2id hash", upgraded)
	}

	if _, err := upgradeLogin(svc, upgradePassword); err != nil {
		t.Fatalf("login on the upgraded hash: %v", err)
	}
	if again := mustGetUserByID(t, database, uid).PasswordHash; again != upgraded {
		t.Fatal("a current hash was rewritten on the next login")
	}
}

// A wrong password leaves the older hash alone.
func TestLogin_WrongPasswordDoesNotUpgrade(t *testing.T) {
	svc, database, uid, legacy := newUpgradeFixture(t)
	if _, err := upgradeLogin(svc, "not the password"); err == nil {
		t.Fatal("login with a wrong password succeeded")
	}
	if got := mustGetUserByID(t, database, uid).PasswordHash; got != legacy {
		t.Fatalf("stored hash = %q after a failed login, want it unchanged", got)
	}
}

// changeFirstStore changes the password between the check and the upgrade write,
// as a password change in another session would.
type changeFirstStore struct {
	authCoreStore
	database *db.DB
	newHash  string
}

func (s changeFirstStore) UpgradeUserPasswordHash(ctx context.Context, userID int64, oldHash, newHash string) (bool, error) {
	if err := s.database.UpdateUserPassword(ctx, userID, s.newHash); err != nil {
		return false, err
	}
	return s.authCoreStore.UpgradeUserPasswordHash(ctx, userID, oldHash, newHash)
}

func TestLogin_UpgradeNeverOverwritesAChangedPassword(t *testing.T) {
	svc, database, uid, _ := newUpgradeFixture(t)
	changed, err := auth.HashPassword("the new password")
	mustDo(t, "HashPassword", err)
	svc.st = changeFirstStore{authCoreStore: database, database: database, newHash: changed}

	// A sign-in stores its session only while the account holds the password it checked.
	if res, err := upgradeLogin(svc, upgradePassword); !errors.Is(err, ErrInvalidCredentials) {
		t.Fatalf("login that raced a password change = %+v, %v; want ErrInvalidCredentials", res, err)
	}
	if got := mustGetUserByID(t, database, uid).PasswordHash; got != changed {
		t.Fatalf("stored hash = %q, want the changed password's hash kept", got)
	}
	sessions, err := database.ListUserSessions(context.Background(), uid)
	mustDo(t, "ListUserSessions", err)
	if len(sessions) != 0 {
		t.Fatalf("sessions after the raced login = %d, want 0", len(sessions))
	}
}

// peerUpgradeStore stores another sign-in's upgrade of the same password first, so this
// sign-in's own upgrade finds the hash already replaced.
type peerUpgradeStore struct {
	authCoreStore
	database *db.DB
	peerHash string
}

func (s peerUpgradeStore) UpgradeUserPasswordHash(ctx context.Context, userID int64, oldHash, newHash string) (bool, error) {
	if _, err := s.database.UpgradeUserPasswordHash(ctx, userID, oldHash, s.peerHash); err != nil {
		return false, err
	}
	return s.authCoreStore.UpgradeUserPasswordHash(ctx, userID, oldHash, newHash)
}

// A sign-in whose upgrade lost to another sign-in's upgrade of the same password signs in on
// the stored hash.
func TestLogin_PeerUpgradeOfTheSamePasswordStillSignsIn(t *testing.T) {
	svc, database, uid, _ := newUpgradeFixture(t)
	peer, err := auth.HashPassword(upgradePassword)
	mustDo(t, "HashPassword", err)
	svc.st = peerUpgradeStore{authCoreStore: database, database: database, peerHash: peer}

	if _, err := upgradeLogin(svc, upgradePassword); err != nil {
		t.Fatalf("login after another sign-in upgraded the hash: %v", err)
	}
	if got := mustGetUserByID(t, database, uid).PasswordHash; got != peer {
		t.Fatalf("stored hash = %q, want the other sign-in's upgrade kept", got)
	}
}

// Overlapping sign-ins with the correct password on an older hash all sign in.
func TestLogin_ConcurrentSignInsOnALegacyHashAllSucceed(t *testing.T) {
	svc, _, _, _ := newUpgradeFixture(t)
	const n = 4
	errs := make([]error, n)
	start := make(chan struct{})
	var wg sync.WaitGroup
	for i := range n {
		wg.Go(func() {
			<-start
			_, errs[i] = upgradeLogin(svc, upgradePassword)
		})
	}
	close(start)
	wg.Wait()
	for i, err := range errs {
		if err != nil {
			t.Errorf("sign-in %d with the correct password: %v", i, err)
		}
	}
}

// recheckStore stores another sign-in's upgrade of the same password first, then either holds
// every admission slot (so the re-check of the stored hash is refused) or fails the re-read.
type recheckStore struct {
	authCoreStore
	database *db.DB
	peerHash string
	limiter  *auth.RateLimiter
	held     []func()
	readErr  error
	failRead bool
}

func (s *recheckStore) UpgradeUserPasswordHash(ctx context.Context, userID int64, oldHash, newHash string) (bool, error) {
	if _, err := s.database.UpgradeUserPasswordHash(ctx, userID, oldHash, s.peerHash); err != nil {
		return false, err
	}
	if s.limiter != nil {
		for range s.limiter.Admission().Size() {
			if release, ok := s.limiter.Admission().TryAcquire(); ok {
				s.held = append(s.held, release)
			}
		}
	}
	s.failRead = s.readErr != nil
	return s.authCoreStore.UpgradeUserPasswordHash(ctx, userID, oldHash, newHash)
}

func (s *recheckStore) GetUserByID(ctx context.Context, id int64) (*db.User, error) {
	if s.failRead {
		s.failRead = false
		return nil, s.readErr
	}
	return s.authCoreStore.GetUserByID(ctx, id)
}

func (s *recheckStore) releaseHeld() {
	for _, release := range s.held {
		release()
	}
	s.held = nil
}

// A sign-in whose re-check of the stored hash is refused admission answers busy and leaves the
// account's failure budget uncharged, however often it repeats.
func TestLogin_RecheckRefusedAdmissionChargesNoFailure(t *testing.T) {
	svc, database, uid, legacy := newUpgradeFixture(t)
	limiter := auth.NewRateLimiter()
	limiter.SetAdmissionBudget(1)
	svc.limiter = limiter
	svc.admissionWait = 10 * time.Millisecond
	peer, err := auth.HashPassword(upgradePassword)
	mustDo(t, "HashPassword", err)
	st := &recheckStore{authCoreStore: database, database: database, peerHash: peer, limiter: limiter}
	svc.st = st

	for i := range loginUserFailureThreshold + 2 {
		mustDo(t, "UpdateUserPassword", database.UpdateUserPassword(context.Background(), uid, legacy))
		_, err := upgradeLogin(svc, upgradePassword)
		st.releaseHeld()
		if !errors.Is(err, ErrAuthBusy) {
			t.Fatalf("attempt %d = %v, want ErrAuthBusy", i, err)
		}
	}
}

// A sign-in whose re-read of the account fails answers that sign-in is unavailable.
func TestLogin_RecheckReadFailureIsUnavailable(t *testing.T) {
	svc, database, _, _ := newUpgradeFixture(t)
	peer, err := auth.HashPassword(upgradePassword)
	mustDo(t, "HashPassword", err)
	svc.st = &recheckStore{authCoreStore: database, database: database, peerHash: peer, readErr: errors.New("database is locked")}

	if _, err := upgradeLogin(svc, upgradePassword); !errors.Is(err, ErrLoginUnavailable) {
		t.Fatalf("login whose re-read failed = %v, want ErrLoginUnavailable", err)
	}
}

// A legacy password typed with bytes past bcrypt's 72 still signs in, keeps its hash, and
// does not try (and fail) an upgrade on every sign-in.
func TestLogin_OverlongLegacyPasswordKeepsItsHash(t *testing.T) {
	database := newTestDB(t)
	exact := strings.Repeat("p", 72)
	legacy, err := bcrypt.GenerateFromPassword([]byte(exact), bcrypt.MinCost)
	mustDo(t, "bcrypt", err)
	uid := mustCreateUser(t, database, "legacy-user", string(legacy), 4)
	svc := NewAuthService(database, auth.NewRateLimiter(), make([]byte, 32), nil)

	if _, err := upgradeLogin(svc, exact+"extra"); err != nil {
		t.Fatalf("login with trailing bytes past 72: %v", err)
	}
	if got := mustGetUserByID(t, database, uid).PasswordHash; got != string(legacy) {
		t.Fatalf("stored hash = %q, want the bcrypt hash kept", got)
	}
}
