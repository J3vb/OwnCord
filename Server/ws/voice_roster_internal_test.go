package ws

import (
	"context"
	"encoding/json"
	"fmt"
	"testing"

	"github.com/J3vb/OwnCord/Server/db"
)

// bigVoiceRoom seeds n members into one voice channel, each connected with a stored E2EE key and every
// tenth watching member 1, and returns a joiner (not yet in voice) whose send queue has the production size.
func bigVoiceRoom(t *testing.T, n int, features clientFeatures) (*Hub, *Client, int64) {
	t.Helper()
	database := newHarvestVoiceDB(t)
	chID := mustCreateVoiceChannel(t, database, "big-room")
	ctx := context.Background()
	h := newTestHubWith(t, HubOptions{DB: database, LiveKit: healthyTestLiveKit(t)})
	var firstID int64
	for i := range n {
		uid := seedHarvestVoiceUser(t, database, fmt.Sprintf("member%d", i))
		if err := database.JoinVoiceChannelIfCapacity(ctx, uid, chID, n+1); err != nil {
			t.Fatalf("seed member %d: %v", i, err)
		}
		if firstID == 0 {
			firstID = uid
		}
		m := NewTestClient(h, uid, make(chan []byte, sendBufSize))
		m.user = &db.User{ID: uid, Username: fmt.Sprintf("member%d", i)}
		token := fmt.Sprintf("join-%d", uid)
		m.voice.setState(chID, token)
		m.voice.markCompletedIfMatch(chID, token)
		m.voice.setE2EEIfChannel(chID, e2eeAnnounce{key: fmt.Sprintf("pub-%d", uid), sig: "sig"})
		if i%10 == 0 {
			m.voice.setWatchingIfChannel(chID, []int64{firstID}, 0)
		}
		h.mu.Lock()
		h.clients[uid] = []*Client{m}
		h.mu.Unlock()
	}
	uid := seedHarvestVoiceUser(t, database, "joiner")
	c := NewTestClient(h, uid, make(chan []byte, sendBufSize))
	c.user = &db.User{ID: uid, Username: "joiner"}
	c.features = features
	h.mu.Lock()
	h.clients[uid] = []*Client{c}
	h.mu.Unlock()
	return h, c, chID
}

func joinVoice(t *testing.T, h *Hub, c *Client, chID int64) [][]byte {
	t.Helper()
	payload, _ := json.Marshal(map[string]any{"channel_id": chID})
	h.handleVoiceJoin(context.Background(), c, json.RawMessage(payload), "")
	return drainChanTimeoutInternal(c.send)
}

func frameTypes(t *testing.T, msgs [][]byte) []string {
	t.Helper()
	types := make([]string, 0, len(msgs))
	for _, m := range msgs {
		var env struct {
			Type string `json:"type"`
		}
		if err := json.Unmarshal(m, &env); err != nil {
			t.Fatalf("unmarshal %s: %v", m, err)
		}
		types = append(types, env.Type)
	}
	return types
}

// A joiner in a room of 500, everyone holding an E2EE key, used to get 1,000+ frames at once into a
// 256-slot queue and be disconnected. With voice_roster it gets one frame, before voice_config.
func TestVoiceJoin_BigRoom_OneRosterFrame(t *testing.T) {
	const n = 500
	h, c, chID := bigVoiceRoom(t, n, clientFeatures{voiceRoster: true})

	msgs := joinVoice(t, h, c, chID)

	if got := h.stats.BPQueueDisconnects.Load(); got != 0 {
		t.Fatalf("BPQueueDisconnects = %d, want 0", got)
	}
	if c.isSendClosed() {
		t.Fatal("joiner's connection was closed")
	}
	types := frameTypes(t, msgs)
	rosterAt, configAt := -1, -1
	for i, typ := range types {
		switch typ {
		case MsgTypeVoiceRoster:
			if rosterAt != -1 {
				t.Fatal("more than one voice_roster")
			}
			rosterAt = i
		case MsgTypeVoiceConfig:
			configAt = i
		case MsgTypeVoiceE2EEAnnounceBC, MsgTypeVoiceWatching:
			t.Fatalf("got a per-member %s next to the roster", typ)
		}
	}
	if rosterAt == -1 || configAt == -1 || rosterAt > configAt {
		t.Fatalf("want voice_roster before voice_config, got %v", types)
	}
	var env struct {
		Payload voiceRosterPayload `json:"payload"`
	}
	if err := json.Unmarshal(msgs[rosterAt], &env); err != nil {
		t.Fatalf("unmarshal roster: %v", err)
	}
	r := env.Payload
	if r.ChannelID != chID || len(r.States) != n || len(r.Keys) != n || len(r.Watching) != n/10 {
		t.Fatalf("roster channel=%d states=%d keys=%d watching=%d, want %d/%d/%d/%d",
			r.ChannelID, len(r.States), len(r.Keys), len(r.Watching), chID, n, n, n/10)
	}
	for _, s := range r.States {
		if s.UserID == c.userID {
			t.Fatal("roster carries the joiner's own state")
		}
	}
}

// A client that has not declared voice_roster keeps the older frames, one per member and item.
func TestVoiceJoin_WithoutFeature_PerMemberFrames(t *testing.T) {
	const n = 3
	h, c, chID := bigVoiceRoom(t, n, clientFeatures{})

	counts := map[string]int{}
	for _, typ := range frameTypes(t, joinVoice(t, h, c, chID)) {
		counts[typ]++
	}
	if counts[MsgTypeVoiceRoster] != 0 {
		t.Fatal("a client without the feature got voice_roster")
	}
	// n members' states plus the joiner's own voice_state.
	if counts[MsgTypeVoiceState] != n+1 || counts[MsgTypeVoiceE2EEAnnounceBC] != n || counts[MsgTypeVoiceWatching] != 1 {
		t.Fatalf("frame counts %v, want %d voice_state, %d announces, 1 voice_watching", counts, n+1, n)
	}
}

// A resumed socket gets the peers' keys and watch sets in one roster with no states (ready or replay carry
// those), and nothing at all when no peer has anything to tell.
func TestSendVoiceRoster_Resume(t *testing.T) {
	h, c1, c2 := setupVoiceRoom(t)
	c2.features = clientFeatures{voiceRoster: true}

	h.sendVoiceRoster(c2, 5, nil)
	if msgs := drainChanTimeoutInternal(c2.send); len(msgs) != 0 {
		t.Fatalf("got %d frames with nothing to tell, want 0", len(msgs))
	}

	c1.setE2EEAnnounce(e2eeAnnounce{key: "peer-pub", sig: "peer-sig"})
	h.sendVoiceRoster(c2, 5, nil)
	msgs := drainChanTimeoutInternal(c2.send)
	if len(msgs) != 1 {
		t.Fatalf("got %d frames, want 1 voice_roster", len(msgs))
	}
	want := `{"type":"voice_roster","payload":{"channel_id":5,"states":[],"keys":[{"user_id":1,"public_key":"peer-pub","signature":"peer-sig"}],"watching":[]}}`
	if got := string(msgs[0]); got != want {
		t.Fatalf("roster:\n got %s\nwant %s", got, want)
	}
}

func TestParseClientFeatures_VoiceRoster(t *testing.T) {
	if f := parseClientFeatures([]string{"mobile", "voice_roster"}); !f.voiceRoster || !f.mobile {
		t.Fatalf("got %+v, want mobile and voiceRoster", f)
	}
	if f := parseClientFeatures([]string{"mobile"}); f.voiceRoster {
		t.Fatal("voiceRoster set without the feature")
	}
}
