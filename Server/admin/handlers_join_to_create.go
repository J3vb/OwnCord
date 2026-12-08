package admin

import (
	"net/http"

	"github.com/J3vb/OwnCord/Server/httperr"
	"github.com/J3vb/OwnCord/Server/service"
)

// joinToCreateRequest is the body for PUT /{id}/join-to-create. enabled must be present: an absent key is
// a bad request, not a silent off.
type joinToCreateRequest struct {
	Enabled *bool `json:"enabled"`
}

// handlePutJoinToCreate turns a voice channel into a join-to-create channel or back (MANAGE_CHANNELS),
// answering with the channel and telling connected clients through channel_update.
func handlePutJoinToCreate(channels *service.ChannelService, hub HubBroadcaster) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		existing := resolveGuildChannel(channels, w, r)
		if existing == nil {
			return
		}
		var req joinToCreateRequest
		if !decodeJSON(w, r, &req) {
			return
		}
		if req.Enabled == nil {
			writeErr(w, http.StatusBadRequest, httperr.CodeBadRequest, "enabled is required (true or false)")
			return
		}
		updated, err := channels.SetJoinToCreate(r.Context(), actorFromContext(r), existing.ID, *req.Enabled)
		if err != nil {
			writeChannelErr(w, err)
			return
		}
		if hub != nil && updated.JoinToCreate != existing.JoinToCreate {
			hub.BroadcastChannelUpdate(updated)
		}
		writeJSON(w, http.StatusOK, updated)
	}
}
