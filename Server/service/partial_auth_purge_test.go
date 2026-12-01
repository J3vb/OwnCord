package service

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/J3vb/OwnCord/Server/auth"
	"github.com/J3vb/OwnCord/Server/db"
)

type spyDisconnectBroadcaster struct {
	checked []int64
}

func (s *spyDisconnectBroadcaster) BroadcastMemberBan(int64)    {}
func (s *spyDisconnectBroadcaster) DisconnectRevokedUser(int64) {}
func (s *spyDisconnectBroadcaster) DisconnectIfSessionRevoked(id int64) {
	s.checked = append(s.checked, id)
}

func createUserForPurgeTest(t *testing.T, ctx context.Context, database *db.DB, name, hash string, roleID int) int64 {
	t.Helper()
	uid, err := database.CreateUser(ctx, name, hash, roleID)
	mustDo(t, "CreateUser", err)
	return uid
}

// enrollTOTPForTest gives uid a TOTP secret sealed under key and returns the secret.
func enrollTOTPForTest(t *testing.T, ctx context.Context, database *db.DB, uid int64, key []byte) string {
	t.Helper()
	secret, err := auth.GenerateTOTPSecret()
	mustDo(t, "GenerateTOTPSecret", err)
	enc, err := auth.EncryptTOTPSecret(key, secret)
	mustDo(t, "EncryptTOTPSecret", err)
	mustDo(t, "UpdateUserTOTPSecret", database.UpdateUserTOTPSecret(ctx, uid, &enc))
	return secret
}

func setup2FAUserAndIssuePartialToken(
	t *testing.T,
	ctx context.Context,
	database *db.DB,
	username string,
	prepare func(svc *AuthService, uid int64),
) (*AuthService, string, string) {
	t.Helper()
	hash, err := auth.HashPassword(kitPassword)
	mustDo(t, "HashPassword", err)
	uid := createUserForPurgeTest(t, ctx, database, username, hash, 4)

	key := make([]byte, 32)
	secret := enrollTOTPForTest(t, ctx, database, uid, key)

	svc := NewAuthService(database, auth.NewRateLimiter(), key, nil)
	prepare(svc, uid)

	loginRes, err := svc.Login(ctx, LoginInput{Username: username, Password: kitPassword, Device: "attacker", IP: "198.51.100.1"})
	mustDo(t, "Login", err)
	if !loginRes.Requires2FA || loginRes.PartialToken == "" {
		t.Fatalf("expected 2FA challenge, got %+v", loginRes)
	}
	return svc, secret, loginRes.PartialToken
}

func TestRecovery_InvalidatesPendingPartialAuthChallenge(t *testing.T) {
	t.Parallel()
	ctx := context.Background()

	t.Run("recovery_kit", func(t *testing.T) {
		t.Parallel()
		database := newTestDB(t)
		var kitSecret string
		svc, totpSecret, partialToken := setup2FAUserAndIssuePartialToken(t, ctx, database, "kit-partial-user", func(svc *AuthService, uid int64) {
			user, err := database.GetUserByID(ctx, uid)
			mustDo(t, "GetUserByID", err)
			_, err = database.CreateSession(ctx, uid, "kit-sess", "laptop", "10.0.0.1")
			mustDo(t, "CreateSession", err)
			issue, err := svc.EnrolRecoveryKit(ctx, sessionPrincipal(user), kitPassword, "")
			mustDo(t, "EnrolRecoveryKit", err)
			kitSecret = issue.Secret
		})
		_, err := svc.RecoverWithKit(ctx, RecoverInput{
			Username: "kit-partial-user", KitSecret: kitSecret, NewPassword: "Recovered-Pass2!", Device: "test", IP: "203.0.113.5",
		})
		mustDo(t, "RecoverWithKit", err)
		code, err := auth.GenerateTOTPCode(totpSecret, time.Now().UTC())
		mustDo(t, "GenerateTOTPCode", err)
		if _, err := svc.VerifyTOTP(ctx, partialToken, code); !errors.Is(err, ErrTOTPChallengeInvalid) {
			t.Fatalf("VerifyTOTP after recovery kit = %v, want ErrTOTPChallengeInvalid", err)
		}
	})

	t.Run("recovery_assist", func(t *testing.T) {
		t.Parallel()
		database := newTestDB(t)
		ownerID := createUserForPurgeTest(t, ctx, database, "owner-partial", "hash", 1)
		var assistCred string
		svc, totpSecret, partialToken := setup2FAUserAndIssuePartialToken(t, ctx, database, "assist-partial-user", func(svc *AuthService, uid int64) {
			assist, err := svc.IssueRecoveryAssist(ctx, ownerID, uid, "in_person")
			mustDo(t, "IssueRecoveryAssist", err)
			assistCred = assist.Credential
		})
		_, err := svc.RecoverWithKit(ctx, RecoverInput{
			Username: "assist-partial-user", KitSecret: assistCred, NewPassword: "Recovered-Pass2!", Device: "test", IP: "203.0.113.6",
		})
		mustDo(t, "RecoverWithKit (assist)", err)
		code, err := auth.GenerateTOTPCode(totpSecret, time.Now().UTC())
		mustDo(t, "GenerateTOTPCode", err)
		if _, err := svc.VerifyTOTP(ctx, partialToken, code); !errors.Is(err, ErrTOTPChallengeInvalid) {
			t.Fatalf("VerifyTOTP after recovery assist = %v, want ErrTOTPChallengeInvalid", err)
		}
	})
}

type cancelOnCommitPurgeStore struct {
	*db.DB
	cancel context.CancelFunc
}

func (s *cancelOnCommitPurgeStore) UpdateUserPassword(ctx context.Context, userID int64, newPasswordHash string) error {
	err := s.DB.UpdateUserPassword(ctx, userID, newPasswordHash)
	if err == nil {
		s.cancel()
	}
	return err
}

func (s *cancelOnCommitPurgeStore) SignOutEverywhere(ctx context.Context, userID int64) (int64, int64, error) {
	n, tok, err := s.DB.SignOutEverywhere(ctx, userID)
	if err == nil {
		s.cancel()
	}
	return n, tok, err
}

func (s *cancelOnCommitPurgeStore) DeleteUserPartialAuthChallenges(ctx context.Context, userID int64) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	return s.DB.DeleteUserPartialAuthChallenges(ctx, userID)
}

func assertPartialAuthClearedOnlyForTarget(t *testing.T, database *db.DB, targetTok, otherTok string) {
	t.Helper()
	bg := context.Background()
	if _, _, _, _, _, found, err := database.GetPartialAuth(bg, targetTok); err != nil || found {
		t.Fatalf("target partial auth %q = (found=%v, err=%v), want gone", targetTok, found, err)
	}
	if _, _, _, _, _, found, err := database.GetPartialAuth(bg, otherTok); err != nil || !found {
		t.Fatalf("bystander partial auth %q = (found=%v, err=%v), want kept", otherTok, found, err)
	}
}

func TestSecurityTails_PurgePartialAuthChallengesAfterCancel(t *testing.T) {
	t.Parallel()

	t.Run("change_password_canceled_ctx", func(t *testing.T) {
		t.Parallel()
		bg := context.Background()
		database := newTestDB(t)
		uid := mustCreateUser(t, database, "pw-cancel-user", "oldhash", 4)
		other := mustCreateUser(t, database, "pw-bystander", "oldhash", 4)
		future := time.Now().Add(time.Hour)
		mustDo(t, "UpsertPartialAuth target", database.UpsertPartialAuth(bg, "tok-pw-target", uid, "d", "1.2.3.4", 0, future))
		mustDo(t, "UpsertPartialAuth other", database.UpsertPartialAuth(bg, "tok-pw-other", other, "d", "1.2.3.4", 0, future))

		reqCtx, cancel := context.WithCancel(bg)
		defer cancel()
		users := NewUserService(&cancelOnCommitPurgeStore{DB: database, cancel: cancel})
		res, err := users.ChangePassword(reqCtx, uid, "newhash", 0, false)
		mustDo(t, "ChangePassword", err)
		if res.RevokeFailed {
			t.Fatal("ChangePassword reported RevokeFailed after context cancel; expected tailCtx to survive")
		}
		assertPartialAuthClearedOnlyForTarget(t, database, "tok-pw-target", "tok-pw-other")
	})

	t.Run("sign_out_everywhere_canceled_ctx", func(t *testing.T) {
		t.Parallel()
		bg := context.Background()
		database := newTestDB(t)
		uid := mustCreateUser(t, database, "so-cancel-user", "oldhash", 4)
		other := mustCreateUser(t, database, "so-bystander", "oldhash", 4)
		mustCreateSession(t, database, uid, "so-sess", "dev", "1.2.3.4")
		future := time.Now().Add(time.Hour)
		mustDo(t, "UpsertPartialAuth target", database.UpsertPartialAuth(bg, "tok-so-target", uid, "d", "1.2.3.4", 0, future))
		mustDo(t, "UpsertPartialAuth other", database.UpsertPartialAuth(bg, "tok-so-other", other, "d", "1.2.3.4", 0, future))

		reqCtx, cancel := context.WithCancel(bg)
		defer cancel()
		users := NewUserService(&cancelOnCommitPurgeStore{DB: database, cancel: cancel})
		n, err := users.RevokeAllSessions(reqCtx, uid)
		mustDo(t, "RevokeAllSessions", err)
		if n != 1 {
			t.Fatalf("RevokeAllSessions = %d, want 1", n)
		}
		assertPartialAuthClearedOnlyForTarget(t, database, "tok-so-target", "tok-so-other")
	})

	t.Run("totp_confirm_and_disable_and_logout_disconnect", func(t *testing.T) {
		t.Parallel()
		bg := context.Background()
		database := newTestDB(t)
		hash, err := auth.HashPassword(kitPassword)
		mustDo(t, "HashPassword", err)
		uid := mustCreateUser(t, database, "totp-partial-user", hash, 4)
		user := mustGetUserByID(t, database, uid)
		mustCreateSession(t, database, uid, "kept-hash", "laptop", "10.0.0.1")
		kept, err := database.GetSessionByTokenHash(bg, "kept-hash")
		mustDo(t, "GetSessionByTokenHash", err)

		spy := &spyDisconnectBroadcaster{}
		svc := NewAuthService(database, auth.NewRateLimiter(), make([]byte, 32), spy)
		p := Principal{User: user, Session: kept}

		enr, err := svc.EnableTOTP(bg, p, kitPassword)
		mustDo(t, "EnableTOTP", err)
		secret, ok := svc.pending.Lookup(bg, uid)
		if !ok {
			t.Fatal("missing pending TOTP")
		}
		_ = enr
		future := time.Now().Add(time.Hour)
		mustDo(t, "UpsertPartialAuth enable", database.UpsertPartialAuth(bg, "tok-totp-enable", uid, "d", "1.2.3.4", 0, future))
		code, err := auth.GenerateTOTPCode(secret, time.Now().UTC())
		mustDo(t, "GenerateTOTPCode", err)
		if _, err := svc.ConfirmTOTP(bg, p, kitPassword, code); err != nil {
			t.Fatalf("ConfirmTOTP: %v", err)
		}
		if _, _, _, _, _, found, err := database.GetPartialAuth(bg, "tok-totp-enable"); err != nil || found {
			t.Fatalf("partial auth survived ConfirmTOTP: found=%v err=%v", found, err)
		}

		mustDo(t, "UpsertPartialAuth disable", database.UpsertPartialAuth(bg, "tok-totp-disable", uid, "d", "1.2.3.4", 0, future))
		if _, err := svc.DisableTOTP(bg, p, kitPassword); err != nil {
			t.Fatalf("DisableTOTP: %v", err)
		}
		if _, _, _, _, _, found, err := database.GetPartialAuth(bg, "tok-totp-disable"); err != nil || found {
			t.Fatalf("partial auth survived DisableTOTP: found=%v err=%v", found, err)
		}

		mustDo(t, "Logout", svc.Logout(bg, p))
		if len(spy.checked) == 0 || spy.checked[len(spy.checked)-1] != uid {
			t.Fatalf("Logout did not invoke DisconnectIfSessionRevoked(%d): checked=%v", uid, spy.checked)
		}
	})
}
