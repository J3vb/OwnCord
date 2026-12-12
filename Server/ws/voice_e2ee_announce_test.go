package ws

import (
	"context"
	"encoding/json"
	"testing"
	"time"
)

// announceFrames counts voice_e2ee_announce frames on a test client's queue.
func announceFrames(ch chan []byte) int {
	n := 0
	for _, m := range drainChan(ch, 100*time.Millisecond) {
		var env struct {
			Type string `json:"type"`
		}
		if json.Unmarshal(m, &env) == nil && env.Type == MsgTypeVoiceE2EEAnnounceBC {
			n++
		}
	}
	return n
}

// decideAndApplyAnnounce runs the announce handler against chID, lets between change the slot,
// then applies the result, as a readPump would with a moderator acting in between.
func decideAndApplyAnnounce(t *testing.T, h *Hub, c *Client, chID int64, between func()) {
	t.Helper()
	r := handleVoiceE2EEAnnounceV2(context.Background(), VoiceE2EEAnnounceCmd{userID: c.userID, PublicKey: validB64Key, Signature: validB64Sig},
		ClientInfo{UserID: c.userID, VoiceChannelID: chID}, VoiceDeps{})
	if r.Error != nil {
		t.Fatalf("announce refused: %v", r.Error)
	}
	between()
	h.handleMessageApply(context.Background(), context.Background(), c, envelope{Type: MsgTypeVoiceE2EEAnnounce}, "", r, time.Now())
}

func TestVoiceE2EEAnnounce_RelaysWhileStillInChannel(t *testing.T) {
	t.Parallel()
	h := newEmitTestHub()
	a, _ := voiceWatchClient(h, 1, 50)
	_, peerSend := voiceWatchClient(h, 2, 50)

	decideAndApplyAnnounce(t, h, a, 50, func() {})

	if got := a.getE2EEAnnounce().key; got != validB64Key {
		t.Errorf("stored key = %q, want %q", got, validB64Key)
	}
	if n := announceFrames(peerSend); n != 1 {
		t.Errorf("peer got %d announce frames, want 1", n)
	}
}

func TestVoiceE2EEAnnounce_StaleChannelNotStoredOrRelayed(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name  string
		slide func(c *Client)
	}{
		{name: "cleared", slide: func(c *Client) { c.voice.clearSnapIfChannel(50) }},
		{name: "moved", slide: func(c *Client) { c.voice.setState(60, "tok") }},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			h := newEmitTestHub()
			a, _ := voiceWatchClient(h, 1, 50)
			_, oldSend := voiceWatchClient(h, 2, 50)
			_, newSend := voiceWatchClient(h, 3, 60)

			decideAndApplyAnnounce(t, h, a, 50, func() { tc.slide(a) })

			if got := a.getE2EEAnnounce().key; got != "" {
				t.Errorf("stale announce stored: key %q", got)
			}
			if n := announceFrames(oldSend); n != 0 {
				t.Errorf("old channel got %d announce frames", n)
			}
			if n := announceFrames(newSend); n != 0 {
				t.Errorf("new channel got %d announce frames", n)
			}
		})
	}
}

func TestVoiceSlot_SetStateResetsE2EE(t *testing.T) {
	t.Parallel()
	var s voiceSlot
	s.setState(50, "tok-a")
	s.setE2EEIfChannel(50, e2eeAnnounce{key: "K"})
	s.setState(60, "tok-b")
	if got := s.e2eeCopy().key; got != "" {
		t.Errorf("new join instance inherited key %q", got)
	}
}
