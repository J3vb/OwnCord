package main

import (
	"fmt"
	"strings"
	"sync"
	"time"
)

// timelineBucket is the width of one login-burst timeline bucket.
const timelineBucket = 5 * time.Second

// loginTimeline counts the burst's sign-in replies by when they came back, and
// its give-ups by when they first tried, so a run log shows whether the queue
// went idle between retries or a cohort ran out of time.
type loginTimeline struct {
	mu      sync.Mutex
	start   time.Time
	ok      []int
	busy    []int
	giveups []int
}

// begin marks the burst's start; a nil timeline records nothing.
func (t *loginTimeline) begin() {
	if t == nil {
		return
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	t.start = time.Now()
}

func (t *loginTimeline) bucket(counts *[]int, at time.Time) {
	i := max(int(at.Sub(t.start)/timelineBucket), 0)
	for len(*counts) <= i {
		*counts = append(*counts, 0)
	}
	(*counts)[i]++
}

func (t *loginTimeline) add(kind string, at time.Time) {
	if t == nil {
		return
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	switch kind {
	case "ok":
		t.bucket(&t.ok, at)
	case "busy":
		t.bucket(&t.busy, at)
	default:
		t.bucket(&t.giveups, at)
	}
}

// String is one line per bucket that saw anything: seconds from the burst's
// start, then sign-ins, busy refusals and give-ups by first attempt.
func (t *loginTimeline) String() string {
	if t == nil {
		return ""
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	at := func(s []int, i int) int {
		if i < len(s) {
			return s[i]
		}
		return 0
	}
	var b strings.Builder
	b.WriteString("login timeline (s: ok busy giveups-by-first-try)\n")
	for i := range max(len(t.ok), len(t.busy), len(t.giveups)) {
		fmt.Fprintf(&b, "  %3d: %3d %3d %3d\n", i*int(timelineBucket/time.Second), at(t.ok, i), at(t.busy, i), at(t.giveups, i))
	}
	return b.String()
}
