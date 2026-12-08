package db_test

import (
	"context"
	"math/rand/v2"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/J3vb/OwnCord/Server/db"
)

// TestAuditWriter_IdleTakesNoTimerWakeups pins the on-demand flush timer: an
// empty writer takes no timer fires, one entry is written by the timer alone,
// and that single fire is the last one.
func TestAuditWriter_IdleTakesNoTimerWakeups(t *testing.T) {
	t.Parallel()
	const every = 5 * time.Millisecond
	w := db.NewAuditWriter(&fakeAuditStore{}, 64, 50, every)
	var fires atomic.Int32
	db.SetAuditWriterTickedForTest(w, func() { fires.Add(1) })
	w.Start(t.Context())
	defer w.Stop(context.Background())

	time.Sleep(10 * every)
	if n := fires.Load(); n != 0 {
		t.Fatalf("idle writer's timer fired %d times, want 0", n)
	}

	w.Enqueue(1, "idle_probe", "user", 2, "")
	waitForPersisted(t, w, 1)
	for deadline := time.Now().Add(5 * time.Second); fires.Load() == 0 && time.Now().Before(deadline); {
		time.Sleep(time.Millisecond)
	}
	time.Sleep(10 * every)
	if n := fires.Load(); n != 1 {
		t.Fatalf("timer fired %d times for one entry, want 1", n)
	}
}

// TestAuditWriter_EntryQueuedAsLoopGoesIdleIsWritten queues an entry inside the
// timed flush, after the batch is written and before the loop lets the timer
// lapse: it must still be written on the next fire, with no Flush.
func TestAuditWriter_EntryQueuedAsLoopGoesIdleIsWritten(t *testing.T) {
	t.Parallel()
	w := db.NewAuditWriter(&fakeAuditStore{}, 64, 50, 5*time.Millisecond)
	var queued atomic.Bool
	db.SetAuditWriterTickedForTest(w, func() {
		if queued.CompareAndSwap(false, true) {
			w.Enqueue(1, "second", "user", 2, "")
		}
	})
	w.Start(t.Context())
	defer w.Stop(context.Background())

	w.Enqueue(1, "first", "user", 2, "")
	waitForPersisted(t, w, 2)
}

// TestAuditWriter_ConcurrentEnqueuesAllWritten races producers against the
// timer arming and lapsing: every entry must be written without a Flush.
func TestAuditWriter_ConcurrentEnqueuesAllWritten(t *testing.T) {
	t.Parallel()
	const every = 2 * time.Millisecond
	w := db.NewAuditWriter(&fakeAuditStore{}, 1024, 8, every)
	w.Start(t.Context())
	defer w.Stop(context.Background())

	const producers, perProducer = 4, 50
	var wg sync.WaitGroup
	for range producers {
		wg.Go(func() {
			for i := range perProducer {
				w.Enqueue(int64(i), "race_probe", "user", 2, "")
				time.Sleep(rand.N(2 * every))
			}
		})
	}
	wg.Wait()
	waitForPersisted(t, w, producers*perProducer)
	if _, dropped, _, _ := w.Stats(); dropped != 0 {
		t.Fatalf("dropped %d entries, want 0", dropped)
	}
}

// ctxAuditStore refuses a write on a done context, as the real store does.
type ctxAuditStore struct{ *fakeAuditStore }

func (s ctxAuditStore) PersistAudits(ctx context.Context, entries []db.AuditEntry) (int, error) {
	if err := ctx.Err(); err != nil {
		return 0, err
	}
	return s.fakeAuditStore.PersistAudits(ctx, entries)
}

// TestAuditWriter_OwnerCancelWritesEntriesBeforeTheTimer pins shutdown with the
// timer armed and not yet fired and entries still queued: cancelling the owner
// still writes every one of them, on a store that refuses a done context.
func TestAuditWriter_OwnerCancelWritesEntriesBeforeTheTimer(t *testing.T) {
	t.Parallel()
	store := &fakeAuditStore{}
	w := db.NewAuditWriter(ctxAuditStore{store}, 64, 50, time.Hour)
	ctx, cancel := context.WithCancel(context.Background())
	w.Start(ctx)
	for i := range 5 {
		w.Enqueue(int64(i), "shutdown_probe", "user", 2, "")
	}
	cancel()
	w.Stop(context.Background())
	if _, entries := store.snapshot(); len(entries) != 5 {
		t.Fatalf("persisted %d of 5 entries at shutdown", len(entries))
	}
}

// stalledAuditStore never finishes a write: it returns only when its context
// ends. entered, when set, is closed the first time a write starts.
type stalledAuditStore struct {
	entered chan struct{}
	once    *sync.Once
}

func (s stalledAuditStore) PersistAudits(ctx context.Context, _ []db.AuditEntry) (int, error) {
	if s.entered != nil {
		s.once.Do(func() { close(s.entered) })
	}
	<-ctx.Done()
	return 0, ctx.Err()
}

// TestAuditWriter_StopDuringAStalledTimedFlushEndsWithALiveOwner stops the
// writer while its timed flush is already stuck in the store and the owner is
// still live: that flush must end within about the 2 s stranded-write bound.
func TestAuditWriter_StopDuringAStalledTimedFlushEndsWithALiveOwner(t *testing.T) {
	t.Parallel()
	store := stalledAuditStore{entered: make(chan struct{}), once: &sync.Once{}}
	w := db.NewAuditWriter(store, 64, 50, time.Millisecond)
	w.Start(t.Context())
	w.Enqueue(1, "shutdown_probe", "user", 2, "")
	select {
	case <-store.entered:
	case <-time.After(5 * time.Second):
		t.Fatal("the timed flush never reached the store")
	}
	start := time.Now()
	w.Stop(context.Background())
	if took := time.Since(start); took > 5*time.Second {
		t.Fatalf("Stop during a stalled timed flush took %v with the owner live, want about 2s", took)
	}
}

// TestAuditWriter_StopOnAStalledStoreEndsWithALiveOwner pins the stop drain's
// own deadline: the writer stops before its owner ends, so a store that never
// answers must not hold Stop much past the 2 s stranded-write bound.
func TestAuditWriter_StopOnAStalledStoreEndsWithALiveOwner(t *testing.T) {
	t.Parallel()
	w := db.NewAuditWriter(stalledAuditStore{}, 64, 50, time.Hour)
	w.Start(t.Context())
	w.Enqueue(1, "shutdown_probe", "user", 2, "")
	start := time.Now()
	w.Stop(context.Background())
	if took := time.Since(start); took > 5*time.Second {
		t.Fatalf("Stop on a stalled store took %v with the owner live, want about 2s", took)
	}
}

// TestAuditWriter_OwnerCancelThenStopWritesFullBatches queues more than one
// batch, cancels the owner and stops: whichever branch the loop takes, every
// entry is written on a store that refuses a done context.
func TestAuditWriter_OwnerCancelThenStopWritesFullBatches(t *testing.T) {
	t.Parallel()
	store := &fakeAuditStore{}
	w := db.NewAuditWriter(ctxAuditStore{store}, 64, 2, time.Hour)
	ctx, cancel := context.WithCancel(context.Background())
	w.Start(ctx)
	for i := range 7 {
		w.Enqueue(int64(i), "shutdown_probe", "user", 2, "")
	}
	cancel()
	w.Stop(context.Background())
	if _, entries := store.snapshot(); len(entries) != 7 {
		t.Fatalf("persisted %d of 7 entries at shutdown", len(entries))
	}
}
