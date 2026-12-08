package syncutil

import (
	"context"
	"time"
)

// GraceContext is ctx without its cancellation, for a write a cancelled context
// would make the store reject: once ctx ends, the write gets grace, then ends.
// Once stopping ends it gets stopGrace, so a write already running when its
// writer is told to stop, while the owner is still live, ends too.
func GraceContext(ctx context.Context, grace time.Duration, stopping context.Context, stopGrace time.Duration) (wctx context.Context, release context.CancelFunc) {
	wctx, cancel := context.WithCancel(context.WithoutCancel(ctx))
	var mu Mutex
	var timers []*time.Timer
	released := false
	arm := func(after time.Duration) func() {
		return func() {
			mu.Lock()
			defer mu.Unlock()
			if !released {
				timers = append(timers, time.AfterFunc(after, cancel))
			}
		}
	}
	stopOwner := context.AfterFunc(ctx, arm(grace))
	stopStopping := context.AfterFunc(stopping, arm(stopGrace))
	return wctx, func() {
		stopOwner()
		stopStopping()
		mu.Lock()
		released = true
		for _, t := range timers {
			t.Stop()
		}
		mu.Unlock()
		cancel()
	}
}
