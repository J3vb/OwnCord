package ws

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/J3vb/OwnCord/Server/db"
)

func holdTopicWindowOpen(t *testing.T) {
	t.Helper()
	saved := topicRateWindow.Load()
	topicRateWindow.Store(int64(time.Hour))
	t.Cleanup(func() { topicRateWindow.Store(saved) })
}

// deliverContentFrames runs n content frames (contentFrame: channel-scoped with
// nsfwChannelID set, as broadcastChannelEvent enqueues them) through the gated
// delivery the dispatch loop uses for a hub without a database (an empty gate
// result).
func deliverContentFrames(h *Hub, channelID int64, n int) {
	for range n {
		h.deliverGated(contentFrame(channelID, "x"), gateResult{})
	}
}

// A content frame the topic limiter sheds consumed no seq, so replay cannot
// carry it: a subscriber that stays connected must see a cseq gap, and a resume
// at or behind it must take the full ready. A subscriber of another channel is
// left alone.
//
//nolint:paralleltest // sets topicRateWindow
func TestTopicShed_ContentFrameMarksSubscribersAndBumpsWatermark(t *testing.T) {
	holdTopicWindowOpen(t)
	h := newEmitTestHub()
	registerEmitTestClient(h, 1, 5)
	registerEmitTestClient(h, 2, 6)

	deliverContentFrames(h, 5, topicRateLimitPerSecond)
	if lossMarked(h, 1) || h.visibilityChangeSeq.Load() != 0 {
		t.Fatal("loss was marked before any frame was shed")
	}

	deliverContentFrames(h, 5, 1)

	if got := h.TopicShedCount(); got != 1 {
		t.Fatalf("TopicShedCount = %d, want 1", got)
	}
	if !lossMarked(h, 1) {
		t.Fatal("a subscriber of the shed channel was not marked for resync")
	}
	if h.presenceResyncPending(2, "") || h.clients[2][0].cseq.lossPending.Load() {
		t.Fatal("a subscriber of another channel was marked")
	}
	if h.visibilityChangeSeq.Load() == 0 || h.visibilityChangeSeq.Load() != h.seq {
		t.Fatalf("watermark = %d, want the current seq %d", h.visibilityChangeSeq.Load(), h.seq)
	}
	h.seqMu.Lock()
	full := h.mustFullResyncAtRegister(1, 99, "x")
	h.seqMu.Unlock()
	if !full {
		t.Fatal("a resume from before the shed must take the full ready")
	}
}

// A metadata shed stays a drop: no watermark, no mark. The limiter key is the
// same for both kinds, so the metadata frame is shed on the first frame past
// the budget.
//
//nolint:paralleltest // sets topicRateWindow
func TestTopicShed_MetadataFrameMarksNobody(t *testing.T) {
	holdTopicWindowOpen(t)
	h := newEmitTestHub()
	registerEmitTestClient(h, 1, 5)

	frame := []byte(`{"type":"chat_deleted","payload":{"id":1,"channel_id":5}}`)
	for range topicRateLimitPerSecond + 1 {
		h.BroadcastToChannel(5, frame)
		drainQueueThroughDispatch(h)
	}
	if got := h.TopicShedCount(); got != 1 {
		t.Fatalf("TopicShedCount = %d, want 1", got)
	}
	if lossMarked(h, 1) || h.presenceResyncPending(1, "") || h.clients[1][0].cseq.lossPending.Load() {
		t.Fatal("a metadata shed marked a subscriber")
	}
	if got := h.LossMarkCount(); got != 0 {
		t.Fatalf("LossMarkCount = %d, want 0", got)
	}
	if h.visibilityChangeSeq.Load() != 0 {
		t.Fatal("a metadata shed moved the watermark")
	}
}

// A content shed on a channel nobody subscribes to has nobody to mark.
//
//nolint:paralleltest // sets topicRateWindow
func TestTopicShed_NoSubscribersMarksNobody(t *testing.T) {
	holdTopicWindowOpen(t)
	h := newEmitTestHub()
	registerEmitTestClient(h, 1, 6)

	deliverContentFrames(h, 5, topicRateLimitPerSecond+1)
	if got := h.TopicShedCount(); got != 1 {
		t.Fatalf("TopicShedCount = %d, want 1", got)
	}
	if lossMarked(h, 1) || h.presenceResyncPending(1, "") {
		t.Fatal("a client outside the shed channel was marked")
	}
	if got := h.LossMarkCount(); got != 0 {
		t.Fatalf("LossMarkCount = %d, want 0", got)
	}
}

type audienceFailingReader struct {
	DispatchReader
	failFor int64
}

func (r audienceFailingReader) GetMemberRoles(ctx context.Context, userID int64) (*db.MemberRoles, error) {
	if userID == r.failFor {
		return nil, errors.New("role lookup down")
	}
	return r.DispatchReader.GetMemberRoles(ctx, userID)
}

// A user whose permission lookup fails is left out of a recipient-addressed
// frame; replay would skip them too, so they are marked and resync at the next
// dispatch. The other users still receive the frame.
func TestChannelReadAudience_UnresolvedUserIsMarkedForResync(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	database := newTeardownTestDB(t)
	chID := mustCreateChannel(t, database, "aud-text", "text")
	var ids [3]int64
	for i, name := range []string{"aud-a", "aud-b", "aud-c"} {
		ids[i] = mustCreateUser(t, database, name, 4)
	}
	h := newTestHub(t, database, nil, nil)
	h.perms = nil // the bare-hub branch reads the Dispatch reader
	h.readers.Dispatch = audienceFailingReader{DispatchReader: h.readers.Dispatch, failFor: ids[2]}
	var sends [3]chan []byte
	for i, id := range ids {
		sends[i] = registerEmitTestClient(h, id, 0)
	}

	audience := h.channelReadAudience(ctx, chID)
	if len(audience) != 2 {
		t.Fatalf("audience = %v, want the two resolvable users", audience)
	}
	h.broadcastChannelScopedTo(chID, []byte(`{"type":"voice_state","payload":{"channel_id":1}}`), audience, 0, "voice")
	drainQueueThroughDispatch(h)
	h.BroadcastToAll([]byte(`{"type":"server_filler"}`))
	drainQueueThroughDispatch(h)

	for i := range 2 {
		if !chanHasFrame(sends[i], "voice_state") {
			t.Fatalf("user %d did not receive the voice_state frame", ids[i])
		}
		if lossMarked(h, ids[i]) {
			t.Fatalf("user %d was marked though it was resolved", ids[i])
		}
	}
	if !lossMarked(h, ids[2]) {
		t.Fatal("the user whose lookup failed was not marked for resync")
	}
}

func chanHasFrame(ch chan []byte, typ string) bool {
	for {
		select {
		case f, ok := <-ch:
			if !ok {
				return false
			}
			if strings.Contains(string(f), typ) {
				return true
			}
		default:
			return false
		}
	}
}

// audienceChannelFailingReader fails the channel-level reads behind a recipients frame's audience.
type audienceChannelFailingReader struct {
	VisibilityReader
	failGetChannel, failParticipants, failIsGroup bool
}

func (r audienceChannelFailingReader) GetChannel(ctx context.Context, id int64) (*db.Channel, error) {
	if r.failGetChannel {
		return nil, errors.New("channel read down")
	}
	return r.VisibilityReader.GetChannel(ctx, id)
}

func (r audienceChannelFailingReader) GetDMParticipantIDs(ctx context.Context, id int64) ([]int64, error) {
	if r.failParticipants {
		return nil, errors.New("participants read down")
	}
	return r.VisibilityReader.GetDMParticipantIDs(ctx, id)
}

func (r audienceChannelFailingReader) IsGroupDM(ctx context.Context, id int64) (bool, error) {
	if r.failIsGroup {
		return false, errors.New("group read down")
	}
	return r.VisibilityReader.IsGroupDM(ctx, id)
}

// settleLossMarks runs a dispatch so pending loss routes are marked on the sockets.
func settleLossMarks(h *Hub) {
	drainQueueThroughDispatch(h)
	h.BroadcastToAll([]byte(`{"type":"server_filler"}`))
	drainQueueThroughDispatch(h)
}

// A channel-level read failure denies the whole audience, so everyone connected is marked for
// resync rather than left with a contiguous cseq past a frame they never got.
func TestChannelReadAudience_ChannelReadFailureMarksEveryoneForResync(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name   string
		dm     bool
		reader audienceChannelFailingReader
	}{
		{name: "channel row", reader: audienceChannelFailingReader{failGetChannel: true}},
		{name: "dm participants", dm: true, reader: audienceChannelFailingReader{failParticipants: true}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			ctx := context.Background()
			database := newTeardownTestDB(t)
			a := mustCreateUser(t, database, "loss-a", 4)
			b := mustCreateUser(t, database, "loss-b", 4)
			chID := mustCreateChannel(t, database, "loss-text", "text")
			if tc.dm {
				dm, _, err := database.GetOrCreateDMChannel(ctx, a, b)
				if err != nil {
					t.Fatalf("GetOrCreateDMChannel: %v", err)
				}
				chID = dm.ID
			}
			h := newTestHub(t, database, nil, nil)
			tc.reader.VisibilityReader = h.readers.Visibility
			h.readers.Visibility = tc.reader
			registerEmitTestClient(h, a, 0)
			registerEmitTestClient(h, b, 0)

			if got := h.channelReadAudience(ctx, chID); len(got) != 0 {
				t.Fatalf("audience = %v, want the deny", got)
			}
			settleLossMarks(h)

			for _, uid := range []int64{a, b} {
				if !lossMarked(h, uid) {
					t.Errorf("user %d was not marked for resync", uid)
				}
			}
		})
	}
}

// filterDMAudience narrows to the subject on a read failure; everyone it drops is marked.
func TestFilterDMAudience_ReadFailureMarksDroppedForResync(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name   string
		reader audienceChannelFailingReader
	}{
		{name: "channel row", reader: audienceChannelFailingReader{failGetChannel: true}},
		{name: "group check", reader: audienceChannelFailingReader{failIsGroup: true}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			ctx := context.Background()
			database := newTeardownTestDB(t)
			a := mustCreateUser(t, database, "dmloss-a", 4)
			b := mustCreateUser(t, database, "dmloss-b", 4)
			dm, _, err := database.GetOrCreateDMChannel(ctx, a, b)
			if err != nil {
				t.Fatalf("GetOrCreateDMChannel: %v", err)
			}
			h := newTestHub(t, database, nil, nil)
			tc.reader.VisibilityReader = h.readers.Visibility
			h.readers.Visibility = tc.reader
			registerEmitTestClient(h, a, 0)
			registerEmitTestClient(h, b, 0)

			if got := h.filterDMAudience(ctx, dm.ID, a, []int64{a, b}); len(got) != 1 || got[0] != a {
				t.Fatalf("audience = %v, want only the subject %d", got, a)
			}
			settleLossMarks(h)

			if !lossMarked(h, b) {
				t.Error("the dropped user was not marked for resync")
			}
			if lossMarked(h, a) {
				t.Error("the subject, who stays in the audience, was marked")
			}
		})
	}
}
