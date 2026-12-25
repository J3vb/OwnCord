//go:build !deadlock

package metrics

import (
	"testing"
	"time"
)

// The deadlock-detecting mutex allocates on Lock, so the zero-allocation claim
// is checked in the ordinary build only (as in window_alloc_test.go).
func TestSlowRoutes_ObserveDoesNotAllocate(t *testing.T) {
	clock := newFakeClock()
	s := NewSlowRoutes(clock.now)
	s.Observe("GET", "/api/v1/channels/{id}/messages", time.Millisecond) // the route's ring exists from here on
	allocs := testing.AllocsPerRun(100, func() {
		s.Observe("GET", "/api/v1/channels/{id}/messages", 3*time.Millisecond)
	})
	if allocs != 0 {
		t.Fatalf("Observe on a known route allocates %v times, want 0", allocs)
	}
}

func BenchmarkSlowRoutesObserve(b *testing.B) {
	clock := newFakeClock()
	s := NewSlowRoutes(clock.now)
	s.Observe("GET", "/api/v1/channels/{id}/messages", time.Millisecond)
	b.ReportAllocs()
	for b.Loop() {
		s.Observe("GET", "/api/v1/channels/{id}/messages", 3*time.Millisecond)
	}
}
