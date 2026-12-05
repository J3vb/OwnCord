package service

import (
	"context"
	"errors"
	"testing"

	"github.com/J3vb/OwnCord/Server/auth"
	"github.com/J3vb/OwnCord/Server/db"
)

// readThenChangeStore hands Login the account row it read, then runs change before returning,
// so the change commits while the sign-in is still checking the password on the copy.
type readThenChangeStore struct {
	*db.DB
	change func()
}

func (s *readThenChangeStore) GetUserByUsername(ctx context.Context, username string) (*db.User, error) {
	user, err := s.DB.GetUserByUsername(ctx, username)
	if s.change != nil && user != nil {
		change := s.change
		s.change = nil
		change()
	}
	return user, err
}

type credentialChangeFixture struct {
	database *db.DB
	st       *readThenChangeStore
	svc      *AuthService
	name     string
	uid      int64
	keptID   int64
	key      []byte
}

func newCredentialChangeFixture(t *testing.T, name string, withTOTP bool) *credentialChangeFixture {
	t.Helper()
	ctx := context.Background()
	database := newTestDB(t)
	hash, err := auth.HashPassword(kitPassword)
	mustDo(t, "HashPassword", err)
	uid := mustCreateUser(t, database, name, hash, 4)
	keptID := mustCreateSession(t, database, uid, name+"-kept", "laptop", "10.0.0.1")
	mustCreateSession(t, database, uid, name+"-other", "tablet", "10.0.0.2")
	key := make([]byte, 32)
	if withTOTP {
		enrollTOTPForTest(t, ctx, database, uid, key)
	}
	st := &readThenChangeStore{DB: database}
	return &credentialChangeFixture{
		database: database, st: st, svc: NewAuthService(st, auth.NewRateLimiter(), key, nil),
		name: name, uid: uid, keptID: keptID, key: key,
	}
}

func (f *credentialChangeFixture) login() (*AuthResult, error) {
	return f.svc.Login(context.Background(), LoginInput{
		Username: f.name, Password: kitPassword, Device: "phone", IP: "198.51.100.9",
	})
}

func (f *credentialChangeFixture) sessionIDs(t *testing.T) []int64 {
	t.Helper()
	sessions, err := f.database.ListUserSessions(context.Background(), f.uid)
	mustDo(t, "ListUserSessions", err)
	ids := make([]int64, 0, len(sessions))
	for _, s := range sessions {
		ids = append(ids, s.ID)
	}
	return ids
}

// A sign-in stores its session only while the account holds the password hash and second-factor
// secret it checked: a password change, a second-factor enrolment or a recovery that commits
// during the check leaves it refused, with no session stored.
func TestLogin_SessionNotStoredAfterCredentialChange(t *testing.T) {
	t.Parallel()
	ctx := context.Background()

	cases := []struct {
		name     string
		withTOTP bool
		change   func(t *testing.T, f *credentialChangeFixture) func()
		kept     bool
	}{
		{
			name: "password change",
			change: func(t *testing.T, f *credentialChangeFixture) func() {
				return func() {
					newHash, err := auth.HashPassword("A different password 2")
					mustDo(t, "HashPassword", err)
					if _, err := NewUserService(f.st).ChangePassword(ctx, f.uid, newHash, f.keptID, false); err != nil {
						t.Errorf("ChangePassword: %v", err)
					}
				}
			},
			kept: true,
		},
		{
			name: "second factor enrolled",
			change: func(t *testing.T, f *credentialChangeFixture) func() {
				return func() {
					secret, err := auth.GenerateTOTPSecret()
					mustDo(t, "GenerateTOTPSecret", err)
					enc, err := auth.EncryptTOTPSecret(f.key, secret)
					mustDo(t, "EncryptTOTPSecret", err)
					mustDo(t, "UpdateUserTOTPSecret", f.database.UpdateUserTOTPSecret(ctx, f.uid, &enc))
					if _, failed := f.svc.revokeOtherSessionsAfterAuthChange(ctx, f.uid, f.keptID, "totp enable"); failed {
						t.Error("revokeOtherSessionsAfterAuthChange failed")
					}
				}
			},
			kept: true,
		},
		{
			name: "recovery kit redeemed",
			change: func(t *testing.T, f *credentialChangeFixture) func() {
				user, err := f.database.GetUserByID(ctx, f.uid)
				mustDo(t, "GetUserByID", err)
				_, err = f.svc.EnrolRecoveryKit(ctx, sessionPrincipal(user), kitPassword, "")
				mustDo(t, "EnrolRecoveryKit", err)
				kit, err := f.database.GetRecoveryKit(ctx, f.uid)
				mustDo(t, "GetRecoveryKit", err)
				return func() {
					newHash, err := auth.HashPassword("Recovered-Pass2!")
					mustDo(t, "HashPassword", err)
					if _, err := f.database.RedeemRecoveryKit(ctx, f.uid, kit.Verifier, newHash, "recovery_kit_used", "test"); err != nil {
						t.Errorf("RedeemRecoveryKit: %v", err)
					}
				}
			},
		},
		{
			name:     "password change on a second-factor account",
			withTOTP: true,
			change: func(t *testing.T, f *credentialChangeFixture) func() {
				return func() {
					newHash, err := auth.HashPassword("A different password 2")
					mustDo(t, "HashPassword", err)
					if _, err := NewUserService(f.st).ChangePassword(ctx, f.uid, newHash, f.keptID, false); err != nil {
						t.Errorf("ChangePassword: %v", err)
					}
				}
			},
			kept: true,
		},
	}
	for i, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			f := newCredentialChangeFixture(t, "cred-change-"+string(rune('a'+i)), tc.withTOTP)
			f.st.change = tc.change(t, f)

			res, err := f.login()
			if !errors.Is(err, ErrInvalidCredentials) {
				t.Fatalf("Login across the change = %+v, %v; want ErrInvalidCredentials", res, err)
			}
			want := []int64{}
			if tc.kept {
				want = []int64{f.keptID}
			}
			got := f.sessionIDs(t)
			if len(got) != len(want) || (len(want) == 1 && got[0] != want[0]) {
				t.Fatalf("sessions after the change = %v, want %v", got, want)
			}
		})
	}
}

// changeBeforeSessionStore runs change just before the session insert of a sign-in.
type changeBeforeSessionStore struct {
	*db.DB
	change func()
}

func (s *changeBeforeSessionStore) CreateSessionForCredentials(ctx context.Context, userID int64, tokenHash, device, ip, passwordHash string, totpSecret *string) (int64, error) {
	if s.change != nil {
		change := s.change
		s.change = nil
		change()
	}
	return s.DB.CreateSessionForCredentials(ctx, userID, tokenHash, device, ip, passwordHash, totpSecret)
}

// A recovery's sign-in stores its session only while the account holds the password the recovery
// set: a password change that commits first leaves the recovery done and its sign-in refused.
func TestRecoverWithKit_SessionNotStoredAfterCredentialChange(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	database := newTestDB(t)
	hash, err := auth.HashPassword(kitPassword)
	mustDo(t, "HashPassword", err)
	uid := mustCreateUser(t, database, "recover-change", hash, 4)
	st := &changeBeforeSessionStore{DB: database}
	svc := NewAuthService(st, auth.NewRateLimiter(), make([]byte, 32), nil)
	user, err := database.GetUserByID(ctx, uid)
	mustDo(t, "GetUserByID", err)
	issue, err := svc.EnrolRecoveryKit(ctx, sessionPrincipal(user), kitPassword, "")
	mustDo(t, "EnrolRecoveryKit", err)

	other, err := auth.HashPassword("A different password 3")
	mustDo(t, "HashPassword", err)
	st.change = func() {
		if err := database.UpdateUserPassword(ctx, uid, other); err != nil {
			t.Errorf("UpdateUserPassword: %v", err)
		}
	}
	res, err := svc.RecoverWithKit(ctx, RecoverInput{
		Username: "recover-change", KitSecret: issue.Secret, NewPassword: "Recovered-Pass2!",
		Device: "phone", IP: "198.51.100.10",
	})
	if !errors.Is(err, ErrRecoveredSignInRequired) {
		t.Fatalf("RecoverWithKit across a password change = %+v, %v; want ErrRecoveredSignInRequired", res, err)
	}
	sessions, err := database.ListUserSessions(ctx, uid)
	mustDo(t, "ListUserSessions", err)
	if len(sessions) != 0 {
		t.Fatalf("sessions after the refused sign-in = %d, want 0", len(sessions))
	}
}
