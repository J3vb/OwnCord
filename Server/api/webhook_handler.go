package api

import (
	"errors"
	"net/http"
	"strconv"
	"time"

	"github.com/J3vb/OwnCord/Server/auth"
	"github.com/J3vb/OwnCord/Server/httperr"
	"github.com/J3vb/OwnCord/Server/service"
	"github.com/go-chi/chi/v5"
)

// MountWebhookRoutes registers the incoming-webhook routes, under /api/webhooks as well as /api/v1/webhooks:
// the post itself, its /slack and /github variants, a GET that shows the webhook, and the routes that read,
// edit and delete a message the webhook posted. There is no session: the id and token in the path are the
// credential, so every refusal of a bad pair is the same 404.
//
// Requests are limited per client IP before the handler reads the body (an optional WAF may buffer it earlier), under a key prefix of their own.
func MountWebhookRoutes(r chi.Router, svc *service.Services, limiter *auth.RateLimiter, trustedProxies []string) {
	if svc.Webhooks == nil {
		return
	}
	r = r.With(RateLimitMiddleware(limiter, "webhook_post:", webhookPostRateLimitPerMinute, time.Minute, trustedProxies))
	wh := svc.Webhooks
	for _, prefix := range []string{"/api/webhooks", "/api/v1/webhooks"} {
		base := prefix + "/{id}/{token}"
		r.Get(base, handleGetWebhook(wh))
		r.Post(base, handlePostWebhook(wh, formatDiscord))
		r.Post(base+"/slack", handlePostWebhook(wh, formatSlack))
		r.Post(base+"/github", handlePostWebhook(wh, formatGitHub))
		r.Get(base+"/messages/{msg}", handleGetWebhookMessage(wh))
		r.Patch(base+"/messages/{msg}", handleEditWebhookMessage(wh))
		r.Delete(base+"/messages/{msg}", handleDeleteWebhookMessage(wh))
	}
}

// webhookFormat is the payload shape a post route reads.
type webhookFormat int

const (
	formatDiscord webhookFormat = iota
	formatSlack
	formatGitHub
)

// webhookInput reads a post's body in the route's format. skip is true for a GitHub event that is not shown.
func webhookInput(w http.ResponseWriter, r *http.Request, format webhookFormat) (in service.WebhookPostInput, skip bool, err error) {
	limit := int64(webhookMaxBodySize)
	if format == formatGitHub {
		limit = webhookMaxGitHubBodySize
	}
	body, err := readWebhookBody(w, r, limit)
	if err != nil {
		return service.WebhookPostInput{}, false, err
	}
	switch format {
	case formatSlack:
		in, err = body.slackInput()
		return in, false, err
	case formatGitHub:
		event := r.Header.Get("X-GitHub-Event")
		if event == "" || len(body.json) == 0 {
			return service.WebhookPostInput{}, false, &errWebhookBody{"the body is not a GitHub event"}
		}
		in, ok, err := service.GitHubWebhookInput(event, body.json)
		return in, err == nil && !ok, err
	case formatDiscord:
	}
	in, err = body.discordInput()
	return in, false, err
}

func handlePostWebhook(svc *service.WebhookService, format webhookFormat) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		id, ok := pathID(r, "id")
		if !ok {
			writeErr(w, http.StatusNotFound, httperr.CodeNotFound, "webhook not found")
			return
		}
		in, skip, err := webhookInput(w, r, format)
		if err != nil {
			writeWebhookInputError(w, r, err)
			return
		}
		if skip {
			// An event GitHub sends that is not shown: checked like a post, so a wrong address still gets 404.
			if _, err := svc.Info(r.Context(), id, chi.URLParam(r, "token")); err != nil {
				writeWebhookError(w, r, err)
				return
			}
			w.WriteHeader(http.StatusNoContent)
			return
		}
		res, err := svc.Post(r.Context(), id, chi.URLParam(r, "token"), in)
		if err != nil {
			writeWebhookError(w, r, err)
			return
		}
		switch {
		case format == formatSlack:
			// Slack's own answer, which Slack tools check for.
			w.Header().Set("Content-Type", "text/plain; charset=utf-8")
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte("ok"))
		case format == formatDiscord && r.URL.Query().Get("wait") == "true":
			writeJSON(w, http.StatusOK, newWebhookMessageReply(&service.WebhookMessage{
				ID: res.MessageID, ChannelID: res.ChannelID, WebhookID: res.WebhookID, Name: res.Name,
				AvatarID: res.AvatarID, Content: res.Content, Timestamp: res.Timestamp, MentionsEveryone: res.MentionsEveryone,
			}))
		default:
			w.WriteHeader(http.StatusNoContent)
		}
	}
}

// writeWebhookInputError answers a body that could not be read, or a service refusal while reading it.
func writeWebhookInputError(w http.ResponseWriter, r *http.Request, err error) {
	if _, ok := errors.AsType[*errWebhookBody](err); ok || errors.Is(err, errWebhookTooLarge) {
		writeWebhookBodyError(w, err)
		return
	}
	writeWebhookError(w, r, err)
}

func handleGetWebhook(svc *service.WebhookService) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		id, ok := pathID(r, "id")
		if !ok {
			writeErr(w, http.StatusNotFound, httperr.CodeNotFound, "webhook not found")
			return
		}
		t, err := svc.Info(r.Context(), id, chi.URLParam(r, "token"))
		if err != nil {
			writeWebhookError(w, r, err)
			return
		}
		writeJSON(w, http.StatusOK, webhookInfoReply{
			ID: t.ID, Type: 1, Name: t.Name, ChannelID: t.ChannelID, Avatar: t.AvatarID,
			Token: chi.URLParam(r, "token"),
		})
	}
}

// webhookMessagePath reads the webhook id and message id of a message route; false (and a 404 written) for
// either malformed.
func webhookMessagePath(w http.ResponseWriter, r *http.Request) (id, msgID int64, ok bool) {
	id, ok = pathID(r, "id")
	if !ok {
		writeErr(w, http.StatusNotFound, httperr.CodeNotFound, "webhook not found")
		return 0, 0, false
	}
	msgID, ok = pathID(r, "msg")
	if !ok {
		writeErr(w, http.StatusNotFound, httperr.CodeNotFound, "unknown message")
		return 0, 0, false
	}
	return id, msgID, true
}

func handleGetWebhookMessage(svc *service.WebhookService) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		id, msgID, ok := webhookMessagePath(w, r)
		if !ok {
			return
		}
		m, err := svc.GetMessage(r.Context(), id, chi.URLParam(r, "token"), msgID)
		if err != nil {
			writeWebhookError(w, r, err)
			return
		}
		writeJSON(w, http.StatusOK, newWebhookMessageReply(m))
	}
}

func handleEditWebhookMessage(svc *service.WebhookService) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		id, msgID, ok := webhookMessagePath(w, r)
		if !ok {
			return
		}
		in, _, err := webhookInput(w, r, formatDiscord)
		if err != nil {
			writeWebhookInputError(w, r, err)
			return
		}
		m, err := svc.EditMessage(r.Context(), id, chi.URLParam(r, "token"), msgID, in)
		if err != nil {
			writeWebhookError(w, r, err)
			return
		}
		writeJSON(w, http.StatusOK, newWebhookMessageReply(m))
	}
}

func handleDeleteWebhookMessage(svc *service.WebhookService) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		id, msgID, ok := webhookMessagePath(w, r)
		if !ok {
			return
		}
		if err := svc.DeleteMessage(r.Context(), id, chi.URLParam(r, "token"), msgID); err != nil {
			writeWebhookError(w, r, err)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}
}

// webhookRateLimitReply is the 429 body: the usual error plus Discord's retry_after and global, which
// Discord client libraries read to know how long to wait.
type webhookRateLimitReply struct {
	Error      string  `json:"error"`
	Message    string  `json:"message"`
	RetryAfter float64 `json:"retry_after"`
	Global     bool    `json:"global"`
}

func writeWebhookError(w http.ResponseWriter, r *http.Request, err error) {
	if rl, ok := errors.AsType[*service.RateLimitedError](err); ok {
		wait := int(rl.RetryAfter.Seconds()) + 1
		w.Header().Set("Retry-After", strconv.Itoa(wait))
		writeJSON(w, http.StatusTooManyRequests, webhookRateLimitReply{
			Error: string(httperr.CodeRateLimited), Message: "this webhook is posting too fast", RetryAfter: float64(wait),
		})
		return
	}
	if errors.Is(err, service.ErrWebhookBusy) {
		w.Header().Set("Retry-After", "1")
		writeErr(w, http.StatusServiceUnavailable, httperr.CodeServiceUnavailable, "the webhook is busy; try again shortly")
		return
	}
	writeServiceError(r.Context(), w, err)
}
