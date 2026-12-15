package ws

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"sync/atomic"
	"testing"
	"time"
)

func setReplayPurgeBeforeDelete(t *testing.T, hook func()) {
	t.Helper()
	replayPurgeBeforeDelete = hook
	t.Cleanup(func() { replayPurgeBeforeDelete = nil })
}

// The persisted-row delete runs after the purge has released seqMu, so live
// delivery carries on while it runs; a cold-tier read during it fails fast,
// so a resume takes the full ready instead of reading rows the ring has
// dropped but the database still holds (2A-7).
//
//nolint:paralleltest // sets replayPurgeBeforeDelete
func TestPurgeReplay_DeleteRunsOutsideSeqMuAndFailsColdReads(t *testing.T) {
	ctx := context.Background()
	database := newTeardownTestDB(t)
	h := newTestHubWith(t, HubOptions{DB: database})
	h.SetEventStore(database)
	store := *h.events.eventStore.Load()

	delivered := make(chan uint64, 1)
	setReplayPurgeBeforeDelete(t, func() {
		//nolint:contextcheck // deliverBroadcast runs on the dispatch goroutine and takes no context by design.
		go func() {
			delivered <- sequenceFiller(h)
		}()
		select {
		case seq := <-delivered:
			if seq != 1 {
				t.Error("a broadcast during the delete was not sequenced")
			}
		case <-time.After(5 * time.Second):
			t.Error("a broadcast could not be sequenced while the purge deleted rows: seqMu is still held")
		}
		// From another goroutine, as a resume would; the purge's own
		// goroutine holds the lock for writing.
		errs := make(chan [3]error, 1)
		go func() {
			var e [3]error
			_, e[0] = store.GetEventsSince(ctx, 0, 10)
			_, e[1] = store.GetEventsSinceForChannels(ctx, 0, []int64{1}, 10)
			_, e[2] = store.CountEventsInRange(ctx, 0, 10)
			errs <- e
		}()
		for i, err := range <-errs {
			if !errors.Is(err, errReplayPurgeInProgress) {
				t.Errorf("cold read %d during the purge: err = %v, want errReplayPurgeInProgress", i, err)
			}
		}
	})

	if err := h.PurgeUserFromReplay(ctx, 42); err != nil {
		t.Fatalf("PurgeUserFromReplay: %v", err)
	}
	if _, err := store.GetEventsSince(ctx, 0, 10); err != nil {
		t.Fatalf("GetEventsSince after the purge: %v", err)
	}
}

// A purge that drops the ring's copies but fails to delete the rows keeps
// cold-tier reads off until a retry of it succeeds.
//
//nolint:paralleltest // sets replayPurgeBeforeDelete
func TestPurgeReplay_FailedDeleteKeepsColdReadsOffUntilRetried(t *testing.T) {
	database := newTeardownTestDB(t)
	h := newTestHubWith(t, HubOptions{DB: database})
	h.SetEventStore(database)
	store := *h.events.eventStore.Load()

	ctx, cancel := context.WithCancel(context.Background())
	setReplayPurgeBeforeDelete(t, cancel)
	if err := h.PurgeUserFromReplay(ctx, 42); err == nil {
		t.Fatal("PurgeUserFromReplay with a context canceled before the delete: want an error")
	}
	replayPurgeBeforeDelete = nil
	if _, err := store.GetEventsSince(context.Background(), 0, 10); !errors.Is(err, errReplayPurgeInProgress) {
		t.Fatalf("cold read after a failed purge: err = %v, want errReplayPurgeInProgress", err)
	}
	if err := h.PurgeMessagesFromReplay(context.Background(), []int64{9}); err != nil {
		t.Fatal(err)
	}
	if _, err := store.GetEventsSince(context.Background(), 0, 10); !errors.Is(err, errReplayPurgeInProgress) {
		t.Fatal("another purge succeeding turned cold reads back on while the failed one is unfinished")
	}
	if err := h.PurgeUserFromReplay(context.Background(), 42); err != nil {
		t.Fatalf("retry: %v", err)
	}
	if _, err := store.GetEventsSince(context.Background(), 0, 10); err != nil {
		t.Fatalf("cold read after the retry succeeded: %v", err)
	}
}

// A purge waiting behind a cold read returns when its context ends, and
// turns new cold reads away while it waits.
func TestPurgeReplay_LockHonorsContext(t *testing.T) {
	t.Parallel()
	h := newTestHubWith(t, HubOptions{DB: newTeardownTestDB(t)})
	h.tombstones.mu.RLock()
	released := false
	defer func() {
		if !released {
			h.tombstones.mu.RUnlock()
		}
	}()

	ctx, cancel := context.WithTimeout(context.Background(), 100*time.Millisecond)
	defer cancel()
	done := make(chan error, 1)
	go func() { done <- h.PurgeUserFromReplay(ctx, 42) }()

	deadline := time.Now().Add(5 * time.Second)
	for h.tombstones.waiting.Load() == 0 && time.Now().Before(deadline) {
		time.Sleep(time.Millisecond)
	}
	if h.tombstones.tryColdRead() {
		h.tombstones.mu.RUnlock()
		t.Error("a cold read started while a purge was waiting for the lock")
	}
	select {
	case err := <-done:
		if !errors.Is(err, context.DeadlineExceeded) {
			t.Fatalf("err = %v, want context.DeadlineExceeded", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("the purge kept waiting for the lock after its context ended")
	}
	h.tombstones.mu.RUnlock()
	released = true
	if !h.tombstones.tryColdRead() {
		t.Fatal("cold reads stayed off after a purge gave up before changing anything")
	}
	h.tombstones.mu.RUnlock()
}

// sequenceFiller delivers one frame and returns how many seqs it took.
func sequenceFiller(h *Hub) uint64 {
	before := atomic.LoadUint64(&h.seq)
	h.deliverBroadcast(broadcastMsg{msg: []byte(`{"type":"server_filler"}`)})
	return atomic.LoadUint64(&h.seq) - before
}

func chatEditedFrame(messageID int64) []byte {
	b, _ := json.Marshal(map[string]any{
		"type":    MsgTypeChatEdited,
		"payload": map[string]any{"message_id": messageID, "channel_id": 5, "content": "late"},
	})
	return b
}

func droppedByTombstones(h *Hub, msg []byte) bool {
	h.seqMu.Lock()
	defer h.seqMu.Unlock()
	return h.dropsForTombstones(msg)
}

// Each retention batch adds to the message tombstones instead of replacing
// them: a late frame about a message from an earlier batch is still dropped.
func TestTombstones_MessageBatchesAccumulate(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	h := newTestHubWith(t, HubOptions{DB: newTeardownTestDB(t)})
	if err := h.PurgeMessagesFromReplay(ctx, []int64{101}); err != nil {
		t.Fatal(err)
	}
	if err := h.PurgeMessagesFromReplay(ctx, []int64{202}); err != nil {
		t.Fatal(err)
	}
	for _, id := range []int64{101, 202} {
		if !droppedByTombstones(h, chatEditedFrame(id)) {
			t.Errorf("a late chat_edited for swept message %d was not dropped", id)
		}
	}
	if droppedByTombstones(h, chatEditedFrame(303)) {
		t.Error("a frame about a message no sweep removed was dropped")
	}
}

// A tombstone expires only once it is both older than tombstoneMinAge and
// further behind the current seq than the ring and cold tier can replay.
func TestTombstones_ExpireOnlyPastAgeAndReplayHorizon(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	h := newTestHubWith(t, HubOptions{DB: newTeardownTestDB(t)})
	now := time.Date(2026, 10, 14, 12, 0, 0, 0, time.UTC)
	h.tombstones.now = func() time.Time { return now }
	if err := h.PurgeUserFromReplay(ctx, 7); err != nil {
		t.Fatal(err)
	}
	if err := h.PurgeMessagesFromReplay(ctx, []int64{9}); err != nil {
		t.Fatal(err)
	}
	horizon := uint64(h.replayBuf.size + h.maxColdReplayLimit())
	base := atomic.LoadUint64(&h.seq)
	kept := func(label string) {
		t.Helper()
		if !h.tombstones.erased(7) || len(h.tombstones.messages) != 1 {
			t.Fatalf("%s: tombstones expired too early", label)
		}
	}

	now = now.Add(2 * tombstoneMinAge)
	h.expireReplayTombstones()
	kept("old but within the replay horizon")

	now = now.Add(-2 * tombstoneMinAge)
	atomic.StoreUint64(&h.seq, base+horizon+1)
	h.expireReplayTombstones()
	kept("past the horizon but young")

	now = now.Add(2 * tombstoneMinAge)
	h.expireReplayTombstones()
	if h.tombstones.erased(7) || len(h.tombstones.messages) != 0 {
		t.Fatal("tombstones past both the age and the replay horizon were kept")
	}
}

// Expiring an old batch keeps an id a later batch installed again.
func TestTombstones_ExpireKeepsReinstalledIDs(t *testing.T) {
	t.Parallel()
	var ts replayPurgeState
	now := time.Date(2026, 10, 14, 12, 0, 0, 0, time.UTC)
	ts.now = func() time.Time { return now }
	ts.add(&ts.messages, 1, 5, 6)
	now = now.Add(2 * tombstoneMinAge)
	ts.add(&ts.messages, 100, 6)
	if n := ts.expire(50, 10); n != 1 {
		t.Fatalf("expired %d ids, want 1", n)
	}
	if _, ok := ts.messages[6]; !ok {
		t.Fatal("an id a later batch reinstalled was expired with the older batch")
	}
	if _, ok := ts.messages[5]; ok {
		t.Fatal("an id only the expired batch held was kept")
	}
	if len(ts.batches) != 1 || ts.batches[0].seq != 100 {
		t.Fatalf("batches = %+v, want only the seq-100 batch", ts.batches)
	}
}

// A field of an unexpected JSON type does not hide the ids in other fields.
func TestParseFrameRefs_TolerantOfOddFieldTypes(t *testing.T) {
	t.Parallel()
	users := map[int64]uint64{7: 0}
	for _, tc := range []struct {
		name  string
		frame string
		want  bool
	}{
		{"clean", `{"type":"chat_message","payload":{"id":1,"user":{"id":7}}}`, true},
		{"string mentions", `{"type":"chat_message","payload":{"id":1,"mentions":"x","user":{"id":7}}}`, true},
		{"string id", `{"type":"chat_message","payload":{"id":"1","user_id":7}}`, true},
		{"not json", `{"type":`, false},
		{"other user", `{"type":"chat_message","payload":{"id":1,"user":{"id":8}}}`, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			refs, ok := parseFrameRefs([]byte(tc.frame))
			_, hit := refs.userIn(users)
			if got := ok && hit; got != tc.want {
				t.Fatalf("names erased user = %v, want %v", got, tc.want)
			}
		})
	}
}

// One frame is parsed once, so its cost does not grow with the number of
// erased users.
func BenchmarkDeliverBroadcast_ErasedUsers(b *testing.B) {
	frame := []byte(`{"type":"chat_message","payload":{"id":1,"channel_id":5,"user":{"id":3},"content":"hi","mentions":[4,5]}}`)
	for _, n := range []int{0, 10, 100} {
		b.Run(fmt.Sprintf("erased=%d", n), func(b *testing.B) {
			h := newEmitTestHub()
			for i := range n {
				h.tombstones.add(&h.tombstones.users, 0, int64(1000+i))
			}
			b.ResetTimer()
			for b.Loop() {
				h.deliverBroadcast(broadcastMsg{channelID: 5, msg: frame})
			}
		})
	}
}

func callFrame(authorID int64, participants ...int64) []byte {
	b, _ := json.Marshal(map[string]any{
		"type": MsgTypeChatMessage,
		"payload": map[string]any{
			"id": 9, "channel_id": 5, "user": map[string]any{"id": authorID}, "kind": "call",
			"call": map[string]any{"started_at": "2026-10-16 10:00:00", "ended_at": nil, "participants": participants},
		},
	})
	return b
}

// A call log row names its participants, so a late frame that lists an erased
// user is dropped even though they did not author it.
func TestTombstone_DropsFrameNamingErasedCallParticipant(t *testing.T) {
	t.Parallel()
	h := newTestHubWith(t, HubOptions{DB: newTeardownTestDB(t)})
	if err := h.PurgeUserFromReplay(context.Background(), 42); err != nil {
		t.Fatal(err)
	}
	if !droppedByTombstones(h, callFrame(7, 7, 42)) {
		t.Error("a call frame listing the erased user was not dropped")
	}
	if droppedByTombstones(h, callFrame(7, 7, 8)) {
		t.Error("a call frame that does not name the erased user was dropped")
	}
}

func groupAddFrame(authorID, targetID int64) []byte {
	b, _ := json.Marshal(map[string]any{
		"type": MsgTypeChatMessage,
		"payload": map[string]any{
			"id": 10, "channel_id": 5, "user": map[string]any{"id": authorID}, "kind": "group_add",
			"group_event": map[string]any{"target_user_id": targetID},
		},
	})
	return b
}

// A group add or remove row names its target, so a late frame that names an
// erased user is dropped even though they did not author it.
func TestTombstone_DropsFrameNamingErasedGroupTarget(t *testing.T) {
	t.Parallel()
	h := newTestHubWith(t, HubOptions{DB: newTeardownTestDB(t)})
	if err := h.PurgeUserFromReplay(context.Background(), 42); err != nil {
		t.Fatal(err)
	}
	if !droppedByTombstones(h, groupAddFrame(7, 42)) {
		t.Error("a group_add frame naming the erased user was not dropped")
	}
	if droppedByTombstones(h, groupAddFrame(7, 8)) {
		t.Error("a group_add frame that does not name the erased user was dropped")
	}
}

// An ordinary chat frame is parsed for tombstoned ids before seqMu is taken, so
// the sequencing lock is held for set lookups only.
func TestTombstones_OrdinaryFrameIsNotParsedUnderSeqMu(t *testing.T) {
	t.Parallel()
	h := newEmitTestHub()
	h.seqMu.Lock()
	h.tombstones.add(&h.tombstones.users, 0, 1000)
	h.seqMu.Unlock()

	before := h.tombstones.lockedParses.Load()
	for range 5 {
		h.deliverBroadcast(broadcastMsg{channelID: 5, msg: []byte(`{"type":"chat_message","payload":{"id":1,"user":{"id":3}}}`)})
	}
	if got := h.tombstones.lockedParses.Load() - before; got != 0 {
		t.Fatalf("frames parsed under seqMu = %d, want 0", got)
	}
	if atomic.LoadUint64(&h.seq) != 5 {
		t.Fatalf("seq = %d, want 5 frames sequenced", atomic.LoadUint64(&h.seq))
	}
	// A frame naming the erased user is still dropped by the pre-lock parse.
	h.deliverBroadcast(broadcastMsg{channelID: 5, msg: []byte(`{"type":"chat_message","payload":{"id":2,"user":{"id":1000}}}`)})
	if atomic.LoadUint64(&h.seq) != 5 {
		t.Fatal("a frame naming an erased user was sequenced")
	}
}

// The live count follows add and expire.
func TestTombstones_LiveCountFollowsBatches(t *testing.T) {
	t.Parallel()
	h := newEmitTestHub()
	now := time.Now()
	h.tombstones.now = func() time.Time { return now }
	h.seqMu.Lock()
	h.tombstones.add(&h.tombstones.users, 1, 7)
	h.tombstones.add(&h.tombstones.messages, 2, 9)
	h.seqMu.Unlock()
	if got := h.tombstones.live.Load(); got != 2 {
		t.Fatalf("live = %d, want 2", got)
	}
	now = now.Add(2 * tombstoneMinAge)
	h.seqMu.Lock()
	h.tombstones.expire(1<<20, 0)
	h.seqMu.Unlock()
	if got := h.tombstones.live.Load(); got != 0 {
		t.Fatalf("live after expiry = %d, want 0", got)
	}
}

// A tombstone installed after deliverGated's lock-free check and before it takes
// seqMu still drops the frame: the lock re-checks and parses there.
//
//nolint:paralleltest // sets deliverGatedBeforeSeqMuHook
func TestTombstones_InstalledAfterLockFreeCheckStillDrops(t *testing.T) {
	h := newEmitTestHub()
	deliverGatedBeforeSeqMuHook = func() {
		h.seqMu.Lock()
		h.tombstones.add(&h.tombstones.users, 0, 1000)
		h.seqMu.Unlock()
	}
	t.Cleanup(func() { deliverGatedBeforeSeqMuHook = nil })

	h.deliverBroadcast(broadcastMsg{channelID: 5, msg: []byte(`{"type":"chat_message","payload":{"id":1,"user":{"id":1000}}}`)})
	if atomic.LoadUint64(&h.seq) != 0 {
		t.Fatal("a frame naming a user erased just before the lock was sequenced")
	}
	if h.tombstones.lockedParses.Load() != 1 {
		t.Fatalf("locked parses = %d, want 1", h.tombstones.lockedParses.Load())
	}
}
