package service

import (
	"time"

	"github.com/J3vb/OwnCord/Server/syncutil"
)

const (
	// webhookPostsPerMinute is the sustained post rate of one webhook.
	webhookPostsPerMinute = 30
	// webhookBurst is how many posts a quiet webhook may send back to back.
	webhookBurst = 10
	// webhookIdleAfter is how long a bucket sits unused before the next sweep drops it.
	webhookIdleAfter = 5 * time.Minute
)

type webhookBucket struct {
	tokens float64
	last   time.Time
}

// webhookLimiter is one token bucket per webhook, in memory. Idle buckets are swept lazily on the posts that
// follow, so it needs no goroutine.
type webhookLimiter struct {
	mu        syncutil.Mutex
	buckets   map[int64]*webhookBucket
	now       func() time.Time
	lastSweep time.Time
}

func newWebhookLimiter() *webhookLimiter {
	return &webhookLimiter{buckets: make(map[int64]*webhookBucket), now: time.Now}
}

// allow spends one token of webhook id; when none is left it returns how long until one is.
func (l *webhookLimiter) allow(id int64) (ok bool, retryAfter time.Duration) {
	l.mu.Lock()
	defer l.mu.Unlock()
	now := l.now()
	l.sweepLocked(now)
	b := l.buckets[id]
	if b == nil {
		b = &webhookBucket{tokens: webhookBurst, last: now}
		l.buckets[id] = b
	}
	perSecond := float64(webhookPostsPerMinute) / 60
	b.tokens = min(webhookBurst, b.tokens+now.Sub(b.last).Seconds()*perSecond)
	b.last = now
	if b.tokens >= 1 {
		b.tokens--
		return true, 0
	}
	wait := time.Duration((1 - b.tokens) / perSecond * float64(time.Second))
	return false, max(wait, time.Second)
}

func (l *webhookLimiter) sweepLocked(now time.Time) {
	if now.Sub(l.lastSweep) < time.Minute {
		return
	}
	l.lastSweep = now
	for id, b := range l.buckets {
		if now.Sub(b.last) > webhookIdleAfter {
			delete(l.buckets, id)
		}
	}
}

// forget drops a deleted webhook's bucket.
func (l *webhookLimiter) forget(id int64) {
	l.mu.Lock()
	defer l.mu.Unlock()
	delete(l.buckets, id)
}
