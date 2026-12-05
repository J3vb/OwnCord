// push_handler.go holds the Web Push subscription STORAGE endpoints: a user registers, lists and revokes
// their own subscriptions and gets the VAPID public key. Nothing here dispatches a push. With push.enabled
// false every route answers 503 PUSH_DISABLED from a middleware that runs AFTER session auth and BEFORE any
// body is read, so a probe cannot test credentials for free.

package api

import (
	"errors"
	"math"
	"net/http"
	"net/url"
	"strconv"
	"time"

	"github.com/J3vb/OwnCord/Server/auth"
	"github.com/J3vb/OwnCord/Server/db"
	"github.com/J3vb/OwnCord/Server/httperr"
	"github.com/J3vb/OwnCord/Server/service"
	"github.com/go-chi/chi/v5"
)

// pushSubscribeMaxBodySize bounds the subscribe body well below the router
// default (1 MiB): a subscription is an endpoint URL, two short base64 secrets
// and a device label.
const pushSubscribeMaxBodySize = 8 << 10 // 8 KiB

// MountPushRoutes registers the /api/v1/push endpoints; enabled is cfg.Push.Enabled at mount time (flip the
// key and restart).
func MountPushRoutes(r chi.Router, sessions *service.SessionService, push *service.PushService, limiter *auth.RateLimiter, enabled bool) {
	r.Route("/api/v1/push", func(r chi.Router) {
		r.Use(AuthMiddleware(sessions))
		r.Use(pushDisabledMiddleware(enabled))

		r.Get("/vapid", handlePushVAPID(push))
		r.Get("/subscriptions", handleListPushSubscriptions(push))
		r.With(MaxBodySize(pushSubscribeMaxBodySize)).Post("/subscriptions", handleSubscribePush(push, limiter))
		r.Delete("/subscriptions/{id}", handleRevokePushSubscription(push))
	})
}

// pushDisabledMiddleware answers every push route 503 PUSH_DISABLED without
// touching the body when enabled is false. It is mounted inside AuthMiddleware,
// so a disabled server still requires a valid session first.
func pushDisabledMiddleware(enabled bool) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		if enabled {
			return next
		}
		return http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			writeErr(w, http.StatusServiceUnavailable, httperr.CodePushDisabled, "Web Push is not enabled on this server")
		})
	}
}

type pushVAPIDResponse struct {
	PublicKey string `json:"public_key"`
	KeyID     string `json:"key_id"`
}

// handlePushVAPID reports the running key so a client can subscribe and detect a
// rotation (a mismatched key_id on refresh means "re-subscribe").
func handlePushVAPID(push *service.PushService) http.HandlerFunc {
	return func(w http.ResponseWriter, _ *http.Request) {
		pub, keyID, ok := push.PublicKey()
		if !ok {
			writeErr(w, http.StatusServiceUnavailable, httperr.CodePushDisabled, "no VAPID key is installed")
			return
		}
		writeJSON(w, http.StatusOK, pushVAPIDResponse{PublicKey: pub, KeyID: keyID})
	}
}

// pushSubscriptionResponse is one row of GET /api/v1/push/subscriptions —
// never the endpoint (a push credential), never the keys.
type pushSubscriptionResponse struct {
	ID           int64  `json:"id"`
	DeviceName   string `json:"device_name"`
	EndpointHost string `json:"endpoint_host"`
	CreatedAt    string `json:"created_at"`
	LastSeenAt   string `json:"last_seen_at"`
}

type pushSubscriptionsListResponse struct {
	Subscriptions []pushSubscriptionResponse `json:"subscriptions"`
}

func handleListPushSubscriptions(push *service.PushService) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		user, ok := r.Context().Value(UserKey).(*db.User)
		if !ok || user == nil {
			writeErr(w, http.StatusUnauthorized, httperr.CodeUnauthorized, "not authenticated")
			return
		}
		rows, err := push.List(r.Context(), user.ID)
		if err != nil {
			writeServiceError(r.Context(), w, err)
			return
		}
		resp := pushSubscriptionsListResponse{Subscriptions: make([]pushSubscriptionResponse, 0, len(rows))}
		for _, row := range rows {
			resp.Subscriptions = append(resp.Subscriptions, pushSubscriptionResponse{
				ID:           row.ID,
				DeviceName:   row.DeviceName,
				EndpointHost: endpointHost(row.Endpoint),
				CreatedAt:    row.CreatedAt.UTC().Format(time.RFC3339),
				LastSeenAt:   row.LastSeenAt.UTC().Format(time.RFC3339),
			})
		}
		writeJSON(w, http.StatusOK, resp)
	}
}

// endpointHost extracts only the host of a push endpoint URL. The endpoint is a
// push credential and must never reach a listing; the host is enough to
// recognise the push service.
func endpointHost(endpoint string) string {
	u, err := url.Parse(endpoint)
	if err != nil {
		return ""
	}
	return u.Host
}

// pushSubscribeRequest is POST /api/v1/push/subscriptions' body (a browser's
// PushSubscription.toJSON()). It has no user id on purpose: the owner is always
// the authenticated session's.
type pushSubscribeRequest struct {
	Endpoint string `json:"endpoint"`
	Keys     struct {
		P256dh string `json:"p256dh"`
		Auth   string `json:"auth"`
	} `json:"keys"`
	DeviceName string `json:"device_name"`
}

type pushSubscribeResponse struct {
	ID int64 `json:"id"`
}

func handleSubscribePush(push *service.PushService, limiter *auth.RateLimiter) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		user, ok := r.Context().Value(UserKey).(*db.User)
		if !ok || user == nil {
			writeErr(w, http.StatusUnauthorized, httperr.CodeUnauthorized, "not authenticated")
			return
		}
		var req pushSubscribeRequest
		if !decodeJSON(w, r, &req) {
			return
		}
		if limiter != nil {
			key := auth.Key("push_subscribe", user.ID)
			if !limiter.Allow(key, pushSubscribePerHour, time.Hour) {
				secs := max(int(math.Ceil(limiter.RetryAfter(key, pushSubscribePerHour, time.Hour).Seconds())), 1)
				w.Header().Set("Retry-After", strconv.Itoa(secs))
				writeErr(w, http.StatusTooManyRequests, httperr.CodeRateLimited, "too many push registrations, please try again later")
				return
			}
		}
		id, err := push.Subscribe(r.Context(), user.ID, service.PushSubscribeInput{
			Endpoint:     req.Endpoint,
			P256dh:       req.Keys.P256dh,
			Auth:         req.Keys.Auth,
			DeviceName:   req.DeviceName,
			SessionID:    subscribingSession(r),
			APITokenHash: subscribingAPIToken(r),
		})
		if err != nil {
			if errors.Is(err, service.ErrUnauthorized) {
				writeNotAuthenticated(w)
				return
			}
			if errors.Is(err, service.ErrInvalidSubscription) {
				writeErr(w, http.StatusBadRequest, httperr.CodeInvalidInput, err.Error())
				return
			}
			if errors.Is(err, service.ErrPushServerNotPublic) {
				writeErr(w, http.StatusBadRequest, httperr.CodePushServerNotPublic, "OwnCord only sends to public push servers")
				return
			}
			if errors.Is(err, service.ErrPushServerPortNotSupported) {
				writeErr(w, http.StatusBadRequest, httperr.CodePushServerPortNotSupported, "OwnCord only sends to push servers on port 443")
				return
			}
			writeServiceError(r.Context(), w, err)
			return
		}
		writeJSON(w, http.StatusCreated, pushSubscribeResponse{ID: id})
	}
}

// subscribingSession is the session a subscription is tied to, so ending the
// session ends the pushes to that device; nil for an API-token principal.
func subscribingSession(r *http.Request) *int64 {
	sess, ok := r.Context().Value(SessionKey).(*db.Session)
	if !ok || sess == nil {
		return nil
	}
	id := sess.ID
	return &id
}

// subscribingAPIToken is the hash of the API token a subscription is tied to, so revoking the
// token ends the pushes it registered; "" for a login session.
func subscribingAPIToken(r *http.Request) string {
	hash, _ := r.Context().Value(APITokenHashKey).(string)
	return hash
}

func handleRevokePushSubscription(push *service.PushService) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		user, ok := r.Context().Value(UserKey).(*db.User)
		if !ok || user == nil {
			writeErr(w, http.StatusUnauthorized, httperr.CodeUnauthorized, "not authenticated")
			return
		}
		id, ok := parseIDParam(w, r, "id")
		if !ok {
			return
		}
		if err := push.Revoke(r.Context(), user.ID, id); err != nil {
			writeServiceError(r.Context(), w, err)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}
}
