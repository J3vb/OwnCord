package api

import (
	"net/http"
	"time"

	"github.com/J3vb/OwnCord/Server/auth"
	"github.com/J3vb/OwnCord/Server/httperr"
	"github.com/J3vb/OwnCord/Server/permissions"
	"github.com/J3vb/OwnCord/Server/service"
	"github.com/go-chi/chi/v5"
)

// lockdownWritesPerMinute bounds lockdown on and off together, per client address.
const lockdownWritesPerMinute = 10

type setLockdownRequest struct {
	// Minutes is one of service.LockdownMinuteChoices; 0 lasts until turned off.
	// A pointer so a missing field is refused instead of reading as 0.
	Minutes *int   `json:"minutes"`
	Reason  string `json:"reason"`
}

// MountLockdownRoutes registers the lockdown switch: read, turn on, turn off. MANAGE_SERVER, the same as
// changing the registration mode.
func MountLockdownRoutes(r chi.Router, svc *service.Services, limiter *auth.RateLimiter, trustedProxies []string) {
	r.Route("/api/v1/server/lockdown", func(r chi.Router) {
		r.Use(AuthMiddleware(svc.Sessions))
		r.Use(RequirePermission(permissions.ManageServer))
		r.Get("/", handleGetLockdown(svc.Lockdown))
		r.With(RateLimitMiddleware(limiter, "lockdown:", lockdownWritesPerMinute, time.Minute, trustedProxies)).
			Put("/", handleSetLockdown(svc.Lockdown))
		r.With(RateLimitMiddleware(limiter, "lockdown:", lockdownWritesPerMinute, time.Minute, trustedProxies)).
			Delete("/", handleClearLockdown(svc.Lockdown))
	})
}

func handleGetLockdown(lockdown *service.LockdownService) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		state, err := lockdown.State(r.Context())
		if err != nil {
			writeServiceError(r.Context(), w, err)
			return
		}
		writeJSON(w, http.StatusOK, state)
	}
}

func handleSetLockdown(lockdown *service.LockdownService) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		user, ok := requireUser(w, r)
		if !ok {
			return
		}
		var req setLockdownRequest
		if !decodeJSON(w, r, &req) {
			return
		}
		if req.Minutes == nil {
			writeErr(w, http.StatusBadRequest, httperr.CodeBadRequest, "minutes is required")
			return
		}
		state, err := lockdown.Set(r.Context(), user.ID, *req.Minutes, req.Reason)
		if err != nil {
			writeServiceError(r.Context(), w, err)
			return
		}
		writeJSON(w, http.StatusOK, state)
	}
}

func handleClearLockdown(lockdown *service.LockdownService) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		user, ok := requireUser(w, r)
		if !ok {
			return
		}
		state, err := lockdown.Clear(r.Context(), user.ID)
		if err != nil {
			writeServiceError(r.Context(), w, err)
			return
		}
		writeJSON(w, http.StatusOK, state)
	}
}
