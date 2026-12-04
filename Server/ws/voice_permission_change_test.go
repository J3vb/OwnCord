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
	h := newVMHarness(t, 1)
	alice := h.members[0]
	room := h.chanOf("perm-change-replaced")
	h.connect(alice)
	h.join(alice, room)
	alice.c.voice.setState(room, "stale-token")
	before := len(h.sfu.updates)

	h.hub.reapplyVoicePermissions(context.Background(), alice.userID, room)

	if n := len(h.sfu.updates); n != before {
		t.Fatalf("a stale join received %d permission updates", n-before)
	}
}
