package auth

import "time"

// SeedTimestampForTest inserts ts directly into key's window, bypassing
// Allow's own time.Now() — the seam a test uses to simulate an old
// submission without a real clock (N2, B5-10 review). window records the
// key's own budget the same way a real Allow call would (item 6, round 3
// review: Cleanup is now per-key-window-aware, so a seeded entry needs one
// to behave like a real caller's key rather than reading as already stale).
// Exported for auth_test only; production code never calls this.
func (r *RateLimiter) SeedTimestampForTest(key string, ts time.Time, window time.Duration) {
	s := r.shardFor(key)
	s.mu.Lock()
	defer s.mu.Unlock()
	e, ok := s.windows[key]
	if !ok {
		e = &entry{}
		s.windows[key] = e
	}
	e.window = window
	e.timestamps = append(e.timestamps, ts)
}

// WindowForTest returns the Cleanup horizon currently recorded for key (the
// entry's window field), and whether key has an entry at all. Exported for
// auth_test only — production code has no reason to read this back; it
// only ever feeds Cleanup's own staleness check. Round 4 review: the seam
// a test uses to prove Allow's per-key window ratchets up and never down.
func (r *RateLimiter) WindowForTest(key string) (window time.Duration, ok bool) {
	s := r.shardFor(key)
	s.mu.Lock()
	defer s.mu.Unlock()
	e, ok := s.windows[key]
	if !ok {
		return 0, false
	}
	return e.window, true
}

// LogCertificateFailuresForTest exposes logCertificateFailures so the
// issuance-failure log line can be asserted against an injected failing
// issuer, rather than against a real ACME directory (B6-6).
var LogCertificateFailuresForTest = logCertificateFailures

// TrackServedForTest exposes trackServed so the ACME served-leaf tracking can
// be asserted against an injected issuer rather than a real ACME directory.
var TrackServedForTest = trackServed

// QueuedForTest is how many Acquire callers are waiting for a slot right
// now; QueueCapForTest is the most that may wait. Exported for auth_test only.
func (b *AdmissionBudget) QueuedForTest() int {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.waiters.Len()
}

func (b *AdmissionBudget) QueueCapForTest() int { return b.queueCap }

// ArrivalsForTest is how many refused callers' first arrivals are remembered,
// and ArrivalCapForTest the most that may be. Exported for auth_test only.
func (b *AdmissionBudget) ArrivalsForTest() int {
	b.mu.Lock()
	defer b.mu.Unlock()
	return len(b.arrivals)
}

func (b *AdmissionBudget) ArrivalCapForTest() int { return b.arrivalCap }

// ArrivalAgeForTest is how long ago key's remembered first arrival was, or 0.
// Exported for auth_test only.
func (b *AdmissionBudget) ArrivalAgeForTest(key string) time.Duration {
	b.mu.Lock()
	defer b.mu.Unlock()
	if first, ok := b.arrivals[key]; ok {
		return time.Since(first)
	}
	return 0
}

// AgeArrivalForTest moves key's remembered arrival back by d, standing in for
// time passing. Exported for auth_test only.
func (b *AdmissionBudget) AgeArrivalForTest(key string, d time.Duration) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if first, ok := b.arrivals[key]; ok {
		b.arrivals[key] = first.Add(-d)
	}
}

// SetAvgHoldForTest sets the measured slot hold time behind the wait
// estimate, standing in for a run of slow compares. Exported for auth_test only.
func (b *AdmissionBudget) SetAvgHoldForTest(d time.Duration) {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.avgHold = d
}

// AvgHoldForTest is the measured slot hold time. Exported for auth_test only.
func (b *AdmissionBudget) AvgHoldForTest() time.Duration {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.avgHold
}

// AbandonHandedSlotForTest stages the give-up race Acquire cannot be steered
// into on demand: a waiter queues, release hands it the slot, and the waiter
// gives up in that same instant. Exported for auth_test only.
func (b *AdmissionBudget) AbandonHandedSlotForTest(release func()) {
	w := &admissionWaiter{ready: make(chan struct{}), arrived: time.Now()}
	b.mu.Lock()
	elem := b.waiters.PushBack(w)
	b.mu.Unlock()
	release()
	b.mu.Lock()
	defer b.mu.Unlock()
	b.abandonLocked(w.ready, elem)
}

// ProductionBcryptCostForTest is bcryptCost as the package initialised it,
// captured before any TestMain lowers it. Exported for auth_test only.
var ProductionBcryptCostForTest = bcryptCost

// ProductionArgon2ForTest is the argon2id memory (KiB), passes and threads new
// hashes use in production. Exported for auth_test only.
var ProductionArgon2ForTest = [3]uint32{productionArgon2.memoryKiB, productionArgon2.time, uint32(productionArgon2.threads)}

// HashArgon2ForTest hashes password with the given memory (KiB), passes and threads.
func HashArgon2ForTest(password string, memoryKiB, passes uint32, threads uint8) (string, error) {
	return hashArgon2(password, argon2Params{memoryKiB: memoryKiB, time: passes, threads: threads, saltLen: 16, keyLen: 32})
}

// Argon2MemoryBudgetKiBForTest is the process-wide argon2id memory budget.
const Argon2MemoryBudgetKiBForTest = argon2MemoryBudgetKiB

// NewMemorySemaphoreForTest exposes the argon2id memory budget's type.
func NewMemorySemaphoreForTest(total uint32) func(n uint32) (release func()) {
	return newMemorySemaphore(total).acquire
}
