package ws

import (
	"context"
	"testing"
	"time"

	"github.com/J3vb/OwnCord/Server/auth"
	"github.com/J3vb/OwnCord/Server/db"
	"github.com/J3vb/OwnCord/Server/service"
)

// newMemberWaitHubFixture: an open-mode server, a fresh plain member with a registered live client, one text
// channel, and a running hub wired as the settings service's notifier.
func newMemberWaitHubFixture(t *testing.T) (h *Hub, svc *service.Services, send chan []byte, chID, userID int64) {
	t.Helper()
	database, _ := applyTimeoutMuteTestDB(t)
	if err := database.SetSetting(context.Background(), "registration_mode", "open"); err != nil {
		t.Fatalf("SetSetting: %v", err)
	}
	chID = mustCreateChannel(t, database, "wait-text", "text")
	userID = mustCreateUser(t, database, "wait-newbie", 4)
	limiter := auth.NewRateLimiter()
	svc = service.New(database, limiter)
	h = newTestHub(t, database, limiter, svc)
	svc.Settings.SetPermissionNotifier(h)
	send = registerEmitTestClient(h, userID, 0)
	h.clients[userID][0].user = &db.User{ID: userID, Username: "wait-newbie"} // the role refresh skips a client with no user
	go h.Run()
	t.Cleanup(h.Stop)
	return h, svc, send, chID, userID
}

// Turning the wait off re-sends a waiting member's can_send without a reconnect.
func TestNewMemberWait_SettingSavePushesCanSend(t *testing.T) {
	t.Parallel()
	h, svc, send, chID, userID := newMemberWaitHubFixture(t)
	h.RefreshUserChannels(userID)
	if waitCanSend(t, send, chID, time.Second) {
		t.Fatal("can_send = true during the new-member wait, want false")
	}
	if _, err := svc.Settings.Patch(context.Background(), 1, map[string]string{service.NewMemberWaitKey: "0"}); err != nil {
		t.Fatalf("Patch: %v", err)
	}
	if !waitCanSend(t, send, chID, 3*time.Second) {
		t.Fatal("can_send = false after the wait was turned off, want true")
	}
}

// The timer ready arms at the wait's end re-sends can_send once it fires.
func TestNewMemberWait_EndTimerPushesCanSend(t *testing.T) {
	t.Parallel()
	h, svc, send, chID, userID := newMemberWaitHubFixture(t)
	// The wait is over by the time the timer fires (here: turned off, standing in for the clock).
	if _, err := svc.Settings.Patch(context.Background(), 1, map[string]string{service.NewMemberWaitKey: "0"}); err != nil {
		t.Fatalf("Patch: %v", err)
	}
	time.Sleep(300 * time.Millisecond) // let the save's refresh land first
	drain(send)
	h.scheduleNewMemberWaitRefresh(userID, time.Now().Add(100*time.Millisecond))
	if !waitCanSend(t, send, chID, 4*time.Second) {
		t.Fatal("can_send = false after the wait's end timer fired, want true")
	}
}

// Turning the wait on while a young member is connected arms the end timer from the refresh, and re-arming
// for the same end keeps one timer per member.
func TestNewMemberWait_RefreshArmsOneTimerPerMember(t *testing.T) {
	t.Parallel()
	h, svc, send, chID, userID := newMemberWaitHubFixture(t)
	if _, err := svc.Settings.Patch(context.Background(), 1, map[string]string{service.NewMemberWaitKey: "0"}); err != nil {
		t.Fatalf("Patch: %v", err)
	}
	if _, err := svc.Settings.Patch(context.Background(), 1, map[string]string{service.NewMemberWaitKey: "30"}); err != nil {
		t.Fatalf("Patch: %v", err)
	}
	deadline := time.Now().Add(3 * time.Second)
	for {
		if v, ok := h.waitTimers.Load(userID); ok {
			if left := time.Until(v.(*waitTimer).until); left < 29*time.Minute {
				t.Fatalf("timer ends in %v, want about 30 minutes", left)
			}
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("no wait timer armed after the wait was turned on")
		}
		time.Sleep(20 * time.Millisecond)
	}
	if waitCanSend(t, send, chID, 3*time.Second) {
		// The first frame may predate the second save; the last one must lock the composer.
		if waitCanSend(t, send, chID, 3*time.Second) {
			t.Fatal("can_send = true after the wait was turned on, want false")
		}
	}
	first, _ := h.waitTimers.Load(userID)
	h.RefreshUserChannels(userID)
	if again, _ := h.waitTimers.Load(userID); again != first {
		t.Fatal("a refresh for the same wait end replaced the timer")
	}
}
