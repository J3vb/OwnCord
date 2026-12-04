package service

import (
	"errors"
	"testing"

	"github.com/J3vb/OwnCord/Server/db"
	"github.com/J3vb/OwnCord/Server/permissions"
)

func TestThreadGetVisible(t *testing.T) {
	t.Parallel()
	f := newThreadFixture(t)
	th := f.start(t, thrOwner, "open")
	yes := true
	arch := f.start(t, thrMod, "old")
	if _, err := f.threads.Update(bg(), UpdateThreadParams{UserID: thrMod, ThreadID: arch.ID, Archived: &yes}); err != nil {
		t.Fatal(err)
	}

	for _, id := range []int64{th.ID, arch.ID} {
		got, err := f.threads.GetVisible(bg(), thrOther, id)
		if err != nil || got == nil || got.ID != id || got.ParentID != thrParent {
			t.Fatalf("GetVisible(%d) = %+v, %v", id, got, err)
		}
	}
	if _, err := f.threads.GetVisible(bg(), thrOther, 987654); !errors.Is(err, ErrNotFound) {
		t.Fatalf("missing thread err = %v, want ErrNotFound", err)
	}
	if _, err := f.threads.GetVisible(bg(), thrOther, 0); !errors.Is(err, ErrNotFound) {
		t.Fatalf("zero id err = %v, want ErrNotFound", err)
	}

	// A parent the caller cannot read answers exactly like a missing thread.
	seedChannelOverride(t, f.database, permissions.MemberRoleID, thrParent, 0, permissions.ReadMessages)
	f.perms.InvalidateAll()
	_, hiddenErr := f.threads.GetVisible(bg(), thrOther, th.ID)
	_, missingErr := f.threads.GetVisible(bg(), thrOther, 987654)
	if !errors.Is(hiddenErr, ErrNotFound) || errors.Is(hiddenErr, ErrForbidden) {
		t.Fatalf("hidden parent err = %v, want ErrNotFound only", hiddenErr)
	}
	if hiddenErr.Error() != missingErr.Error() {
		t.Fatalf("hidden %q differs from missing %q", hiddenErr, missingErr)
	}
	// The moderator's role keeps reading it.
	if _, err := f.threads.GetVisible(bg(), thrMod, th.ID); err != nil {
		t.Fatalf("moderator GetVisible: %v", err)
	}
}

func TestThreadGetVisible_NSFWParentAsksForAcknowledgement(t *testing.T) {
	t.Parallel()
	f := newThreadFixture(t)
	const nsfwParent = 11
	seedChannel(t, f.database, &db.Channel{ID: nsfwParent, Name: "spicy", Type: "text"})
	if _, err := f.database.ExecContext(bg(), `UPDATE channels SET nsfw = 1 WHERE id = ?`, nsfwParent); err != nil {
		t.Fatal(err)
	}
	res, err := f.database.ExecContext(bg(), `INSERT INTO messages (channel_id, user_id, content) VALUES (?, ?, 'x')`, nsfwParent, thrOwner)
	if err != nil {
		t.Fatal(err)
	}
	mid, _ := res.LastInsertId()
	th, _, err := f.database.CreateThread(bg(), db.NewThread{ParentID: nsfwParent, StarterMessageID: mid, OwnerID: thrOwner, Name: "n", AutoArchiveMinutes: 1440})
	if err != nil {
		t.Fatal(err)
	}
	_, err = f.threads.GetVisible(bg(), thrOther, th.ID)
	if !errors.Is(err, permissions.ErrNSFWUnacknowledged) || !errors.Is(err, ErrForbidden) {
		t.Fatalf("unacknowledged err = %v, want the list's NSFW refusal", err)
	}
	if err := NewNSFWService(f.database, f.perms).Acknowledge(bg(), thrOther, nsfwParent); err != nil {
		t.Fatal(err)
	}
	if got, err := f.threads.GetVisible(bg(), thrOther, th.ID); err != nil || got.ID != th.ID {
		t.Fatalf("acknowledged GetVisible = %+v, %v", got, err)
	}
}
