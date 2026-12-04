package ws

import (
	"context"
	"sync/atomic"
	"testing"

	"github.com/J3vb/OwnCord/Server/db"
)

type listCountingReader struct {
	*db.DB
	lists atomic.Int32
}

func (r *listCountingReader) ListMembers(ctx context.Context) ([]db.MemberSummary, error) {
	r.lists.Add(1)
	return r.DB.ListMembers(ctx)
}

// A caller whose lookup missed, and which reaches the flight only after another caller's
// flight for the same generation stored its list and finished, reuses that list: singleflight
// joins only calls that overlap, so without the re-check inside the flight it reads again.
func TestReadyMembers_LateCallerReusesAFinishedFlight(t *testing.T) {
	database, err := db.Open(":memory:")
	if err != nil {
		t.Fatalf("db.Open: %v", err)
	}
	t.Cleanup(func() { _ = database.Close() })
	if err := db.Migrate(database); err != nil {
		t.Fatalf("Migrate: %v", err)
	}
	ctx := context.Background()
	if _, err := database.CreateUser(ctx, "late-caller", "hash", 4); err != nil {
		t.Fatalf("CreateUser: %v", err)
	}
	hub := newTestHub(t, database, nil, nil)
	reader := &listCountingReader{DB: database}

	var fired atomic.Bool
	var early *memberRoster
	readyMembersBeforeFlightHook = func() {
		if !fired.CompareAndSwap(false, true) {
			return
		}
		var err error
		if early, err = hub.readyMembers(ctx, reader); err != nil {
			t.Errorf("the earlier caller's readyMembers: %v", err)
		}
	}
	t.Cleanup(func() { readyMembersBeforeFlightHook = nil })

	late, err := hub.readyMembers(ctx, reader)
	if err != nil {
		t.Fatalf("readyMembers: %v", err)
	}
	if !fired.Load() {
		t.Fatal("the hook never ran: the late caller hit the cache before its flight")
	}
	if got := reader.lists.Load(); got != 1 {
		t.Errorf("two callers at one generation ran %d ListMembers reads, want 1", got)
	}
	if late != early || len(late.members) != 1 {
		t.Errorf("the late caller got roster %p with %d members, want the earlier caller's %p with 1",
			late, len(late.members), early)
	}
}
