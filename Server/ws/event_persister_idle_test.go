package ws

import (
	"context"
	"math/rand/v2"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/J3vb/OwnCord/Server/db"
)

// countingEventStore records how many events reached PersistEvents. Like the
// real store, it refuses a write on a done context.
type countingEventStore struct {
	EventStore
	persisted atomic.Int64
}

func (s *countingEventStore) PersistEvents(ctx context.Context, events []db.PersistedEvent) (int, error) {
	if err := ctx.Err(); err != nil {
		return 0, err
	}
	s.persisted.Add(int64(len(events)))
	return len(events), nil
}

// waitPersisterPersisted waits, without calling Flush, until want events are written.
func waitPersisterPersisted(t *testing.T, s *countingEventStore, want int64) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for s.persisted.Load() < want {
		if time.Now().After(deadline) {
			t.Fatalf("persisted %d of %d events: a queued event was left without a timer", s.persisted.Load(), want)
		}
		time.Sleep(time.Millisecond)
	}
}

// TestEventPersister_IdleTakesNoTimerWakeups pins the on-demand flush timer: an
// empty persister takes no timer fires, one event is written by the timer alone,
// and that single fire is the last one.
func TestEventPersister_IdleTakesNoTimerWakeups(t *testing.T) {
	t.Parallel()
	const every = 5 * time.Millisecond
	store := &countingEventStore{}
	p := NewEventPersister(store, 64, 50, every)
	var fires atomic.Int32
	p.ticked = func() { fires.Add(1) }
	p.Start(t.Context())
	defer p.Stop(context.Background())

	time.Sleep(10 * every)
	if n := fires.Load(); n != 0 {
		t.Fatalf("idle persister's timer fired %d times, want 0", n)
	}

	p.Enqueue(1, "broadcast", 0, []byte(`{}`))
	waitPersisterPersisted(t, store, 1)
	for deadline := time.Now().Add(5 * time.Second); fires.Load() == 0 && time.Now().Before(deadline); {
		time.Sleep(time.Millisecond)
	}
	time.Sleep(10 * every)
	if n := fires.Load(); n != 1 {
		t.Fatalf("timer fired %d times for one event, want 1", n)
	}
}

// TestEventPersister_EventQueuedAsLoopGoesIdleIsWritten queues an event inside
// the timed flush, after the batch is written and before the loop lets the timer
// lapse: it must still be written on the next fire, with no Flush.
func TestEventPersister_EventQueuedAsLoopGoesIdleIsWritten(t *testing.T) {
	t.Parallel()
	store := &countingEventStore{}
	p := NewEventPersister(store, 64, 50, 5*time.Millisecond)
	var queued atomic.Bool
	p.ticked = func() {
		if queued.CompareAndSwap(false, true) {
			p.Enqueue(2, "broadcast", 0, []byte(`{}`))
		}
	}
	p.Start(t.Context())
	defer p.Stop(context.Background())

	p.Enqueue(1, "broadcast", 0, []byte(`{}`))
	waitPersisterPersisted(t, store, 2)
}

// TestEventPersister_ConcurrentEnqueuesAllWritten races producers against the
// timer arming and lapsing: every event must be written without a Flush.
func TestEventPersister_ConcurrentEnqueuesAllWritten(t *testing.T) {
	t.Parallel()
	const every = 2 * time.Millisecond
	store := &countingEventStore{}
	p := NewEventPersister(store, 1024, 8, every)
	p.Start(t.Context())
	defer p.Stop(context.Background())

	const producers, perProducer = 4, 50
	var seq atomic.Int64
	var wg sync.WaitGroup
	for range producers {
		wg.Go(func() {
			for range perProducer {
				p.Enqueue(seq.Add(1), "broadcast", 0, []byte(`{}`))
				time.Sleep(rand.N(2 * every))
			}
		})
	}
	wg.Wait()
	waitPersisterPersisted(t, store, producers*perProducer)
	if _, dropped, _, _ := p.Stats(); dropped != 0 {
		t.Fatalf("dropped %d events, want 0", dropped)
	}
}

// TestEventPersister_OwnerCancelWritesEventsBeforeTheTimer pins shutdown with
// the timer armed and not yet fired: cancelling the owner still writes them.
func TestEventPersister_OwnerCancelWritesEventsBeforeTheTimer(t *testing.T) {
	t.Parallel()
	store := &countingEventStore{}
	p := NewEventPersister(store, 64, 50, time.Hour)
	ctx, cancel := context.WithCancel(context.Background())
	p.Start(ctx)
	for i := range 5 {
		p.Enqueue(int64(i+1), "broadcast", 0, []byte(`{}`))
	}
	cancel()
	p.Stop(context.Background())
	if n := store.persisted.Load(); n != 5 {
		t.Fatalf("persisted %d of 5 events at shutdown", n)
	}
}

// stalledEventStore never finishes a write: it returns only when its context
// ends. entered, when set, is closed the first time a write starts.
type stalledEventStore struct {
	EventStore
	entered chan struct{}
	once    *sync.Once
}

func (s stalledEventStore) PersistEvents(ctx context.Context, _ []db.PersistedEvent) (int, error) {
	if s.entered != nil {
		s.once.Do(func() { close(s.entered) })
	}
	<-ctx.Done()
	return 0, ctx.Err()
}

// TestEventPersister_StopDuringAStalledTimedFlushEndsWithALiveOwner stops the
// persister while its timed flush is already stuck in the store and the owner
// is still live: that flush must end within persisterFinalFlushTimeout of Stop.
func TestEventPersister_StopDuringAStalledTimedFlushEndsWithALiveOwner(t *testing.T) {
	t.Parallel()
	store := stalledEventStore{entered: make(chan struct{}), once: &sync.Once{}}
	p := NewEventPersister(store, 64, 50, time.Millisecond)
	p.Start(t.Context())
	p.Enqueue(1, "broadcast", 0, []byte(`{}`))
	select {
	case <-store.entered:
	case <-time.After(5 * time.Second):
		t.Fatal("the timed flush never reached the store")
	}
	start := time.Now()
	p.Stop(context.Background())
	if took := time.Since(start); took > persisterFinalFlushTimeout+3*time.Second {
		t.Fatalf("Stop during a stalled timed flush took %v with the owner live, want about %v", took, persisterFinalFlushTimeout)
	}
}

// TestEventPersister_StopOnAStalledStoreEndsWithALiveOwner pins the stop
// drain's own deadline: the persister stops before its owner ends, so a store
// that never answers must not hold Stop past persisterFinalFlushTimeout.
func TestEventPersister_StopOnAStalledStoreEndsWithALiveOwner(t *testing.T) {
	t.Parallel()
	p := NewEventPersister(stalledEventStore{}, 64, 50, time.Hour)
	p.Start(t.Context())
	p.Enqueue(1, "broadcast", 0, []byte(`{}`))
	start := time.Now()
	p.Stop(context.Background())
	if took := time.Since(start); took > persisterFinalFlushTimeout+3*time.Second {
		t.Fatalf("Stop on a stalled store took %v with the owner live, want about %v", took, persisterFinalFlushTimeout)
	}
	if _, _, _, errs := p.Stats(); errs != 1 {
		t.Fatalf("%d events counted as lost, want the 1 stranded one", errs)
	}
}

// TestEventPersister_OwnerCancelThenStopWritesFullBatches queues more than one
// batch, cancels the owner and stops: whichever branch the loop takes (the stop
// drain with its batch-full flushes, or the owner's), every event is written on
// a store that refuses a done context.
func TestEventPersister_OwnerCancelThenStopWritesFullBatches(t *testing.T) {
	t.Parallel()
	store := &countingEventStore{}
	p := NewEventPersister(store, 64, 2, time.Hour)
	ctx, cancel := context.WithCancel(context.Background())
	p.Start(ctx)
	for i := range 7 {
		p.Enqueue(int64(i+1), "broadcast", 0, []byte(`{}`))
	}
	cancel()
	p.Stop(context.Background())
	if n := store.persisted.Load(); n != 7 {
		t.Fatalf("persisted %d of 7 events at shutdown", n)
	}
	if _, _, _, errs := p.Stats(); errs != 0 {
		t.Fatalf("%d events failed to persist at shutdown, want 0", errs)
	}
}
