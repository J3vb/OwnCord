package auth_test

import (
	"context"
	"strconv"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/J3vb/OwnCord/Server/auth"
)

// B4-4 (SEC-01): the admission budget is the one atomic decision every
// expensive authentication computation takes. These pin its contract; the
// service and api tests pin that every site takes it.

func TestAdmissionBudget_AdmitsAtMostSizeAtOnce(t *testing.T) {
	const size, attempts = 3, 40
	b := auth.NewAdmissionBudget(size)

	start := make(chan struct{})
	hold := make(chan struct{})
	var decided, done sync.WaitGroup
	var admitted, refused atomic.Int64
	decided.Add(attempts)
	done.Add(attempts)
	for range attempts {
		go func() {
			defer done.Done()
			<-start
			release, ok := b.TryAcquire()
			// Count before signalling the decision, or decided.Wait can
			// return while a refused goroutine has not yet added itself.
			if !ok {
				refused.Add(1)
				decided.Done()
				return
			}
			admitted.Add(1)
			decided.Done()
			<-hold
			release()
		}()
	}
	close(start)
	decided.Wait()

	if got := admitted.Load(); got != size {
		t.Fatalf("admitted = %d, want exactly the budget %d", got, size)
	}
	if got := refused.Load(); got != attempts-size {
		t.Fatalf("refused = %d, want %d", got, attempts-size)
	}
	if b.InFlight() != size || b.Peak() != size {
		t.Fatalf("in flight = %d, peak = %d, want both %d", b.InFlight(), b.Peak(), size)
	}
	if _, ok := b.TryAcquire(); ok {
		t.Fatal("a full budget admitted one more")
	}

	close(hold)
	done.Wait()
	if b.InFlight() != 0 {
		t.Fatalf("in flight after every release = %d, want 0", b.InFlight())
	}
	if b.Peak() != size {
		t.Fatalf("peak after release = %d, want it to keep the high-water mark %d", b.Peak(), size)
	}
	release, ok := b.TryAcquire()
	if !ok {
		t.Fatal("a drained budget refused")
	}
	release()
}

func TestAdmissionBudget_ReleaseIsIdempotent(t *testing.T) {
	b := auth.NewAdmissionBudget(1)
	release, ok := b.TryAcquire()
	if !ok {
		t.Fatal("first acquire refused")
	}
	release()
	release()
	if b.InFlight() != 0 {
		t.Fatalf("in flight = %d after a double release, want 0 (a second release must not go negative)", b.InFlight())
	}
	if _, ok := b.TryAcquire(); !ok {
		t.Fatal("the slot a double release gave back twice is not reusable")
	}
	if b.InFlight() != 1 {
		t.Fatalf("in flight = %d, want 1", b.InFlight())
	}
}

func TestNewAdmissionBudget_DefaultAndClamp(t *testing.T) {
	def := auth.DefaultAdmissionBudget()
	if def < 4 {
		t.Fatalf("default budget = %d, want at least 4", def)
	}
	for _, size := range []int{0, -7} {
		if got := auth.NewAdmissionBudget(size).Size(); got != def {
			t.Errorf("NewAdmissionBudget(%d).Size() = %d, want the default %d", size, got, def)
		}
	}
	if got := auth.NewAdmissionBudget(1).Size(); got != 1 {
		t.Errorf("an explicit size of 1 was not honoured: %d", got)
	}
	if got := auth.NewAdmissionBudget(1 << 20).Size(); got != 4096 {
		t.Errorf("an absurd size was not clamped to 4096: %d", got)
	}
}

func TestAdmissionBudget_RefusedWorkRunsNoBcrypt(t *testing.T) {
	hash, err := auth.HashPassword("correct horse")
	mustDo(t, "HashPassword", err)
	b := auth.NewAdmissionBudget(1)
	release, ok := b.TryAcquire()
	if !ok {
		t.Fatal("acquire refused")
	}

	if matched, admitted := b.CheckPassword(hash, "correct horse"); admitted || matched {
		t.Fatalf("CheckPassword on an exhausted budget: matched = %v, admitted = %v; want neither", matched, admitted)
	}
	if h, admitted, err := b.HashPassword("anything"); admitted || h != "" || err != nil {
		t.Fatalf("HashPassword on an exhausted budget = (%q, %v, %v); want refused with no hash and no error", h, admitted, err)
	}

	release()
	if matched, admitted := b.CheckPassword(hash, "correct horse"); !admitted || !matched {
		t.Fatalf("CheckPassword after release: matched = %v, admitted = %v; want both", matched, admitted)
	}
	if matched, admitted := b.CheckPassword(hash, "wrong"); !admitted || matched {
		t.Fatalf("CheckPassword(wrong) after release: matched = %v, admitted = %v; want admitted only", matched, admitted)
	}
	if h, admitted, err := b.HashPassword("anything"); !admitted || h == "" || err != nil {
		t.Fatalf("HashPassword after release = (%q, %v, %v); want a hash", h, admitted, err)
	}
	if b.InFlight() != 0 {
		t.Fatalf("in flight = %d after the wrapped calls returned, want 0", b.InFlight())
	}
}

// P5-S02: a login burst waits its turn instead of being refused. Acquire
// queues callers in arrival order behind the same budget, so the bounded-work
// guarantee (peak <= size) holds while every caller is eventually admitted.

// waitQueued blocks until n callers are queued on b.
func waitQueued(t *testing.T, b *auth.AdmissionBudget, n int) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for b.QueuedForTest() != n {
		if time.Now().After(deadline) {
			t.Fatalf("queued = %d, want %d", b.QueuedForTest(), n)
		}
		time.Sleep(time.Millisecond)
	}
}

// With a free slot and nobody queued, Acquire admits at once, like TryAcquire.
func TestAdmissionBudget_AcquireWithAFreeSlotAdmitsAtOnce(t *testing.T) {
	b := auth.NewAdmissionBudget(1)
	release, retry, ok := b.Acquire(context.Background(), time.Second, "")
	if !ok || retry != 0 {
		t.Fatalf("Acquire on a free budget = ok %v, retry %v; want admitted with no retry hint", ok, retry)
	}
	if b.InFlight() != 1 {
		t.Fatalf("in flight = %d, want 1", b.InFlight())
	}
	release()
	if b.InFlight() != 0 {
		t.Fatalf("in flight = %d after release, want 0", b.InFlight())
	}
}

func TestAdmissionBudget_AcquireAdmitsEveryWaiterInFIFOOrder(t *testing.T) {
	const size, callers = 4, 40
	b := auth.NewAdmissionBudget(size)
	held := make([]func(), size)
	for i := range held {
		release, ok := b.TryAcquire()
		if !ok {
			t.Fatalf("could not take slot %d", i)
		}
		held[i] = release
	}

	type admission struct {
		caller  int
		release func()
	}
	admitted := make(chan admission, callers)
	for i := range callers {
		go func() {
			release, _, ok := b.Acquire(context.Background(), 10*time.Second, "")
			if !ok {
				t.Errorf("caller %d refused", i)
				admitted <- admission{i, func() {}}
				return
			}
			admitted <- admission{i, release}
		}()
		// One at a time, so arrival order is the caller index.
		waitQueued(t, b, i+1)
	}
	if _, ok := b.TryAcquire(); ok {
		t.Fatal("TryAcquire jumped a non-empty queue")
	}

	// Hand the slots on one at a time: each release admits exactly the next
	// waiter, which then holds its slot until the test releases it.
	pending := held
	for want := range callers {
		pending[0]()
		pending = pending[1:]
		a := <-admitted
		if a.caller != want {
			t.Fatalf("admission %d went to caller %d, want FIFO order", want, a.caller)
		}
		pending = append(pending, a.release)
	}
	for _, release := range pending {
		release()
	}
	if b.Peak() > size {
		t.Fatalf("peak = %d, want at most the budget %d", b.Peak(), size)
	}
	if b.InFlight() != 0 || b.QueuedForTest() != 0 {
		t.Fatalf("in flight = %d, queued = %d after every release, want 0 and 0", b.InFlight(), b.QueuedForTest())
	}
}

func TestAdmissionBudget_CancelledWaiterLeavesWithoutASlot(t *testing.T) {
	b := auth.NewAdmissionBudget(1)
	release, ok := b.TryAcquire()
	if !ok {
		t.Fatal("could not take the only slot")
	}
	ctx, cancel := context.WithCancel(context.Background())
	type result struct {
		retry time.Duration
		ok    bool
	}
	done := make(chan result, 1)
	go func() {
		_, retry, ok := b.Acquire(ctx, 10*time.Second, "")
		done <- result{retry, ok}
	}()
	waitQueued(t, b, 1)
	cancel()
	r := <-done
	if r.ok {
		t.Fatal("a cancelled waiter was admitted")
	}
	if r.retry <= 0 {
		t.Fatalf("retry hint = %v, want positive", r.retry)
	}
	if b.QueuedForTest() != 0 || b.InFlight() != 1 {
		t.Fatalf("queued = %d, in flight = %d, want 0 and 1 (only the held slot)", b.QueuedForTest(), b.InFlight())
	}
	release()
	if b.InFlight() != 0 {
		t.Fatalf("in flight = %d after release, want 0: the cancelled waiter took a slot", b.InFlight())
	}
	if again, ok := b.TryAcquire(); !ok {
		t.Fatal("the slot did not come back after the cancelled waiter left")
	} else {
		again()
	}
}

func TestAdmissionBudget_WaiterPastItsDeadlineIsRefused(t *testing.T) {
	b := auth.NewAdmissionBudget(1)
	release, ok := b.TryAcquire()
	if !ok {
		t.Fatal("could not take the only slot")
	}
	defer release()
	// The deadline sits just past the estimated wait, so the caller queues
	// and is refused only when it runs out.
	b.SetAvgHoldForTest(10 * time.Millisecond)
	if _, retry, ok := b.Acquire(context.Background(), 30*time.Millisecond, ""); ok || retry <= 0 {
		t.Fatalf("Acquire past its deadline = (ok %v, retry %v), want refused with a positive hint", ok, retry)
	}
	if b.QueuedForTest() != 0 || b.InFlight() != 1 {
		t.Fatalf("queued = %d, in flight = %d, want 0 and 1", b.QueuedForTest(), b.InFlight())
	}
}

func TestAdmissionBudget_FullQueueRefusesAtOnceWithARetryHint(t *testing.T) {
	b := auth.NewAdmissionBudget(1)
	release, ok := b.TryAcquire()
	if !ok {
		t.Fatal("could not take the only slot")
	}
	ctx, cancel := context.WithCancel(context.Background())
	var wg sync.WaitGroup
	qcap := b.QueueCapForTest()
	if qcap <= 0 {
		t.Fatalf("queue cap = %d, want positive", qcap)
	}
	// Deadlines far past the estimated wait, so only the cap can refuse.
	for range qcap {
		wg.Go(func() { b.Acquire(ctx, time.Hour, "") })
	}
	waitQueued(t, b, qcap)

	start := time.Now()
	_, retry, ok := b.Acquire(context.Background(), time.Hour, "")
	if ok {
		t.Fatal("a full queue admitted one more")
	}
	if waited := time.Since(start); waited > time.Second {
		t.Fatalf("a full queue made the caller wait %v, want an immediate refusal", waited)
	}
	if retry <= 0 {
		t.Fatalf("retry hint = %v, want positive", retry)
	}
	if b.QueuedForTest() != qcap {
		t.Fatalf("queued = %d after the refusal, want %d", b.QueuedForTest(), qcap)
	}
	cancel()
	wg.Wait()
	release()
	if b.InFlight() != 0 {
		t.Fatalf("in flight = %d, want 0", b.InFlight())
	}
}

// A queue the budget cannot serve inside the caller's wait refuses at once,
// from the measured hold time, instead of letting the caller wait out its
// deadline for nothing.
func TestAdmissionBudget_UnservableWaitRefusesAtOnce(t *testing.T) {
	b := auth.NewAdmissionBudget(2)
	for range 2 {
		release, ok := b.TryAcquire()
		if !ok {
			t.Fatal("could not take a slot")
		}
		t.Cleanup(release)
	}
	ctx, cancel := context.WithCancel(context.Background())
	var wg sync.WaitGroup
	defer wg.Wait()
	defer cancel()
	// 6 s holds on 2 slots: the first waiter faces 3 s, inside a 5 s
	// deadline; the next, with one waiter ahead, faces 6 s, past it.
	b.SetAvgHoldForTest(6 * time.Second)
	wg.Go(func() { b.Acquire(ctx, 5*time.Second, "") })
	waitQueued(t, b, 1)

	start := time.Now()
	_, retry, ok := b.Acquire(context.Background(), 5*time.Second, "")
	if ok {
		t.Fatal("a caller the budget cannot serve inside its wait was admitted")
	}
	if waited := time.Since(start); waited > time.Second {
		t.Fatalf("an unservable wait made the caller wait %v, want an immediate refusal", waited)
	}
	if retry <= 0 {
		t.Fatalf("retry hint = %v, want positive", retry)
	}
	if b.QueuedForTest() != 1 || b.InFlight() != 2 {
		t.Fatalf("queued = %d, in flight = %d, want 1 and 2 (the refusal took nothing)", b.QueuedForTest(), b.InFlight())
	}
}

// P5-S02 keeps bcrypt at cost 12: the queue removes refusals, not work.
func TestPasswordBcryptCostIsTwelve(t *testing.T) {
	if got := auth.ProductionBcryptCostForTest; got != 12 {
		t.Fatalf("production bcrypt cost = %d, want 12", got)
	}
}

// A waiter handed a slot in the instant it gives up passes the slot on without
// booking an admission: it never ran, so the gauges and the hold average that
// feeds the retry hint stay as the real holder left them.
func TestAdmissionBudget_AbandonedHandoffIsNotAnAdmission(t *testing.T) {
	b := auth.NewAdmissionBudget(1)
	release, ok := b.TryAcquire()
	if !ok {
		t.Fatal("could not take the only slot")
	}
	b.SetAvgHoldForTest(time.Second)
	b.AbandonHandedSlotForTest(release)

	if b.InFlight() != 0 || b.Peak() != 1 || b.QueuedForTest() != 0 {
		t.Fatalf("in flight = %d, peak = %d, queued = %d, want 0, 1 and 0", b.InFlight(), b.Peak(), b.QueuedForTest())
	}
	// The holder's near-zero sample moves a 1 s average to about 875 ms; a
	// second sample for the handoff would take it under 770 ms.
	if got := b.AvgHoldForTest(); got < 800*time.Millisecond {
		t.Fatalf("hold average = %v, want the holder's sample alone (about 875ms)", got)
	}
	again, ok := b.TryAcquire()
	if !ok {
		t.Fatal("the abandoned slot did not come back to the budget")
	}
	again()
}

// holdAll takes every slot of b and returns their releases.
func holdAll(t *testing.T, b *auth.AdmissionBudget) []func() {
	t.Helper()
	held := make([]func(), b.Size())
	for i := range held {
		release, ok := b.TryAcquire()
		if !ok {
			t.Fatalf("could not take slot %d", i)
		}
		held[i] = release
	}
	return held
}

// A refused login that retries takes its place by first arrival: it goes in
// front of a newer login already waiting, which moves back but stays queued.
func TestAdmissionBudget_RetryKeepsItsPlaceAheadOfNewerWaiters(t *testing.T) {
	b := auth.NewAdmissionBudget(1)
	held := holdAll(t, b)

	// The early login is refused (its deadline is shorter than one hold).
	b.SetAvgHoldForTest(time.Second)
	if _, _, ok := b.Acquire(context.Background(), time.Millisecond, "early"); ok {
		t.Fatal("the early login was admitted with every slot held")
	}
	b.AgeArrivalForTest("early", time.Second)
	if b.ArrivalsForTest() != 1 {
		t.Fatalf("remembered arrivals = %d, want 1", b.ArrivalsForTest())
	}

	order := make(chan string, 2)
	acquire := func(key string) {
		release, _, ok := b.Acquire(context.Background(), time.Hour, key)
		if !ok {
			t.Errorf("%s refused", key)
			order <- key
			return
		}
		order <- key
		release()
	}
	var wg sync.WaitGroup
	wg.Go(func() { acquire("late") })
	waitQueued(t, b, 1)
	wg.Go(func() { acquire("early") })
	waitQueued(t, b, 2)

	held[0]()
	if first, second := <-order, <-order; first != "early" || second != "late" {
		t.Fatalf("admitted %s then %s, want the earlier arrival first", first, second)
	}
	wg.Wait()
	if b.ArrivalsForTest() != 0 {
		t.Fatalf("remembered arrivals = %d after both were admitted, want 0", b.ArrivalsForTest())
	}
}

// Two retries racing for one freed slot: the earlier first arrival wins, in
// whichever order they reach the queue.
func TestAdmissionBudget_EarlierArrivalWinsARaceOfRetries(t *testing.T) {
	b := auth.NewAdmissionBudget(1)
	held := holdAll(t, b)
	b.SetAvgHoldForTest(time.Second)
	for _, key := range []string{"first", "second"} {
		if _, _, ok := b.Acquire(context.Background(), time.Millisecond, key); ok {
			t.Fatalf("%s admitted with every slot held", key)
		}
	}
	// Clock ticks are coarse on some systems: set the arrivals apart explicitly.
	b.AgeArrivalForTest("first", 2*time.Second)
	b.AgeArrivalForTest("second", time.Second)

	order := make(chan string, 2)
	var wg sync.WaitGroup
	for i, key := range []string{"second", "first"} {
		wg.Go(func() {
			release, _, ok := b.Acquire(context.Background(), time.Hour, key)
			order <- key
			if ok {
				release()
			}
		})
		waitQueued(t, b, i+1)
	}
	held[0]()
	if got := <-order; got != "first" {
		t.Fatalf("the freed slot went to %s, want the earlier arrival", got)
	}
	<-order
	wg.Wait()
}

// A retry that is refused again keeps its first arrival, not the later one.
func TestAdmissionBudget_RefusedRetryKeepsItsFirstArrival(t *testing.T) {
	b := auth.NewAdmissionBudget(1)
	held := holdAll(t, b)
	defer held[0]()
	b.SetAvgHoldForTest(time.Second)
	if _, _, ok := b.Acquire(context.Background(), time.Millisecond, "k"); ok {
		t.Fatal("admitted with every slot held")
	}
	b.AgeArrivalForTest("k", time.Minute)
	_, retry, ok := b.Acquire(context.Background(), time.Millisecond, "k")
	if ok || retry < time.Second {
		t.Fatalf("Acquire = (ok %v, retry %v), want refused with a hint of at least 1s", ok, retry)
	}
	if age := b.ArrivalAgeForTest("k"); age < time.Minute {
		t.Fatalf("remembered arrival is %v old, want the first one (a minute or more)", age)
	}
}

// An arrival older than the retry window is forgotten: the caller queues as a
// newcomer, behind someone who arrived since.
func TestAdmissionBudget_ExpiredArrivalQueuesAsANewcomer(t *testing.T) {
	b := auth.NewAdmissionBudget(1)
	held := holdAll(t, b)
	b.SetAvgHoldForTest(time.Second)
	if _, _, ok := b.Acquire(context.Background(), time.Millisecond, "stale"); ok {
		t.Fatal("admitted with every slot held")
	}
	b.AgeArrivalForTest("stale", time.Hour)

	order := make(chan string, 2)
	var wg sync.WaitGroup
	for i, key := range []string{"fresh", "stale"} {
		wg.Go(func() {
			release, _, ok := b.Acquire(context.Background(), time.Hour, key)
			order <- key
			if ok {
				release()
			}
		})
		waitQueued(t, b, i+1)
	}
	held[0]()
	if got := <-order; got != "fresh" {
		t.Fatalf("the slot went to %s, want the newcomer that is really older", got)
	}
	<-order
	wg.Wait()
}

// The remembered arrivals never pass their cap: once full, expired entries
// go first, and a caller that still does not fit is simply not remembered.
func TestAdmissionBudget_RememberedArrivalsAreBounded(t *testing.T) {
	b := auth.NewAdmissionBudget(1)
	held := holdAll(t, b)
	defer held[0]()
	b.SetAvgHoldForTest(time.Second)
	limit := b.ArrivalCapForTest()
	refuse := func(key string) {
		if _, _, ok := b.Acquire(context.Background(), time.Millisecond, key); ok {
			t.Fatalf("%s admitted with every slot held", key)
		}
	}
	for i := range limit + 5 {
		refuse("k" + strconv.Itoa(i))
	}
	if got := b.ArrivalsForTest(); got != limit {
		t.Fatalf("remembered arrivals = %d, want the cap %d", got, limit)
	}
	b.AgeArrivalForTest("k0", time.Hour)
	refuse("after-expiry")
	if got := b.ArrivalsForTest(); got != limit {
		t.Fatalf("remembered arrivals = %d after an expired one made room, want %d", got, limit)
	}
}

// A login waiter cancelled mid-queue (the user gives up, the connection drops)
// leaves the line, and the next waiter gets the freed slot.
func TestAdmissionBudget_CancelledRetryPassesTheSlotOn(t *testing.T) {
	b := auth.NewAdmissionBudget(1)
	held := holdAll(t, b)
	b.SetAvgHoldForTest(time.Second)
	if _, _, ok := b.Acquire(context.Background(), time.Millisecond, "early"); ok {
		t.Fatal("admitted with every slot held")
	}
	b.AgeArrivalForTest("early", time.Second)
	admitted := make(chan bool, 1)
	var wg sync.WaitGroup
	wg.Go(func() {
		release, _, ok := b.Acquire(context.Background(), time.Hour, "late")
		admitted <- ok
		if ok {
			release()
		}
	})
	waitQueued(t, b, 1)
	ctx, cancel := context.WithCancel(context.Background())
	early := make(chan bool, 1)
	wg.Go(func() {
		_, _, ok := b.Acquire(ctx, time.Hour, "early")
		early <- ok
	})
	waitQueued(t, b, 2)
	cancel()
	if <-early {
		t.Fatal("a cancelled retry was admitted")
	}
	held[0]()
	if !<-admitted {
		t.Fatal("the waiter behind the cancelled retry was refused")
	}
	wg.Wait()
	if b.InFlight() != 0 || b.QueuedForTest() != 0 {
		t.Fatalf("in flight = %d, queued = %d, want 0 and 0", b.InFlight(), b.QueuedForTest())
	}
}

// A waiter an older retry pushes past its deadline is refused at once, not
// after waiting its deadline out, and keeps its arrival for its own retry.
func TestAdmissionBudget_DisplacedWaiterIsRefusedAtOnce(t *testing.T) {
	b := auth.NewAdmissionBudget(1)
	held := holdAll(t, b)
	defer held[0]()
	b.SetAvgHoldForTest(time.Second)
	if _, _, ok := b.Acquire(context.Background(), time.Millisecond, "old"); ok {
		t.Fatal("admitted with every slot held")
	}
	b.AgeArrivalForTest("old", time.Second)

	// One hold ahead is 1 s, two are 2 s: "new" fits a 1.5 s deadline alone,
	// and not once "old" goes in front of it.
	type result struct {
		retry  time.Duration
		ok     bool
		waited time.Duration
	}
	newDone := make(chan result, 1)
	go func() {
		start := time.Now()
		_, retry, ok := b.Acquire(context.Background(), 1500*time.Millisecond, "new")
		newDone <- result{retry, ok, time.Since(start)}
	}()
	waitQueued(t, b, 1)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	var wg sync.WaitGroup
	defer wg.Wait()
	defer cancel()
	wg.Go(func() { b.Acquire(ctx, time.Hour, "old") })

	r := <-newDone
	if r.ok {
		t.Fatal("the displaced waiter was admitted")
	}
	if r.waited > time.Second {
		t.Fatalf("the displaced waiter was refused after %v, want at once", r.waited)
	}
	if r.retry < time.Second {
		t.Fatalf("retry hint = %v, want at least 1s", r.retry)
	}
	if b.QueuedForTest() != 1 {
		t.Fatalf("queued = %d, want only the older retry", b.QueuedForTest())
	}
	if b.ArrivalAgeForTest("new") == 0 {
		t.Fatal("the displaced waiter's arrival was not remembered")
	}
}

// At the queue cap an older retry takes the newest waiter's place instead of
// being refused while a newer login sits queued.
func TestAdmissionBudget_FullQueueMakesRoomForAnOlderRetry(t *testing.T) {
	b := auth.NewAdmissionBudget(1)
	held := holdAll(t, b)
	defer held[0]()
	b.SetAvgHoldForTest(time.Millisecond)
	if _, _, ok := b.Acquire(context.Background(), 0, "old"); ok {
		t.Fatal("admitted with every slot held")
	}
	b.AgeArrivalForTest("old", time.Second)

	ctx, cancel := context.WithCancel(context.Background())
	var wg sync.WaitGroup
	defer wg.Wait()
	defer cancel()
	qcap := b.QueueCapForTest()
	refused := make(chan string, qcap)
	for i := range qcap {
		key := "n" + strconv.Itoa(i)
		wg.Go(func() {
			if _, _, ok := b.Acquire(ctx, time.Hour, key); !ok && ctx.Err() == nil {
				refused <- key
			}
		})
		waitQueued(t, b, i+1)
	}
	oldDone := make(chan bool, 1)
	wg.Go(func() {
		_, _, ok := b.Acquire(ctx, time.Hour, "old")
		oldDone <- ok || ctx.Err() == nil
	})
	select {
	case key := <-refused:
		if want := "n" + strconv.Itoa(qcap-1); key != want {
			t.Fatalf("%s was refused to make room, want the newest, %s", key, want)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("no waiter made room for the older retry")
	}
	waitQueued(t, b, qcap)
	select {
	case <-oldDone:
		t.Fatal("the older retry was refused at a full queue")
	default:
	}
}

// A keyless waiter an older retry displaces is refused with a hint and leaves
// nothing behind: it has no place to keep and rejoins as a newcomer.
func TestAdmissionBudget_DisplacedKeylessWaiterKeepsNothing(t *testing.T) {
	b := auth.NewAdmissionBudget(1)
	held := holdAll(t, b)
	defer held[0]()
	b.SetAvgHoldForTest(time.Second)
	if _, _, ok := b.Acquire(context.Background(), time.Millisecond, "old"); ok {
		t.Fatal("admitted with every slot held")
	}
	b.AgeArrivalForTest("old", time.Second)
	done := make(chan time.Duration, 1)
	go func() {
		_, retry, ok := b.Acquire(context.Background(), 1500*time.Millisecond, "")
		if ok {
			retry = -1
		}
		done <- retry
	}()
	waitQueued(t, b, 1)
	ctx, cancel := context.WithCancel(context.Background())
	var wg sync.WaitGroup
	defer wg.Wait()
	defer cancel()
	wg.Go(func() { b.Acquire(ctx, time.Hour, "old") })
	if retry := <-done; retry < time.Second {
		t.Fatalf("displaced keyless waiter: retry = %v, want refused with a hint of at least 1s", retry)
	}
	if got := b.ArrivalsForTest(); got != 1 {
		t.Fatalf("remembered arrivals = %d, want only the queued older retry's", got)
	}
}
