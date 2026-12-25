package service

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"time"

	"github.com/J3vb/OwnCord/Server/auth"
	"github.com/J3vb/OwnCord/Server/clientip"
	"github.com/J3vb/OwnCord/Server/db"
)

// AuthBroadcaster tells connected clients an account is gone (*ws.Hub). Nil sends
// nothing; clients converge on reconnect.
type AuthBroadcaster interface {
	BroadcastMemberBan(userID int64)
}

// SessionDisconnector is the hub's half of dropping a live socket once its session is gone
// (*ws.Hub). Exported so admin can pin *ws.Hub to it (service cannot import ws).
type SessionDisconnector interface {
	DisconnectRevokedUser(userID int64)
	DisconnectIfSessionRevoked(userID int64)
}

// Principal is the caller api.AuthMiddleware resolved. Session is nil for an API-token
// principal; the account-security methods refuse that with ErrLoginSessionRequired.
type Principal struct {
	User    *db.User
	Session *db.Session
}

// RegisterInput is a validated registration; the transport already trimmed and
// format-checked Username, Password strength and InviteCode.
type RegisterInput struct {
	Username   string
	Password   string
	InviteCode string
	Device     string
	IP         string
}

// LoginInput is one login attempt. Password is not trimmed: it may carry whitespace on purpose.
type LoginInput struct {
	Username string
	Password string
	Device   string
	IP       string
}

// AuthResult is a successful register, login or second-factor step: either a session
// (Token and User) or a two-factor challenge (PartialToken with Requires2FA), never both.
type AuthResult struct {
	Token           string
	PartialToken    string
	Requires2FA     bool
	User            *db.User
	PendingApproval bool
	// RecoveryCodesRemaining is set when a recovery code, not TOTP, completed the second step.
	RecoveryCodesRemaining *int
}

// TOTPEnrollment is what EnableTOTP returns: the otpauth URI and recovery codes, shown
// once. The server keeps only bcrypt hashes.
type TOTPEnrollment struct {
	URI           string
	RecoveryCodes []string
}

// TOTPChangeResult reports a committed 2FA enable or disable. Warning is set when the
// change committed but revoking other sessions failed: the transport answers 200 with
// the warning, never 5xx, because the change is durable.
type TOTPChangeResult struct {
	SessionsRevoked int64
	Warning         string
}

// authCoreStore is what the service itself reads and writes. db.EntryAuditor is listed
// because DeleteAccount's subject-token audit write silently drops the token without it.
type authCoreStore interface {
	db.Auditor
	db.EntryAuditor
	sessionCreator
	settingGetter
	CreateSessionForCredentials(ctx context.Context, userID int64, tokenHash, device, ip, passwordHash string, totpSecret *string) (int64, error)
	GetUserByID(ctx context.Context, id int64) (*db.User, error)
	GetUserByUsername(ctx context.Context, username string) (*db.User, error)
	CreateUserWithInvite(ctx context.Context, username, passwordHash string, roleID int, inviteCode, sessionTokenHash, device, ip string) (int64, error)
	CreateUserWithSession(ctx context.Context, username, passwordHash string, roleID int, sessionTokenHash, device, ip string) (int64, error)
	CreatePendingUser(ctx context.Context, username, passwordHash string, roleID, maxPending int) (int64, error)
	CountPendingUsers(ctx context.Context) (int64, error)
	UpgradeUserPasswordHash(ctx context.Context, userID int64, oldHash, newHash string) (bool, error)
	UpdateUserCustomStatus(ctx context.Context, userID int64, customStatus *string) error
	DeleteSession(ctx context.Context, tokenHash string) error
	GetInvite(ctx context.Context, code string) (*db.Invite, error)
}

// The production store writes a sign-in's challenge under the credential check, not through the
// memory-only fallback.
var _ auth.PartialAuthCredentialIssuer = (*db.DB)(nil)

type authStore interface {
	authCoreStore
	twoFactorStore
	accountRecoveryStore
	deviceSignInStore
	ErasureStore
	// Second-factor state: the durable backend behind partial-auth, pending-enrolment and
	// used-code stores. Stdlib types only, because auth cannot import db.
	auth.SecondFactorPersister
}

// AuthService owns the auth slice's orchestration: lockout and enumeration guards,
// password and second-factor checks, sessions, audit writes and the member_ban broadcast
// on self-erasure.
type AuthService struct {
	*authCommon
	*twoFactor
	*accountRecovery
	*deviceSignIn
	st            authCoreStore
	admissionWait time.Duration
	// erasure runs DeleteAccount's erasure; UseErasure swaps in the shared runner.
	erasure *ErasureService
	welcome *WelcomeService
	// joins counts each new account for the join alarm; nil counts nothing.
	joins *JoinAlarm
}

// NewAuthService wires the auth slice. limiter holds the lockouts; totpKey is the AES-256
// key encrypting TOTP secrets at rest; broadcaster may be nil. Challenge and used-code
// stores persist through st, so restarts keep them and a store fault fails closed.
func NewAuthService(st authStore, limiter *auth.RateLimiter, totpKey []byte, broadcaster AuthBroadcaster) *AuthService {
	common := &authCommon{limiter: limiter, broadcaster: broadcaster}
	return &AuthService{
		authCommon: common,
		twoFactor: &twoFactor{
			authCommon: common,
			st:         st,
			partial:    auth.NewPartialAuthStore(partialAuthStoreTTL).WithPersister(st),
			pending:    auth.NewPendingTOTPStore(pendingTOTPStoreTTL).WithPersister(st, totpKey),
			usedCodes:  auth.NewUsedTOTPCodeStore().WithPersister(st),
			totpKey:    totpKey,
		},
		accountRecovery: &accountRecovery{authCommon: common, st: st},
		deviceSignIn:    &deviceSignIn{authCommon: common, st: st, requests: auth.NewDeviceRequestStore(time.Now)},
		st:              st,
		admissionWait:   auth.AdmissionWait,
		erasure:         NewErasureService(st),
	}
}

// UseErasure makes DeleteAccount run through the shared runner (which carries upload
// storage). A nil e is a no-op.
func (s *AuthService) UseErasure(e *ErasureService) {
	if e != nil {
		s.erasure = e
	}
}

// UseJoinAlarm makes Register count each new account toward the join alarm; nil counts nothing.
func (s *AuthService) UseJoinAlarm(j *JoinAlarm) {
	s.joins = j
}

// UseWelcome makes Register greet each new member through w; nil greets nobody.
func (s *AuthService) UseWelcome(w *WelcomeService) {
	s.welcome = w
}

// AppealContact returns the owner-set contact line for a banned member, or "" when none is set. It is for
// a caller that has just refused a password-verified sign-in with ErrBanned; nothing else may show it.
// A missing row is not an error; any other store failure is returned for the caller to drop the line.
func (s *AuthService) AppealContact(ctx context.Context) (string, error) {
	contact, err := s.st.GetSetting(ctx, AppealContactKey)
	if err != nil {
		if errors.Is(err, db.ErrNotFound) {
			return "", nil
		}
		return "", fmt.Errorf("read %s: %w", AppealContactKey, err)
	}
	return strings.TrimSpace(contact), nil
}

// Login runs the lockout gates and constant-time password check, then issues a session or, for an
// enrolled account, starts a two-factor challenge.
func (s *AuthService) Login(ctx context.Context, in LoginInput) (*AuthResult, error) {
	user, err := s.authenticate(ctx, in)
	if err != nil {
		return nil, err
	}

	if auth.IsEffectivelyBanned(user) {
		slog.Warn("banned user login attempt", "username", user.Username, "user_id", user.ID, "ip", in.IP)
		db.WriteAudit(context.WithoutCancel(ctx), s.st, user.ID, "login_blocked_banned", "user", user.ID,
			"banned user attempted login from "+in.IP)
		return nil, ErrBanned
	}
	if err := refuseSystemAccount(user, in.IP); err != nil {
		return nil, err
	}
	if user.PendingApproval() {
		slog.Info("pending application login attempt", "user_id", user.ID, "ip", in.IP)
		return nil, ErrAccountPending
	}

	require2FA, err := s.require2FAEnabled(ctx)
	if err != nil {
		slog.Error("login: reading require_2fa failed", "err", err, "user_id", user.ID)
		return nil, ErrAuthPolicyUnavailable
	}
	// The challenge and the session below are stored only while the account still holds the
	// password hash and second-factor secret that were checked.
	if user.TOTPSecret != nil {
		partialToken, err := s.partial.IssueForCredentials(ctx, user.ID, in.Device, in.IP, user.PasswordHash, user.TOTPSecret)
		if errors.Is(err, auth.ErrPartialAuthCredentialsChanged) {
			slog.Info("login refused: credentials changed during the check", "user_id", user.ID, "ip", in.IP)
			return nil, ErrInvalidCredentials
		}
		if err != nil {
			slog.Error("failed to issue two-factor challenge", "user_id", user.ID, "error", err)
			return nil, ErrTOTPChallengeStart
		}
		return &AuthResult{PartialToken: partialToken, Requires2FA: true}, nil
	}
	if require2FA {
		return nil, ErrRequire2FA
	}

	token, err := newSessionToken(func(tokenHash string) error {
		_, err := s.st.CreateSessionForCredentials(ctx, user.ID, tokenHash, in.Device, in.IP, user.PasswordHash, user.TOTPSecret)
		return err
	})
	if errors.Is(err, db.ErrCredentialsChanged) {
		slog.Info("login refused: credentials changed during the check", "user_id", user.ID, "ip", in.IP)
		return nil, ErrInvalidCredentials
	}
	if err != nil {
		slog.Error("login: session issue failed", "err", err, "user_id", user.ID)
		return nil, sessionIssueError(err)
	}

	// No "online" status here: the WebSocket connect sets it, otherwise a client that never
	// connects stays "online" forever.
	slog.Info("user logged in", "username", user.Username, "user_id", user.ID, "ip", in.IP)
	db.WriteAudit(context.WithoutCancel(ctx), s.st, user.ID, "user_login", "user", user.ID,
		"logged in from "+in.IP)
	return &AuthResult{Token: token, User: user}, nil
}

func (s *AuthService) authenticate(ctx context.Context, in LoginInput) (*db.User, error) {
	lockKey := "login_lock:" + clientip.RateKey(in.IP)
	if s.limiter.IsLockedOut(lockKey) {
		return nil, ErrLockedOut
	}

	// Per-username lockout stops distributed brute force. The key is canonicalised like
	// GetUserByUsername (NOCASE folds ASCII only): db.LowerASCII, not strings.ToLower, since
	// accounts differing only in non-ASCII case are separate rows.
	unameKey := db.LowerASCII(in.Username)
	userLockKey := "login_user_lock:" + unameKey
	successKey := loginVouchKey(unameKey, in.IP)
	successVouched := s.loginVouched(successKey)
	if s.limiter.IsLockedOut(userLockKey) && !successVouched {
		return nil, ErrLockedOut
	}

	// Take an admission slot before reserving the attempt, so an over-budget request is
	// refused without charging budgets or running bcrypt. The account is read once admitted,
	// so a change made during the wait is what the compare sees.
	release, err := s.acquireAdmission(ctx)
	if err != nil {
		return nil, err
	}
	defer release()
	// Constant-time: bcrypt runs even for an unknown user, preventing username enumeration by timing.
	user, err := s.st.GetUserByUsername(ctx, in.Username)

	// A DB error must not touch the rate limiter, or an outage would lock out legitimate users.
	if err != nil && user == nil {
		slog.Error("login: GetUserByUsername failed", "err", err, "ip", in.IP)
		return nil, ErrLoginUnavailable
	}

	failKey := "login_fail:" + clientip.RateKey(in.IP)
	userFailKey := "login_user_fail:" + unameKey
	// Reserve this attempt atomically BEFORE the bcrypt compare: the IsLockedOut gates above
	// are check-then-act, so concurrent requests would all pass them and bind only sequential
	// attackers. The budget is threshold+1 so the 10th failure trips the lockout via Check
	// and a correct 10th password still succeeds; after the DB-error return so an outage
	// consumes none. Deliberately NOT auth.ScaledLimit: scaling the only cross-IP defence by
	// the shared-NAT multiplier would give a distributed attacker more guesses
	// (api/constants_test.go pins this call site).
	// Reserve, not Allow: a correct password refunds its own slot below, so a sign-in never
	// spends the address budget while failures for every username stay counted.
	refundAddrAttempt, ok := s.limiter.Reserve(failKey, auth.ScaledLimit(loginFailureThreshold)+1, loginFailureWindow)
	if !ok {
		return nil, ErrLockedOut
	}
	// A vouched address skips the per-username reservation; the per-IP budget still bounds it.
	if !successVouched && !s.limiter.Allow(userFailKey, loginUserFailureThreshold+1, loginUserFailureWindow) {
		return nil, ErrLockedOut
	}
	// Always run the check, with an empty hash for an unknown user: VerifyPassword then does the
	// same work as a wrong password, keeping response time constant. A `user == nil || ...` short-circuit
	// would reintroduce the timing side-channel.
	storedHash := ""
	if user != nil {
		storedHash = user.PasswordHash
	}
	matched, needsRehash := auth.VerifyPassword(storedHash, in.Password)
	upgradedHash := ""
	if matched && needsRehash {
		// Still inside the admitted slot: the new hash is the same deliberate cost.
		upgradedHash = newUpgradedHash(user.ID, in.Password)
	}
	release()
	if upgradedHash != "" {
		if err := s.storeUpgradedHash(ctx, user, upgradedHash, in.Password); err != nil {
			// The password matched: neither budget keeps this attempt.
			refundAddrAttempt()
			s.limiter.Reset(ctx, userFailKey)
			return nil, err
		}
	}
	if !matched {
		// The attempt was reserved up-front; Check is read-only, so only the lockouts are decided here.
		if !s.limiter.Check(failKey, auth.ScaledLimit(loginFailureThreshold)+1, loginFailureWindow) {
			s.limiter.Lockout(ctx, lockKey, loginLockoutDuration)
		}
		if !s.limiter.Check(userFailKey, loginUserFailureThreshold+1, loginUserFailureWindow) {
			s.limiter.Lockout(ctx, userLockKey, loginUserLockoutDuration)
		}
		slog.Info("login failed", "ip", in.IP, "username_len", len(in.Username))
		return nil, ErrInvalidCredentials
	}

	// The per-address counter is not cleared: it also holds other usernames' failures from
	// this address, which one account's correct password says nothing about.
	refundAddrAttempt()
	s.limiter.Reset(ctx, userFailKey)
	s.recordLoginVouch(ctx, successKey)
	return user, nil
}

// newUpgradedHash is the argon2id hash that replaces an older one after a correct password,
// or "" when none can be made. A password past 72 bytes only matched a bcrypt hash because
// bcrypt ignores the rest; it keeps that hash, which still signs in.
func newUpgradedHash(userID int64, password string) string {
	if len(password) > auth.MaxPasswordBytes {
		return ""
	}
	newHash, err := auth.HashPassword(password)
	if err != nil {
		slog.Warn("login: password hash upgrade failed", "err", err, "user_id", userID)
		return ""
	}
	return newHash
}

// storeUpgradedHash writes newHash only while the stored hash is still the one just checked,
// so a password changed meanwhile is never overwritten. Any failure leaves the old hash, which
// still signs in; the sign-in itself never fails on it. When the stored hash has changed,
// user.PasswordHash becomes the stored one if password matches it (another sign-in's upgrade of
// the same password); user.TOTPSecret stays as first read. The errors are ErrLoginUnavailable
// when the account cannot be re-read and an admission refusal for that check.
func (s *AuthService) storeUpgradedHash(ctx context.Context, user *db.User, newHash, password string) error {
	upgraded, err := s.st.UpgradeUserPasswordHash(context.WithoutCancel(ctx), user.ID, user.PasswordHash, newHash)
	if err != nil {
		slog.Warn("login: storing upgraded password hash failed", "err", err, "user_id", user.ID)
		return nil
	}
	if upgraded {
		user.PasswordHash = newHash
		slog.Info("login: password hash upgraded", "user_id", user.ID)
		return nil
	}
	fresh, err := s.st.GetUserByID(ctx, user.ID)
	if err != nil {
		slog.Error("login: re-reading the account after a hash upgrade failed", "err", err, "user_id", user.ID)
		return ErrLoginUnavailable
	}
	if fresh == nil || fresh.PasswordHash == user.PasswordHash {
		return nil
	}
	release, err := s.acquireAdmission(ctx)
	if err != nil {
		return err
	}
	defer release()
	if auth.CheckPassword(fresh.PasswordHash, password) {
		user.PasswordHash = fresh.PasswordHash
	}
	return nil
}

// Logout revokes p.Session and clears the custom status. p.Session must be non-nil: the
// transport answers an API-token principal with 401 first.
func (s *AuthService) Logout(ctx context.Context, p Principal) error {
	sess := p.Session
	if sess == nil {
		return errors.New("logout: principal has no session")
	}

	// The client clears its token optimistically, so the revocation must survive a dropped connection.
	if err := s.st.DeleteSession(context.WithoutCancel(ctx), sess.TokenHash); err != nil {
		slog.Error("logout: session delete failed", "err", err, "user_id", sess.UserID)
		return ErrLogoutFailed
	}
	if d, ok := s.broadcaster.(SessionDisconnector); ok {
		d.DisconnectIfSessionRevoked(sess.UserID)
	}

	// Logout clears the custom status (a "right now" note that would go stale), unlike presence.
	if err := s.st.UpdateUserCustomStatus(context.WithoutCancel(ctx), sess.UserID, nil); err != nil {
		slog.Warn("failed to clear custom status on logout", "user_id", sess.UserID, "err", err)
	}

	slog.Info("user logged out", "user_id", sess.UserID)
	db.WriteAudit(context.WithoutCancel(ctx), s.st, sess.UserID, "user_logout", "user", sess.UserID, "")
	return nil
}

// DeleteAccount confirms the password, erases the account (every data class hard-deleted
// in one transaction, files via a resumable journal) and broadcasts member_ban. Lockout
// mirrors login: 3 failures, 15-min lock. ip is only logged and audited; the username never.
// A message sent over an authenticated socket cannot outlive the erasure: the writer
// serialises it before the transaction or after (messages.user_id then has no users row).
func (s *AuthService) DeleteAccount(ctx context.Context, p Principal, password, ip string) error {
	if p.Session == nil {
		return ErrLoginSessionRequired
	}
	user := p.User

	// Per-user lockout against password brute force on this destructive endpoint.
	lockKey := auth.Key("delete_lock", user.ID)
	if s.limiter.IsLockedOut(lockKey) {
		return ErrTooManyAttempts
	}

	if password == "" {
		return ErrPasswordRequired
	}

	failKey := auth.Key("delete_fail", user.ID)
	refund, ok := ReservePasswordAttempt(s.limiter, failKey, deleteAccountFailureThreshold, deleteAccountFailureWindow)
	if !ok {
		return ErrTooManyAttempts
	}
	matched, admitted := s.limiter.Admission().CheckPassword(user.PasswordHash, password)
	if !admitted {
		refund()
		return ErrAuthBusy
	}
	if !matched {
		SettleFailedAttempt(ctx, s.limiter, failKey, lockKey, deleteAccountFailureThreshold, deleteAccountFailureWindow, deleteAccountLockoutDuration)
		return ErrIncorrectPassword
	}
	s.limiter.Reset(ctx, failKey)

	if err := s.erasure.Erase(ctx, user.ID); err != nil {
		switch {
		case errors.Is(err, db.ErrLastAdmin):
			return ErrLastAdmin
		case errors.Is(err, ErrErasureFilesPending):
			slog.Warn("DeleteAccount: files pending", "user_id", user.ID, "err", err)
		case errors.Is(err, ErrErasureInProgress):
			slog.Info("DeleteAccount: erasure in progress", "user_id", user.ID)
		default:
			slog.Error("DeleteAccount failed", "err", err, "user_id", user.ID)
			return ErrDeleteAccountFailed
		}
	}

	slog.Info("account deleted", "user_id", user.ID, "ip", ip)
	// Unlinked from the start: no id, no IP, the deletion marker's token on both sides.
	token := s.erasure.SubjectToken(user.ID)
	db.WriteAuditEntry(context.WithoutCancel(ctx), s.st, db.AuditEntry{
		Action: "account_deleted", TargetType: "user", Detail: "account self-erased", SubjectToken: token, ActorToken: token,
	})

	// Broadcast what an admin ban sends so clients drop the user immediately; with the hub on
	// the runner the erasure already did.
	if s.broadcaster != nil && !s.erasure.BroadcastsMemberBan() {
		s.broadcaster.BroadcastMemberBan(user.ID)
	}
	return nil
}
