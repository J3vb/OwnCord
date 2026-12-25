package ws

import (
	"context"
	"testing"

	lkproto "github.com/livekit/protocol/livekit"

	"github.com/J3vb/OwnCord/Server/permissions"
)

// A role or override change that withdraws Video from a member who may still stay in the call
// reaches the SFU at once, not at the next sweep.
func TestEvictRoleRoundVoice_WithdrawsPublishSourceFromMemberAlreadyInCall(t *testing.T) {
	t.Parallel()
	h := newVMHarness(t, 1)
	alice := h.members[0]
	room := h.chanOf("perm-change-room")
	h.connect(alice)
	h.join(alice, room)
	_, token := alice.c.voice.state()
	identity := participantIdentity(alice.userID, token)

	if err := h.db.UpsertChannelOverride(context.Background(), room, harvestVoiceRoleID, 0, permissions.UseVideo); err != nil {
		t.Fatal(err)
	}
	h.hub.evictRoleRoundVoice(context.Background(), roleVoiceRecheck{users: []int64{alice.userID}})

	ups := h.sfu.updatesFor(identity)
	if len(ups) != 1 {
		t.Fatalf("got %d permission updates for the member, want 1", len(ups))
	}
	for _, src := range ups[0].GetPermission().GetCanPublishSources() {
		if src == lkproto.TrackSource_CAMERA {
			t.Fatal("camera is still publishable after Use Video was denied")
		}
	}
	if ch := alice.c.voice.channel(); ch != room {
		t.Fatalf("the member was removed from the call (channel %d), want it kept", ch)
	}
}

// The role edit races the member leaving: the update targets only a join that is still live.
func TestEvictRoleRoundVoice_SkipsMemberWhoLeft(t *testing.T) {
	t.Parallel()
	h := newVMHarness(t, 1)
	alice := h.members[0]
	room := h.chanOf("perm-change-left")
	h.connect(alice)
	h.join(alice, room)
	h.leave(alice)
	before := len(h.sfu.updates)

	h.hub.evictRoleRoundVoice(context.Background(), roleVoiceRecheck{users: []int64{alice.userID}})

	if n := len(h.sfu.updates); n != before {
		t.Fatalf("a member who left got %d permission updates", n-before)
	}
}

// A member whose join was replaced between the read and the update is not touched by the old one.
func TestReapplyVoicePermissions_IgnoresReplacedJoin(t *testing.T) {
	t.Parallel()
	h := newVMHarness(t, 1)
	alice := h.members[0]
	room := h.chanOf("perm-change-replaced")
	h.connect(alice)
	h.join(alice, room)
	alice.c.voice.setState(room, "stale-token")
	before := len(h.sfu.updates)

	h.hub.reapplyVoicePermissions(t.Context(), []int64{alice.userID}, room)

	if n := len(h.sfu.updates); n != before {
		t.Fatalf("a stale join received %d permission updates", n-before)
	}
}

// A transport failure ends the pass: members after the first failure are left to the sweep, not
// tried one slow call at a time, and nobody is removed from the call.
func TestReapplyVoicePermissions_StopsAtFirstSFUFailure(t *testing.T) {
	t.Parallel()
	h := newVMHarness(t, 3)
	room := h.chanOf("perm-change-sfu-down")
	ids := make([]int64, 0, len(h.members))
	for _, m := range h.members {
		h.connect(m)
		h.join(m, room)
		ids = append(ids, m.userID)
	}
	h.sfu.setUpdatesFail(true)
	before := len(h.sfu.updates)

	h.hub.reapplyVoicePermissions(t.Context(), ids, room)

	if n := len(h.sfu.updates) - before; n > 1 {
		t.Fatalf("pass kept calling the SFU after a failure: %d updates", n)
	}
	for _, m := range h.members {
		if m.c.voice.channel() != room {
			t.Fatalf("%s was removed from the call by a failed permission update", m.name)
		}
	}
}

// The override-refresh path withdraws the source from a member who may stay, after its walk.
func TestRefreshChannelVisibility_WithdrawsPublishSourceFromMemberInCall(t *testing.T) {
	t.Parallel()
	h := newVMHarness(t, 1)
	alice := h.members[0]
	room := h.chanOf("perm-change-override")
	h.connect(alice)
	h.join(alice, room)
	_, token := alice.c.voice.state()

	if err := h.db.UpsertChannelOverride(context.Background(), room, harvestVoiceRoleID, 0, permissions.UseVideo); err != nil {
		t.Fatal(err)
	}
	ch, err := h.db.GetChannel(context.Background(), room)
	if err != nil || ch == nil {
		t.Fatalf("GetChannel: %v", err)
	}
	h.hub.RefreshChannelVisibility(ch)

	ups := h.sfu.updatesFor(participantIdentity(alice.userID, token))
	if len(ups) == 0 {
		t.Fatal("no permission update after the override change")
	}
	for _, src := range ups[len(ups)-1].GetPermission().GetCanPublishSources() {
		if src == lkproto.TrackSource_CAMERA {
			t.Fatal("camera still publishable after Use Video was denied")
		}
	}
}

// A member whose socket dropped (call parked in the grace window) still gets the new grants, once.
func TestEvictRoleRoundVoice_UpdatesParkedCallExactlyOnce(t *testing.T) {
	t.Parallel()
	h := newVMHarness(t, 1)
	alice := h.members[0]
	room := h.chanOf("perm-change-parked")
	h.connect(alice)
	h.join(alice, room)
	_, token := alice.c.voice.state()
	identity := participantIdentity(alice.userID, token)
	h.disconnect(alice, true)
	if h.hub.voiceHub.reg.voiceGrace.get(alice.userID) == nil {
		t.Fatal("the call was not parked")
	}
	before := len(h.sfu.updatesFor(identity))

	if err := h.db.UpsertChannelOverride(context.Background(), room, harvestVoiceRoleID, 0, permissions.UseVideo); err != nil {
		t.Fatal(err)
	}
	h.hub.evictRoleRoundVoice(context.Background(), roleVoiceRecheck{users: []int64{alice.userID}})

	ups := h.sfu.updatesFor(identity)
	if len(ups)-before != 1 {
		t.Fatalf("parked identity got %d permission updates, want exactly 1", len(ups)-before)
	}
	for _, src := range ups[len(ups)-1].GetPermission().GetCanPublishSources() {
		if src == lkproto.TrackSource_CAMERA {
			t.Fatal("camera still publishable for the parked call")
		}
	}
}
