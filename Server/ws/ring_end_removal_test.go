package ws

import (
	"context"
	"fmt"
	"slices"
	"testing"

	"github.com/J3vb/OwnCord/Server/auth"
	"github.com/J3vb/OwnCord/Server/service"
	"github.com/J3vb/OwnCord/Server/syncutil"
)

// leftRecorder is a RingPusher that records only RingLeft calls and sends nothing.
type leftRecorder struct {
	mu   syncutil.Mutex
	left []string
}

func (r *leftRecorder) RingStarted(int64, int64, []int64) service.RingPush { return service.RingPush{} }
func (r *leftRecorder) RingAnswered(int64, int64) service.RingPush         { return service.RingPush{} }
func (r *leftRecorder) SendRing(context.Context, service.RingPush)         {}
func (r *leftRecorder) RingLeft(channelID, userID int64) service.RingPush {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.left = append(r.left, fmt.Sprintf("left %d by %d", channelID, userID))
	return service.RingPush{}
}

func (r *leftRecorder) require(t *testing.T, want ...string) {
	t.Helper()
	r.mu.Lock()
	got := slices.Clone(r.left)
	r.mu.Unlock()
	if !slices.Equal(got, want) {
		t.Errorf("RingLeft calls = %q, want %q", got, want)
	}
}

// Every path that removes a caller's voice membership ends their ring, not only an explicit leave.
func TestRingLeft_EveryRemovalPathEndsTheRing(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name   string
		remove func(h *Hub, uid, chID int64, joinedAt string)
	}{
		{
			name: "fresh connect cleanup",
			remove: func(h *Hub, uid, chID int64, joinedAt string) {
				vs, err := h.voice.State(context.Background(), uid)
				if err != nil || vs == nil {
					t.Fatalf("State: %v", err)
				}
				h.freshConnectCleanStaleVoiceTest(context.Background(), NewTestClient(h, uid, make(chan []byte, 32)), vs)
			},
		},
		{
			name: "webhook, live slot matched",
			remove: func(h *Hub, uid, chID int64, joinedAt string) {
				c := NewTestClient(h, uid, make(chan []byte, 32))
				c.voice.setState(chID, joinedAt)
				h.mu.Lock()
				h.clients[uid] = []*Client{c}
				h.mu.Unlock()
				h.HandleWebhookParticipantLeftForTest(uid, chID, joinedAt)
			},
		},
		{
			name: "webhook, row only",
			remove: func(h *Hub, uid, chID int64, joinedAt string) {
				h.HandleWebhookParticipantLeftForTest(uid, chID, joinedAt)
			},
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			database := newHarvestVoiceDB(t)
			uid := seedHarvestVoiceUser(t, database, "ring-caller")
			chID := mustCreateVoiceChannel(t, database, "ring-room")
			mustJoinVoice(t, database, uid, chID)
			vs, err := database.GetVoiceState(context.Background(), uid)
			if err != nil || vs == nil {
				t.Fatalf("GetVoiceState: %v", err)
			}
			h := newTestHub(t, database, auth.NewRateLimiter(), nil)
			rec := &leftRecorder{}
			h.SetRingPusher(rec)

			tc.remove(h, uid, chID, vs.JoinedAt)

			if row, err := database.GetVoiceState(context.Background(), uid); err != nil || row != nil {
				t.Fatalf("row after removal = %+v (%v), want gone", row, err)
			}
			rec.require(t, fmt.Sprintf("left %d by %d", chID, uid))
		})
	}
}
