package service

import (
	"context"
	"math/rand/v2"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/J3vb/OwnCord/Server/db"
)

// mentionApplyLog records which jobs the worker applied, by msgID.
type mentionApplyLog struct {
	mu      sync.Mutex
	applied map[int64]bool
	notify  chan struct{}
}

func newMentionApplyLog() *mentionApplyLog {
	return &mentionApplyLog{applied: make(map[int64]bool), notify: make(chan struct{}, 1)}
}

func (l *mentionApplyLog) job(msgID int64) mentionJob {
	return mentionJob{enqueueAt: time.Now(), channelID: 10, msgID: msgID, apply: func(context.Context) []db.MentionBatchEntry {
		l.mu.Lock()
		l.applied[msgID] = true
		l.mu.Unlock()
		select {
		case l.notify <- struct{}{}:
		default:
		}
		return []db.MentionBatchEntry{{MsgID: msgID, UserIDs: []int64{2}}}
	}}
}

func (l *mentionApplyLog) count() int {
	l.mu.Lock()
	defer l.mu.Unlock()
	return len(l.applied)
}

func (l *mentionApplyLog) has(msgID int64) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.applied[msgID]
}

// waitApplied waits, without asking for a flush, until want jobs are applied.
func (l *mentionApplyLog) waitApplied(t *testing.T, want int, within time.Duration) {
	t.Helper()
	deadline := time.After(within)
	for l.count() < want {
		select {
		case <-l.notify:
		case <-deadline:
			t.Fatalf("applied %d of %d jobs within %v: a queued job was left without a timer", l.count(), want, within)
		}
	}
}

// TestMentionWorker_IdleTakesNoTicks pins the on-demand timer: an empty worker
// takes no ticks, one job is applied by the timer alone, and once it is gone the
// ticks stop again.
func TestMentionWorker_IdleTakesNoTicks(t *testing.T) {
	t.Parallel()
	log := newMentionApplyLog()
	w := newMentionWorker(&batchSpyStore{})
	var ticks atomic.Int32
	drained := make(chan struct{}, 1)
	w.ticked = func() {
		ticks.Add(1)
		if log.has(1) {
			select {
			case drained <- struct{}{}:
			default:
			}
		}
	}
	w.run(t.Context())
	defer w.stopAndDrain(context.Background())

	time.Sleep(4 * mentionFlushInterval)
	if n := ticks.Load(); n != 0 {
		t.Fatalf("idle worker ticked %d times, want 0", n)
	}

	w.enqueue(log.job(1))
	log.waitApplied(t, 1, 5*time.Second)
	<-drained
	after := ticks.Load()
	time.Sleep(4 * mentionFlushInterval)
	if n := ticks.Load(); n != after {
		t.Fatalf("worker kept ticking after its last job: %d ticks, then %d", after, n)
	}
}

// TestMentionWorker_JobQueuedAsLoopGoesIdleIsApplied queues a job inside the
// tick that empties the worker, after the sweep and before the loop stops its
// ticker: that job must still be applied on time, with no flush request.
func TestMentionWorker_JobQueuedAsLoopGoesIdleIsApplied(t *testing.T) {
	t.Parallel()
	log := newMentionApplyLog()
	w := newMentionWorker(&batchSpyStore{})
	var queued atomic.Bool
	w.ticked = func() {
		if log.has(1) && queued.CompareAndSwap(false, true) {
			w.enqueue(log.job(2))
		}
	}
	w.run(t.Context())
	defer w.stopAndDrain(context.Background())

	w.enqueue(log.job(1))
	log.waitApplied(t, 2, 5*time.Second)
}

// TestMentionWorker_ConcurrentEnqueuesAllApplied races producers against the
// ticker starting and stopping: jobs arrive in bursts spaced around the tick and
// coalesce window, and every one must be applied without a flush request.
func TestMentionWorker_ConcurrentEnqueuesAllApplied(t *testing.T) {
	t.Parallel()
	log := newMentionApplyLog()
	w := newMentionWorker(&batchSpyStore{})
	w.run(t.Context())
	defer w.stopAndDrain(context.Background())

	const producers, perProducer = 3, 6
	var wg sync.WaitGroup
	for p := range producers {
		wg.Go(func() {
			for i := range perProducer {
				w.enqueue(log.job(int64(p*perProducer + i + 1)))
				time.Sleep(rand.N(2 * mentionFlushInterval))
			}
		})
	}
	wg.Wait()
	log.waitApplied(t, producers*perProducer, 5*time.Second)
}

// TestMentionWorker_StopAppliesJobsInsideTheWindow pins shutdown: jobs whose
// window has not elapsed, with the ticker armed, are applied by stopAndDrain.
func TestMentionWorker_StopAppliesJobsInsideTheWindow(t *testing.T) {
	t.Parallel()
	log := newMentionApplyLog()
	w := newMentionWorker(&batchSpyStore{})
	w.run(t.Context())
	for i := range 5 {
		w.enqueue(log.job(int64(i + 1)))
	}
	w.stopAndDrain(context.Background())
	if n := log.count(); n != 5 {
		t.Fatalf("stopAndDrain applied %d of 5 jobs", n)
	}
}

// TestMentionWorker_SelectiveFlushLeavesQueuedJobTicking pins the one arm that
// is not a receive: a selective flush on an idle worker drains a just-queued
// job it does not match, and the ticker alone must still apply it.
func TestMentionWorker_SelectiveFlushLeavesQueuedJobTicking(t *testing.T) {
	t.Parallel()
	for range 20 {
		log := newMentionApplyLog()
		w := newMentionWorker(&batchSpyStore{})
		w.run(t.Context())
		w.enqueue(log.job(1))
		w.flushMessages(context.Background(), []int64{99})
		log.waitApplied(t, 1, 2*time.Second)
		w.stopAndDrain(context.Background())
	}
}
