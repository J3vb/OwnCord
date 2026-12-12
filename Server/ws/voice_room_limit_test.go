package ws_test

import (
	"context"
	"encoding/json"
	"fmt"
	"sync"
	"testing"
	"time"

	"github.com/J3vb/OwnCord/Server/db"
	"github.com/J3vb/OwnCord/Server/service"
	"github.com/J3vb/OwnCord/Server/ws"
)

func setVoiceRoomMaxUsers(t *testing.T, database *db.DB, value string) {
	t.Helper()
	if err := database.SetSetting(context.Background(), service.VoiceRoomMaxUsersKey, value); err != nil {
		t.Fatalf("SetSetting: %v", err)
	}
}

// joinMembers seeds n members and joins each into chanID, returning their clients' queues.
func joinMembers(t *testing.T, hub *ws.Hub, database *db.DB, chanID int64, prefix string, n int) {
	t.Helper()
	for i := range n {
		u := seedVoiceMember(t, database, fmt.Sprintf("%s-%d", prefix, i))
		c, send := connectClient(t, hub, u, 0, 256)
		joinAndExpectChannel(t, hub, database, c, send, u.ID, chanID)
	}
}

// joinMembersQuick is joinMembers without the per-join wait for an error frame, for rooms of a
// hundred and more: each join is checked by its voice_states row alone.
func joinMembersQuick(t *testing.T, hub *ws.Hub, database *db.DB, chanID int64, prefix string, n int) {
	t.Helper()
	for i := range n {
		u := seedVoiceMember(t, database, fmt.Sprintf("%s-%d", prefix, i))
		c, _ := connectClient(t, hub, u, 0, 512)
		hub.HandleMessageForTest(c, voiceJoinMsg(chanID))
		if st, err := database.GetVoiceState(context.Background(), u.ID); err != nil || st == nil || st.ChannelID != chanID {
			t.Fatalf("member %d not in channel %d: state=%+v err=%v", i, chanID, st, err)
		}
	}
}

// voiceRoomWarnings returns the voice_room_warning payloads among msgs.
func voiceRoomWarnings(t *testing.T, msgs [][]byte) []map[string]any {
	t.Helper()
	var out []map[string]any
	for _, m := range msgs {
		var env struct {
			Type    string         `json:"type"`
			Payload map[string]any `json:"payload"`
		}
		if err := json.Unmarshal(m, &env); err != nil {
			t.Fatalf("decode frame: %v", err)
		}
		if env.Type == ws.MsgTypeVoiceRoomWarning {
			out = append(out, env.Payload)
		}
	}
	return out
}

// The server-wide room limit refuses a join into a channel that has no limit of its own.
func TestVoiceRoomLimit_ServerLimitRefusesChannelWithoutOwnLimit(t *testing.T) {
	t.Parallel()
	hub, database := newCoverageHub(t)
	setVoiceRoomMaxUsers(t, database, "2")
	chanID := seedVoiceChannel(t, database, "vrl-open")
	joinMembers(t, hub, database, chanID, "vrl-open", 2)

	late := seedVoiceMember(t, database, "vrl-open-late")
	c, send := connectClient(t, hub, late, 0, 64)
	hub.HandleMessageForTest(c, voiceJoinMsg(chanID))
	if code := drainForErrorCode(send, 300*time.Millisecond); code != "CHANNEL_FULL" {
		t.Fatalf("third join error = %q, want CHANNEL_FULL", code)
	}

	// A voice moderator still joins past it, as past a channel's own limit.
	mod := seedVoiceModerator(t, database, "vrl-open-mod")
	mc, msend := connectClient(t, hub, mod, 0, 64)
	joinAndExpectChannel(t, hub, database, mc, msend, mod.ID, chanID)
}

// A channel's own limit above the server-wide one does not lift it: the smaller wins.
func TestVoiceRoomLimit_ChannelLimitCannotExceedServerLimit(t *testing.T) {
	t.Parallel()
	hub, database := newCoverageHub(t)
	setVoiceRoomMaxUsers(t, database, "2")
	chanID := seedVoiceChanMaxUsers(t, database, "vrl-own", 5)
	joinMembers(t, hub, database, chanID, "vrl-own", 2)

	late := seedVoiceMember(t, database, "vrl-own-late")
	c, send := connectClient(t, hub, late, 0, 64)
	hub.HandleMessageForTest(c, voiceJoinMsg(chanID))
	if code := drainForErrorCode(send, 300*time.Millisecond); code != "CHANNEL_FULL" {
		t.Fatalf("third join error = %q, want CHANNEL_FULL", code)
	}
}

// "0" is no server-wide limit, so only the channel's own applies.
func TestVoiceRoomLimit_ZeroIsNoServerLimit(t *testing.T) {
	t.Parallel()
	hub, database := newCoverageHub(t)
	setVoiceRoomMaxUsers(t, database, "0")
	chanID := seedVoiceChannel(t, database, "vrl-zero")
	joinMembers(t, hub, database, chanID, "vrl-zero", 3)
}

// Two joins racing for the last seat: the atomic capacity check admits exactly one.
func TestVoiceRoomLimit_RaceForLastSeatAdmitsOne(t *testing.T) {
	t.Parallel()
	hub, database := newCoverageHub(t)
	setVoiceRoomMaxUsers(t, database, "2")
	chanID := seedVoiceChannel(t, database, "vrl-race")
	joinMembers(t, hub, database, chanID, "vrl-race", 1)

	type racer struct {
		user *db.User
		c    *ws.Client
		send chan []byte
	}
	racers := make([]racer, 2)
	for i := range racers {
		u := seedVoiceMember(t, database, fmt.Sprintf("vrl-race-r%d", i))
		c, send := connectClient(t, hub, u, 0, 256)
		racers[i] = racer{u, c, send}
	}
	var wg sync.WaitGroup
	start := make(chan struct{})
	for _, r := range racers {
		wg.Go(func() {
			<-start
			hub.HandleMessageForTest(r.c, voiceJoinMsg(chanID))
		})
	}
	close(start)
	wg.Wait()

	admitted, full := 0, 0
	for _, r := range racers {
		st, err := database.GetVoiceState(context.Background(), r.user.ID)
		if err == nil && st != nil && st.ChannelID == chanID {
			admitted++
		}
		if hasErrorCode(drainChanTimeout(r.send, 100*time.Millisecond), "CHANNEL_FULL") {
			full++
		}
	}
	if admitted != 1 || full != 1 {
		t.Fatalf("admitted %d, refused full %d; want exactly one of each", admitted, full)
	}
	if n, err := database.CountChannelVoiceUsers(context.Background(), chanID); err != nil || n != 2 {
		t.Fatalf("room holds %d (err %v), want the limit 2", n, err)
	}
}

// At 80% of the server-wide limit online administrators get one voice_room_warning; members get none, and
// the next join inside the cooldown does not repeat it.
func TestVoiceRoomLimit_WarnsAdministratorsOnce(t *testing.T) {
	t.Parallel()
	hub, database := newCoverageHub(t)
	setVoiceRoomMaxUsers(t, database, "5")
	chanID := seedVoiceChannel(t, database, "vrl-warn")

	owner := seedCoverageOwner(t, database, "vrl-warn-owner")
	_, ownerSend := connectClient(t, hub, owner, 0, 512)
	bystander := seedVoiceMember(t, database, "vrl-warn-bystander")
	_, bySend := connectClient(t, hub, bystander, 0, 512)

	joinMembers(t, hub, database, chanID, "vrl-warn-a", 3)
	if got := voiceRoomWarnings(t, drainChanTimeout(ownerSend, 100*time.Millisecond)); len(got) != 0 {
		t.Fatalf("warned below the mark: %v", got)
	}

	joinMembers(t, hub, database, chanID, "vrl-warn-b", 1) // 4 of 5 = 80%
	got := voiceRoomWarnings(t, drainChanTimeout(ownerSend, 200*time.Millisecond))
	if len(got) != 1 {
		t.Fatalf("owner got %d warnings at the mark, want 1", len(got))
	}
	w := got[0]
	if w["channel_id"] != float64(chanID) || w["users"] != float64(4) || w["limit"] != float64(5) ||
		w["measured"] != float64(service.VoiceRoomMaxUsersDefault) {
		t.Errorf("warning payload = %v", w)
	}
	if got := voiceRoomWarnings(t, drainChanTimeout(bySend, 100*time.Millisecond)); len(got) != 0 {
		t.Errorf("a member got the warning: %v", got)
	}

	joinMembers(t, hub, database, chanID, "vrl-warn-c", 1) // 5 of 5, inside the cooldown
	if got := voiceRoomWarnings(t, drainChanTimeout(ownerSend, 100*time.Millisecond)); len(got) != 0 {
		t.Errorf("warned again inside the cooldown: %v", got)
	}
}

// A channel whose own limit sits below the mark never warns, however full it gets.
func TestVoiceRoomLimit_SmallOwnLimitNeverWarns(t *testing.T) {
	t.Parallel()
	hub, database := newCoverageHub(t)
	setVoiceRoomMaxUsers(t, database, "10")
	chanID := seedVoiceChanMaxUsers(t, database, "vrl-small", 3)
	owner := seedCoverageOwner(t, database, "vrl-small-owner")
	_, ownerSend := connectClient(t, hub, owner, 0, 512)

	joinMembers(t, hub, database, chanID, "vrl-small", 3)
	if got := voiceRoomWarnings(t, drainChanTimeout(ownerSend, 100*time.Millisecond)); len(got) != 0 {
		t.Errorf("a full room of 3 below the mark of 8 warned: %v", got)
	}
}

// With no server-wide limit the notice comes at 80% of the measured size and carries limit 0, even in a
// channel whose own limit is far above it, so the app does not call 160 of 500 "close to the limit".
func TestVoiceRoomLimit_NoServerLimitWarnsAtMeasuredSize(t *testing.T) {
	t.Parallel()
	hub, database := newCoverageHub(t)
	setVoiceRoomMaxUsers(t, database, "0")
	chanID := seedVoiceChanMaxUsers(t, database, "vrl-open-big", 500)
	owner := seedCoverageOwner(t, database, "vrl-open-big-owner")
	_, ownerSend := connectClient(t, hub, owner, 0, 4096)

	warnAt := service.VoiceRoomMaxUsersDefault * 8 / 10
	joinMembersQuick(t, hub, database, chanID, "vrl-open-big-a", warnAt-1)
	if got := voiceRoomWarnings(t, drainChanTimeout(ownerSend, 100*time.Millisecond)); len(got) != 0 {
		t.Fatalf("warned below the mark: %v", got)
	}
	joinMembers(t, hub, database, chanID, "vrl-open-big-b", 1)
	got := voiceRoomWarnings(t, drainChanTimeout(ownerSend, 200*time.Millisecond))
	if len(got) != 1 || got[0]["users"] != float64(warnAt) || got[0]["limit"] != float64(0) {
		t.Fatalf("warnings = %v, want one at %d people with limit 0", got, warnAt)
	}
}

// Lowering the limit below a room's size keeps everyone inside and refuses only new joins.
func TestVoiceRoomLimit_LoweredBelowRoomSizeKicksNobody(t *testing.T) {
	t.Parallel()
	hub, database := newCoverageHub(t)
	chanID := seedVoiceChannel(t, database, "vrl-lowered")
	joinMembers(t, hub, database, chanID, "vrl-lowered", 3)
	setVoiceRoomMaxUsers(t, database, "2")

	late := seedVoiceMember(t, database, "vrl-lowered-late")
	c, send := connectClient(t, hub, late, 0, 64)
	hub.HandleMessageForTest(c, voiceJoinMsg(chanID))
	if code := drainForErrorCode(send, 300*time.Millisecond); code != "CHANNEL_FULL" {
		t.Fatalf("join past the lowered limit error = %q, want CHANNEL_FULL", code)
	}
	if n, err := database.CountChannelVoiceUsers(context.Background(), chanID); err != nil || n != 3 {
		t.Fatalf("room holds %d (err %v), want the 3 already inside", n, err)
	}
}
