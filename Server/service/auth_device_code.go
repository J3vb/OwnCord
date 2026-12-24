package service

import (
	"context"
	"errors"
	"log/slog"
	"time"

	"github.com/J3vb/OwnCord/Server/auth"
	"github.com/J3vb/OwnCord/Server/clientip"
	"github.com/J3vb/OwnCord/Server/db"
)

const (
	// deviceCodesPerAddress is how many unscanned codes one address can have open.
	deviceCodesPerAddress = 20

	// deviceApprovalsPerHour is per user and unscaled: it bounds approvals and wrong numbers alike.
	deviceApprovalsPerHour = 5

	// deviceUnknownSecretsPerMinute is per address; a known secret is never charged.
	deviceUnknownSecretsPerMinute = 30
)

type deviceSignInStore interface {
	db.Auditor
	settingGetter
	GetUserByID(ctx context.Context, id int64) (*db.User, error)
	CreateSessionForApprover(ctx context.Context, in db.ApprovedSession) (int64, error)
}

// deviceSignIn signs in a device that another signed-in device of the account approves with a QR
// code. The code only introduces the two: the approver types the number the new device shows, and
// the session is written when the new device collects it, against the account as it is then.
type deviceSignIn struct {
	*authCommon
	st       deviceSignInStore
	requests *auth.DeviceRequestStore
}

// DeviceCode is a new code to show, with the secret (new device) or ID (approver) of its opener.
type DeviceCode struct {
	Code      string
	Secret    string
	ID        string
	ExpiresIn time.Duration
}

// DeviceCodeRequest is what the approver sees of a request. SameAddress compares the two devices'
// addresses the way rate limits do; Device and IP are "" until a new device joined.
type DeviceCodeRequest struct {
	ID          string
	Status      string
	Device      string
	IP          string
	SameAddress bool
	ExpiresIn   time.Duration
}

// DeviceCodeState is what the new device sees. Result is set once, when it is signed in.
type DeviceCodeState struct {
	Status   string
	Number   string
	Username string
	Result   *AuthResult
}

// OpenDeviceCode starts a request for a device without a session.
func (s *deviceSignIn) OpenDeviceCode(device, ip string) (*DeviceCode, error) {
	code, secret, expiresIn, err := s.requests.OpenByDevice(
		auth.NewDevice{Device: device, IP: ip}, clientip.RateKey(ip), auth.ScaledLimit(deviceCodesPerAddress))
	if err != nil {
		return nil, deviceCodeError(err)
	}
	return &DeviceCode{Code: code, Secret: secret, ExpiresIn: expiresIn}, nil
}

// AddDevice confirms the password and starts a request a new device can claim.
func (s *deviceSignIn) AddDevice(ctx context.Context, p Principal, password, ip string) (*DeviceCode, error) {
	if p.Session == nil {
		return nil, ErrLoginSessionRequired
	}
	lockKey := auth.Key("pw_confirm_lock", p.User.ID)
	if s.limiter.IsLockedOut(lockKey) {
		return nil, ErrTooManyAttempts
	}
	if err := s.confirmPassword(ctx, p.User, password, lockKey); err != nil {
		return nil, err
	}
	id, code, expiresIn, err := s.requests.OpenByApprover(deviceApprover(p, ip))
	if err != nil {
		return nil, deviceCodeError(err)
	}
	return &DeviceCode{ID: id, Code: code, ExpiresIn: expiresIn}, nil
}

// ClaimDeviceCode joins the request behind a code a signed-in device shows.
func (s *deviceSignIn) ClaimDeviceCode(code, device, ip string) (secret string, state *DeviceCodeState, err error) {
	secret, poll, err := s.requests.Claim(code, auth.NewDevice{Device: device, IP: ip})
	if err != nil {
		return "", nil, deviceCodeError(err)
	}
	return secret, &DeviceCodeState{Status: string(poll.Status), Number: poll.Number, Username: poll.Username}, nil
}

// ScanDeviceCode joins the request behind a code a device without a session shows; only this
// session can approve it afterwards.
func (s *deviceSignIn) ScanDeviceCode(p Principal, code, ip string) (*DeviceCodeRequest, error) {
	if p.Session == nil {
		return nil, ErrLoginSessionRequired
	}
	view, err := s.requests.Scan(code, deviceApprover(p, ip))
	if err != nil {
		return nil, deviceCodeError(err)
	}
	return deviceCodeRequest(view), nil
}

// DeviceCodeRequest returns the request to the session that approves it.
func (s *deviceSignIn) DeviceCodeRequest(p Principal, id string) (*DeviceCodeRequest, error) {
	if p.Session == nil {
		return nil, ErrLoginSessionRequired
	}
	view, err := s.requests.View(id, p.Session.ID)
	if err != nil {
		return nil, deviceCodeError(err)
	}
	return deviceCodeRequest(view), nil
}

// ApproveDeviceCode approves the request when number is the one the new device shows; a wrong number
// ends the request.
func (s *deviceSignIn) ApproveDeviceCode(p Principal, id, number string) error {
	if p.Session == nil {
		return ErrLoginSessionRequired
	}
	refund, ok := s.limiter.Reserve(auth.Key("device_approve", p.User.ID), deviceApprovalsPerHour, time.Hour)
	if !ok {
		return ErrTooManyAttempts
	}
	err := s.requests.Approve(id, p.Session.ID, number, p.User.PasswordHash, p.User.TOTPSecret)
	if errors.Is(err, auth.ErrDeviceRequestGone) {
		refund()
	}
	if err != nil {
		return deviceCodeError(err)
	}
	return nil
}

// CancelDeviceCode ends the request; one that is unknown or already over is left as it is.
func (s *deviceSignIn) CancelDeviceCode(p Principal, id string) error {
	if p.Session == nil {
		return ErrLoginSessionRequired
	}
	s.requests.Cancel(id, p.Session.ID)
	return nil
}

// PollDeviceCode tells the new device how its request stands and, once approved, signs it in.
func (s *deviceSignIn) PollDeviceCode(ctx context.Context, secret, ip string) (*DeviceCodeState, error) {
	poll, err := s.requests.Poll(secret)
	if err != nil {
		if !s.limiter.Allow("device_poll_unknown:"+clientip.RateKey(ip), auth.ScaledLimit(deviceUnknownSecretsPerMinute), time.Minute) {
			return nil, ErrDeviceCodesBusy
		}
		return nil, deviceCodeError(err)
	}
	if poll.Grant == nil {
		return &DeviceCodeState{Status: string(poll.Status), Number: poll.Number, Username: poll.Username}, nil
	}

	// The approval is spent whether or not the device is still listening, so its request cannot stop this half-way.
	ctx, cancel := postCommitContext(ctx)
	defer cancel()
	res, sessionID, err := s.signInApproved(ctx, poll.Grant)
	switch {
	case err == nil:
		s.requests.Finish(secret, sessionID)
	case errors.Is(err, ErrInternal):
		s.requests.Retry(secret)
		return nil, err
	default:
		s.requests.Refuse(secret)
		return nil, err
	}
	return &DeviceCodeState{Status: string(poll.Status), Result: res}, nil
}

// signInApproved runs the checks Login runs after the password, then writes the session. An ErrInternal
// refusal says nothing about the approval; any other one ends it.
func (s *deviceSignIn) signInApproved(ctx context.Context, grant *auth.DeviceGrant) (*AuthResult, int64, error) {
	userID, ip := grant.Approver.UserID, grant.NewDevice.IP
	user, err := s.st.GetUserByID(ctx, userID)
	if err != nil {
		slog.Error("device sign-in: GetUserByID failed", "err", err, "user_id", userID)
		return nil, 0, ErrDeviceCodeUnavailable
	}
	if user == nil {
		return nil, 0, ErrDeviceCodeRefused
	}
	if auth.IsEffectivelyBanned(user) {
		return nil, 0, ErrBanned
	}
	if err := refuseSystemAccount(user, ip); err != nil {
		return nil, 0, err
	}
	if user.PendingApproval() {
		return nil, 0, ErrAccountPending
	}
	require2FA, err := getBooleanSetting(ctx, s.st, "require_2fa", false)
	if err != nil {
		slog.Error("device sign-in: reading require_2fa failed", "err", err, "user_id", userID)
		return nil, 0, ErrAuthPolicyUnavailable
	}
	if require2FA && user.TOTPSecret == nil {
		return nil, 0, ErrRequire2FA
	}

	var sessionID int64
	token, err := newSessionToken(func(tokenHash string) error {
		var err error
		sessionID, err = s.st.CreateSessionForApprover(ctx, db.ApprovedSession{
			UserID: userID, ApproverSessionID: grant.Approver.SessionID,
			PasswordHash: grant.PasswordHash, TOTPSecret: grant.TOTPSecret,
			TokenHash: tokenHash, Device: grant.NewDevice.Device, IP: ip,
			ReplaceSessionID: grant.SessionID,
		})
		return err
	})
	if grant.SessionID != 0 {
		if d, ok := s.broadcaster.(SessionDisconnector); ok {
			d.DisconnectIfSessionRevoked(userID)
		}
	}
	if errors.Is(err, db.ErrCredentialsChanged) {
		slog.Info("device sign-in refused: the account or the approving session changed", "user_id", userID, "ip", ip)
		return nil, 0, ErrDeviceCodeRefused
	}
	if err != nil {
		slog.Error("device sign-in: session issue failed", "err", err, "user_id", userID)
		return nil, 0, sessionIssueError(err)
	}

	slog.Info("user signed in with a code", "username", user.Username, "user_id", userID, "ip", ip, "approved_from", grant.Approver.IP)
	db.WriteAudit(ctx, s.st, userID, "user_login", "user", userID,
		"signed in from "+ip+" with a QR code, approved from "+grant.Approver.IP)
	return &AuthResult{Token: token, User: user}, sessionID, nil
}

func deviceApprover(p Principal, ip string) auth.DeviceApprover {
	return auth.DeviceApprover{UserID: p.User.ID, SessionID: p.Session.ID, Username: p.User.Username, IP: ip}
}

func deviceCodeRequest(v auth.DeviceRequestView) *DeviceCodeRequest {
	return &DeviceCodeRequest{
		ID: v.ID, Status: string(v.Status), Device: v.NewDevice.Device, IP: v.NewDevice.IP,
		SameAddress: v.NewDevice.IP != "" && clientip.RateKey(v.NewDevice.IP) == clientip.RateKey(v.Approver.IP),
		ExpiresIn:   v.ExpiresIn,
	}
}

func deviceCodeError(err error) error {
	switch {
	case errors.Is(err, auth.ErrDeviceRequestGone):
		return ErrDeviceCodeGone
	case errors.Is(err, auth.ErrDeviceRequestNumber):
		return ErrDeviceCodeNumber
	case errors.Is(err, auth.ErrDeviceRequestsFull):
		return ErrDeviceCodesBusy
	default:
		slog.Error("device sign-in: random source failed", "err", err)
		return ErrDeviceCodeUnavailable
	}
}
