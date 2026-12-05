package service

import (
	"context"
	"time"

	"github.com/J3vb/OwnCord/Server/syncutil"
)

// The shared push fetcher serves pushPolicy().MaxConcurrent sends at once and its per-send deadline starts
// when Fetch is called. Sends wait for a slot here instead, in one of two lanes that together never exceed
// the fetcher's slots, so the deadline covers only the send itself and a call's ring never queues behind
// message pushes.
const (
	// pushMessageSlots is the message and attention lane.
	pushMessageSlots = 5
	// pushRingSlots is the call ring lane.
	pushRingSlots = 3
	// pushMessageJobSends and pushRingJobSends bound one job's sends (one message, attention push or ring)
	// in its lane, below the lane's size, so a later job gets a slot while an earlier large one still sends.
	pushMessageJobSends = 3
	pushRingJobSends    = 2
	// pushPerRecipientSends bounds one recipient's sends in flight in either lane, so each recipient takes
	// at most that share of a lane.
	pushPerRecipientSends = 2
	// pushRingAttemptTimeout bounds one ring send once its slot is held: a ring is only worth sending while the
	// call still rings, and a second attempt must fit in the ring's budget.
	pushRingAttemptTimeout = 4 * time.Second
)

// pushLane is one pool of send slots with per-job and per-recipient bounds inside it.
type pushLane struct {
	slots chan struct{}
	// perJob bounds one job's sends in flight.
	perJob int
	// perUser bounds sends in flight per recipient.
	perUser int
	// sendTimeout, when set, bounds each send once its slot is held, on top of the fetcher's own deadline.
	sendTimeout time.Duration

	mu   syncutil.Mutex
	busy map[int64]int
	// freed holds, per recipient at its bound, a channel closed when one of its places is given back.
	freed map[int64]chan struct{}
}

func newPushLane(slots, perJob, perUser int, sendTimeout time.Duration) *pushLane {
	return &pushLane{
		slots:       make(chan struct{}, slots),
		perJob:      perJob,
		perUser:     perUser,
		sendTimeout: sendTimeout,
		busy:        make(map[int64]int),
		freed:       make(map[int64]chan struct{}),
	}
}

// pushJob is one dispatch job's share of a lane.
type pushJob struct {
	lane  *pushLane
	slots chan struct{}
}

// newJob returns a job handle bounded by the lane's perJob.
func (l *pushLane) newJob() *pushJob {
	return &pushJob{lane: l, slots: make(chan struct{}, l.perJob)}
}

// acquire takes one of the job's slots, then a lane slot, then a place for userID under its per-recipient
// bound, until ctx ends. A recipient at its bound is not waited for while holding anything: both slots go
// back, the wait is on that recipient's next freed place, and the sequence starts over. On nil the caller
// must call release(userID).
func (j *pushJob) acquire(ctx context.Context, userID int64) error {
	for {
		select {
		case j.slots <- struct{}{}:
		case <-ctx.Done():
			return ctx.Err()
		}
		select {
		case j.lane.slots <- struct{}{}:
		case <-ctx.Done():
			<-j.slots
			return ctx.Err()
		}
		freed := j.lane.tryEnter(userID)
		if freed == nil {
			return nil
		}
		<-j.lane.slots
		<-j.slots
		select {
		case <-freed:
		case <-ctx.Done():
			return ctx.Err()
		}
	}
}

func (j *pushJob) release(userID int64) {
	<-j.lane.slots
	<-j.slots
	j.lane.leave(userID)
}

// tryEnter takes a place for userID when it is under its bound and returns nil; at the bound it returns the
// channel closed when one of userID's places is next given back. Both happen under mu, so a place given back
// after this check always closes the returned channel.
func (l *pushLane) tryEnter(userID int64) <-chan struct{} {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.busy[userID] < l.perUser {
		l.busy[userID]++
		return nil
	}
	ch, ok := l.freed[userID]
	if !ok {
		ch = make(chan struct{})
		l.freed[userID] = ch
	}
	return ch
}

// leave gives back one of userID's places and wakes the sends waiting for one.
func (l *pushLane) leave(userID int64) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.busy[userID] <= 1 {
		delete(l.busy, userID)
	} else {
		l.busy[userID]--
	}
	if ch, ok := l.freed[userID]; ok {
		close(ch)
		delete(l.freed, userID)
	}
}

// sendContext is the context for one send on this lane: ctx bounded by sendTimeout when the lane has one.
func (l *pushLane) sendContext(ctx context.Context) (context.Context, context.CancelFunc) {
	if l.sendTimeout <= 0 {
		return context.WithCancel(ctx)
	}
	return context.WithTimeout(ctx, l.sendTimeout)
}
