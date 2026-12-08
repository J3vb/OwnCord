package admin

import (
	"bytes"
	"context"
	"math/rand/v2"
	"os"
	"path/filepath"
	"strconv"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// startTestLogFile starts a writer with a short flush delay and, when set, a
// hook run after each timed flush.
func startTestLogFile(t *testing.T, dir string, gap time.Duration, ticked func(*LogFile)) *LogFile {
	t.Helper()
	ctx, cancel := context.WithCancel(t.Context())
	lf := newLogFile(LogFileOptions{Dir: dir, MaxAge: 7 * 24 * time.Hour, MaxBytes: 1 << 30, flushGap: gap}, cancel)
	if ticked != nil {
		lf.ticked = func() { ticked(lf) }
	}
	go lf.run(ctx)
	t.Cleanup(func() { lf.Stop(context.Background()) })
	return lf
}

// waitSavedLines waits, without stopping the writer, until want lines are on disk.
func waitSavedLines(t *testing.T, dir string, want int) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for {
		got := 0
		files, err := listLogFiles(dir)
		if err != nil {
			t.Fatalf("listLogFiles: %v", err)
		}
		for _, f := range files {
			b, err := os.ReadFile(filepath.Join(dir, f.key.name())) //nolint:gosec // test file
			if err != nil {
				t.Fatalf("read log file: %v", err)
			}
			got += bytes.Count(b, []byte{'\n'})
		}
		if got >= want {
			return
		}
		if time.Now().After(deadline) {
			t.Fatalf("saved %d of %d lines: a written line was left without a flush timer", got, want)
		}
		time.Sleep(time.Millisecond)
	}
}

// TestLogFile_IdleTakesNoFlushWakeups pins the on-demand flush timer: an idle
// writer takes no flush fires, one line reaches disk on the timer alone, and
// that single fire is the last one.
func TestLogFile_IdleTakesNoFlushWakeups(t *testing.T) {
	t.Parallel()
	const gap = 5 * time.Millisecond
	dir := t.TempDir()
	var fires atomic.Int32
	lf := startTestLogFile(t, dir, gap, func(*LogFile) { fires.Add(1) })

	time.Sleep(10 * gap)
	if n := fires.Load(); n != 0 {
		t.Fatalf("idle writer's flush timer fired %d times, want 0", n)
	}

	lf.Enqueue(entryAt(time.Now(), "INFO", "one line"))
	waitSavedLines(t, dir, 1)
	for deadline := time.Now().Add(5 * time.Second); fires.Load() == 0 && time.Now().Before(deadline); {
		time.Sleep(time.Millisecond)
	}
	time.Sleep(10 * gap)
	if n := fires.Load(); n != 1 {
		t.Fatalf("flush timer fired %d times for one line, want 1", n)
	}
}

// TestLogFile_LineQueuedAsLoopGoesIdleIsSaved queues a line inside the timed
// flush, after the buffer is flushed and before the loop lets the timer lapse:
// it must still reach disk on the next fire, without Stop.
func TestLogFile_LineQueuedAsLoopGoesIdleIsSaved(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	var queued atomic.Bool
	lf := startTestLogFile(t, dir, 5*time.Millisecond, func(lf *LogFile) {
		if queued.CompareAndSwap(false, true) {
			lf.Enqueue(entryAt(time.Now(), "INFO", "second"))
		}
	})
	lf.Enqueue(entryAt(time.Now(), "INFO", "first"))
	waitSavedLines(t, dir, 2)
}

// TestLogFile_StopReportsLinesDroppedSinceTheLastFlush drops lines while no
// timed flush is pending: stopping the writer must still report them.
func TestLogFile_StopReportsLinesDroppedSinceTheLastFlush(t *testing.T) {
	t.Parallel()
	lf := startTestLogFile(t, t.TempDir(), time.Hour, nil)
	lf.dropped.Add(3)
	lf.Stop(context.Background())
	if n := lf.dropped.Load(); n != 0 {
		t.Fatalf("%d dropped lines left unreported after Stop, want 0", n)
	}
}

// TestLogFile_ConcurrentEnqueuesAllSaved races producers against the flush timer
// arming and lapsing: every line must reach disk without Stop.
func TestLogFile_ConcurrentEnqueuesAllSaved(t *testing.T) {
	t.Parallel()
	const gap = 2 * time.Millisecond
	dir := t.TempDir()
	lf := startTestLogFile(t, dir, gap, nil)

	const producers, perProducer = 4, 25
	var wg sync.WaitGroup
	for p := range producers {
		wg.Go(func() {
			for i := range perProducer {
				lf.Enqueue(entryAt(time.Now(), "INFO", strconv.Itoa(p)+"/"+strconv.Itoa(i)))
				time.Sleep(rand.N(2 * gap))
			}
		})
	}
	wg.Wait()
	waitSavedLines(t, dir, producers*perProducer)
	if n := lf.dropped.Load(); n != 0 {
		t.Fatalf("dropped %d lines, want 0", n)
	}
}
