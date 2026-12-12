package db_test

import (
	"context"
	"errors"
	"slices"
	"strconv"
	"testing"

	"github.com/J3vb/OwnCord/Server/db"
	"github.com/J3vb/OwnCord/Server/internal/testdb"
)

func pinChannel(t *testing.T, database *db.DB, name string) int64 {
	t.Helper()
	return mustCreateChannel(t, database, name, "text", "", "", 0)
}

func TestSetSidebarPin_PinUnpinAndNoOpsKeepTheRev(t *testing.T) {
	t.Parallel()
	database := testdb.Open(t)
	ctx := context.Background()
	uid := seedUser(t, database, "pinner")
	a, b := pinChannel(t, database, "pin-a"), pinChannel(t, database, "pin-b")

	empty, err := database.ListSidebarPins(ctx, uid)
	if err != nil || empty.ChannelIDs == nil || len(empty.ChannelIDs) != 0 || empty.Rev != 0 {
		t.Fatalf("fresh list = %#v, %v; want an empty non-nil list at rev 0", empty, err)
	}

	steps := []struct {
		name    string
		channel int64
		pinned  bool
		want    []int64
		rev     int64
		changed bool
	}{
		{"pin a", a, true, []int64{a}, 1, true},
		{"pin b", b, true, []int64{a, b}, 2, true},
		{"pin a again", a, true, []int64{a, b}, 2, false},
		{"unpin a", a, false, []int64{b}, 3, true},
		{"unpin a again", a, false, []int64{b}, 3, false},
	}
	for _, s := range steps {
		got, changed, err := database.SetSidebarPin(ctx, uid, s.channel, s.pinned)
		if err != nil || !slices.Equal(got.ChannelIDs, s.want) || got.Rev != s.rev || changed != s.changed {
			t.Fatalf("%s = %v rev %d changed %v, %v; want %v rev %d changed %v",
				s.name, got.ChannelIDs, got.Rev, changed, err, s.want, s.rev, s.changed)
		}
	}
	listed, err := database.ListSidebarPins(ctx, uid)
	if err != nil || !slices.Equal(listed.ChannelIDs, []int64{b}) || listed.Rev != 3 {
		t.Fatalf("ListSidebarPins = %#v, %v; want [%d] at rev 3", listed, err, b)
	}
}

func TestSetSidebarPin_CapAndGoneChannel(t *testing.T) {
	t.Parallel()
	database := testdb.Open(t)
	ctx := context.Background()
	uid := seedUser(t, database, "capped")
	var first int64
	for i := range db.MaxSidebarPins {
		id := pinChannel(t, database, "cap-"+strconv.Itoa(i))
		if i == 0 {
			first = id
		}
		if _, _, err := database.SetSidebarPin(ctx, uid, id, true); err != nil {
			t.Fatalf("pin %d: %v", i, err)
		}
	}
	extra := pinChannel(t, database, "cap-extra")
	if _, _, err := database.SetSidebarPin(ctx, uid, extra, true); !errors.Is(err, db.ErrSidebarPinsFull) {
		t.Fatalf("pin over the cap = %v, want ErrSidebarPinsFull", err)
	}
	// The refused insert rolled back with its transaction, and a pin already held is still a no-op.
	listed, err := database.ListSidebarPins(ctx, uid)
	if err != nil || len(listed.ChannelIDs) != db.MaxSidebarPins || listed.Rev != db.MaxSidebarPins {
		t.Fatalf("after refusal: %d pins rev %d, %v", len(listed.ChannelIDs), listed.Rev, err)
	}
	if _, changed, err := database.SetSidebarPin(ctx, uid, first, true); err != nil || changed {
		t.Fatalf("repeat pin at the cap = changed %v, %v; want a no-op", changed, err)
	}

	other := seedUser(t, database, "gone-pinner")
	if _, _, err := database.SetSidebarPin(ctx, other, 987654, true); !errors.Is(err, db.ErrSidebarPinChannelGone) {
		t.Fatalf("pin of a missing channel = %v, want ErrSidebarPinChannelGone", err)
	}
	if got, err := database.ListSidebarPins(ctx, other); err != nil || got.Rev != 0 || len(got.ChannelIDs) != 0 {
		t.Fatalf("a refused pin left %#v, %v", got, err)
	}
}

func TestDeleteSidebarPins_DropsRowsWithoutBumpingTheRev(t *testing.T) {
	t.Parallel()
	database := testdb.Open(t)
	ctx := context.Background()
	uid := seedUser(t, database, "pruner")
	a, b, c := pinChannel(t, database, "prune-a"), pinChannel(t, database, "prune-b"), pinChannel(t, database, "prune-c")
	for _, id := range []int64{a, b, c} {
		if _, _, err := database.SetSidebarPin(ctx, uid, id, true); err != nil {
			t.Fatal(err)
		}
	}
	if err := database.DeleteSidebarPins(ctx, uid, []int64{a, c}); err != nil {
		t.Fatalf("DeleteSidebarPins: %v", err)
	}
	listed, err := database.ListSidebarPins(ctx, uid)
	if err != nil || !slices.Equal(listed.ChannelIDs, []int64{b}) || listed.Rev != 3 {
		t.Fatalf("after delete = %#v, %v; want [%d] at the unchanged rev 3", listed, err, b)
	}
	if err := database.DeleteSidebarPins(ctx, uid, nil); err != nil {
		t.Fatalf("DeleteSidebarPins(nil): %v", err)
	}
}

func TestBumpSidebarPins_RaisesTheRevAndKeepsThePins(t *testing.T) {
	t.Parallel()
	database := testdb.Open(t)
	ctx := context.Background()
	uid := seedUser(t, database, "bumper")
	a, b := pinChannel(t, database, "bump-a"), pinChannel(t, database, "bump-b")
	for _, id := range []int64{a, b} {
		if _, _, err := database.SetSidebarPin(ctx, uid, id, true); err != nil {
			t.Fatal(err)
		}
	}
	got, err := database.BumpSidebarPins(ctx, uid)
	if err != nil || !slices.Equal(got.ChannelIDs, []int64{a, b}) || got.Rev != 3 {
		t.Fatalf("bump = %#v, %v; want [%d %d] at rev 3", got, err, a, b)
	}
	listed, err := database.ListSidebarPins(ctx, uid)
	if err != nil || listed.Rev != 3 {
		t.Fatalf("after bump: listed %#v, %v; want rev 3 stored", listed, err)
	}
	// The next real change keeps counting from the bumped rev.
	if res, _, err := database.SetSidebarPin(ctx, uid, a, false); err != nil || res.Rev != 4 {
		t.Fatalf("unpin after bump = %#v, %v; want rev 4", res, err)
	}
}

func TestSidebarPins_GoWithTheChannelAndTheUser(t *testing.T) {
	t.Parallel()
	database := testdb.Open(t)
	ctx := context.Background()
	uid := seedUser(t, database, "cascader")
	a, b := pinChannel(t, database, "casc-a"), pinChannel(t, database, "casc-b")
	for _, id := range []int64{a, b} {
		if _, _, err := database.SetSidebarPin(ctx, uid, id, true); err != nil {
			t.Fatal(err)
		}
	}
	if err := database.DeleteChannel(ctx, a); err != nil {
		t.Fatal(err)
	}
	if got, err := database.ListSidebarPins(ctx, uid); err != nil || !slices.Equal(got.ChannelIDs, []int64{b}) {
		t.Fatalf("after channel delete = %#v, %v", got, err)
	}
	if _, err := database.ExecContext(ctx, `DELETE FROM users WHERE id = ?`, uid); err != nil {
		t.Fatal(err)
	}
	if n := scalarInt(t, database, `SELECT COUNT(*) FROM sidebar_pins WHERE user_id = ?`, uid) +
		scalarInt(t, database, `SELECT COUNT(*) FROM sidebar_pin_revs WHERE user_id = ?`, uid); n != 0 {
		t.Fatalf("rows left after the user went: %d", n)
	}
}
