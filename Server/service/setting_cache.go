package service

import (
	"sync/atomic"
	"time"
)

// settingCache holds one setting's parsed value for a short TTL. forget bumps a generation that every entry
// carries, so a read that began before a save and stores its value after forget is never served: the
// stale entry fails the generation check instead of living out the TTL.
type settingCache[T any] struct {
	gen atomic.Uint64
	cur atomic.Pointer[settingCacheEntry[T]]
}

type settingCacheEntry[T any] struct {
	value  T
	gen    uint64
	readAt time.Time
}

// get returns the cached value while it is younger than ttl and no forget came after its read began.
func (c *settingCache[T]) get(ttl time.Duration) (value T, ok bool) {
	e := c.cur.Load()
	if e == nil || e.gen != c.gen.Load() || time.Since(e.readAt) >= ttl {
		return value, false
	}
	return e.value, true
}

// begin is called before reading the setting; pass its result to put.
func (c *settingCache[T]) begin() uint64 { return c.gen.Load() }

// put stores a value read after begin returned gen.
func (c *settingCache[T]) put(gen uint64, value T) {
	c.cur.Store(&settingCacheEntry[T]{value: value, gen: gen, readAt: time.Now()})
}

// forget drops the cached value and every read still in flight.
func (c *settingCache[T]) forget() {
	c.gen.Add(1)
	c.cur.Store(nil)
}
