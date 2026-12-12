package ws

import (
	"github.com/J3vb/OwnCord/Server/db"
)

type voiceStatePayload struct {
	ChannelID int64  `json:"channel_id"`
	UserID    int64  `json:"user_id"`
	Username  string `json:"username"`
	Muted     bool   `json:"muted"`
	Deafened  bool   `json:"deafened"`
	// The speaking ring is not voice state: LiveKit's ActiveSpeakersChanged and the voice_speaking
	// relay carry it.
	Camera      bool `json:"camera"`
	Screenshare bool `json:"screenshare"`
	// ServerMuted/ServerDeafened are moderator-imposed. Muted/Deafened are always set too, so a client
	// ignoring these still renders the user silenced; these let the UI tell a self-mute from one the user may
	// not lift.
	ServerMuted    bool `json:"server_muted"`
	ServerDeafened bool `json:"server_deafened"`
}

// voiceMovedPayload tells one client its moderator moved it to another voice channel; it tears down its
// LiveKit session and re-joins via voice_join.
type voiceMovedPayload struct {
	ToChannelID int64 `json:"to_channel_id"`
	// Reason says why the server moved the client ("afk" for the sweep); omitted for a moderator move.
	Reason   string `json:"reason,omitempty"`
	ByUserID int64  `json:"by_user_id,omitempty"`
}

const voiceMovedReasonAFK = "afk"

type voiceDisconnectedPayload struct {
	ChannelID int64  `json:"channel_id"`
	Reason    string `json:"reason"`
}

type voiceConfigPayload struct {
	ChannelID int64  `json:"channel_id"`
	Quality   string `json:"quality"`
	Bitrate   int    `json:"bitrate"`
	MaxUsers  int    `json:"max_users"`
}

type voiceTokenPayload struct {
	ChannelID int64  `json:"channel_id"`
	Token     string `json:"token"`
	URL       string `json:"url"`
	// DirectURL is always empty: clients of the same protocol epoch expect the field, and treat an
	// empty one as absent.
	DirectURL   string `json:"direct_url"`
	IsKeyHolder bool   `json:"is_key_holder"`
}

// voiceE2EEAnnounceBroadcast is the server-to-client relay with user_id added. Signature is the sender's
// identity-key signature over the ephemeral key, relayed verbatim; every accepted announce has one.
type voiceE2EEAnnounceBroadcast struct {
	UserID      int64    `json:"user_id"`
	PublicKey   string   `json:"public_key"`
	Signature   string   `json:"signature"`
	VideoDecode []string `json:"video_decode,omitempty"`
	// IdentityPublicKey is the announcing connection's device identity key, omitted when none was sent. Peers
	// verify Signature against it, else the member's published key.
	IdentityPublicKey string `json:"identity_public_key,omitempty"`
	KeySlots          bool   `json:"key_slots,omitempty"`
	BoundOffers       bool   `json:"bound_offers,omitempty"`
}

type voiceE2EEOfferRelay struct {
	FromUserID   int64  `json:"from_user_id"`
	EncryptedKey string `json:"encrypted_key"`
	IV           string `json:"iv"`
}

type voiceLeavePayload struct {
	ChannelID int64 `json:"channel_id"`
	UserID    int64 `json:"user_id"`
}

// voiceChannelSessionPayload is a voice channel's running session: since when someone has been in it
// (started_at_ms, unix ms) and its status line ("" for none, status_by 0 then). rev rises on every change;
// a client keeps the frame with the highest rev for the channel.
type voiceChannelSessionPayload struct {
	ChannelID   int64  `json:"channel_id"`
	StartedAtMS int64  `json:"started_at_ms"`
	Status      string `json:"status"`
	StatusBy    int64  `json:"status_by"`
	Rev         int64  `json:"rev"`
}

func voiceChannelSessionOf(s db.VoiceChannelSession) voiceChannelSessionPayload {
	p := voiceChannelSessionPayload{ChannelID: s.ChannelID, StartedAtMS: s.StartedAtMS, Status: s.Status, Rev: s.Rev}
	if s.Status != "" && s.StatusBy != nil {
		p.StatusBy = *s.StatusBy
	}
	return p
}

func buildVoiceChannelSession(s db.VoiceChannelSession) []byte {
	return buildJSON(wsMsg{Type: MsgTypeVoiceChannelSession, Payload: voiceChannelSessionOf(s)})
}

func buildVoiceState(state db.VoiceState) []byte {
	return buildJSON(wsMsg{Type: MsgTypeVoiceState, Payload: voiceStatePayloadOf(state)})
}

// voiceStatePayloadsExcept is states as voice_state payloads, leaving out selfID's own row.
func voiceStatePayloadsExcept(states []db.VoiceState, selfID int64) []voiceStatePayload {
	out := make([]voiceStatePayload, 0, len(states))
	for _, vs := range states {
		if vs.UserID != selfID {
			out = append(out, voiceStatePayloadOf(vs))
		}
	}
	return out
}

func voiceStatePayloadOf(state db.VoiceState) voiceStatePayload {
	return voiceStatePayload{
		ChannelID:   state.ChannelID,
		UserID:      state.UserID,
		Username:    state.Username,
		Muted:       state.Muted,
		Deafened:    state.Deafened,
		Camera:      state.Camera,
		Screenshare: state.Screenshare,

		ServerMuted:    state.ServerMuted,
		ServerDeafened: state.ServerDeafened,
	}
}

// buildVoiceMoved constructs voice_moved. reason is "" for a moderator move and "afk" for the sweep; byUserID
// is 0 (omitted) for the sweep.
func buildVoiceMoved(toChannelID int64, reason string, byUserID int64) []byte {
	return buildJSON(wsMsg{
		Type:    MsgTypeVoiceMoved,
		Payload: voiceMovedPayload{ToChannelID: toChannelID, Reason: reason, ByUserID: byUserID},
	})
}

func buildVoiceDisconnected(channelID int64, reason string) []byte {
	return buildJSON(wsMsg{
		Type:    MsgTypeVoiceDisconnected,
		Payload: voiceDisconnectedPayload{ChannelID: channelID, Reason: reason},
	})
}

func buildVoiceConfig(channelID int64, quality string, bitrate int, maxUsers int) []byte {
	return buildJSON(wsMsg{
		Type: MsgTypeVoiceConfig,
		Payload: voiceConfigPayload{
			ChannelID: channelID,
			Quality:   quality,
			Bitrate:   bitrate,
			MaxUsers:  maxUsers,
		},
	})
}

// buildVoiceToken constructs voice_token. url is the proxy path ("/livekit"), the one way every
// client reaches the media server: each connection through it is admitted against current state and
// dialled with a credential issued at that moment (voice_session_admit.go), which the media server's
// token revocation needs. Servers before 3.1 also filled direct_url for same-machine clients.
func buildVoiceToken(channelID int64, token string, proxyPath string, isKeyHolder bool) []byte { //nolint:unparam // kept configurable for proxy path flexibility
	return buildJSON(wsMsg{
		Type: MsgTypeVoiceToken,
		Payload: voiceTokenPayload{
			ChannelID:   channelID,
			Token:       token,
			URL:         proxyPath,
			IsKeyHolder: isKeyHolder,
		},
	})
}

func buildVoiceE2EEAnnounce(userID int64, a e2eeAnnounce) []byte {
	return buildJSON(wsMsg{Type: MsgTypeVoiceE2EEAnnounceBC, Payload: voiceE2EEAnnounceOf(userID, a)})
}

func voiceE2EEAnnounceOf(userID int64, a e2eeAnnounce) voiceE2EEAnnounceBroadcast {
	return voiceE2EEAnnounceBroadcast{
		UserID:            userID,
		PublicKey:         a.key,
		Signature:         a.sig,
		VideoDecode:       a.videoDecode,
		IdentityPublicKey: a.identityKey,
		KeySlots:          a.keySlots,
		BoundOffers:       a.boundOffers,
	}
}

func buildVoiceE2EEOffer(fromUserID int64, encryptedKey, iv string) []byte {
	return buildJSON(wsMsg{
		Type: MsgTypeVoiceE2EEOfferRelay,
		Payload: voiceE2EEOfferRelay{
			FromUserID:   fromUserID,
			EncryptedKey: encryptedKey,
			IV:           iv,
		},
	})
}

func buildVoiceLeave(channelID, userID int64) []byte {
	return buildJSON(wsMsg{
		Type:    MsgTypeVoiceLeaveBC,
		Payload: voiceLeavePayload{ChannelID: channelID, UserID: userID},
	})
}
