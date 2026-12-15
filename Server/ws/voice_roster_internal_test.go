package ws

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"testing"

	"github.com/J3vb/OwnCord/Server/db"
	"github.com/J3vb/OwnCord/Server/service"
)

// bigVoiceRoom seeds n members into one voice channel, each connected with a stored E2EE key and every
// tenth watching member 1, and returns a joiner (not yet in voice) whose send queue has the production size.
func bigVoiceRoom(t *testing.T, n int, features clientFeatures) (*Hub, *Client, int64) {
	t.Helper()
	database := newHarvestVoiceDB(t)
	chID := mustCreateVoiceChannel(t, database, "big-room")
	ctx := context.Background()
	// The room is bigger than the server-wide default room limit, so lift it.
	if err := database.SetSetting(ctx, service.VoiceRoomMaxUsersKey, "0"); err != nil {
		t.Fatalf("lift the room limit: %v", err)
	}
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
// 256-slot queue and be disconnected. With voice_roster it gets a few roster frames, before voice_config.
func TestVoiceJoin_BigRoom_RosterFrames(t *testing.T) {
	t.Parallel()
	const n = 500
	h, c, chID := bigVoiceRoom(t, n, clientFeatures{voiceRoster: true})

	msgs := joinVoice(t, h, c, chID)

	if got := h.stats.BPQueueDisconnects.Load(); got != 0 {
		t.Fatalf("BPQueueDisconnects = %d, want 0", got)
	}
	if c.isSendClosed() {
		t.Fatal("joiner's connection was closed")
	}
	var total voiceRosterPayload
	rosters, configAt := 0, -1
	for i, typ := range frameTypes(t, msgs) {
		switch typ {
		case MsgTypeVoiceRoster:
			if configAt != -1 {
				t.Fatal("voice_roster after voice_config")
			}
			var env struct {
				Payload voiceRosterPayload `json:"payload"`
			}
			if err := json.Unmarshal(msgs[i], &env); err != nil {
				t.Fatalf("unmarshal roster: %v", err)
			}
			if env.Payload.ChannelID != chID {
				t.Fatalf("roster channel %d, want %d", env.Payload.ChannelID, chID)
			}
			rosters++
			total.States = append(total.States, env.Payload.States...)
			total.Keys = append(total.Keys, env.Payload.Keys...)
			total.Watching = append(total.Watching, env.Payload.Watching...)
		case MsgTypeVoiceConfig:
			configAt = i
		case MsgTypeVoiceE2EEAnnounceBC, MsgTypeVoiceWatching:
			t.Fatalf("got a per-member %s next to the roster", typ)
		}
	}
	entries := n + n + n/10
	if want := (entries + voiceRosterChunk - 1) / voiceRosterChunk; rosters != want || configAt == -1 {
		t.Fatalf("%d voice_roster frames (voice_config at %d), want %d before voice_config", rosters, configAt, want)
	}
	if len(total.States) != n || len(total.Keys) != n || len(total.Watching) != n/10 {
		t.Fatalf("states=%d keys=%d watching=%d, want %d/%d/%d",
			len(total.States), len(total.Keys), len(total.Watching), n, n, n/10)
	}
	for _, s := range total.States {
		if s.UserID == c.userID {
			t.Fatal("roster carries the joiner's own state")
		}
	}
}

// Frames keep the lists' order (every state before any key, every key before any watch set) and stay far
// under the client's 1 MiB frame limit even for a room of 4,000 with full-size keys.
func TestVoiceRosterFrames_OrderAndSize(t *testing.T) {
	t.Parallel()
	const n = 4000
	long := strings.Repeat("A", 120)
	states := make([]voiceStatePayload, n)
	keys := make([]voiceE2EEAnnounceBroadcast, n)
	watching := make([]voiceWatchingBroadcast, n)
	for i := range n {
		id := int64(i + 1)
		states[i] = voiceStatePayload{ChannelID: 9, UserID: id, Username: strings.Repeat("u", 32)}
		keys[i] = voiceE2EEAnnounceBroadcast{
			UserID: id, PublicKey: long, Signature: long, IdentityPublicKey: long,
			VideoDecode: []string{"vp8", "vp9", "h264", "av1"}, KeySlots: true, BoundOffers: true,
		}
		watching[i] = voiceWatchingBroadcast{UserID: id, UserIDs: []int64{1, 2, 3, 4, 5}, MusicID: 7}
	}

	frames := voiceRosterFrames(9, states, keys, watching)

	var order []string
	for _, p := range frames {
		if size := len(buildVoiceRoster(p)); size > 512<<10 {
			t.Fatalf("frame of %d bytes, want at most half the client's 1 MiB limit", size)
		}
		if got := len(p.States) + len(p.Keys) + len(p.Watching); got > voiceRosterChunk {
			t.Fatalf("frame of %d entries, cap %d", got, voiceRosterChunk)
		}
		for range p.States {
			order = append(order, "s")
		}
		for range p.Keys {
			order = append(order, "k")
		}
		for range p.Watching {
			order = append(order, "w")
		}
	}
	want := strings.Repeat("s", n) + strings.Repeat("k", n) + strings.Repeat("w", n)
	if strings.Join(order, "") != want {
		t.Fatal("frames do not keep states, then keys, then watch sets in order")
	}
	if len(frames) != 3*n/voiceRosterChunk {
		t.Fatalf("%d frames, want %d", len(frames), 3*n/voiceRosterChunk)
	}
	if got := voiceRosterFrames(9, nil, nil, nil); len(got) != 0 {
		t.Fatalf("%d frames for an empty room, want 0", len(got))
	}
}

// A client that has not declared voice_roster keeps the older frames, one per member and item.
func TestVoiceJoin_WithoutFeature_PerMemberFrames(t *testing.T) {
	t.Parallel()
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
	t.Parallel()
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
	t.Parallel()
	if f := parseClientFeatures([]string{"mobile", "voice_roster"}); !f.voiceRoster || !f.mobile {
		t.Fatalf("got %+v, want mobile and voiceRoster", f)
	}
	if f := parseClientFeatures([]string{"mobile"}); f.voiceRoster {
		t.Fatal("voiceRoster set without the feature")
	}
}
