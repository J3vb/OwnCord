package auth

import (
	"container/list"
	"context"
	"runtime"
	"sync"
	"sync/atomic"
	"time"
)

// AdmissionBudget bounds how much deliberately expensive authentication work
// (bcrypt compares and hashes, the recovery-code match) runs at once. One
// process holds one budget inside the shared RateLimiter: a slot is taken
// before the computation and given back after. An over-budget attempt either
// waits in a bounded FIFO queue (Acquire, so a login burst is slow rather than
// refused) or is refused up front (TryAcquire, the sensitive confirmations). A
// refusal runs no compare and charges no lockout attempt.
//
// The size counts concurrent computations, not requests per second, so a burst
// of password attempts cannot grow the CPU-bound backlog without bound.
//
// The queue is fair across retries: an Acquire that names who is asking (a key)
// and is refused leaves its first arrival time behind, and the same key coming
// back takes its place in line by that time, ahead of anyone who arrived later.
// So in a sign-in rush the oldest login is served first, rather than whichever
// retry lands when a slot frees.
type AdmissionBudget struct {
	size     int
	queueCap int
	mu       sync.Mutex
	// held counts slots taken; waiters are queued Acquire callers in order of
	// first arrival. A released slot passes straight to the front waiter.
	held    int
	waiters list.List // of *admissionWaiter
	// arrivals maps a refused caller's key to its first arrival, for its retry.
	arrivals   map[string]time.Time
	arrivalCap int
	// avgHold is a moving average of slot hold time, behind the retry hint.
	avgHold  time.Duration
	inFlight atomic.Int64
	peak     atomic.Int64
}

const (
	// minDefaultAdmissionBudget keeps the default useful on a one- or two-core host.
	minDefaultAdmissionBudget = 4
	// maxAdmissionBudget is where a budget stops bounding anything.
	maxAdmissionBudget = 4096
	// AdmissionWait is how long an Acquire caller waits in the queue before it is
	// refused. Longer than the app's shortest busy retry (15 s) would leave the
	// queue full while refused logins wait, but the desktop app's saved-password
	// sign-in gives up after 20 s in all, so the queue stops at 15 s.
	AdmissionWait = 15 * time.Second
	// arrivalTTL is how long a refused caller's first arrival is kept for its
	// retry: past the app's 70 s busy-retry budget, so a login that is still
	// retrying keeps its place.
	arrivalTTL = 2 * time.Minute
	// arrivalsPerQueueSlot bounds the remembered arrivals at this many per queue place.
	arrivalsPerQueueSlot = 4
	// queueSlotsPerSecond caps the queue at four waiters per slot per second of
	// AdmissionWait, only an upper bound: Acquire refuses earlier, from the
	// measured hold time, when its estimated wait exceeds maxWait.
	queueSlotsPerSecond = 4
	// initialAvgHold seeds the retry hint before any slot has been released.
	initialAvgHold = 250 * time.Millisecond
)

// DefaultAdmissionBudget is the size a zero or negative configuration value
// means: twice the core count, never below four.
func DefaultAdmissionBudget() int {
	return max(2*runtime.NumCPU(), minDefaultAdmissionBudget)
}

// NewAdmissionBudget returns a budget of size concurrent computations. Zero
// or negative means DefaultAdmissionBudget; sizes above 4096 are clamped.
func NewAdmissionBudget(size int) *AdmissionBudget {
	if size <= 0 {
		size = DefaultAdmissionBudget()
	}
	size = min(size, maxAdmissionBudget)
	queueCap := queueSlotsPerSecond * size * int(AdmissionWait/time.Second)
	return &AdmissionBudget{
		size:       size,
		queueCap:   queueCap,
		arrivals:   make(map[string]time.Time),
		arrivalCap: arrivalsPerQueueSlot * queueCap,
		avgHold:    initialAvgHold,
	}
}

// admissionWaiter is one queued Acquire caller.
type admissionWaiter struct {
	ready   chan struct{} // closed when handed a slot
	arrived time.Time     // first arrival, which orders the queue
}

// TryAcquire takes one slot without waiting. ok is false when the budget is
// exhausted or callers are queued: nothing was taken and release is a no-op.
// release is idempotent, so it can be called early and deferred as well.
func (b *AdmissionBudget) TryAcquire() (release func(), ok bool) {
	b.mu.Lock()
	ok = b.held < b.size && b.waiters.Len() == 0
	if ok {
		b.held++
	}
	b.mu.Unlock()
	if !ok {
		return func() {}, false
	}
	return b.admitted(), true
}

// Acquire takes one slot, waiting in arrival order for up to maxWait. key names
// who is asking (empty for nobody in particular): a refused key keeps its first
// arrival, so its retry queues ahead of callers who arrived after it. ok is
// false when the queue is full or the estimated wait at the caller's place
// exceeds maxWait, when maxWait passes, or when ctx ends first: nothing was
// taken, release is a no-op, and retryAfter estimates when a slot is likely free.
func (b *AdmissionBudget) Acquire(ctx context.Context, maxWait time.Duration, key string) (release func(), retryAfter time.Duration, ok bool) {
	now := time.Now()
	b.mu.Lock()
	if b.held < b.size && b.waiters.Len() == 0 {
		b.held++
		delete(b.arrivals, key)
		b.mu.Unlock()
		return b.admitted(), 0, true
	}
	arrived := b.arrivalLocked(key, now)
	ahead, at := b.placeLocked(arrived)
	if b.waiters.Len() >= b.queueCap || b.waitAtLocked(ahead) > maxWait {
		b.rememberLocked(key, arrived, now)
		retryAfter = b.retryAfterLocked(ahead)
		b.mu.Unlock()
		return func() {}, retryAfter, false
	}
	w := &admissionWaiter{ready: make(chan struct{}), arrived: arrived}
	var elem *list.Element
	if at == nil {
		elem = b.waiters.PushBack(w)
	} else {
		elem = b.waiters.InsertBefore(w, at)
	}
	b.mu.Unlock()

	timer := time.NewTimer(maxWait)
	defer timer.Stop()
	select {
	case <-w.ready:
		b.mu.Lock()
		delete(b.arrivals, key)
		b.mu.Unlock()
		return b.admitted(), 0, true
	case <-ctx.Done():
	case <-timer.C:
	}

	b.mu.Lock()
	b.abandonLocked(w.ready, elem)
	b.rememberLocked(key, arrived, now)
	retryAfter = b.retryAfterLocked(b.waiters.Len())
	b.mu.Unlock()
	return func() {}, retryAfter, false
}

// arrivalLocked is key's remembered first arrival, or now for a new caller.
func (b *AdmissionBudget) arrivalLocked(key string, now time.Time) time.Time {
	if key == "" {
		return now
	}
	if first, ok := b.arrivals[key]; ok && now.Sub(first) < arrivalTTL {
		return first
	}
	return now
}

// placeLocked finds where a caller that arrived at arrived joins the queue: ahead
// is how many waiters arrived no later, at the waiter it goes in front of (nil
// for the back). New callers go to the back at once; a retry walks forward.
func (b *AdmissionBudget) placeLocked(arrived time.Time) (ahead int, at *list.Element) {
	ahead = b.waiters.Len()
	for e := b.waiters.Back(); e != nil; e = e.Prev() {
		if !e.Value.(*admissionWaiter).arrived.After(arrived) {
			break
		}
		at = e
		ahead--
	}
	return ahead, at
}

// rememberLocked keeps key's first arrival for its retry. The earliest arrival
// stands. When the map is full it first drops expired entries; if it is still
// full the caller is not remembered and its retry queues as a newcomer.
func (b *AdmissionBudget) rememberLocked(key string, arrived, now time.Time) {
	if key == "" {
		return
	}
	if first, ok := b.arrivals[key]; ok && !first.After(arrived) && now.Sub(first) < arrivalTTL {
		return
	}
	if _, ok := b.arrivals[key]; !ok && len(b.arrivals) >= b.arrivalCap {
		for k, first := range b.arrivals {
			if now.Sub(first) >= arrivalTTL {
				delete(b.arrivals, k)
			}
		}
		if len(b.arrivals) >= b.arrivalCap {
			return
		}
	}
	b.arrivals[key] = arrived
}

// abandonLocked removes a waiter that gave up. One handed a slot in the same
// instant passes it on and is not booked as an admission.
func (b *AdmissionBudget) abandonLocked(ready <-chan struct{}, elem *list.Element) {
	select {
	case <-ready:
		b.handOffLocked()
	default:
		b.waiters.Remove(elem)
	}
}

// waitAtLocked is how long a caller with ahead waiters in front of it would wait.
func (b *AdmissionBudget) waitAtLocked(ahead int) time.Duration {
	return time.Duration(ahead+1) * b.avgHold / time.Duration(b.size)
}

// retryAfterLocked is the estimated wait behind ahead waiters, never under a second.
func (b *AdmissionBudget) retryAfterLocked(ahead int) time.Duration {
	return max(b.waitAtLocked(ahead), time.Second)
}

// admitted books a slot the caller now holds and returns its release.
func (b *AdmissionBudget) admitted() func() {
	n := b.inFlight.Add(1)
	for {
		p := b.peak.Load()
		if n <= p || b.peak.CompareAndSwap(p, n) {
			break
		}
	}
	start := time.Now()
	var once sync.Once
	return func() {
		once.Do(func() {
			b.inFlight.Add(-1)
			b.mu.Lock()
			defer b.mu.Unlock()
			b.avgHold += (time.Since(start) - b.avgHold) / 8
			b.handOffLocked()
		})
	}
}

// handOffLocked gives one held slot to the oldest waiter, else back to the budget.
func (b *AdmissionBudget) handOffLocked() {
	if front := b.waiters.Front(); front != nil {
		b.waiters.Remove(front)
		close(front.Value.(*admissionWaiter).ready)
		return
	}
	b.held--
}

// Size is the number of concurrent computations the budget admits.
func (b *AdmissionBudget) Size() int { return b.size }

// InFlight is the number of computations admitted right now.
func (b *AdmissionBudget) InFlight() int { return int(b.inFlight.Load()) }

// Peak is the most computations ever admitted at once.
func (b *AdmissionBudget) Peak() int { return int(b.peak.Load()) }

// CheckPassword runs CheckPassword in one admitted slot; admitted is false
// when refused, with no comparison run.
func (b *AdmissionBudget) CheckPassword(hash, password string) (matched, admitted bool) {
	release, ok := b.TryAcquire()
	if !ok {
		return false, false
	}
	defer release()
	return CheckPassword(hash, password), true
}

// HashPassword runs HashPassword in one admitted slot; admitted is false when
// refused, with no hash computed and err nil.
func (b *AdmissionBudget) HashPassword(password string) (hash string, admitted bool, err error) {
	release, ok := b.TryAcquire()
	if !ok {
		return "", false, nil
	}
	defer release()
	hash, err = HashPassword(password)
	return hash, true, err
}
