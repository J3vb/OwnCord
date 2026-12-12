package ws_test

import (
	"context"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/J3vb/OwnCord/Server/db"
	"github.com/J3vb/OwnCord/Server/ws"
)

func voiceStatusMsg(channelID int64, status string) []byte {
	return envelope("voice_status_set", map[string]any{"channel_id": channelID, "status": status})
}

// sessionFrames returns every voice_channel_session payload queued on ch.
func sessionFrames(t *testing.T, ch <-chan []byte) []map[string]any {
	t.Helper()
	var out []map[string]any
	for _, m := range drainChan(ch) {
		if extractType(t, m) != "voice_channel_session" {
			continue
		}
		var env struct {
			Payload map[string]any `json:"payload"`
		}
		mustUnmarshal(t, m, &env)
		out = append(out, env.Payload)
	}
	return out
}

func TestVoiceStatus_FirstJoinAnnouncesTheSession_SecondDoesNot(t *testing.T) {
	t.Parallel()
	hub, database := newVoiceHub(t)
	chID := seedVoiceChan(t, database, "vc-session")
	alice := seedVoiceOwner(t, database, "vs-alice")
	bob := seedVoiceOwner(t, database, "vs-bob")
	ca, sendA := connectClient(t, hub, alice, chID, 64)
	cb, sendB := connectClient(t, hub, bob, chID, 64)

	hub.HandleMessageForTest(ca, voiceJoinMsg(chID))
	p := receiveMsgOfType(sendB, "voice_channel_session", waitTimeout)
	if p == nil {
		t.Fatal("bob got no voice_channel_session for alice starting the room")
	}
	if p["started_at_ms"].(float64) <= 0 || p["status"] != "" || p["channel_id"].(float64) != float64(chID) {
		t.Fatalf("session payload = %v", p)
	}
	drainChan(sendA)
	drainChan(sendB)

	hub.HandleMessageForTest(cb, voiceJoinMsg(chID))
	if receiveMsgOfType(sendA, "voice_state", waitTimeout) == nil {
		t.Fatal("alice got no voice_state for bob")
	}
	if got := sessionFrames(t, sendA); len(got) != 0 {
		t.Fatalf("a join into an occupied room re-announced the session: %v", got)
	}
}

func TestVoiceStatus_SetBroadcastsAndClears(t *testing.T) {
	t.Parallel()
	hub, database := newVoiceHub(t)
	chID := seedVoiceChan(t, database, "vc-status")
	alice := seedVoiceOwner(t, database, "st-alice")
	bob := seedVoiceOwner(t, database, "st-bob")
	ca, sendA := connectClient(t, hub, alice, chID, 64)
	_, sendB := connectClient(t, hub, bob, chID, 64)

	hub.HandleMessageForTest(ca, voiceJoinMsg(chID))
	receiveMsgOfType(sendB, "voice_channel_session", waitTimeout)
	drainChan(sendA)

	hub.HandleMessageForTest(ca, voiceStatusMsg(chID, "  Helldivers,   join!  "))
	p := receiveMsgOfType(sendB, "voice_channel_session", waitTimeout)
	if p == nil {
		t.Fatal("bob got no voice_channel_session after the status was set")
	}
	if p["status"] != "Helldivers, join!" || p["status_by"].(float64) != float64(alice.ID) {
		t.Fatalf("payload = %v", p)
	}
	if receiveMsgOfType(sendA, "voice_channel_session", waitTimeout) == nil {
		t.Fatal("the setter did not get its own status back")
	}

	hub.HandleMessageForTest(ca, voiceStatusMsg(chID, ""))
	p = receiveMsgOfType(sendB, "voice_channel_session", waitTimeout)
	if p == nil || p["status"] != "" || p["status_by"].(float64) != 0 {
		t.Fatalf("clear payload = %v", p)
	}
}

// The erasure runner's notice for a status line it cleared reaches the channel's viewers as an
// ordinary voice_channel_session, so the line leaves their list without a reconnect.
func TestVoiceStatus_HubBroadcastsAClearedSession(t *testing.T) {
	t.Parallel()
	hub, database := newVoiceHub(t)
	chID := seedVoiceChan(t, database, "vc-erased-status")
	viewer := seedVoiceOwner(t, database, "erased-viewer")
	_, sendV := connectClient(t, hub, viewer, chID, 64)
	drainChan(sendV)

	hub.BroadcastVoiceChannelSession(context.Background(), db.VoiceChannelSession{ChannelID: chID, StartedAt: "t", Rev: 7})
	p := receiveMsgOfType(sendV, "voice_channel_session", waitTimeout)
	if p == nil {
		t.Fatal("the viewer got no voice_channel_session for the cleared status")
	}
	if p["channel_id"].(float64) != float64(chID) || p["status"] != "" || p["rev"].(float64) != 7 {
		t.Fatalf("payload = %v", p)
	}
}

// The erasure runner's notice for a join-to-create room it renamed reaches the channel's viewers as a
// channel_update read from the row as it now stands.
func TestHub_BroadcastChannelUpdateByIDSendsTheStoredRow(t *testing.T) {
	t.Parallel()
	hub, database := newVoiceHub(t)
	chID := seedVoiceChan(t, database, "vc-renamed-room")
	viewer := seedVoiceOwner(t, database, "renamed-viewer")
	_, sendV := connectClient(t, hub, viewer, chID, 64)
	drainChan(sendV)
	if _, err := database.ExecContext(context.Background(), `UPDATE channels SET name = 'Voice room' WHERE id = ?`, chID); err != nil {
		t.Fatalf("rename: %v", err)
	}

	hub.BroadcastChannelUpdateByID(context.Background(), chID)
	p := receiveMsgOfType(sendV, "channel_update", waitTimeout)
	if p == nil {
		t.Fatal("the viewer got no channel_update for the renamed room")
	}
	if p["id"].(float64) != float64(chID) || p["name"] != "Voice room" {
		t.Fatalf("payload = %v", p)
	}
	// A channel that is gone sends nothing.
	hub.BroadcastChannelUpdateByID(context.Background(), chID+1000)
	if p := receiveMsgOfType(sendV, "channel_update", 100*time.Millisecond); p != nil {
		t.Fatalf("a missing channel sent %v", p)
	}
}

func TestVoiceStatus_Refusals(t *testing.T) {
	t.Parallel()
	hub, database := newVoiceHub(t)
	chID := seedVoiceChan(t, database, "vc-refuse")
	otherID := seedVoiceChan(t, database, "vc-refuse-other")
	alice := seedVoiceOwner(t, database, "rf-alice")
	ca, sendA := connectClient(t, hub, alice, chID, 64)

	expect := func(msg []byte, code string) {
		t.Helper()
		drainChan(sendA)
		hub.HandleMessageForTest(ca, msg)
		for _, m := range drainChan(sendA) {
			if extractCode(t, m) == code {
				return
			}
		}
		t.Fatalf("no %s error for %s", code, msg)
	}

	expect(voiceStatusMsg(chID, "not in voice"), "VOICE_ERROR")
	hub.HandleMessageForTest(ca, voiceJoinMsg(chID))
	expect(voiceStatusMsg(otherID, "other room"), "VOICE_ERROR")
	expect(voiceStatusMsg(chID, strings.Repeat("x", 129)), "BAD_REQUEST")
	expect(voiceStatusMsg(chID, "bell\u0007here"), "BAD_REQUEST")

	sess, err := database.GetVoiceChannelSession(context.Background(), chID)
	if err != nil || sess == nil || sess.Status != "" {
		t.Fatalf("a refused set changed the session: %+v, %v", sess, err)
	}
}

// Edge case 1 of the plan: two people set the status at the same moment. Broadcasts may arrive in any
// order, so every client keeps the frame with the highest rev; that frame must match the database.
func TestVoiceStatus_ConcurrentSetsConvergeOnTheHighestRev(t *testing.T) {
	t.Parallel()
	hub, database := newVoiceHub(t)
	chID := seedVoiceChan(t, database, "vc-race")
	alice := seedVoiceOwner(t, database, "race-alice")
	bob := seedVoiceOwner(t, database, "race-bob")
	watcher := seedVoiceOwner(t, database, "race-watch")
	ca, _ := connectClient(t, hub, alice, chID, 128)
	cb, _ := connectClient(t, hub, bob, chID, 128)
	_, sendW := connectClient(t, hub, watcher, chID, 128)

	hub.HandleMessageForTest(ca, voiceJoinMsg(chID))
	hub.HandleMessageForTest(cb, voiceJoinMsg(chID))
	receiveMsgOfType(sendW, "voice_channel_session", waitTimeout)

	var wg sync.WaitGroup
	for _, c := range []*ws.Client{ca, cb} {
		for i := range 3 {
			wg.Add(1)
			go func(c *ws.Client, i int) {
				defer wg.Done()
				hub.HandleMessageForTest(c, voiceStatusMsg(chID, strings.Repeat("ab", i+1)+"!"))
			}(c, i)
		}
	}
	wg.Wait()

	var best map[string]any
	for range 6 {
		p := receiveMsgOfType(sendW, "voice_channel_session", waitTimeout)
		if p == nil {
			t.Fatal("fewer voice_channel_session frames than sets")
		}
		if best == nil || p["rev"].(float64) > best["rev"].(float64) {
			best = p
		}
	}
	sess, err := database.GetVoiceChannelSession(context.Background(), chID)
	if err != nil || sess == nil {
		t.Fatalf("GetVoiceChannelSession: %+v, %v", sess, err)
	}
	if best["status"] != sess.Status || int64(best["rev"].(float64)) != sess.Rev {
		t.Fatalf("highest-rev frame %v does not match the database %+v", best, sess)
	}
}

func TestVoiceStatus_ReadyListsOccupiedChannelSessions(t *testing.T) {
	t.Parallel()
	hub, database := newVoiceHub(t)
	chID := seedVoiceChan(t, database, "vc-ready")
	emptyID := seedVoiceChan(t, database, "vc-ready-empty")
	alice := seedVoiceOwner(t, database, "rd-alice")
	ca, _ := connectClient(t, hub, alice, chID, 64)
	hub.HandleMessageForTest(ca, voiceJoinMsg(chID))
	hub.HandleMessageForTest(ca, voiceStatusMsg(chID, "ready check"))
	hub.HandleMessageForTest(ca, voiceJoinMsg(emptyID))
	hub.HandleMessageForTest(ca, voiceJoinMsg(chID))

	role, err := database.GetRoleByID(context.Background(), 1)
	if err != nil {
		t.Fatalf("GetRoleByID: %v", err)
	}
	raw, err := hub.BuildReadyWithRoleForTest(database, alice.ID, role)
	if err != nil {
		t.Fatalf("ready: %v", err)
	}
	var env struct {
		Payload struct {
			Sessions []map[string]any `json:"voice_channel_sessions"`
		} `json:"payload"`
	}
	mustUnmarshal(t, raw, &env)
	if len(env.Payload.Sessions) != 1 || env.Payload.Sessions[0]["channel_id"].(float64) != float64(chID) {
		t.Fatalf("voice_channel_sessions = %v, want only channel %d", env.Payload.Sessions, chID)
	}
	if env.Payload.Sessions[0]["status"] != "" {
		t.Fatalf("the channel emptied (alice left for another room) yet kept its status: %v", env.Payload.Sessions[0])
	}
}

// A session whose starting join is gone (it failed after the reset, or left before announcing) is announced
// by the next join, so no viewer is left with an occupied channel and no timer.
func TestVoiceStatus_JoinAnnouncesASessionNobodyHoldsTheStartOf(t *testing.T) {
	t.Parallel()
	hub, database := newVoiceHub(t)
	chID := seedVoiceChan(t, database, "vc-orphan")
	alice := seedVoiceOwner(t, database, "or-alice")
	bob := seedVoiceOwner(t, database, "or-bob")
	ca, sendA := connectClient(t, hub, alice, chID, 64)
	cb, _ := connectClient(t, hub, bob, chID, 64)

	hub.HandleMessageForTest(ca, voiceJoinMsg(chID))
	if receiveMsgOfType(sendA, "voice_channel_session", waitTimeout) == nil {
		t.Fatal("alice got no session for her own start")
	}
	if _, err := database.ExecContext(context.Background(),
		`UPDATE voice_channel_sessions SET started_at = '2026-01-01T00:00:00.000000000Z-00000000000000000001', rev = rev + 1 WHERE channel_id = ?`,
		chID); err != nil {
		t.Fatalf("orphan the start: %v", err)
	}
	drainChan(sendA)

	hub.HandleMessageForTest(cb, voiceJoinMsg(chID))
	p := receiveMsgOfType(sendA, "voice_channel_session", waitTimeout)
	if p == nil {
		t.Fatal("the next join did not announce a session nobody holds the start of")
	}
	if p["rev"].(float64) != 2 {
		t.Fatalf("payload = %v, want the orphaned session at rev 2", p)
	}
}

// Two first joins can race so that the second reads the roster while the first is still in it, and the
// first is then rolled back or superseded before it announces the session: nobody has. The starting
// join's row going away while others remain announces it then; a session that already went out is not
// repeated, and an emptied channel announces nothing.
func TestVoiceStatus_StarterLeavingAnnouncesASessionNobodyAnnounced(t *testing.T) {
	t.Parallel()
	hub, database := newVoiceHub(t)
	chID := seedVoiceChan(t, database, "vc-starter-left")
	alice := seedVoiceOwner(t, database, "sl-alice")
	bob := seedVoiceOwner(t, database, "sl-bob")
	ca, sendA := connectClient(t, hub, alice, chID, 64)
	cb, sendB := connectClient(t, hub, bob, chID, 64)
	settle := func() {
		t.Helper()
		time.Sleep(50 * time.Millisecond)
		drainChan(sendA)
		drainChan(sendB)
	}
	leave := func(c *ws.Client, watcher <-chan []byte) {
		t.Helper()
		hub.HandleMessageForTest(c, voiceLeaveMsg())
		if receiveMsgOfType(watcher, "voice_leave", waitTimeout) == nil {
			t.Fatal("no voice_leave for the leaver")
		}
		time.Sleep(50 * time.Millisecond)
	}

	// Announced as usual: the starter leaving repeats nothing.
	hub.HandleMessageForTest(ca, voiceJoinMsg(chID))
	hub.HandleMessageForTest(cb, voiceJoinMsg(chID))
	if receiveMsgOfType(sendA, "voice_state", waitTimeout) == nil {
		t.Fatal("alice got no voice_state")
	}
	settle()
	leave(ca, sendA)
	if got := sessionFrames(t, sendB); len(got) != 0 {
		t.Fatalf("an announced session was announced again: %v", got)
	}
	leave(cb, sendA)
	settle()

	// Never announced: the starter leaving with bob still in announces it, once.
	hub.HandleMessageForTest(ca, voiceJoinMsg(chID))
	hub.HandleMessageForTest(cb, voiceJoinMsg(chID))
	if receiveMsgOfType(sendA, "voice_state", waitTimeout) == nil {
		t.Fatal("alice got no voice_state")
	}
	settle()
	ws.ForgetAnnouncedVoiceSessionForTest(hub, chID)
	hub.HandleMessageForTest(ca, voiceLeaveMsg())
	p := receiveMsgOfType(sendB, "voice_channel_session", waitTimeout)
	if p == nil {
		t.Fatal("the starter leaving with bob still in did not announce the session")
	}
	if p["rev"].(float64) != 2 || p["channel_id"].(float64) != float64(chID) {
		t.Fatalf("payload = %v, want the second session at rev 2", p)
	}
	leave(cb, sendA)
	settle()

	// Never announced, but nobody is left: nothing goes out.
	hub.HandleMessageForTest(ca, voiceJoinMsg(chID))
	if receiveMsgOfType(sendB, "voice_state", waitTimeout) == nil {
		t.Fatal("bob got no voice_state for alice")
	}
	settle()
	ws.ForgetAnnouncedVoiceSessionForTest(hub, chID)
	leave(ca, sendB)
	if got := sessionFrames(t, sendB); len(got) != 0 {
		t.Fatalf("an emptied channel announced its session: %v", got)
	}
}
