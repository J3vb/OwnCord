package api

import (
	"net/http"

	"github.com/J3vb/OwnCord/Server/service"
)

// tempRoomPatch is the body of PATCH /api/v1/channels/{id}/room: what a temporary voice room's owner may
// change. An absent field is left as it is.
type tempRoomPatch struct {
	Name          *string `json:"name"`
	VoiceMaxUsers *int    `json:"voice_max_users"`
}

// handlePatchTempRoom lets a temporary voice room's owner rename it or set its user limit; anyone else is
// refused. Clients learn the change through channel_update.
func handlePatchTempRoom(svc *service.Services, broadcaster PurgeBroadcaster) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		channelID, ok := parseIDParam(w, r, "id")
		if !ok {
			return
		}
		user, ok := requireUser(w, r)
		if !ok {
			return
		}
		var body tempRoomPatch
		if !decodeJSON(w, r, &body) {
			return
		}
		room, err := svc.Channels.EditTempRoom(r.Context(), user.ID, channelID, service.TempRoomEdit{
			Name:          body.Name,
			VoiceMaxUsers: body.VoiceMaxUsers,
		})
		if err != nil {
			writeServiceError(r.Context(), w, err)
			return
		}
		if b, ok := broadcaster.(channelUpdateBroadcaster); ok && broadcaster != nil {
			b.BroadcastChannelUpdate(room)
		}
		writeJSON(w, http.StatusOK, room)
	}
}
