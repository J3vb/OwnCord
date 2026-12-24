package service

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/J3vb/OwnCord/Server/auth"
	"github.com/J3vb/OwnCord/Server/db"
)

const (
	devicePhoneIP = "198.51.100.7"
	devicePCIP    = "203.0.113.5"
)

// flakySessionStore fails the first writes of an approved session, and runs during while one is
// being written.
type flakySessionStore struct {
	*db.DB
	failures int
	during   func()
}

func (s *flakySessionStore) CreateSessionForApprover(ctx context.Context, in db.ApprovedSession) (int64, error) {
	if s.failures > 0 {
		s.failures--
		return 0, errors.New("disk is busy")
	}
	if s.during != nil {
		s.during()
	}
	return s.DB.CreateSessionForApprover(ctx, in)
}

type deviceFixture struct {
	database *db.DB
	st       *flakySessionStore
	svc      *AuthService
	spy      *spyDisconnectBroadcaster
	uid      int64
	pc       Principal
}

func newDeviceFixture(t *testing.T) *deviceFixture {
	t.Helper()
	ctx := context.Background()
	database := newTestDB(t)
	hash, err := auth.HashPassword(kitPassword)
	mustDo(t, "HashPassword", err)
	uid := mustCreateUser(t, database, "ann", hash, 4)
	sid := mustCreateSession(t, database, uid, "tok-pc", "pc", devicePCIP)
	user, err := database.GetUserByID(ctx, uid)
	mustDo(t, "GetUserByID", err)
	st, spy := &flakySessionStore{DB: database}, &spyDisconnectBroadcaster{}
	return &deviceFixture{
		database: database, st: st, spy: spy, uid: uid,
		svc: NewAuthService(st, auth.NewRateLimiter(), make([]byte, 32), spy),
		pc:  Principal{User: user, Session: &db.Session{ID: sid, UserID: uid, TokenHash: "tok-pc"}},
	}
}

// approved has the signed-in device add a phone and approve it; the phone has yet to collect.
func (f *deviceFixture) approved(t *testing.T) (secret string) {
	t.Helper()
	code, err := f.svc.AddDevice(context.Background(), f.pc, kitPassword, devicePCIP)
	mustDo(t, "AddDevice", err)
	secret, state, err := f.svc.ClaimDeviceCode(code.Code, "phone", devicePhoneIP)
	mustDo(t, "ClaimDeviceCode", err)
	mustDo(t, "ApproveDeviceCode", f.svc.ApproveDeviceCode(f.pc, code.ID, state.Number))
	return secret
}

func (f *deviceFixture) sessions(t *testing.T) int {
	t.Helper()
	sessions, err := f.database.ListUserSessions(context.Background(), f.uid)
	mustDo(t, "ListUserSessions", err)
	return len(sessions)
}

func TestDeviceCode_AddDeviceSignsThePhoneIn(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	f := newDeviceFixture(t)
	if _, err := f.svc.AddDevice(ctx, f.pc, "wrong", devicePCIP); !errors.Is(err, ErrPasswordConfirmationFailed) {
		t.Fatalf("AddDevice with a wrong password = %v, want ErrPasswordConfirmationFailed", err)
	}
	state, err := f.svc.PollDeviceCode(ctx, f.approved(t), devicePhoneIP)
	mustDo(t, "PollDeviceCode", err)
	if state.Result == nil || state.Result.User.ID != f.uid {
		t.Fatalf("collected state = %+v, want the account signed in", state)
	}
	sess, err := f.database.GetSessionByTokenHash(ctx, auth.HashToken(state.Result.Token))
	mustDo(t, "GetSessionByTokenHash", err)
	if sess == nil || sess.UserID != f.uid || sess.Device != "phone" || sess.IP != devicePhoneIP || !sess.Unseen {
		t.Fatalf("stored session = %+v", sess)
	}
	var detail string
	mustDo(t, "audit row", f.database.QueryRowContext(ctx, `SELECT detail FROM audit_log WHERE action = 'user_login'`).Scan(&detail))
	if !strings.Contains(detail, devicePhoneIP) || !strings.Contains(detail, devicePCIP) {
		t.Fatalf("audit detail = %q, want both addresses", detail)
	}
}

func TestDeviceCode_ScanSignsThePCIn(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	f := newDeviceFixture(t)
	code, err := f.svc.OpenDeviceCode("new pc", devicePhoneIP)
	mustDo(t, "OpenDeviceCode", err)
	req, err := f.svc.ScanDeviceCode(f.pc, code.Code, devicePCIP)
	mustDo(t, "ScanDeviceCode", err)
	if req.Device != "new pc" || req.IP != devicePhoneIP || req.SameAddress {
		t.Fatalf("scanned request = %+v", req)
	}
	state, err := f.svc.PollDeviceCode(ctx, code.Secret, devicePhoneIP)
	mustDo(t, "PollDeviceCode", err)
	if state.Username != "ann" || state.Number == "" || state.Result != nil {
		t.Fatalf("state after the scan = %+v", state)
	}
	mustDo(t, "ApproveDeviceCode", f.svc.ApproveDeviceCode(f.pc, req.ID, state.Number))
	state, err = f.svc.PollDeviceCode(ctx, code.Secret, devicePhoneIP)
	mustDo(t, "PollDeviceCode", err)
	if state.Result == nil || state.Result.Token == "" {
		t.Fatalf("state after the approval = %+v, want a session", state)
	}

	code, err = f.svc.OpenDeviceCode("new pc", devicePCIP)
	mustDo(t, "OpenDeviceCode", err)
	req, err = f.svc.ScanDeviceCode(f.pc, code.Code, devicePCIP)
	mustDo(t, "ScanDeviceCode", err)
	if !req.SameAddress {
		t.Fatal("two devices on one address were not reported as such")
	}
}

// The session is written against the account as it is when the new device collects it, not as it
// was at the approval, whichever device made the change.
func TestDeviceCode_ChangeAfterTheApprovalStopsIt(t *testing.T) {
	t.Parallel()
	exec := func(query string) func(*testing.T, *deviceFixture) {
		return func(t *testing.T, f *deviceFixture) {
			t.Helper()
			_, err := f.database.ExecContext(context.Background(), query)
			mustDo(t, "change", err)
		}
	}
	cases := []struct {
		name   string
		change func(*testing.T, *deviceFixture)
		want   error
	}{
		{"approver changes the password", func(t *testing.T, f *deviceFixture) {
			t.Helper()
			hash, err := auth.HashPassword("Another-Pass2!")
			mustDo(t, "HashPassword", err)
			mustDo(t, "UpdateUserPassword", f.database.UpdateUserPassword(context.Background(), f.uid, hash))
		}, ErrDeviceCodeRefused},
		{"approver enrols a second factor", func(t *testing.T, f *deviceFixture) {
			t.Helper()
			enrollTOTPForTest(t, context.Background(), f.database, f.uid, make([]byte, 32))
		}, ErrDeviceCodeRefused},
		{"approver signs out", exec(`DELETE FROM sessions`), ErrDeviceCodeRefused},
		{"banned", exec(`UPDATE users SET banned = 1`), ErrBanned},
		{"pending approval", exec(`UPDATE users SET registration_status = 'pending'`), ErrAccountPending},
		{"server requires a second factor", exec(`INSERT INTO settings (key, value) VALUES ('require_2fa', 'true') ON CONFLICT (key) DO UPDATE SET value = 'true'`), ErrRequire2FA},
		{"erasure queued", exec(`INSERT INTO erasure_jobs (user_id, state) SELECT id, 'queued' FROM users`), ErrBannedErasing},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			ctx := context.Background()
			f := newDeviceFixture(t)
			secret := f.approved(t)
			tc.change(t, f)
			before := f.sessions(t)
			if _, err := f.svc.PollDeviceCode(ctx, secret, devicePhoneIP); !errors.Is(err, tc.want) {
				t.Fatalf("collect = %v, want %v", err, tc.want)
			}
			if after := f.sessions(t); after != before {
				t.Fatalf("sessions = %d, want the %d from before", after, before)
			}
			state, err := f.svc.PollDeviceCode(ctx, secret, devicePhoneIP)
			if err != nil || state.Status != string(auth.DeviceRefused) {
				t.Fatalf("poll after the refusal = %+v, %v, want refused", state, err)
			}
		})
	}
}

func TestDeviceCode_StoreFaultKeepsTheApproval(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	f := newDeviceFixture(t)
	secret := f.approved(t)
	f.st.failures = 1
	if _, err := f.svc.PollDeviceCode(ctx, secret, devicePhoneIP); !errors.Is(err, ErrSessionIssue) {
		t.Fatalf("collect during a store fault = %v, want ErrSessionIssue", err)
	}
	state, err := f.svc.PollDeviceCode(ctx, secret, devicePhoneIP)
	if err != nil || state.Result == nil {
		t.Fatalf("collect after the fault = %+v, %v, want a session", state, err)
	}
}

// A request that was cut off after the write must leave neither side stuck: collecting again
// replaces the session whose token nobody received.
func TestDeviceCode_SecondPollWaitsForTheFirst(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	f := newDeviceFixture(t)
	secret := f.approved(t)
	polled := false
	f.st.during = func() {
		polled = true
		state, err := f.svc.PollDeviceCode(ctx, secret, devicePhoneIP)
		if err != nil || state.Status != string(auth.DeviceWaiting) || state.Result != nil {
			t.Errorf("poll while the session is written = %+v, %v, want waiting", state, err)
		}
	}
	state, err := f.svc.PollDeviceCode(ctx, secret, devicePhoneIP)
	mustDo(t, "PollDeviceCode", err)
	if !polled || state.Result == nil {
		t.Fatalf("polled = %v, state = %+v, want one session", polled, state)
	}
	if n := f.sessions(t); n != 2 {
		t.Fatalf("sessions = %d, want the computer's and one for the phone", n)
	}
}

func TestDeviceCode_LostReplyLeavesOneSession(t *testing.T) {
	t.Parallel()
	f := newDeviceFixture(t)
	secret := f.approved(t)
	dead, cancel := context.WithCancel(context.Background())
	cancel()
	lost, err := f.svc.PollDeviceCode(dead, secret, devicePhoneIP)
	mustDo(t, "collect on a dead request", err)
	kept, err := f.svc.PollDeviceCode(context.Background(), secret, devicePhoneIP)
	mustDo(t, "collect again", err)
	if got := f.sessions(t); got != 2 {
		t.Fatalf("sessions = %d, want the approver's and one new", got)
	}
	for token, want := range map[string]bool{lost.Result.Token: false, kept.Result.Token: true} {
		sess, err := f.database.GetSessionByTokenHash(context.Background(), auth.HashToken(token))
		mustDo(t, "GetSessionByTokenHash", err)
		if (sess != nil) != want {
			t.Fatalf("session live = %v, want %v", sess != nil, want)
		}
	}
	if len(f.spy.checked) != 1 || f.spy.checked[0] != f.uid {
		t.Fatalf("disconnect checks = %v, want one for the replaced session", f.spy.checked)
	}
}

func TestDeviceCode_ApprovalsAreBounded(t *testing.T) {
	t.Parallel()
	f := newDeviceFixture(t)
	for range deviceApprovalsPerHour + 2 {
		if err := f.svc.ApproveDeviceCode(f.pc, "unknown", "42"); !errors.Is(err, ErrDeviceCodeGone) {
			t.Fatalf("approve an unknown request = %v, want ErrDeviceCodeGone", err)
		}
	}
	for i := range deviceApprovalsPerHour + 1 {
		code, err := f.svc.OpenDeviceCode("new pc", devicePhoneIP)
		mustDo(t, "OpenDeviceCode", err)
		req, err := f.svc.ScanDeviceCode(f.pc, code.Code, devicePCIP)
		mustDo(t, "ScanDeviceCode", err)
		err = f.svc.ApproveDeviceCode(f.pc, req.ID, "00")
		want := error(ErrDeviceCodeNumber)
		if i == deviceApprovalsPerHour {
			want = ErrTooManyAttempts
		}
		if !errors.Is(err, want) {
			t.Fatalf("wrong number %d = %v, want %v", i+1, err, want)
		}
	}
}

func TestDeviceCode_UnknownSecretsAreBounded(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	f := newDeviceFixture(t)
	code, err := f.svc.OpenDeviceCode("new pc", devicePhoneIP)
	mustDo(t, "OpenDeviceCode", err)
	for range deviceUnknownSecretsPerMinute {
		if _, err := f.svc.PollDeviceCode(ctx, "guess", devicePhoneIP); !errors.Is(err, ErrDeviceCodeGone) {
			t.Fatalf("unknown secret = %v, want ErrDeviceCodeGone", err)
		}
	}
	if _, err := f.svc.PollDeviceCode(ctx, "guess", devicePhoneIP); !errors.Is(err, ErrDeviceCodesBusy) {
		t.Fatalf("unknown secret past the bound = %v, want ErrDeviceCodesBusy", err)
	}
	if _, err := f.svc.PollDeviceCode(ctx, code.Secret, devicePhoneIP); err != nil {
		t.Fatalf("a known secret from the same address: %v", err)
	}
}
