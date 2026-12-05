package service

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/J3vb/OwnCord/Server/db"
	"github.com/J3vb/OwnCord/Server/safefetch"
)

// loopbackPushFetcher is the production push policy pointed at a local test server, with deadline
// in place of the production one.
func loopbackPushFetcher(t *testing.T, srvURL string, deadline time.Duration) *safefetch.Fetcher {
	t.Helper()
	u, err := url.Parse(srvURL)
	mustDo(t, "url.Parse", err)
	port, err := strconv.Atoi(u.Port())
	mustDo(t, "port", err)
	policy := pushPolicy()
	policy.Schemes = []string{u.Scheme}
	policy.Ports = []int{port}
	policy.Deadline = deadline
	policy.Classify = func(addr netip.Addr) error {
		if addr.Unmap().IsLoopback() {
			return nil
		}
		return safefetch.ClassifyAddr(addr)
	}
	fetcher, err := safefetch.New(policy)
	mustDo(t, "safefetch.New", err)
	return fetcher
}

// seedPushRecipients gives users from..to the member role and one subscription each at base/u<id>,
// and returns them in groups of four (one Notify's worth of concurrent sends).
func (f *pushDispatchFixture) seedPushRecipients(t *testing.T, base string, from, to int64) [][]int64 {
	t.Helper()
	var groups [][]int64
	for uid := from; uid <= to; uid++ {
		seedUserRole(t, f.database, uid, 4)
		f.subscribe(t, uid, fmt.Sprintf("%s/u%d", base, uid))
		if len(groups) == 0 || len(groups[len(groups)-1]) == 4 {
			groups = append(groups, nil)
		}
		groups[len(groups)-1] = append(groups[len(groups)-1], uid)
	}
	return groups
}

// notifyAll runs one Notify per group at once on channel 10 and waits for all of them.
func notifyAll(d *PushDispatcher, groups [][]int64) {
	var wg sync.WaitGroup
	for _, g := range groups {
		wg.Go(func() { d.Notify(context.Background(), 10, 1, g) })
	}
	wg.Wait()
}

// More sends than the fetcher has slots: a send that waits for a slot still gets the whole per-send
// time once it starts, so a push service that answers inside that time is never cut off or retried.
func TestPushDispatch_QueuedSendGetsTheWholeSendTime(t *testing.T) {
	t.Parallel()
	const answerAfter = 600 * time.Millisecond
	var requests atomic.Int64
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		requests.Add(1)
		time.Sleep(answerAfter)
		w.WriteHeader(http.StatusCreated)
	}))
	t.Cleanup(srv.Close)

	f := newPushDispatchFixture(t)
	f.seedGeneralChannel(t)
	groups := f.seedPushRecipients(t, srv.URL, 3, 14) // 12 sends, more than the 8 fetch slots
	d := f.newRetryDispatcher(loopbackPushFetcher(t, srv.URL, time.Second))

	notifyAll(d, groups)

	if got := requests.Load(); got != 12 {
		t.Errorf("push service saw %d requests, want 12 (one each, none retried)", got)
	}
	requireCounters(t, d, 12, 0, 0, "(every send answered inside its own time)")
}

// Message pushes that fill every message slot leave a call's ring its own room: the ring reaches the
// push service at once instead of waiting behind them.
func TestRingPush_NotQueuedBehindMessagePushes(t *testing.T) {
	t.Parallel()
	release := make(chan struct{})
	var inFlight atomic.Int64
	ringSeen := make(chan struct{}, 4)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasSuffix(r.URL.Path, "/ring") {
			ringSeen <- struct{}{}
			w.WriteHeader(http.StatusCreated)
			return
		}
		inFlight.Add(1)
		defer inFlight.Add(-1)
		select {
		case <-release:
		case <-r.Context().Done():
		}
		w.WriteHeader(http.StatusCreated)
	}))
	t.Cleanup(srv.Close)
	t.Cleanup(func() { close(release) })

	f := newPushDispatchFixture(t)
	f.seedGeneralChannel(t)
	f.seedDirectMessage(t)
	f.subscribe(t, 2, srv.URL+"/ring")
	groups := f.seedPushRecipients(t, srv.URL, 3, 14)
	d := f.ringDispatcher(loopbackPushFetcher(t, srv.URL, 5*time.Second))
	d.online = func(uid int64) bool { return uid == 2 }

	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	for _, g := range groups {
		go d.Notify(ctx, 10, 1, g)
	}
	waitForPush(t, "message pushes to fill their slots", func() bool { return inFlight.Load() >= int64(pushMessageSlots) })
	time.Sleep(50 * time.Millisecond)

	start := time.Now()
	go d.SendRing(ctx, d.RingStarted(20, 1, []int64{2}))
	select {
	case <-ringSeen:
	case <-time.After(time.Second):
		t.Fatalf("ring not sent %v after it started, with %d message pushes in flight", time.Since(start).Round(time.Millisecond), inFlight.Load())
	}
}

// One recipient holds at most pushPerRecipientSends of the shared message slots, however many devices and
// pushes it has queued.
func TestPushDispatch_OneRecipientHoldsAtMostItsShareOfSlots(t *testing.T) {
	t.Parallel()
	f := newPushDispatchFixture(t)
	f.seedGeneralChannel(t)
	seedChannel(t, f.database, &db.Channel{ID: 11, Name: "second", Type: "text"})
	fetch := newRecordingPushFetcher()
	var cur, peak atomic.Int64
	gate := make(chan struct{})
	for i := range 4 {
		endpoint := fmt.Sprintf("https://push.example.net/slow-%d", i)
		f.subscribe(t, 2, endpoint)
		fetch.onFetch(endpoint, func(ctx context.Context) (*safefetch.Response, error) {
			n := cur.Add(1)
			for {
				p := peak.Load()
				if n <= p || peak.CompareAndSwap(p, n) {
					break
				}
			}
			defer cur.Add(-1)
			select {
			case <-gate:
			case <-ctx.Done():
			}
			return &safefetch.Response{StatusCode: http.StatusCreated}, nil
		})
	}
	d := f.newRetryDispatcher(fetch)

	var wg sync.WaitGroup
	for _, ch := range []int64{10, 11} {
		wg.Go(func() { d.Notify(context.Background(), ch, 1, []int64{2}) })
	}
	waitForPush(t, "the first sends to start", func() bool { return cur.Load() >= 1 })
	time.Sleep(200 * time.Millisecond)
	close(gate)
	wg.Wait()

	if got := peak.Load(); got > pushPerRecipientSends {
		t.Errorf("one recipient had %d sends in flight, want at most %d", got, pushPerRecipientSends)
	}
	requireCounters(t, d, 8, 0, 0, "(all eight pushes still delivered)")
}

// The two lanes together never ask the shared fetcher for more than it serves at once, so no send
// waits inside it with its time already running.
func TestPushLanes_FitTheFetcher(t *testing.T) {
	t.Parallel()
	if got, limit := pushMessageSlots+pushRingSlots, pushPolicy().MaxConcurrent; got > limit {
		t.Fatalf("lanes take %d slots, fetcher serves %d", got, limit)
	}
}

func waitForPush(t *testing.T, what string, cond func() bool) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for !cond() {
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for %s", what)
		}
		time.Sleep(5 * time.Millisecond)
	}
}

// A send that waits for a slot re-checks its recipient once the slot is held: a recipient who came online
// during the wait gets no push.
func TestPushDispatch_EligibilityCheckedAfterTheWait(t *testing.T) {
	t.Parallel()
	f := newPushDispatchFixture(t)
	f.seedGeneralChannel(t)
	fetch := newRecordingPushFetcher()
	release := make(chan struct{})
	var held atomic.Int64
	busy := make([]int64, 0, pushMessageSlots)
	for i := range pushMessageSlots {
		uid := int64(20 + i)
		seedUserRole(t, f.database, uid, 4)
		endpoint := fmt.Sprintf("https://push.example.net/busy-%d", i)
		f.subscribe(t, uid, endpoint)
		fetch.onFetch(endpoint, func(ctx context.Context) (*safefetch.Response, error) {
			held.Add(1)
			select {
			case <-release:
			case <-ctx.Done():
			}
			return &safefetch.Response{StatusCode: http.StatusCreated}, nil
		})
		busy = append(busy, uid)
	}
	const late = "https://push.example.net/late"
	f.subscribe(t, 2, late)
	var online atomic.Bool
	d := f.newRetryDispatcher(fetch)
	d.online = func(uid int64) bool { return uid == 2 && online.Load() }

	var wg sync.WaitGroup
	for _, uid := range busy {
		wg.Go(func() { d.Notify(context.Background(), 10, 1, []int64{uid}) })
	}
	waitForPush(t, "the lane to fill", func() bool { return held.Load() == int64(pushMessageSlots) })
	wg.Go(func() { d.Notify(context.Background(), 10, 1, []int64{2}) })
	waitForPush(t, "the late job to reserve its push", func() bool { return d.recentlySent(2, 10, time.Now()) })
	time.Sleep(100 * time.Millisecond) // the late send waits for a lane slot
	if n := fetch.countFor(late); n != 0 {
		t.Fatalf("late send went out with the lane full (%d)", n)
	}
	online.Store(true)
	close(release)
	wg.Wait()

	if n := fetch.countFor(late); n != 0 {
		t.Fatalf("recipient who came online while the send waited was pushed %d times", n)
	}
}

// A waiter whose context ends gives its place back: the same recipient can take the lane again at once.
func TestPushLane_CancelledWaiterLeavesNoPlaceTaken(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name                   string
		slots, perJob, perUser int
	}{
		{"waiting on the recipient bound", 2, 2, 1},
		{"waiting on the job bound", 2, 1, 2},
		{"waiting on a lane slot", 1, 2, 2},
	} {
		t.Run(tc.name, func(t *testing.T) {
			l := newPushLane(tc.slots, tc.perJob, tc.perUser, 0)
			job := l.newJob()
			mustDo(t, "first acquire", job.acquire(context.Background(), 7))

			ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
			defer cancel()
			if err := job.acquire(ctx, 7); err == nil {
				t.Fatal("second acquire succeeded past the bound")
			}
			job.release(7)

			again, cancelAgain := context.WithTimeout(context.Background(), time.Second)
			defer cancelAgain()
			mustDo(t, "acquire after the cancelled wait", job.acquire(again, 7))
			job.release(7)
			l.mu.Lock()
			defer l.mu.Unlock()
			if len(l.busy) != 0 || len(l.slots) != 0 || len(job.slots) != 0 {
				t.Fatalf("lane not empty after release: busy=%v slots=%d job=%d", l.busy, len(l.slots), len(job.slots))
			}
		})
	}
}

// A ring reaches each of the recipient's devices without waiting for another device whose push service
// hangs, and every ring send is bounded by its own short time.
func TestRingPush_DevicesNotRungOneAfterAnother(t *testing.T) {
	t.Parallel()
	f := newPushDispatchFixture(t)
	f.seedDirectMessage(t)
	fetch := newRecordingPushFetcher()
	const hang, ok = "https://push.example.net/hang", "https://push.example.net/ok"
	f.subscribe(t, 2, hang)
	f.subscribe(t, 2, ok)
	release := make(chan struct{})
	var bounded atomic.Bool
	bounded.Store(true)
	check := func(ctx context.Context) {
		if dl, has := ctx.Deadline(); !has || time.Until(dl) > pushRingAttemptTimeout {
			bounded.Store(false)
		}
	}
	fetch.onFetch(hang, func(ctx context.Context) (*safefetch.Response, error) {
		check(ctx)
		select {
		case <-release:
		case <-ctx.Done():
		}
		return &safefetch.Response{StatusCode: http.StatusCreated}, nil
	})
	okSeen := make(chan struct{}, 2)
	fetch.onFetch(ok, func(ctx context.Context) (*safefetch.Response, error) {
		check(ctx)
		okSeen <- struct{}{}
		return &safefetch.Response{StatusCode: http.StatusCreated}, nil
	})
	d := f.ringDispatcher(fetch)

	done := make(chan struct{})
	go func() {
		d.SendRing(context.Background(), d.RingStarted(20, 1, []int64{2}))
		close(done)
	}()
	select {
	case <-okSeen:
	case <-time.After(time.Second):
		t.Fatal("second device not rung while the first one's push service hangs")
	}
	close(release)
	<-done
	if !bounded.Load() {
		t.Errorf("a ring send ran without a deadline of at most %v", pushRingAttemptTimeout)
	}
}

// gatedLargeJob seeds n recipients (even ids from 100) whose pushes are held until the returned release is
// called, and reports how many of them are in flight.
func (f *pushDispatchFixture) gatedLargeJob(t *testing.T, fetch *recordingPushFetcher, n int) (ids []int64, inFlight *atomic.Int64, release func()) {
	t.Helper()
	gate := make(chan struct{})
	inFlight = new(atomic.Int64)
	for i := range n {
		uid := int64(100 + 2*i) // even ids: an odd id between them sorts inside the job
		seedUserRole(t, f.database, uid, 4)
		endpoint := fmt.Sprintf("https://push.example.net/large-%d", i)
		f.subscribe(t, uid, endpoint)
		fetch.onFetch(endpoint, func(ctx context.Context) (*safefetch.Response, error) {
			inFlight.Add(1)
			defer inFlight.Add(-1)
			select {
			case <-gate:
			case <-ctx.Done():
			}
			return &safefetch.Response{StatusCode: http.StatusCreated}, nil
		})
		ids = append(ids, uid)
	}
	var once sync.Once
	return ids, inFlight, func() { once.Do(func() { close(gate) }) }
}

// A job that arrives while a large one is sending gets a slot meanwhile: one job takes at most part of the
// lane, so jobs interleave instead of queueing behind each other.
func TestPushDispatch_SmallJobNotQueuedBehindLargeOne(t *testing.T) {
	t.Parallel()
	f := newPushDispatchFixture(t)
	f.seedGeneralChannel(t)
	seedChannel(t, f.database, &db.Channel{ID: 11, Name: "second", Type: "text"})
	fetch := newRecordingPushFetcher()
	large, inFlight, release := f.gatedLargeJob(t, fetch, 30)
	t.Cleanup(release)
	const small = "https://push.example.net/small"
	f.subscribe(t, 2, small)
	started := make(chan struct{}, 1)
	fetch.onFetch(small, func(context.Context) (*safefetch.Response, error) {
		started <- struct{}{}
		return &safefetch.Response{StatusCode: http.StatusCreated}, nil
	})
	d := f.newRetryDispatcher(fetch)

	var wg sync.WaitGroup
	wg.Go(func() { d.Notify(context.Background(), 10, 1, large) })
	waitForPush(t, "the large job to start sending", func() bool { return inFlight.Load() > 0 })
	wg.Go(func() { d.Notify(context.Background(), 11, 1, []int64{2}) })
	select {
	case <-started:
	case <-time.After(2 * time.Second):
		t.Fatalf("small job's push not sent while the large job holds %d sends", inFlight.Load())
	}
	release()
	wg.Wait()
}

// A recipient's place counts only sends in flight: a two-device recipient whose pushes in a large job are
// still waiting for that job's turn gets a later job's push meanwhile.
func TestPushDispatch_RecipientQueuedInLargeJobStillGetsLaterPush(t *testing.T) {
	t.Parallel()
	f := newPushDispatchFixture(t)
	f.seedGeneralChannel(t)
	seedChannel(t, f.database, &db.Channel{ID: 11, Name: "second", Type: "text"})
	fetch := newRecordingPushFetcher()
	large, inFlight, release := f.gatedLargeJob(t, fetch, 60)
	t.Cleanup(release)
	const twoDevices = 161 // in the middle of the large job's recipients, so none of its sends go out first
	seedUserRole(t, f.database, twoDevices, 4)
	var devices atomic.Int64
	for _, endpoint := range []string{"https://push.example.net/two-a", "https://push.example.net/two-b"} {
		f.subscribe(t, twoDevices, endpoint)
		fetch.onFetch(endpoint, func(context.Context) (*safefetch.Response, error) {
			devices.Add(1)
			return &safefetch.Response{StatusCode: http.StatusCreated}, nil
		})
	}
	d := f.newRetryDispatcher(fetch)

	var wg sync.WaitGroup
	wg.Go(func() { d.Notify(context.Background(), 10, 1, append(large, twoDevices)) })
	waitForPush(t, "the large job to start sending", func() bool { return inFlight.Load() > 0 })
	time.Sleep(50 * time.Millisecond)
	before := devices.Load()
	wg.Go(func() { d.Notify(context.Background(), 11, 1, []int64{twoDevices}) })
	deadline := time.Now().Add(2 * time.Second)
	for devices.Load() < before+2 {
		if time.Now().After(deadline) {
			t.Fatalf("later push reached %d of the recipient's 2 devices while the large job held %d sends",
				devices.Load()-before, inFlight.Load())
		}
		time.Sleep(5 * time.Millisecond)
	}
	release()
	wg.Wait()
}

// In a lane, a send counts against its recipient only once it holds a job slot and a lane slot: sends of a
// recipient still waiting for their job's turn leave the recipient's places to another job.
func TestPushLane_QueuedSendsHoldNoRecipientPlace(t *testing.T) {
	t.Parallel()
	l := newPushLane(5, 3, 2, 0)
	large := l.newJob()
	for uid := range int64(3) {
		mustDo(t, "large job send", large.acquire(context.Background(), 100+uid))
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	var wg sync.WaitGroup
	for range 2 {
		wg.Go(func() {
			if large.acquire(ctx, 7) == nil {
				large.release(7)
			}
		})
	}
	time.Sleep(50 * time.Millisecond) // the two sends of recipient 7 are queued behind the large job

	small := l.newJob()
	for i := range 2 {
		waitCtx, waitCancel := context.WithTimeout(context.Background(), time.Second)
		err := small.acquire(waitCtx, 7)
		waitCancel()
		if err != nil {
			t.Fatalf("later job's send %d to the recipient waited behind the large job's queue: %v", i+1, err)
		}
	}
	small.release(7)
	small.release(7)
	cancel()
	wg.Wait()
	for uid := range int64(3) {
		large.release(100 + uid)
	}
}
