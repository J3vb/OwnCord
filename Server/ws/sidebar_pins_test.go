package ws

import (
	"context"
	"encoding/json"
	"slices"
	"testing"
	"time"

	"github.com/J3vb/OwnCord/Server/permissions"
)

type pinsUpdate struct {
	ChannelIDs []int64 `json:"channel_ids"`
	Rev        int64   `json:"rev"`
}

// pinsUpdates drains ch and returns every sidebar_pins_update it holds.
func pinsUpdates(ch chan []byte) []pinsUpdate {
	var out []pinsUpdate
	for _, m := range drainChan(ch, 80*time.Millisecond) {
		var env struct {
			Type    string          `json:"type"`
			Payload json.RawMessage `json:"payload"`
		}
		if json.Unmarshal(m, &env) != nil || env.Type != MsgTypeSidebarPinsUpdate {
			continue
		}
		var u pinsUpdate
		if json.Unmarshal(env.Payload, &u) == nil {
			out = append(out, u)
		}
	}
	return out
}

// addSecondDevice registers another socket for a user that registerEmitTestClient already connected.
func addSecondDevice(h *Hub, userID int64) chan []byte {
	send := make(chan []byte, 192)
	c := NewTestClientWithChannel(h, userID, 0, send)
	c.sendHigh = send
	c.sendLow = send
	h.clients[userID] = append(h.clients[userID], c)
	h.pubsub.Subscribe(c, TopicGlobal)
	h.pubsub.Subscribe(c, UserTopic(userID))
	return send
}

func (f *activityFixture) pin(uid, channelID int64, pinned bool) Result {
	return handleSidebarPinV2(context.Background(), SidebarPinCmd{userID: uid, ChannelID: channelID, Pinned: pinned},
		ClientInfo{UserID: uid, ReqID: "r"}, SidebarPinDeps{Limiter: f.hub.limiter, Pins: f.svc.SidebarPins})
}

func TestParseSidebarPin(t *testing.T) {
	cmd, err := parseThread(t, MsgTypeSidebarPin, `{"channel_id":6,"pinned":false}`)
	if c, ok := cmd.(SidebarPinCmd); err != nil || !ok || c.ChannelID != 6 || c.Pinned || c.UserID() != 7 || c.Type() != MsgTypeSidebarPin {
		t.Errorf("pin = %#v, %v", cmd, err)
	}
	for _, p := range []string{
		`not json`, `{"pinned":true}`, `{"channel_id":0,"pinned":true}`, `{"channel_id":-2,"pinned":true}`,
		`{"channel_id":1.5,"pinned":true}`, `{"channel_id":3}`, `{"channel_id":3,"pinned":null}`, `{"channel_id":3,"pinned":"yes"}`,
		`{"channel_id":"x","pinned":true}`,
	} {
		if cmd, err := parseThread(t, MsgTypeSidebarPin, p); err == nil {
			t.Errorf("%s parsed to %#v, want an error", p, cmd)
		}
	}
}

func TestBuildSidebarPinsUpdate_EmptyListIsAnArray(t *testing.T) {
	var env struct {
		Payload map[string]json.RawMessage `json:"payload"`
	}
	if err := json.Unmarshal(buildSidebarPinsUpdate(nil, 4), &env); err != nil {
		t.Fatal(err)
	}
	if got := string(env.Payload["channel_ids"]); got != "[]" {
		t.Fatalf("channel_ids = %s, want []", got)
	}
}

func TestHandleSidebarPin_OkAndUpdateReachOnlyTheOwnUser(t *testing.T) {
	f := newActivityFixture(t)
	ctx := context.Background()
	me := f.user(t, "me", permissions.MemberRoleID)
	stranger := f.user(t, "stranger", permissions.MemberRoleID)
	mine := f.connect(me, 0)
	mineToo := addSecondDevice(f.hub, me.ID)
	theirs := f.connect(stranger, 0)

	res := f.pin(me.ID, f.textID, true)
	if res.Error != nil {
		t.Fatalf("pin = %+v", res)
	}
	var ok struct {
		Type    string `json:"type"`
		ID      string `json:"id"`
		Payload struct {
			ChannelID int64 `json:"channel_id"`
			Pinned    bool  `json:"pinned"`
		} `json:"payload"`
	}
	if err := json.Unmarshal(res.Reply, &ok); err != nil || ok.Type != MsgTypeSidebarPinOK || ok.ID != "r" ||
		ok.Payload.ChannelID != f.textID || !ok.Payload.Pinned {
		t.Fatalf("reply = %s (%v)", res.Reply, err)
	}
	f.hub.EmitEvents(ctx, res.Events)

	for name, ch := range map[string]chan []byte{"first device": mine, "second device": mineToo} {
		got := pinsUpdates(ch)
		if len(got) != 1 || !slices.Equal(got[0].ChannelIDs, []int64{f.textID}) || got[0].Rev != 1 {
			t.Fatalf("%s updates = %+v, want one list [%d] at rev 1", name, got, f.textID)
		}
	}
	if got := pinsUpdates(theirs); len(got) != 0 {
		t.Fatalf("another user received %+v", got)
	}

	// A repeat answers again with the same list and rev.
	res = f.pin(me.ID, f.textID, true)
	f.hub.EmitEvents(ctx, res.Events)
	if got := pinsUpdates(mine); len(got) != 1 || got[0].Rev != 1 {
		t.Fatalf("repeat updates = %+v, want rev to stay 1", got)
	}
}

func TestHandleSidebarPin_RefusalsAndUnavailable(t *testing.T) {
	f := newActivityFixture(t)
	me := f.user(t, "me", permissions.MemberRoleID)
	ctx := context.Background()
	if err := f.db.UpsertChannelUserOverride(ctx, f.textID, me.ID, 0, permissions.ReadMessages); err != nil {
		t.Fatal(err)
	}
	f.svc.Permissions.InvalidateAll()
	wantCode(t, "unreadable channel", f.pin(me.ID, f.textID, true), ErrCodeNotFound)
	wantCode(t, "no pin service", handleSidebarPinV2(ctx, SidebarPinCmd{userID: me.ID, ChannelID: f.textID, Pinned: true},
		ClientInfo{UserID: me.ID}, SidebarPinDeps{}), ErrCodeInternal)
}

type readyPinsEnvelope struct {
	Payload struct {
		SidebarPins  *pinsUpdate    `json:"sidebar_pins"`
		Capabilities map[string]any `json:"capabilities"`
	} `json:"payload"`
}

func readyPinsOf(t *testing.T, f *activityFixture, uid int64) readyPinsEnvelope {
	t.Helper()
	held, err := f.db.GetMemberRoles(context.Background(), uid)
	if err != nil || held == nil {
		t.Fatalf("GetMemberRoles: %v", err)
	}
	raw, err := f.hub.readyBytes(f.db, uid, held.Effective())
	if err != nil {
		t.Fatalf("ready: %v", err)
	}
	var env readyPinsEnvelope
	if err := json.Unmarshal(raw, &env); err != nil {
		t.Fatal(err)
	}
	return env
}

func TestReadySidebarPins_ListedAndAnUnreadablePinIsDropped(t *testing.T) {
	f := newActivityFixture(t)
	ctx := context.Background()
	me := f.user(t, "me", permissions.MemberRoleID)

	env := readyPinsOf(t, f, me.ID)
	if env.Payload.Capabilities["sidebar_pins"] != true {
		t.Fatalf("capabilities = %v, want sidebar_pins", env.Payload.Capabilities)
	}
	if p := env.Payload.SidebarPins; p == nil || p.ChannelIDs == nil || len(p.ChannelIDs) != 0 || p.Rev != 0 {
		t.Fatalf("fresh ready.sidebar_pins = %+v, want an empty list at rev 0", p)
	}

	for _, id := range []int64{f.textID, f.voiceID} {
		if res := f.pin(me.ID, id, true); res.Error != nil {
			t.Fatalf("pin %d = %+v", id, res)
		}
	}
	env = readyPinsOf(t, f, me.ID)
	if p := env.Payload.SidebarPins; p == nil || !slices.Equal(p.ChannelIDs, []int64{f.textID, f.voiceID}) || p.Rev != 2 {
		t.Fatalf("ready.sidebar_pins = %+v, want both pins oldest first at rev 2", p)
	}

	// Losing READ on one leaves it out of ready, but the row stays.
	if err := f.db.UpsertChannelUserOverride(ctx, f.textID, me.ID, 0, permissions.ReadMessages); err != nil {
		t.Fatal(err)
	}
	f.svc.Permissions.InvalidateAll()
	env = readyPinsOf(t, f, me.ID)
	if p := env.Payload.SidebarPins; p == nil || !slices.Equal(p.ChannelIDs, []int64{f.voiceID}) || p.Rev != 2 {
		t.Fatalf("ready.sidebar_pins = %+v, want only the readable pin", p)
	}
	raw, err := f.db.ListSidebarPins(ctx, me.ID)
	if err != nil || !slices.Equal(raw.ChannelIDs, []int64{f.textID, f.voiceID}) {
		t.Fatalf("stored pins = %v, %v; the row must survive losing access", raw.ChannelIDs, err)
	}
}
