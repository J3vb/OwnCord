// EventPersister is an asynchronous batched writer that drains broadcast events
// into the EventStore. It never blocks the broadcast hot path: a full queue drops
// events and bumps a counter. Reconnection tolerates gaps because the in-memory
// ring stays primary for recent last_seq.

package ws

import (
	"context"
	"log/slog"
	"sync"
	"sync/atomic"
	"time"

	"github.com/J3vb/OwnCord/Server/db"
	"github.com/J3vb/OwnCord/Server/syncutil"
	"github.com/J3vb/OwnCord/Server/telemetry"
)

type pendingEvent struct {
	seq       int64
	eventType string
	channelID int64
	payload   []byte
}

// EventPersister batches broadcast events and writes them to an EventStore.
type EventPersister struct {
	store      EventStore
	queue      chan pendingEvent
	batchSize  int
	flushEvery time.Duration

	startOnce sync.Once
	started   atomic.Bool
	stopOnce  sync.Once
	stop      chan struct{}
	done      chan struct{}
	flushReq  chan chan struct{}
	// stopCtxDone is the Done channel of Stop's context. run's drain reads it
	// only after observing stop closed; that close/receive pair is the happens-
	// before, so no lock. nil means drain fully.
	stopCtxDone <-chan struct{}
	// stopping ends when Stop is called. A flush already running then, while
	// the owner is still live, gets persisterFinalFlushTimeout more.
	stopping     context.Context
	markStopping context.CancelFunc

	persisted atomic.Uint64
	dropped   atomic.Uint64
	flushes   atomic.Uint64
	errors    atomic.Uint64

	// ticked, when set, runs on run's goroutine after each timed flush; tests count wakeups with it.
	ticked func()
}

// NewEventPersister returns a persister wired to s, which MUST be non-nil (run
// dereferences it on every flush; fail fast here). A full queue makes Enqueue
// count a drop without blocking.
func NewEventPersister(s EventStore, queueSize, batchSize int, flushEvery time.Duration) *EventPersister {
	if s == nil {
		panic("ws: NewEventPersister requires a non-nil EventStore")
	}
	if queueSize <= 0 {
		queueSize = 1024
	}
	if batchSize <= 0 {
		batchSize = 50
	}
	if flushEvery <= 0 {
		flushEvery = 100 * time.Millisecond
	}
	stopping, markStopping := context.WithCancel(context.Background())
	return &EventPersister{
		stopping:     stopping,
		markStopping: markStopping,
		store:        s,
		queue:        make(chan pendingEvent, queueSize),
		batchSize:    batchSize,
		flushEvery:   flushEvery,
		stop:         make(chan struct{}),
		done:         make(chan struct{}),
		flushReq:     make(chan chan struct{}),
	}
}

// Flush is a barrier: it returns once every event enqueued before the call is
// written (or dropped by a failed write). A persister not running or stopped
// returns immediately. Bounded by ctx. Account erasure calls it before deleting a
// user's rows so a queued frame cannot be written back.
func (p *EventPersister) Flush(ctx context.Context) error {
	if p == nil || !p.started.Load() {
		return nil
	}
	reply := make(chan struct{})
	select {
	case p.flushReq <- reply:
	case <-p.done:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
	select {
	case <-reply:
		return nil
	case <-p.done:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

// Start launches the background flusher; idempotent.
func (p *EventPersister) Start(ctx context.Context) {
	p.startOnce.Do(func() {
		p.started.Store(true)
		go p.run(ctx)
	})
}

// Enqueue queues an event without blocking, dropping on a full queue. seq must be
// the value embedded in the payload so replayed row-seq matches the client's
// payload-seq.
// CONTRACT: the caller must not mutate payload after Enqueue returns. Enqueue
// runs under the hub's seqMu, where a defensive copy would serialize broadcast
// throughput.
// Presence frames are persisted like any global broadcast: cold-tier replay needs
// every seq in its range persisted (reconnectVetColdTail), or most cold resumes
// would take a full ready.
func (p *EventPersister) Enqueue(seq int64, eventType string, channelID int64, payload []byte) {
	if p == nil {
		return
	}
	// run() stops reading p.queue on exit but the channel keeps accepting sends;
	// without this check an Enqueue after Stop (e.g. GracefulStop's
	// server_restart after main.go's LIFO defers) would vanish uncounted. p.done
	// closes only after run exits, so this is exact.
	select {
	case <-p.done:
		p.dropStopped(seq, eventType, channelID)
		return
	default:
	}
	select {
	case p.queue <- pendingEvent{seq: seq, eventType: eventType, channelID: channelID, payload: payload}:
	default:
		p.dropped.Add(1)
		// The WSEventsDropped counter is synced from this atomic on run()'s
		// next timed or requested flush (a full queue always brings one);
		// instrumenting here would sit under the caller's seqMu and trip
		// contextcheck.
	}
}

// Stop signals drain and exit, returning only after run has exited. Load-bearing:
// main.go closes the database right after Stop, so no flush may be in flight or
// it writes into a closed pool and loses events. ctx bounds only how long run
// keeps draining before one final flush, not the wait. Safe without a prior
// Start.
func (p *EventPersister) Stop(ctx context.Context) {
	if p == nil {
		return
	}
	p.stopOnce.Do(func() {
		// Published before close(p.stop): run() reads it only after observing the
		// close, so no data race.
		p.stopCtxDone = ctx.Done()
		close(p.stop)
		p.markStopping()
	})
	if !p.started.Load() {
		// run() never launched, so done will never close.
		return
	}
	// Always wait for the goroutine; never race it against ctx.
	<-p.done

	// An Enqueue can win the race between run()'s last drain and the close of
	// p.done, stranding an entry nothing reads; sweep it so it is dropped loudly
	// (mirrors db.AuditWriter.Stop).
	for {
		select {
		case evt := <-p.queue:
			p.dropStopped(evt.seq, evt.eventType, evt.channelID)
		default:
			return
		}
	}
}

func (p *EventPersister) dropStopped(seq int64, eventType string, channelID int64) {
	p.dropped.Add(1)
	slog.Error("event dropped: persister stopped",
		"seq", seq,
		"event_type", eventType,
		"channel_id", channelID,
	)
}

// drainQueued appends every queued event to batch without blocking; a barrier
// drain can exceed batchSize, which PersistEvents accepts in one transaction.
func (p *EventPersister) drainQueued(batch []pendingEvent) []pendingEvent {
	for {
		select {
		case evt := <-p.queue:
			batch = append(batch, evt)
		default:
			return batch
		}
	}
}

func (p *EventPersister) Stats() (persisted, dropped, flushes, errs uint64) {
	return p.persisted.Load(), p.dropped.Load(), p.flushes.Load(), p.errors.Load()
}

const persisterFinalFlushTimeout = 2 * time.Second

// writeBatch writes batch on fctx, reusing rows, and returns rows for the next
// flush. One transaction per flush; PersistEvents retries per-row on tx
// failure so one bad event does not drop the batch.
func (p *EventPersister) writeBatch(fctx context.Context, metrics *telemetry.AppMetrics, batch []pendingEvent, rows []db.PersistedEvent) []db.PersistedEvent {
	p.flushes.Add(1)
	rows = rows[:0]
	for _, evt := range batch {
		rows = append(rows, db.PersistedEvent{
			Seq:       evt.seq,
			EventType: evt.eventType,
			ChannelID: evt.channelID,
			Payload:   evt.payload,
		})
	}
	persisted, err := p.store.PersistEvents(fctx, rows)
	if persisted > 0 {
		p.persisted.Add(uint64(persisted))
		metrics.WSEventsPersisted.Add(fctx, int64(persisted))
	}
	if failed := len(batch) - persisted; failed > 0 {
		p.errors.Add(uint64(failed)) //nolint:gosec // failed is non-negative
		metrics.WSEventsPersistErrors.Add(fctx, int64(failed))
		slog.Warn("event persister: flush lost events",
			"failed", failed, "batch", len(batch), "err", err)
	}
	return rows
}

func (p *EventPersister) run(ctx context.Context) {
	defer close(p.done)
	// The flush timer runs only while a batch waits: the first queued event arms
	// it, so an idle server takes no wakeups here and a batch still waits at most
	// one interval.
	timer := time.NewTimer(p.flushEvery)
	timer.Stop()
	defer timer.Stop()
	var timerC <-chan time.Time

	metrics := telemetry.NewAppMetrics()

	// Enqueue only bumps the p.dropped atomic (under seqMu, no context); this
	// loop syncs the OTel counter from it.
	// It also runs on the way out, after the owner context may have ended, so
	// it records on a context that outlives that cancellation.
	var droppedReported uint64
	syncDropped := func() {
		if d := p.dropped.Load(); d > droppedReported {
			metrics.WSEventsDropped.Add(context.WithoutCancel(ctx), int64(d-droppedReported)) //nolint:gosec // monotonic counter delta
			droppedReported = d
		}
	}

	batch := make([]pendingEvent, 0, p.batchSize)
	rows := make([]db.PersistedEvent, 0, p.batchSize)
	flushWith := func(fctx context.Context) {
		if len(batch) == 0 {
			return
		}
		rows = p.writeBatch(fctx, metrics, batch, rows)
		batch = batch[:0]
	}
	// flush writes the batch while the loop runs. A cancelled context makes the
	// store reject the statement, so it writes on the owner's context without
	// its cancellation. A flush running, or starting because select picked
	// another ready case, when the owner ends or Stop is called gets
	// persisterFinalFlushTimeout more, so a stalled store cannot hold Stop.
	flush := func() {
		fctx, release := syncutil.GraceContext(ctx, persisterFinalFlushTimeout, p.stopping, persisterFinalFlushTimeout)
		defer release()
		flushWith(fctx)
	}
	// stopDrain writes what is still queued once Stop is called, bounded by the
	// Stop context: once it fires, do one final flush and exit. The persister
	// stops while its owner is still live, so the drain has its own deadline: a
	// stalled store cannot hold the drain longer than persisterFinalFlushTimeout
	// (after any in-loop flush that was running, which flush bounds the same way).
	// run finishes any in-flight flush before closing p.done, so Stop's caller
	// never closes the store under a live flusher.
	stopDrain := func() {
		dctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), persisterFinalFlushTimeout)
		defer cancel()
		for {
			select {
			case evt := <-p.queue:
				batch = append(batch, evt)
				if len(batch) >= p.batchSize {
					flushWith(dctx)
				}
			case <-p.stopCtxDone:
				flushWith(dctx)
				return
			default:
				flushWith(dctx)
				return
			}
		}
	}

	for {
		select {
		case <-p.stop:
			stopDrain()
			syncDropped()
			return
		case <-ctx.Done():
			// The owner went away with events still queued: write them, within
			// flush's grace.
			batch = p.drainQueued(batch)
			flush()
			syncDropped()
			return
		case evt := <-p.queue:
			batch = append(batch, evt)
			if len(batch) >= p.batchSize {
				flush()
			}
			if timerC == nil {
				timer.Reset(p.flushEvery)
				timerC = timer.C
			}
		case reply := <-p.flushReq:
			batch = p.drainQueued(batch)
			flush()
			syncDropped()
			close(reply)
		case <-timerC:
			flush()
			syncDropped()
			if p.ticked != nil {
				p.ticked()
			}
			// Spent: the next queued event arms it again.
			timerC = nil
		}
	}
}
