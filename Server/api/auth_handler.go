package api

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/J3vb/OwnCord/Server/auth"
	"github.com/J3vb/OwnCord/Server/clientip"
	"github.com/J3vb/OwnCord/Server/httperr"
	"github.com/J3vb/OwnCord/Server/service"
	"github.com/go-chi/chi/v5"
)

// maxLoginUsernameLen mirrors auth.ValidateUsername's 32-rune cap, enforced before the value builds a
// RateLimiter map key.
const maxLoginUsernameLen = 32

type registerRequest struct {
	Username   string `json:"username"`
	Password   string `json:"password"`
	InviteCode string `json:"invite_code"`
}

type loginRequest struct {
	Username string `json:"username"`
	Password string `json:"password"`
}

type authSuccessResponse struct {
	Token        string        `json:"token,omitempty"`
	PartialToken string        `json:"partial_token,omitempty"`
	Requires2FA  bool          `json:"requires_2fa"`
	User         *userResponse `json:"user,omitempty"`
	// Present only when a recovery code completed the second step: how many the account has left.
	RecoveryCodesRemaining *int `json:"recovery_codes_remaining,omitempty"`
}

// MountAuthRoutes registers the auth endpoints; svc owns every decision below the transport. requireAuth
// is built by the caller (it needs the database). trustedProxies lists the CIDRs whose X-Forwarded-For /
// X-Real-IP are honoured for rate-limit IP resolution.
func MountAuthRoutes(r chi.Router, svc AuthService, requireAuth func(http.Handler) http.Handler, limiter *auth.RateLimiter, trustedProxies []string) {
	r.Route("/api/v1/auth", func(r chi.Router) {
		r.With(RateLimitMiddleware(limiter, "register:", scaledAuthLimit(registerRateLimitPerMinute), time.Minute, trustedProxies)).
			Post("/register", handleRegister(svc, trustedProxies))

		r.With(RateLimitMiddleware(limiter, "login:", scaledAuthLimit(loginRateLimitPerMinute), time.Minute, trustedProxies)).
			Post("/login", handleLogin(svc, trustedProxies))

		r.With(RateLimitMiddleware(limiter, "totp_verify:", scaledAuthLimit(verifyTOTPRateLimitPerMinute), time.Minute, trustedProxies)).
			Post("/verify-totp", handleVerifyTOTP(svc))

		r.With(requireAuth).
			Post("/logout", handleLogout(svc))

		r.With(requireAuth).
			Get("/me", handleMe())

		r.With(requireAuth, requireLoginSession,
			RateLimitMiddleware(limiter, "del_account:", scaledAuthLimit(sensitiveEndpointRateLimitPerMinute), time.Minute, trustedProxies)).
			Delete("/account", handleDeleteAccount(svc, trustedProxies))
	})

	r.With(requireAuth, requireLoginSession,
		RateLimitMiddleware(limiter, "totp:", scaledAuthLimit(sensitiveEndpointRateLimitPerMinute), time.Minute, trustedProxies)).
		Post("/api/v1/users/me/totp/enable", handleEnableTOTP(svc))

	r.With(requireAuth, requireLoginSession,
		RateLimitMiddleware(limiter, "totp:", scaledAuthLimit(sensitiveEndpointRateLimitPerMinute), time.Minute, trustedProxies)).
		Post("/api/v1/users/me/totp/confirm", handleConfirmTOTP(svc))

	r.With(requireAuth, requireLoginSession,
		RateLimitMiddleware(limiter, "totp:", scaledAuthLimit(sensitiveEndpointRateLimitPerMinute), time.Minute, trustedProxies)).
		Delete("/api/v1/users/me/totp", handleDisableTOTP(svc))

	r.With(requireAuth, requireLoginSession,
		RateLimitMiddleware(limiter, "totp:", scaledAuthLimit(sensitiveEndpointRateLimitPerMinute), time.Minute, trustedProxies)).
		Post("/api/v1/users/me/totp/recovery-codes", handleRegenerateRecoveryCodes(svc))

	r.With(requireAuth, requireLoginSession,
		RateLimitMiddleware(limiter, "kit:", scaledAuthLimit(sensitiveEndpointRateLimitPerMinute), time.Minute, trustedProxies)).
		Post("/api/v1/users/me/recovery-kit", handleEnrolRecoveryKit(svc))
	r.With(requireAuth).
		Get("/api/v1/users/me/recovery-kit", handleRecoveryKitStatus(svc))
	r.With(RateLimitMiddleware(limiter, "recover:", scaledAuthLimit(loginRateLimitPerMinute), time.Minute, trustedProxies)).
		Post("/api/v1/auth/recover", handleRecover(svc, trustedProxies))
}

func handleRegister(svc AuthService, trustedProxies []string) http.HandlerFunc {
	proxyNets := clientip.ParseCIDRListWarn(trustedProxies) // parse once at construction
	return func(w http.ResponseWriter, r *http.Request) {
		// The policy gate runs before any credential is read: a closed server refuses even a malformed body.
		if err := svc.RegistrationPolicy(r.Context()); err != nil {
			writeAuthError(r.Context(), w, err)
			return
		}

		req, ok := registerReadRequest(w, r)
		if !ok {
			return
		}

		res, err := svc.Register(r.Context(), service.RegisterInput{
			Username:   req.Username,
			Password:   req.Password,
			InviteCode: req.InviteCode,
			Device:     truncateDevice(r.Header.Get("User-Agent")),
			IP:         clientip.Resolve(r, proxyNets),
		})
		if err != nil {
			writeAuthError(r.Context(), w, err)
			return
		}
		if res.PendingApproval {
			// Approval mode: the application is recorded and an admin decides; there is no session yet.
			writeJSON(w, http.StatusAccepted, registrationPendingResponse{Status: "pending_approval"})
			return
		}
		writeJSON(w, http.StatusCreated, authResponse(res))
	}
}

// registrationPendingResponse is the 202 body of an approval-mode registration.
type registrationPendingResponse struct {
	Status string `json:"status"`
}

// registerReadRequest decodes and validates the registration body, writing the rejection itself.
func registerReadRequest(w http.ResponseWriter, r *http.Request) (registerRequest, bool) {
	var req registerRequest
	if !decodeJSON(w, r, &req) {
		return req, false
	}

	// Bound the raw field before the fixpoint sanitizer, whose passes cost time in proportion to their input;
	// this request is unauthenticated. *4 still admits any legitimate 32-rune UTF-8 username.
	if len(req.Username) > maxLoginUsernameLen*4 {
		writeErr(w, http.StatusBadRequest, httperr.CodeInvalidInput, "username is too long")
		return req, false
	}

	// Use service.SanitizeText, not a bare bluemonday call: its HTML-escaped output would differ from what
	// handleLogin looks up (it only trims), permanently locking out usernames containing ' or &.
	username, ok := sanitizeTextField(w, req.Username, "username")
	if !ok {
		return req, false
	}
	req.Username = username
	req.InviteCode = strings.TrimSpace(req.InviteCode)

	if req.Username == "" || req.Password == "" {
		writeErr(w, http.StatusBadRequest, httperr.CodeInvalidInput, "username and password are required")
		return req, false
	}

	if err := auth.ValidateNewUsername(req.Username); err != nil {
		writeErr(w, http.StatusBadRequest, httperr.CodeInvalidInput, err.Error())
		return req, false
	}

	if err := auth.ValidatePasswordStrength(req.Password); err != nil {
		writeErr(w, http.StatusBadRequest, httperr.CodeInvalidInput, err.Error())
		return req, false
	}
	return req, true
}

func handleLogin(svc AuthService, trustedProxies []string) http.HandlerFunc {
	proxyNets := clientip.ParseCIDRListWarn(trustedProxies) // parse once at construction
	return func(w http.ResponseWriter, r *http.Request) {
		req, ok := loginReadRequest(w, r)
		if !ok {
			return
		}

		wait := loginQueueWait(w, r)
		res, err := svc.Login(r.Context(), service.LoginInput{
			Username:  req.Username,
			Password:  req.Password,
			Device:    truncateDevice(r.Header.Get("User-Agent")),
			IP:        clientip.Resolve(r, proxyNets),
			QueueWait: wait,
		})
		if err != nil {
			writeSignInError(r.Context(), w, svc, err)
			return
		}
		writeJSON(w, http.StatusOK, authResponse(res))
	}
}

// loginWaitHeader is how many seconds a sign-in may wait in the queue: an app
// that sends it waits in one request instead of retrying a busy refusal.
const loginWaitHeader = "X-OwnCord-Login-Wait"

// loginQueueWait reads loginWaitHeader, capped at auth.MaxLoginWait, and moves
// the connection's write deadline past a wait longer than the server's default.
func loginQueueWait(w http.ResponseWriter, r *http.Request) time.Duration {
	secs, err := strconv.Atoi(r.Header.Get(loginWaitHeader))
	if err != nil || secs <= 0 {
		return 0
	}
	wait := min(time.Duration(secs)*time.Second, auth.MaxLoginWait)
	if wait > auth.AdmissionWait {
		// No-op over a writer without a connection; the default deadline then stands.
		_ = http.NewResponseController(w).SetWriteDeadline(time.Now().Add(wait + loginWriteMargin))
	}
	return wait
}

// loginWriteMargin covers the hash and the reply after the longest queue wait.
const loginWriteMargin = 15 * time.Second

// loginReadRequest decodes and validates the login body, writing the rejection itself.
func loginReadRequest(w http.ResponseWriter, r *http.Request) (loginRequest, bool) {
	var req loginRequest
	if !decodeJSON(w, r, &req) {
		return req, false
	}

	req.Username = strings.TrimSpace(req.Username)
	// Do NOT trim req.Password: passwords may intentionally have leading/trailing whitespace.

	if req.Username == "" || req.Password == "" {
		writeErr(w, http.StatusBadRequest, httperr.CodeInvalidInput, "username and password are required")
		return req, false
	}

	// Reject an over-long username before it builds a RateLimiter map key: login has no account to validate
	// against yet, and a body-sized retained key would linger for hours. Same 32-rune cap as registration.
	if utf8.RuneCountInString(req.Username) > maxLoginUsernameLen {
		writeErr(w, http.StatusBadRequest, httperr.CodeInvalidInput, "username is too long")
		return req, false
	}
	return req, true
}

func handleLogout(svc AuthService) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		p, ok := principal(r)
		if !ok || p.Session == nil {
			writeNotAuthenticated(w)
			return
		}
		if err := svc.Logout(r.Context(), p); err != nil {
			writeAuthError(r.Context(), w, err)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}
}

func handleMe() http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		p, ok := principal(r)
		if !ok {
			writeNotAuthenticated(w)
			return
		}
		writeJSON(w, http.StatusOK, toUserResponse(p.User))
	}
}

type deleteAccountRequest struct {
	Password string `json:"password"`
}

// handleDeleteAccount processes DELETE /api/v1/auth/account; the caller must supply their current password.
// The lockout, compare and member_ban broadcast are the service's. The logged IP is resolved through
// trusted_proxies like every other auth route's.
func handleDeleteAccount(svc AuthService, trustedProxies []string) http.HandlerFunc {
	proxyNets := clientip.ParseCIDRListWarn(trustedProxies)
	return func(w http.ResponseWriter, r *http.Request) {
		p, ok := principal(r)
		if !ok {
			writeNotAuthenticated(w)
			return
		}

		var req deleteAccountRequest
		if !decodeJSON(w, r, &req) {
			return
		}

		if err := svc.DeleteAccount(r.Context(), p, req.Password, clientip.Resolve(r, proxyNets)); err != nil {
			writeAuthError(r.Context(), w, err)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}
}

// authResponse encodes a service result: a session, or the two-factor challenge Login started instead.
func authResponse(res *service.AuthResult) authSuccessResponse {
	if res.Requires2FA {
		return authSuccessResponse{
			PartialToken: res.PartialToken,
			Requires2FA:  true,
		}
	}
	return authSuccessResponse{
		Token:                  res.Token,
		Requires2FA:            false,
		User:                   toUserResponse(res.User),
		RecoveryCodesRemaining: res.RecoveryCodesRemaining,
	}
}

// writeNotAuthenticated refuses a route behind AuthMiddleware that finds no usable principal.
func writeNotAuthenticated(w http.ResponseWriter) {
	writeErr(w, http.StatusUnauthorized, httperr.CodeUnauthorized, "not authenticated")
}

// appealContactReader is implemented by the auth service; a fake without it just never sends the line.
type appealContactReader interface {
	AppealContact(ctx context.Context) (string, error)
}

var _ appealContactReader = (*service.AuthService)(nil)

// appealContactTimeout bounds the settings read made while answering a banned sign-in.
const appealContactTimeout = 2 * time.Second

// writeSignInError answers a login or second-factor refusal. A ban refusal carries the owner's appeal contact
// when one is set; the caller has proven the password (login) or holds the challenge it issued (verify-totp).
// Every other refusal is writeAuthError unchanged, and an unreadable setting sends the plain refusal.
func writeSignInError(ctx context.Context, w http.ResponseWriter, svc AuthService, err error) {
	reader, ok := svc.(appealContactReader)
	if !ok || !errors.Is(err, service.ErrBanned) || errors.Is(err, service.ErrBannedErasing) {
		writeAuthError(ctx, w, err)
		return
	}
	readCtx, cancel := context.WithTimeout(ctx, appealContactTimeout)
	defer cancel()
	contact, readErr := reader.AppealContact(readCtx)
	if readErr != nil || contact == "" {
		writeAuthError(ctx, w, err)
		return
	}
	writeJSON(w, http.StatusForbidden, bannedResponse{Error: string(httperr.CodeForbidden), Message: err.Error(), AppealContact: contact})
}

// writeAuthError encodes a service.Err* refusal: each value's Error() is the public message, its category
// picks status and code. Anything else is a service contract bug, logged and answered as a generic 500 so
// no cause leaks.
func writeAuthError(ctx context.Context, w http.ResponseWriter, err error) {
	var status int
	var code httperr.Code
	switch {
	case errors.Is(err, service.ErrRegistrationRejected):
		status, code = http.StatusBadRequest, httperr.CodeInvalidCredentials
	case errors.Is(err, service.ErrTOTPAlreadyEnabled):
		status, code = http.StatusConflict, httperr.CodeTOTPAlreadyEnabled
	case errors.Is(err, service.ErrLoginSessionRequired):
		status, code = http.StatusForbidden, httperr.CodeLoginSessionRequired
	case errors.Is(err, service.ErrConflict):
		status, code = http.StatusConflict, httperr.CodeConflict
	case errors.Is(err, service.ErrRecoveredSignInRequired):
		status, code = http.StatusInternalServerError, httperr.CodeRecoveredSignInRequired
	case errors.Is(err, service.ErrAuthBusy):
		writeAuthBusy(w, err)
		return
	case errors.Is(err, service.ErrRateLimited):
		status, code = http.StatusTooManyRequests, httperr.CodeRateLimited
	case errors.Is(err, service.ErrUnauthorized):
		status, code = http.StatusUnauthorized, httperr.CodeUnauthorized
	case errors.Is(err, service.ErrForbidden):
		status, code = http.StatusForbidden, httperr.CodeForbidden
	case errors.Is(err, service.ErrInvalidInput):
		status, code = http.StatusBadRequest, httperr.CodeInvalidInput
	case errors.Is(err, service.ErrBadRequest):
		status, code = http.StatusBadRequest, httperr.CodeBadRequest
	case errors.Is(err, service.ErrInternal):
		status, code = http.StatusInternalServerError, httperr.CodeInternalError
		if _, bare := err.(interface{ Is(error) bool }); !bare {
			slog.ErrorContext(ctx, "auth service returned a non-refusal error", "error", err)
			writeErr(w, status, code, "internal error")
			return
		}
	default:
		slog.ErrorContext(ctx, "auth service returned a non-refusal error", "error", err)
		writeErr(w, http.StatusInternalServerError, httperr.CodeInternalError, "internal error")
		return
	}
	writeErr(w, status, code, err.Error())
}

// writeAuthBusy answers an admission refusal as 429 AUTH_BUSY, apart from per-IP RATE_LIMITED so a client
// can tell server load from its own pace; a queue refusal carries the retry hint as Retry-After in seconds.
func writeAuthBusy(w http.ResponseWriter, err error) {
	var hinted interface{ RetryAfter() time.Duration }
	if errors.As(err, &hinted) {
		secs := int((hinted.RetryAfter() + time.Second - 1) / time.Second)
		w.Header().Set("Retry-After", strconv.Itoa(max(secs, 1)))
	}
	writeErr(w, http.StatusTooManyRequests, httperr.CodeAuthBusy, service.ErrAuthBusy.Error())
}

const maxDeviceLen = 512

func truncateDevice(ua string) string {
	if len(ua) > maxDeviceLen {
		return ua[:maxDeviceLen]
	}
	return ua
}
