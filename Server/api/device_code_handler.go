package api

import (
	"context"
	"net/http"
	"time"

	"github.com/J3vb/OwnCord/Server/auth"
	"github.com/J3vb/OwnCord/Server/clientip"
	"github.com/J3vb/OwnCord/Server/service"
	"github.com/go-chi/chi/v5"
)

// deviceCodeRateLimitPerMinute is per IP, on each of the two routes that join or open without a session.
const deviceCodeRateLimitPerMinute = 10

// DeviceSignInService is what the QR code sign-in routes call; service.AuthService implements it.
type DeviceSignInService interface {
	OpenDeviceCode(device, ip string) (*service.DeviceCode, error)
	ClaimDeviceCode(code, device, ip string) (secret string, state *service.DeviceCodeState, err error)
	PollDeviceCode(ctx context.Context, secret, ip string) (*service.DeviceCodeState, error)
	AddDevice(ctx context.Context, p service.Principal, password, ip string) (*service.DeviceCode, error)
	ScanDeviceCode(p service.Principal, code, ip string) (*service.DeviceCodeRequest, error)
	DeviceCodeRequest(p service.Principal, id string) (*service.DeviceCodeRequest, error)
	ApproveDeviceCode(p service.Principal, id, number string) error
	CancelDeviceCode(p service.Principal, id string) error
}

var _ DeviceSignInService = (*service.AuthService)(nil)

type deviceCodeOpenedResponse struct {
	Code      string `json:"code"`
	Secret    string `json:"secret"`
	ExpiresIn int    `json:"expires_in"`
}

type deviceCodeAddedResponse struct {
	ID        string `json:"id"`
	Code      string `json:"code"`
	ExpiresIn int    `json:"expires_in"`
}

type deviceCodeClaimedResponse struct {
	Secret   string `json:"secret"`
	Number   string `json:"number"`
	Username string `json:"username"`
}

type deviceCodePollResponse struct {
	Status   string        `json:"status"`
	Number   string        `json:"number,omitempty"`
	Username string        `json:"username,omitempty"`
	Token    string        `json:"token,omitempty"`
	User     *userResponse `json:"user,omitempty"`
}

type deviceCodeRequestResponse struct {
	ID          string `json:"id"`
	Status      string `json:"status"`
	Device      string `json:"device"`
	IP          string `json:"ip"`
	SameAddress bool   `json:"same_address"`
	ExpiresIn   int    `json:"expires_in"`
}

type deviceCodeBody struct {
	Code string `json:"code"`
}

// MountDeviceCodeRoutes registers the QR code sign-in: three public routes for the device that has no
// session yet, and the approving side, which needs a login session.
func MountDeviceCodeRoutes(r chi.Router, svc DeviceSignInService, requireAuth func(http.Handler) http.Handler, limiter *auth.RateLimiter, trustedProxies []string) {
	h := &deviceCodeHandlers{svc: svc, resolveIP: requestIPResolver(trustedProxies)}

	r.With(RateLimitMiddleware(limiter, "device_open:", scaledAuthLimit(deviceCodeRateLimitPerMinute), time.Minute, trustedProxies)).
		Post("/api/v1/auth/device-code", h.open)
	r.With(RateLimitMiddleware(limiter, "device_claim:", scaledAuthLimit(deviceCodeRateLimitPerMinute), time.Minute, trustedProxies)).
		Post("/api/v1/auth/device-code/claim", h.claim)
	r.Post("/api/v1/auth/device-code/poll", h.poll)

	r.With(requireAuth, requireLoginSession,
		RateLimitMiddleware(limiter, "device_add:", scaledAuthLimit(sensitiveEndpointRateLimitPerMinute), time.Minute, trustedProxies)).
		Post("/api/v1/users/me/device-codes", h.add)
	perUser := perUserActionLimit(limiter, "device_codes", "too many sign-in codes, please slow down")
	r.With(requireAuth, requireLoginSession, perUser).Post("/api/v1/users/me/device-codes/scan", h.scan)
	r.With(requireAuth, requireLoginSession).Get("/api/v1/users/me/device-codes/{id}", h.get)
	r.With(requireAuth, requireLoginSession, perUser).Post("/api/v1/users/me/device-codes/{id}/approve", h.approve)
	r.With(requireAuth, requireLoginSession, perUser).Delete("/api/v1/users/me/device-codes/{id}", h.cancel)
}

type deviceCodeHandlers struct {
	svc       DeviceSignInService
	resolveIP func(*http.Request) string
}

func requestIPResolver(trustedProxies []string) func(*http.Request) string {
	proxyNets := clientip.ParseCIDRListWarn(trustedProxies)
	return func(r *http.Request) string { return clientip.Resolve(r, proxyNets) }
}

func (h *deviceCodeHandlers) open(w http.ResponseWriter, r *http.Request) {
	res, err := h.svc.OpenDeviceCode(truncateDevice(r.Header.Get("User-Agent")), h.resolveIP(r))
	if err != nil {
		writeAuthError(r.Context(), w, err)
		return
	}
	writeJSON(w, http.StatusCreated, deviceCodeOpenedResponse{Code: res.Code, Secret: res.Secret, ExpiresIn: wholeSeconds(res.ExpiresIn)})
}

func (h *deviceCodeHandlers) claim(w http.ResponseWriter, r *http.Request) {
	var req deviceCodeBody
	if !decodeJSON(w, r, &req) {
		return
	}
	secret, state, err := h.svc.ClaimDeviceCode(req.Code, truncateDevice(r.Header.Get("User-Agent")), h.resolveIP(r))
	if err != nil {
		writeAuthError(r.Context(), w, err)
		return
	}
	writeJSON(w, http.StatusOK, deviceCodeClaimedResponse{Secret: secret, Number: state.Number, Username: state.Username})
}

func (h *deviceCodeHandlers) poll(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Secret string `json:"secret"`
	}
	if !decodeJSON(w, r, &req) {
		return
	}
	state, err := h.svc.PollDeviceCode(r.Context(), req.Secret, h.resolveIP(r))
	if err != nil {
		writeAuthError(r.Context(), w, err)
		return
	}
	res := deviceCodePollResponse{Status: state.Status, Number: state.Number, Username: state.Username}
	if state.Result != nil {
		res.Token, res.User = state.Result.Token, toUserResponse(state.Result.User)
	}
	writeJSON(w, http.StatusOK, res)
}

func (h *deviceCodeHandlers) add(w http.ResponseWriter, r *http.Request) {
	p, ok := principal(r)
	if !ok {
		writeNotAuthenticated(w)
		return
	}
	var req struct {
		Password string `json:"password"`
	}
	if !decodeJSON(w, r, &req) {
		return
	}
	res, err := h.svc.AddDevice(r.Context(), p, req.Password, h.resolveIP(r))
	if err != nil {
		writeAuthError(r.Context(), w, err)
		return
	}
	writeJSON(w, http.StatusCreated, deviceCodeAddedResponse{ID: res.ID, Code: res.Code, ExpiresIn: wholeSeconds(res.ExpiresIn)})
}

func (h *deviceCodeHandlers) scan(w http.ResponseWriter, r *http.Request) {
	p, ok := principal(r)
	if !ok {
		writeNotAuthenticated(w)
		return
	}
	var req deviceCodeBody
	if !decodeJSON(w, r, &req) {
		return
	}
	res, err := h.svc.ScanDeviceCode(p, req.Code, h.resolveIP(r))
	if err != nil {
		writeAuthError(r.Context(), w, err)
		return
	}
	writeJSON(w, http.StatusOK, toDeviceCodeRequestResponse(res))
}

func (h *deviceCodeHandlers) get(w http.ResponseWriter, r *http.Request) {
	p, ok := principal(r)
	if !ok {
		writeNotAuthenticated(w)
		return
	}
	res, err := h.svc.DeviceCodeRequest(p, chi.URLParam(r, "id"))
	if err != nil {
		writeAuthError(r.Context(), w, err)
		return
	}
	writeJSON(w, http.StatusOK, toDeviceCodeRequestResponse(res))
}

func (h *deviceCodeHandlers) approve(w http.ResponseWriter, r *http.Request) {
	p, ok := principal(r)
	if !ok {
		writeNotAuthenticated(w)
		return
	}
	var req struct {
		Number string `json:"number"`
	}
	if !decodeJSON(w, r, &req) {
		return
	}
	if err := h.svc.ApproveDeviceCode(p, chi.URLParam(r, "id"), req.Number); err != nil {
		writeAuthError(r.Context(), w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *deviceCodeHandlers) cancel(w http.ResponseWriter, r *http.Request) {
	p, ok := principal(r)
	if !ok {
		writeNotAuthenticated(w)
		return
	}
	if err := h.svc.CancelDeviceCode(p, chi.URLParam(r, "id")); err != nil {
		writeAuthError(r.Context(), w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func toDeviceCodeRequestResponse(res *service.DeviceCodeRequest) deviceCodeRequestResponse {
	return deviceCodeRequestResponse{
		ID: res.ID, Status: res.Status, Device: res.Device, IP: res.IP,
		SameAddress: res.SameAddress, ExpiresIn: wholeSeconds(res.ExpiresIn),
	}
}

func wholeSeconds(d time.Duration) int { return int(d / time.Second) }
