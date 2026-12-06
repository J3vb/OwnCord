package api

import (
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/J3vb/OwnCord/Server/auth"
	"github.com/J3vb/OwnCord/Server/httperr"
	"github.com/J3vb/OwnCord/Server/service"
	"github.com/go-chi/chi/v5"
)

// webhookMaxBodySize caps what one webhook post may carry.
const webhookMaxBodySize = 64 << 10

// MountWebhookRoutes registers the incoming-webhook post route, under /api/webhooks as well as /api/v1/webhooks.
// There is no session: the id and token in the path are the credential, so every refusal of a bad pair is the
// same 404.
//
// Requests are limited per client IP before the handler reads the body (an optional WAF may buffer it earlier), under a key prefix of their own.
func MountWebhookRoutes(r chi.Router, svc *service.Services, limiter *auth.RateLimiter, trustedProxies []string) {
	if svc.Webhooks == nil {
		return
	}
	r = r.With(RateLimitMiddleware(limiter, "webhook_post:", webhookPostRateLimitPerMinute, time.Minute, trustedProxies))
	h := handlePostWebhook(svc.Webhooks)
	r.Post("/api/webhooks/{id}/{token}", h)
	r.Post("/api/v1/webhooks/{id}/{token}", h)
}

// webhookPayload is the JSON a caller posts: Discord's shape, plus Slack's text. Picture URLs and mention
// rules the caller sends are not read.
type webhookPayload struct {
	Content  string                 `json:"content"`
	Text     string                 `json:"text"`
	Username string                 `json:"username"`
	Embeds   []service.WebhookEmbed `json:"embeds"`
}

// webhookMessageReply is the ?wait=true answer.
type webhookMessageReply struct {
	ID        int64   `json:"id"`
	ChannelID int64   `json:"channel_id"`
	WebhookID int64   `json:"webhook_id"`
	Username  string  `json:"username"`
	AvatarID  *string `json:"avatar_id"`
	Content   string  `json:"content"`
	Timestamp string  `json:"timestamp"`
}

func readWebhookBody(w http.ResponseWriter, r *http.Request) (service.WebhookPostInput, bool) {
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, webhookMaxBodySize))
	if err != nil {
		if _, ok := errors.AsType[*http.MaxBytesError](err); ok {
			writeErr(w, http.StatusRequestEntityTooLarge, httperr.CodeBadRequest, "the message is too large")
			return service.WebhookPostInput{}, false
		}
		writeErr(w, http.StatusBadRequest, httperr.CodeBadRequest, "could not read the request body")
		return service.WebhookPostInput{}, false
	}
	mt, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if mt == "text/plain" {
		return service.WebhookPostInput{Content: string(body)}, true
	}
	var p webhookPayload
	if err := json.Unmarshal(body, &p); err != nil {
		writeErr(w, http.StatusBadRequest, httperr.CodeBadRequest, "the body must be JSON or plain text")
		return service.WebhookPostInput{}, false
	}
	content := p.Content
	if strings.TrimSpace(content) == "" {
		content = p.Text
	}
	return service.WebhookPostInput{Content: content, Username: p.Username, Embeds: p.Embeds}, true
}

func handlePostWebhook(svc *service.WebhookService) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		id, ok := pathID(r, "id")
		if !ok {
			writeErr(w, http.StatusNotFound, httperr.CodeNotFound, "webhook not found")
			return
		}
		in, ok := readWebhookBody(w, r)
		if !ok {
			return
		}
		res, err := svc.Post(r.Context(), id, chi.URLParam(r, "token"), in)
		if err != nil {
			writeWebhookError(w, r, err)
			return
		}
		if r.URL.Query().Get("wait") != "true" {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		writeJSON(w, http.StatusOK, webhookMessageReply{
			ID: res.MessageID, ChannelID: res.ChannelID, WebhookID: res.WebhookID, Username: res.Name,
			AvatarID: res.AvatarID, Content: res.Content, Timestamp: res.Timestamp,
		})
	}
}

func writeWebhookError(w http.ResponseWriter, r *http.Request, err error) {
	if rl, ok := errors.AsType[*service.RateLimitedError](err); ok {
		w.Header().Set("Retry-After", strconv.Itoa(int(rl.RetryAfter.Seconds())+1))
		writeErr(w, http.StatusTooManyRequests, httperr.CodeRateLimited, "this webhook is posting too fast")
		return
	}
	if errors.Is(err, service.ErrWebhookBusy) {
		w.Header().Set("Retry-After", "1")
		writeErr(w, http.StatusServiceUnavailable, httperr.CodeServiceUnavailable, "the webhook is busy; try again shortly")
		return
	}
	writeServiceError(r.Context(), w, err)
}
