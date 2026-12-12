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
	t.Parallel()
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
	t.Parallel()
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
	t.Parallel()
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
			ChannelID  int64   `json:"channel_id"`
			Pinned     bool    `json:"pinned"`
			ChannelIDs []int64 `json:"channel_ids"`
			Rev        int64   `json:"rev"`
		} `json:"payload"`
	}
	if err := json.Unmarshal(res.Reply, &ok); err != nil || ok.Type != MsgTypeSidebarPinOK || ok.ID != "r" ||
		ok.Payload.ChannelID != f.textID || !ok.Payload.Pinned ||
		!slices.Equal(ok.Payload.ChannelIDs, []int64{f.textID}) || ok.Payload.Rev != 1 {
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
	t.Parallel()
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
	t.Parallel()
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

// A pinned DM the user closed is not in ready.dm_channels but is still theirs, so it stays in ready.sidebar_pins.
func TestReadySidebarPins_ClosedDMStaysListed(t *testing.T) {
	t.Parallel()
	f := newActivityFixture(t)
	ctx := context.Background()
	me := f.user(t, "me", permissions.MemberRoleID)
	friend := f.user(t, "friend", permissions.MemberRoleID)
	dm, _, err := f.db.GetOrCreateDMChannel(ctx, me.ID, friend.ID)
	if err != nil {
		t.Fatal(err)
	}
	if res := f.pin(me.ID, dm.ID, true); res.Error != nil {
		t.Fatalf("pin DM = %+v", res)
	}
	if err := f.db.CloseDM(ctx, me.ID, dm.ID); err != nil {
		t.Fatal(err)
	}
	env := readyPinsOf(t, f, me.ID)
	if p := env.Payload.SidebarPins; p == nil || !slices.Equal(p.ChannelIDs, []int64{dm.ID}) {
		t.Fatalf("ready.sidebar_pins = %+v, want the closed DM kept", p)
	}
}

// A client that resumes gets the current pin list after the replayed frames, since a pin change made while it
// was away is not in the replay.
func TestReconnect_PushesTheCurrentSidebarPins(t *testing.T) {
	t.Parallel()
	f := newActivityFixture(t)
	user := f.user(t, "resume-pins", permissions.MemberRoleID)
	if res := f.pin(user.ID, f.textID, true); res.Error != nil {
		t.Fatalf("pin = %+v", res)
	}
	token := seedSessionToken(t, f.db, user.ID)
	go f.hub.Run()
	t.Cleanup(f.hub.Stop)
	rb := f.hub.ReplayBuffer()
	rb.Push(98, f.textID, []byte(`{"seq":98,"type":"chat_message","payload":{"channel_id":`+itoaTest(f.textID)+`,"content":"pre"}}`))
	rb.Push(99, f.textID, []byte(`{"seq":99,"type":"chat_message","payload":{"channel_id":`+itoaTest(f.textID)+`,"content":"anchor"}}`))

	var got *pinsUpdate
	for _, frame := range dialAndResume(t, f.hub, token, 99) {
		var env struct {
			Type    string          `json:"type"`
			Payload json.RawMessage `json:"payload"`
		}
		if json.Unmarshal(frame, &env) == nil && env.Type == MsgTypeSidebarPinsUpdate {
			got = &pinsUpdate{}
			if err := json.Unmarshal(env.Payload, got); err != nil {
				t.Fatal(err)
			}
		}
	}
	if got == nil || !slices.Equal(got.ChannelIDs, []int64{f.textID}) || got.Rev != 1 {
		t.Fatalf("resume pins = %+v, want [%d] at rev 1", got, f.textID)
	}
}

// A pinned channel that leaves view and comes back while the user stays connected brings its pin back on
// every device: each override change re-sends the list, filtered by the new verdict, at a rev of its own, so
// the later list wins on a client even if the two frames arrive the other way round.
func TestRefreshChannelVisibility_ResendsThePinsOfAChannelThatComesBack(t *testing.T) {
	t.Parallel()
	f := newActivityFixture(t)
	ctx := context.Background()
	me := f.user(t, "me", permissions.MemberRoleID)
	bystander := f.user(t, "bystander", permissions.MemberRoleID)
	if res := f.pin(me.ID, f.textID, true); res.Error != nil {
		t.Fatalf("pin = %+v", res)
	}
	mine := f.connect(me, 0)
	theirs := f.connect(bystander, 0)
	ch, err := f.db.GetChannel(ctx, f.textID)
	if err != nil {
		t.Fatal(err)
	}

	if err := f.db.UpsertChannelUserOverride(ctx, f.textID, me.ID, 0, permissions.ReadMessages); err != nil {
		t.Fatal(err)
	}
	f.svc.Permissions.InvalidateAll()
	f.hub.RefreshChannelVisibility(ch)
	if got := pinsUpdates(mine); len(got) != 1 || len(got[0].ChannelIDs) != 0 || got[0].Rev != 2 {
		t.Fatalf("after losing the channel: updates = %+v, want one empty list at rev 2", got)
	}

	if err := f.db.DeleteChannelUserOverride(ctx, f.textID, me.ID); err != nil {
		t.Fatal(err)
	}
	f.svc.Permissions.InvalidateAll()
	f.hub.RefreshChannelVisibility(ch)
	if got := pinsUpdates(mine); len(got) != 1 || !slices.Equal(got[0].ChannelIDs, []int64{f.textID}) || got[0].Rev != 3 {
		t.Fatalf("after getting it back: updates = %+v, want [%d] at rev 3", got, f.textID)
	}
	if got := pinsUpdates(theirs); len(got) != 0 {
		t.Fatalf("a user who never pinned it received %+v", got)
	}
}

// A role refresh that takes away a channel the user has open revokes it before the round's frames go out;
// the pin list is still resent without it, so no device keeps showing a pin on a channel it lost.
func TestRoleRefresh_ResendsPinsForARevokedOpenChannel(t *testing.T) {
	t.Parallel()
	f := newActivityFixture(t)
	ctx := context.Background()
	me := f.user(t, "me", permissions.MemberRoleID)
	if res := f.pin(me.ID, f.textID, true); res.Error != nil {
		t.Fatalf("pin = %+v", res)
	}
	mine := f.connect(me, f.textID)
	f.hub.clients[me.ID][0].user = me
	drainChan(mine, 50*time.Millisecond)

	if err := f.db.UpsertChannelUserOverride(ctx, f.textID, me.ID, 0, permissions.ReadMessages); err != nil {
		t.Fatal(err)
	}
	f.svc.Permissions.InvalidateAll()
	f.hub.EnqueueRoleRefresh(RoleRefresh{Visibility: []int64{me.ID}})
	f.hub.flushRoleRefresh(ctx)
	if got := pinsUpdates(mine); len(got) != 1 || len(got[0].ChannelIDs) != 0 || got[0].Rev != 2 {
		t.Fatalf("after losing the open channel: updates = %+v, want one empty list at rev 2", got)
	}
}
