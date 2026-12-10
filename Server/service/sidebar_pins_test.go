package service

import (
	"context"
	"errors"
	"maps"
	"slices"
	"sync"
	"sync/atomic"
	"testing"

	"github.com/J3vb/OwnCord/Server/db"
	"github.com/J3vb/OwnCord/Server/permissions"
)

type sidebarPinFixture struct {
	database *db.DB
	pins     *SidebarPinService
	perms    *PermissionService
}

func newSidebarPinFixture(t *testing.T) *sidebarPinFixture {
	t.Helper()
	f := newThreadFixture(t)
	return &sidebarPinFixture{database: f.database, perms: f.perms, pins: NewSidebarPinService(f.database, f.perms)}
}

func (f *sidebarPinFixture) channel(t *testing.T, id int64) int64 {
	t.Helper()
	seedChannel(t, f.database, &db.Channel{ID: id, Name: "pin-" + seedUsername(id), Type: "text"})
	return id
}

func (f *sidebarPinFixture) set(t *testing.T, userID, channelID int64, pinned bool) ([]int64, int64) {
	t.Helper()
	ids, rev, err := f.pins.SetPin(context.Background(), userID, channelID, pinned)
	if err != nil {
		t.Fatalf("SetPin(user=%d, ch=%d, %v): %v", userID, channelID, pinned, err)
	}
	return ids, rev
}

func TestSidebarPins_PinOrderRevAndIdempotence(t *testing.T) {
	t.Parallel()
	f := newSidebarPinFixture(t)
	a, b := f.channel(t, 20), f.channel(t, 21)

	ids, rev := f.set(t, thrOwner, a, true)
	if !slices.Equal(ids, []int64{a}) || rev != 1 {
		t.Fatalf("first pin = %v rev %d, want [%d] rev 1", ids, rev, a)
	}
	ids, rev = f.set(t, thrOwner, b, true)
	if !slices.Equal(ids, []int64{a, b}) || rev != 2 {
		t.Fatalf("second pin = %v rev %d, want oldest first and rev 2", ids, rev)
	}
	// A repeat is a no-op: the list comes back and the rev stays.
	ids, rev = f.set(t, thrOwner, a, true)
	if !slices.Equal(ids, []int64{a, b}) || rev != 2 {
		t.Fatalf("repeat pin = %v rev %d, want the same list and rev 2", ids, rev)
	}
	// Another user's list is separate.
	ids, rev = f.set(t, thrOther, b, true)
	if !slices.Equal(ids, []int64{b}) || rev != 1 {
		t.Fatalf("other user = %v rev %d, want [%d] rev 1", ids, rev, b)
	}
	ids, rev = f.set(t, thrOwner, a, false)
	if !slices.Equal(ids, []int64{b}) || rev != 3 {
		t.Fatalf("unpin = %v rev %d, want [%d] rev 3", ids, rev, b)
	}
	// Unpinning something not pinned changes nothing.
	ids, rev = f.set(t, thrOwner, a, false)
	if !slices.Equal(ids, []int64{b}) || rev != 3 {
		t.Fatalf("repeat unpin = %v rev %d, want the same list and rev 3", ids, rev)
	}
	got, gotRev, err := f.pins.ListPins(context.Background(), thrOwner, nil)
	if err != nil || !slices.Equal(got, []int64{b}) || gotRev != 3 {
		t.Fatalf("ListPins = %v rev %d, %v", got, gotRev, err)
	}
}

func TestSidebarPins_EmptyListIsNotNil(t *testing.T) {
	t.Parallel()
	f := newSidebarPinFixture(t)
	ids, rev, err := f.pins.ListPins(context.Background(), thrOwner, nil)
	if err != nil || ids == nil || len(ids) != 0 || rev != 0 {
		t.Fatalf("ListPins = %#v rev %d, %v; want an empty non-nil list and rev 0", ids, rev, err)
	}
}

func TestSidebarPins_PinNeedsReadAccessUnpinDoesNot(t *testing.T) {
	t.Parallel()
	f := newSidebarPinFixture(t)
	ctx := context.Background()
	ch := f.channel(t, 20)
	f.set(t, thrOther, ch, true)

	seedChannelUserOverride(t, f.database, thrOther, ch, 0, permissions.ReadMessages)
	f.perms.InvalidateAll()

	other := f.channel(t, 21)
	seedChannelUserOverride(t, f.database, thrOther, other, 0, permissions.ReadMessages)
	f.perms.InvalidateAll()
	if _, _, err := f.pins.SetPin(ctx, thrOther, other, true); !errors.Is(err, ErrNotFound) {
		t.Fatalf("pin of an unreadable channel = %v, want ErrNotFound", err)
	}
	if _, _, err := f.pins.SetPin(ctx, thrOther, 9999, true); !errors.Is(err, ErrNotFound) {
		t.Fatalf("pin of an unknown channel = %v, want ErrNotFound", err)
	}
	if _, _, err := f.pins.SetPin(ctx, thrOther, 0, true); !errors.Is(err, ErrBadRequest) {
		t.Fatalf("pin of channel 0 = %v, want ErrBadRequest", err)
	}
	// The pin made before access was lost is hidden from the list, and may still be dropped.
	ids, rev, err := f.pins.ListPins(ctx, thrOther, nil)
	if err != nil || len(ids) != 0 || rev != 1 {
		t.Fatalf("ListPins after losing access = %v rev %d, %v; want empty at rev 1", ids, rev, err)
	}
	ids, rev, err = f.pins.SetPin(ctx, thrOther, ch, false)
	if err != nil || len(ids) != 0 || rev != 2 {
		t.Fatalf("unpin without access = %v rev %d, %v; want empty at rev 2", ids, rev, err)
	}
}

func TestSidebarPins_DMNeedsMembership(t *testing.T) {
	t.Parallel()
	f := newSidebarPinFixture(t)
	ctx := context.Background()
	dm, _, err := f.database.GetOrCreateDMChannel(ctx, thrOwner, thrOther)
	if err != nil {
		t.Fatalf("GetOrCreateDMChannel: %v", err)
	}
	ids, _ := f.set(t, thrOwner, dm.ID, true)
	if !slices.Equal(ids, []int64{dm.ID}) {
		t.Fatalf("member pin = %v, want the DM", ids)
	}
	if _, _, err := f.pins.SetPin(ctx, thrMod, dm.ID, true); !errors.Is(err, ErrNotFound) {
		t.Fatalf("non-member DM pin = %v, want ErrNotFound", err)
	}
}

func TestSidebarPins_LimitIsFifty(t *testing.T) {
	t.Parallel()
	f := newSidebarPinFixture(t)
	ctx := context.Background()
	for i := range int64(MaxSidebarPins) {
		f.set(t, thrOwner, f.channel(t, 100+i), true)
	}
	extra := f.channel(t, 500)
	if _, _, err := f.pins.SetPin(ctx, thrOwner, extra, true); !errors.Is(err, ErrBadRequest) {
		t.Fatalf("51st pin = %v, want ErrBadRequest", err)
	}
	ids, rev, err := f.pins.ListPins(ctx, thrOwner, nil)
	if err != nil || len(ids) != MaxSidebarPins || rev != MaxSidebarPins {
		t.Fatalf("after the refusal: %d pins rev %d, %v; want %d at rev %d", len(ids), rev, err, MaxSidebarPins, MaxSidebarPins)
	}
	// Re-pinning one already held at the cap is a no-op, not a refusal.
	if _, rev := f.set(t, thrOwner, 100, true); rev != MaxSidebarPins {
		t.Fatalf("repeat pin at the cap bumped rev to %d", rev)
	}
	// Dropping one makes room.
	f.set(t, thrOwner, 100, false)
	f.set(t, thrOwner, extra, true)
}

func TestSidebarPins_ListPinsAmongSkipsTheLookupButNeverKeepsAnUnreadablePin(t *testing.T) {
	t.Parallel()
	f := newSidebarPinFixture(t)
	a, b := f.channel(t, 20), f.channel(t, 21)
	f.set(t, thrOwner, a, true)
	f.set(t, thrOwner, b, true)
	seedChannelUserOverride(t, f.database, thrOwner, a, 0, permissions.ReadMessages)
	f.perms.InvalidateAll()
	ids, rev, err := f.pins.ListPins(context.Background(), thrOwner, map[int64]struct{}{b: {}})
	if err != nil || !slices.Equal(ids, []int64{b}) || rev != 2 {
		t.Fatalf("ListPins among = %v rev %d, %v; want [%d] rev 2", ids, rev, err, b)
	}
}

// Edge case: two requests of one user race. Each change is one transaction that bumps the rev and reads the
// list back, so the rev ends at the number of real changes and every reply is internally consistent.
func TestSidebarPins_ConcurrentSetPinKeepsRevAndListConsistent(t *testing.T) {
	t.Parallel()
	f := newSidebarPinFixture(t)
	const per = 8
	chans := make([]int64, 2*per)
	for i := range chans {
		chans[i] = f.channel(t, int64(200+i))
	}
	type reply struct {
		ids []int64
		rev int64
	}
	var mu sync.Mutex
	var replies []reply
	var wg sync.WaitGroup
	for g := range 2 {
		wg.Go(func() {
			for _, ch := range chans[g*per : (g+1)*per] {
				ids, rev, err := f.pins.SetPin(context.Background(), thrOwner, ch, true)
				if err != nil {
					t.Errorf("SetPin(%d): %v", ch, err)
					return
				}
				mu.Lock()
				replies = append(replies, reply{ids, rev})
				mu.Unlock()
			}
		})
	}
	wg.Wait()
	for _, r := range replies {
		// Only pins ran, so every committed state has exactly rev pins.
		if int64(len(r.ids)) != r.rev {
			t.Errorf("reply holds %d pins at rev %d, want them equal", len(r.ids), r.rev)
		}
	}
	ids, rev, err := f.pins.ListPins(context.Background(), thrOwner, nil)
	if err != nil || rev != 2*per || len(ids) != 2*per {
		t.Fatalf("final = %d pins rev %d, %v; want %d changes counted", len(ids), rev, err, 2*per)
	}
}

// Edge case: a pinned channel is deleted. Its pin rows go with it and the list loses it.
func TestSidebarPins_DeletedChannelDisappearsFromListPins(t *testing.T) {
	t.Parallel()
	f := newSidebarPinFixture(t)
	ctx := context.Background()
	a, b := f.channel(t, 20), f.channel(t, 21)
	f.set(t, thrOwner, a, true)
	f.set(t, thrOwner, b, true)
	if err := f.database.DeleteChannel(ctx, a); err != nil {
		t.Fatalf("DeleteChannel: %v", err)
	}
	ids, _, err := f.pins.ListPins(ctx, thrOwner, nil)
	if err != nil || !slices.Equal(ids, []int64{b}) {
		t.Fatalf("ListPins = %v, %v; want only the surviving channel", ids, err)
	}
	raw, err := f.database.ListSidebarPins(ctx, thrOwner)
	if err != nil || !slices.Equal(raw.ChannelIDs, []int64{b}) {
		t.Fatalf("stored pins = %v, %v; want the deleted channel's row gone", raw.ChannelIDs, err)
	}
}

// Pins the user can no longer read must not hold the cap: at 50, a new pin drops them and goes through.
func TestSidebarPins_CapDropsPinsTheUserCanNoLongerRead(t *testing.T) {
	t.Parallel()
	f := newSidebarPinFixture(t)
	ctx := context.Background()
	first := make([]int64, MaxSidebarPins)
	for i := range first {
		first[i] = f.channel(t, int64(100+i))
		f.set(t, thrOwner, first[i], true)
	}
	for _, id := range first[:3] {
		seedChannelUserOverride(t, f.database, thrOwner, id, 0, permissions.ReadMessages)
	}
	f.perms.InvalidateAll()

	extra := f.channel(t, 500)
	ids, rev := f.set(t, thrOwner, extra, true)
	if len(ids) != MaxSidebarPins-3+1 || ids[len(ids)-1] != extra {
		t.Fatalf("after the pin: %d pins ending %v, want the 47 readable ones plus the new pin", len(ids), ids[len(ids)-1])
	}
	if rev != MaxSidebarPins+1 {
		t.Fatalf("rev = %d, want %d: pruning is not a change the user sees", rev, MaxSidebarPins+1)
	}
	raw, err := f.database.ListSidebarPins(ctx, thrOwner)
	if err != nil || len(raw.ChannelIDs) != MaxSidebarPins-3+1 || slices.Contains(raw.ChannelIDs, first[0]) {
		t.Fatalf("stored = %d pins, %v; want the unreadable rows gone", len(raw.ChannelIDs), err)
	}
	// With every pin readable the cap still refuses.
	for i := len(raw.ChannelIDs); i < MaxSidebarPins; i++ {
		f.set(t, thrOwner, f.channel(t, int64(600+i)), true)
	}
	if _, _, err := f.pins.SetPin(ctx, thrOwner, f.channel(t, 900), true); !errors.Is(err, ErrBadRequest) {
		t.Fatalf("pin over a full readable list = %v, want ErrBadRequest", err)
	}
}

// A DM the ready snapshot does not list (closed) is still the user's: it stays in the list.
func TestSidebarPins_ListPinsKeepsAMemberDMOutsideTheCallersSet(t *testing.T) {
	t.Parallel()
	f := newSidebarPinFixture(t)
	ctx := context.Background()
	dm, _, err := f.database.GetOrCreateDMChannel(ctx, thrOwner, thrOther)
	if err != nil {
		t.Fatal(err)
	}
	ch := f.channel(t, 20)
	f.set(t, thrOwner, dm.ID, true)
	f.set(t, thrOwner, ch, true)
	ids, _, err := f.pins.ListPins(ctx, thrOwner, map[int64]struct{}{ch: {}})
	if err != nil || !slices.Equal(ids, []int64{dm.ID, ch}) {
		t.Fatalf("ListPins = %v, %v; want the DM kept by membership", ids, err)
	}
}

// failingReadStore fails every channel lookup after the first, which is the access gate's.
type failingReadStore struct {
	SidebarPinStore
	calls atomic.Int32
}

func (s *failingReadStore) GetChannel(ctx context.Context, id int64) (*db.Channel, error) {
	if s.calls.Add(1) > 1 {
		return nil, errors.New("read failed")
	}
	return s.SidebarPinStore.GetChannel(ctx, id)
}

// The write landed, so a filter failure afterwards is not reported as a failure.
func TestSidebarPins_FilterFailureAfterTheWriteReturnsTheStoredList(t *testing.T) {
	t.Parallel()
	f := newSidebarPinFixture(t)
	a, b := f.channel(t, 20), f.channel(t, 21)
	f.set(t, thrOwner, a, true)
	svc := NewSidebarPinService(&failingReadStore{SidebarPinStore: f.database}, f.perms)
	ids, rev, err := svc.SetPin(context.Background(), thrOwner, b, true)
	if err != nil || !slices.Equal(ids, []int64{a, b}) || rev != 2 {
		t.Fatalf("SetPin = %v rev %d, %v; want the stored list and rev 2", ids, rev, err)
	}
	if raw, _ := f.database.ListSidebarPins(context.Background(), thrOwner); !slices.Equal(raw.ChannelIDs, []int64{a, b}) {
		t.Fatalf("stored = %v, want the pin kept", raw.ChannelIDs)
	}
}

// A refresh after an access change raises the rev and filters with the verdict at that moment, so of two
// refreshes around a change the later one carries the newer list at the higher rev.
func TestSidebarPins_RefreshPinsRaisesTheRevAndFiltersWithTheCurrentVerdict(t *testing.T) {
	t.Parallel()
	f := newSidebarPinFixture(t)
	ctx := context.Background()
	a, b := f.channel(t, 20), f.channel(t, 21)
	f.set(t, thrOwner, a, true)
	f.set(t, thrOwner, b, true)

	seedChannelUserOverride(t, f.database, thrOwner, a, 0, permissions.ReadMessages)
	f.perms.InvalidateAll()
	lost, lostRev, err := f.pins.RefreshPins(ctx, thrOwner)
	if err != nil || !slices.Equal(lost, []int64{b}) || lostRev != 3 {
		t.Fatalf("refresh after losing a = %v rev %d, %v; want [%d] rev 3", lost, lostRev, err, b)
	}

	if err := f.database.DeleteChannelUserOverride(ctx, a, thrOwner); err != nil {
		t.Fatal(err)
	}
	f.perms.InvalidateAll()
	back, backRev, err := f.pins.RefreshPins(ctx, thrOwner)
	if err != nil || !slices.Equal(back, []int64{a, b}) || backRev != 4 {
		t.Fatalf("refresh after getting a back = %v rev %d, %v; want [%d %d] rev 4", back, backRev, err, a, b)
	}
}

// Edge case: refreshes race the user's own pin changes. Every reply is at a rev no other reply shares, so a
// client ordering by rev never has to choose between two different lists at one rev, and since only pins run,
// a higher rev never holds fewer pins (a list read outside its bump's transaction could).
func TestSidebarPins_RefreshPinsRacingSetPinNeverShareARev(t *testing.T) {
	t.Parallel()
	f := newSidebarPinFixture(t)
	const per = 6
	chans := make([]int64, per)
	for i := range chans {
		chans[i] = f.channel(t, int64(300+i))
	}
	f.set(t, thrOwner, chans[0], true)
	var mu sync.Mutex
	seen := map[int64]int{}
	sizes := map[int64]int{}
	record := func(ids []int64, rev int64) {
		mu.Lock()
		seen[rev]++
		sizes[rev] = len(ids)
		mu.Unlock()
	}
	var wg sync.WaitGroup
	wg.Go(func() {
		for _, ch := range chans[1:] {
			ids, rev, err := f.pins.SetPin(context.Background(), thrOwner, ch, true)
			if err != nil {
				t.Errorf("SetPin(%d): %v", ch, err)
				return
			}
			record(ids, rev)
		}
	})
	wg.Go(func() {
		for range per {
			ids, rev, err := f.pins.RefreshPins(context.Background(), thrOwner)
			if err != nil {
				t.Errorf("RefreshPins: %v", err)
				return
			}
			record(ids, rev)
		}
	})
	wg.Wait()
	for rev, n := range seen {
		if n != 1 {
			t.Errorf("rev %d answered %d times, want once", rev, n)
		}
	}
	revs := slices.Sorted(maps.Keys(sizes))
	for i := 1; i < len(revs); i++ {
		if sizes[revs[i]] < sizes[revs[i-1]] {
			t.Errorf("rev %d holds %d pins, fewer than rev %d's %d", revs[i], sizes[revs[i]], revs[i-1], sizes[revs[i-1]])
		}
	}
	if _, rev, err := f.pins.ListPins(context.Background(), thrOwner, nil); err != nil || rev != 1+2*per-1 {
		t.Fatalf("final rev %d, %v; want %d", rev, err, 1+2*per-1)
	}
}
