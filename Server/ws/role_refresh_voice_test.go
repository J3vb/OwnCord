package ws

import (
	"context"
	"testing"

	"github.com/J3vb/OwnCord/Server/auth"
	"github.com/J3vb/OwnCord/Server/permissions"
	"github.com/J3vb/OwnCord/Server/service"
)

// roleRoundVoiceFixture is a hub with one user live in a voice channel and one parked in its
// voiceGrace window, after CONNECT_VOICE was revoked on that channel for both users' role.
type roleRoundVoiceFixture struct {
	h         *Hub
	live      *Client
	liveUID   int64
	parkedUID int64
	hasRow    func(uid int64) bool
}

func newRoleRoundVoiceFixture(t *testing.T) *roleRoundVoiceFixture {
	t.Helper()
	ctx := context.Background()
	database := newHarvestVoiceDB(t)
	liveUID := seedHarvestVoiceUser(t, database, "rr-voice-live")
	parkedUID := seedHarvestVoiceUser(t, database, "rr-voice-parked")
	chID := mustCreateVoiceChannel(t, database, "rr-voice-revoked")
	mustJoinVoice(t, database, liveUID, chID)
	mustJoinVoice(t, database, parkedUID, chID)

	joinedAt := func(uid int64) string {
		vs, err := database.GetVoiceState(ctx, uid)
		if err != nil || vs == nil {
			t.Fatalf("GetVoiceState(%d) = %v, %v", uid, vs, err)
		}
		return vs.JoinedAt
	}

	h := newTestHub(t, database, auth.NewRateLimiter(), nil)
	h.perms = service.NewPermissionService(database, h.permChecker)
	live := NewTestClient(h, liveUID, make(chan []byte, 256))
	live.voice.setState(chID, joinedAt(liveUID))
	h.clients[liveUID] = []*Client{live}

	parked := NewTestClient(h, parkedUID, make(chan []byte, 8))
	parked.tokenHash = "rr-voice-parked-session"
	entry := &voiceGraceEntry{client: parked, snap: slotSnap{chID: chID, joinToken: joinedAt(parkedUID), completed: true}}
	if !h.voiceHub.reg.voiceGrace.put(parkedUID, entry, func() {}) {
		t.Fatal("could not park the second user's call")
	}
	t.Cleanup(func() { h.voiceHub.reg.voiceGrace.take(parkedUID) })

	// The role change the refresh round announces: CONNECT_VOICE denied on the channel.
	if err := database.UpsertChannelOverride(ctx, chID, harvestVoiceRoleID, 0, permissions.ConnectVoice); err != nil {
		t.Fatalf("UpsertChannelOverride: %v", err)
	}
	return &roleRoundVoiceFixture{
		h: h, live: live, liveUID: liveUID, parkedUID: parkedUID,
		hasRow: func(uid int64) bool {
			vs, err := database.GetVoiceState(ctx, uid)
			if err != nil {
				t.Fatalf("GetVoiceState(%d): %v", uid, err)
			}
			return vs != nil
		},
	}
}

func (f *roleRoundVoiceFixture) assertEvicted(t *testing.T) {
	t.Helper()
	if got := f.live.voice.channel(); got != 0 {
		t.Errorf("live participant still in voice channel %d after losing CONNECT_VOICE", got)
	}
	if f.hasRow(f.liveUID) {
		t.Error("live participant's voice_states row survived the role refresh")
	}
	if e := f.h.voiceHub.reg.voiceGrace.get(f.parkedUID); e != nil {
		t.Errorf("parked participant still holds a voiceGrace entry for channel %d after losing CONNECT_VOICE", e.snap.chID)
	}
	if f.hasRow(f.parkedUID) {
		t.Error("parked participant's voice_states row survived the role refresh")
	}
}

// A role refresh round naming in-voice users who lost CONNECT_VOICE evicts both the live
// membership and the parked voiceGrace one. The eviction takes the voiceMember lock, which ranks
// above roleRefreshState.flushMu, so under -tags deadlock this also proves it runs after the round
// released flushMu.
func TestFlushRoleRefresh_EvictsVoiceUsersWhoLostConnect(t *testing.T) {
	t.Parallel()
	f := newRoleRoundVoiceFixture(t)
	f.h.EnqueueRoleRefresh(RoleRefresh{Visibility: []int64{f.liveUID, f.parkedUID}})
	if d := f.h.flushRoleRefresh(context.Background()); d != 0 {
		t.Fatalf("flushRoleRefresh asked to retry after %v, want a completed round", d)
	}
	f.assertEvicted(t)
}

// An all-users round reads the parked users again before it ends: a user who parked after the
// round listed its users (between leaving the hub and parking) is still re-checked. A round
// scoped to named users leaves other parked calls alone.
func TestEvictRoleRoundVoice_AllUsersRoundRereadsParkedUsers(t *testing.T) {
	t.Parallel()
	f := newRoleRoundVoiceFixture(t)
	f.h.evictRoleRoundVoice(context.Background(), roleVoiceRecheck{users: []int64{f.liveUID}})
	if f.h.voiceHub.reg.voiceGrace.get(f.parkedUID) == nil {
		t.Fatal("a round scoped to another user evicted the parked call")
	}
	f.h.evictRoleRoundVoice(context.Background(), roleVoiceRecheck{users: []int64{f.liveUID}, all: true})
	f.assertEvicted(t)
}

// A user listed as connected whose socket parks its call only after the user's own check is
// still re-checked by an all-users round, in the pass over parked users.
//
//nolint:paralleltest // sets roleRoundVoiceCheckedHook
func TestEvictRoleRoundVoice_AllUsersRoundRechecksUserParkedAfterOwnCheck(t *testing.T) {
	f := newRoleRoundVoiceFixture(t)
	grace := &f.h.voiceHub.reg.voiceGrace
	// The socket has left the hub but not parked yet when its check runs.
	entry := grace.take(f.parkedUID)
	if entry == nil {
		t.Fatal("fixture did not park the second user's call")
	}
	roleRoundVoiceCheckedHook = func(uid int64) {
		if uid == f.parkedUID && !grace.put(f.parkedUID, entry, func() {}) {
			t.Error("could not park the call after the user's check")
		}
	}
	t.Cleanup(func() { roleRoundVoiceCheckedHook = nil })

	f.h.evictRoleRoundVoice(context.Background(), roleVoiceRecheck{users: []int64{f.parkedUID, f.liveUID}, all: true})
	f.assertEvicted(t)
}

// An all-connected round reaches a parked user too, though no socket of theirs is connected.
func TestFlushRoleRefresh_AllConnectedEvictsParkedVoiceUser(t *testing.T) {
	t.Parallel()
	f := newRoleRoundVoiceFixture(t)
	f.h.EnqueueRoleRefresh(RoleRefresh{AllConnected: true})
	if d := f.h.flushRoleRefresh(context.Background()); d != 0 {
		t.Fatalf("flushRoleRefresh asked to retry after %v, want a completed round", d)
	}
	f.assertEvicted(t)
}
