package syncutil

import (
	"context"
	"time"
)

// GraceContext is ctx without its cancellation, for a write a cancelled context
// would make the store reject: once ctx ends, the write gets grace, then ends.
func GraceContext(ctx context.Context, grace time.Duration) (wctx context.Context, release context.CancelFunc) {
	wctx, cancel := context.WithCancel(context.WithoutCancel(ctx))
	var mu Mutex
	var timer *time.Timer
	released := false
	stop := context.AfterFunc(ctx, func() {
		mu.Lock()
		defer mu.Unlock()
		if !released {
			timer = time.AfterFunc(grace, cancel)
		}
	})
	return wctx, func() {
		stop()
		mu.Lock()
		released = true
		if timer != nil {
			timer.Stop()
		}
		mu.Unlock()
		cancel()
	}
}
