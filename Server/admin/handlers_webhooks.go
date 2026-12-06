package admin

import (
	"errors"
	"net/http"
	"strconv"

	"github.com/J3vb/OwnCord/Server/httperr"
	"github.com/J3vb/OwnCord/Server/service"
)

// Thin adapters over WebhookService, mounted behind MANAGE_SERVER. The token is in the answer of create and
// rotate only, and the post URL path is built here once so the panel and the docs agree on it.

// webhookPostPath is where a webhook takes posts.
func webhookPostPath(id int64, token string) string {
	return "/api/webhooks/" + strconv.FormatInt(id, 10) + "/" + token
}

// webhookSecretReply is the answer of create and rotate: the only time the token is shown.
type webhookSecretReply struct {
	Webhook *service.WebhookView `json:"webhook"`
	Token   string               `json:"token"`
	URLPath string               `json:"url_path"`
}

func writeWebhookErr(w http.ResponseWriter, err error) {
	if errors.Is(err, service.ErrConflict) {
		writeErr(w, http.StatusConflict, httperr.CodeConflict, err.Error())
		return
	}
	writeSvcErr(w, err, "webhook not found", httperr.CodeInvalidInput, "webhook action failed")
}

func webhooksOrFail(w http.ResponseWriter, svc *service.WebhookService) bool {
	if svc == nil {
		writeErr(w, http.StatusInternalServerError, httperr.CodeInternalError, "webhook service unavailable")
		return false
	}
	return true
}

func webhookID(w http.ResponseWriter, r *http.Request) (int64, bool) {
	id, err := pathInt64(r, "id")
	if err != nil {
		writeErr(w, http.StatusBadRequest, httperr.CodeBadRequest, "invalid webhook id")
		return 0, false
	}
	return id, true
}

// webhookChannelChoice is a channel a webhook may post into.
type webhookChannelChoice struct {
	ID   int64  `json:"id"`
	Name string `json:"name"`
}

// webhookListReply is the list with the channels the create form offers, so a MANAGE_SERVER holder without
// MANAGE_CHANNELS can still pick one.
type webhookListReply struct {
	Webhooks []*service.WebhookView `json:"webhooks"`
	Channels []webhookChannelChoice `json:"channels"`
}

func handleListWebhooks(svc *service.WebhookService, channels *service.ChannelService) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !webhooksOrFail(w, svc) {
			return
		}
		list, err := svc.List(r.Context())
		if err != nil {
			writeWebhookErr(w, err)
			return
		}
		reply := webhookListReply{Webhooks: list, Channels: []webhookChannelChoice{}}
		if channels != nil {
			all, err := channels.AdminListChannelsSynced(r.Context())
			if err != nil {
				writeErr(w, http.StatusInternalServerError, httperr.CodeInternalError, "failed to list channels")
				return
			}
			for i := range all {
				if c := &all[i]; (c.Type == "text" || c.Type == "announcement") && !c.Archived {
					reply.Channels = append(reply.Channels, webhookChannelChoice{ID: c.ID, Name: c.Name})
				}
			}
		}
		writeJSON(w, http.StatusOK, reply)
	}
}

type createWebhookRequest struct {
	ChannelID     int64  `json:"channel_id"`
	Name          string `json:"name"`
	AvatarID      string `json:"avatar_id"`
	AllowEveryone bool   `json:"allow_everyone"`
}

func handleCreateWebhook(svc *service.WebhookService) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !webhooksOrFail(w, svc) {
			return
		}
		var req createWebhookRequest
		if !decodeJSON(w, r, &req) {
			return
		}
		view, token, err := svc.Create(r.Context(), actorFromContext(r), service.WebhookInput{
			ChannelID: req.ChannelID, Name: req.Name, AvatarID: req.AvatarID, AllowEveryone: req.AllowEveryone,
		})
		if err != nil {
			writeWebhookErr(w, err)
			return
		}
		writeJSON(w, http.StatusCreated, webhookSecretReply{Webhook: view, Token: token, URLPath: webhookPostPath(view.ID, token)})
	}
}

type patchWebhookRequest struct {
	ChannelID     *int64  `json:"channel_id"`
	Name          *string `json:"name"`
	AvatarID      *string `json:"avatar_id"`
	AllowEveryone *bool   `json:"allow_everyone"`
}

func handlePatchWebhook(svc *service.WebhookService) http.HandlerFunc {
	return withWebhook(svc, func(w http.ResponseWriter, r *http.Request, id int64) {
		var req patchWebhookRequest
		if !decodeJSON(w, r, &req) {
			return
		}
		view, err := svc.Update(r.Context(), actorFromContext(r), id, service.WebhookUpdate{
			ChannelID: req.ChannelID, Name: req.Name, AvatarID: req.AvatarID, AllowEveryone: req.AllowEveryone,
		})
		if err != nil {
			writeWebhookErr(w, err)
			return
		}
		writeJSON(w, http.StatusOK, view)
	})
}

func handleRotateWebhook(svc *service.WebhookService) http.HandlerFunc {
	return withWebhook(svc, func(w http.ResponseWriter, r *http.Request, id int64) {
		token, err := svc.Rotate(r.Context(), actorFromContext(r), id)
		if err != nil {
			writeWebhookErr(w, err)
			return
		}
		writeJSON(w, http.StatusOK, map[string]string{"token": token, "url_path": webhookPostPath(id, token)})
	})
}

func handleDeleteWebhook(svc *service.WebhookService) http.HandlerFunc {
	return withWebhook(svc, func(w http.ResponseWriter, r *http.Request, id int64) {
		if err := svc.Delete(r.Context(), actorFromContext(r), id); err != nil {
			writeWebhookErr(w, err)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	})
}

// withWebhook runs h for a webhook route once the service is present and the {id} parameter parses.
func withWebhook(svc *service.WebhookService, h func(w http.ResponseWriter, r *http.Request, id int64)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !webhooksOrFail(w, svc) {
			return
		}
		id, ok := webhookID(w, r)
		if !ok {
			return
		}
		h(w, r, id)
	}
}
