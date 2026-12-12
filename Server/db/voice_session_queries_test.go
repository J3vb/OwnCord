package db_test

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/J3vb/OwnCord/Server/db"
	"github.com/J3vb/OwnCord/Server/internal/testdb"
)

func mustSession(t *testing.T, database *db.DB, chID int64) *db.VoiceChannelSession {
	t.Helper()
	s, err := database.GetVoiceChannelSession(context.Background(), chID)
	if err != nil {
		t.Fatalf("GetVoiceChannelSession: %v", err)
	}
	if s == nil {
		t.Fatalf("channel %d has no session", chID)
	}
	return s
}

func TestVoiceSession_FirstJoinStartsIt_LaterJoinsKeepIt(t *testing.T) {
	database := testdb.Open(t)
	ctx := context.Background()
	a := seedVoiceUser(t, database, "sess-a")
	b := seedVoiceUser(t, database, "sess-b")
	ch := seedVoiceChannel(t, database, "sess-vc")

	mustDo(t, "join a", database.JoinVoiceChannel(ctx, a, ch))
	first := mustSession(t, database, ch)
	stateA, err := database.GetVoiceState(ctx, a)
	mustDo(t, "GetVoiceState", err)
	if first.StartedAt != stateA.JoinedAt {
		t.Fatalf("StartedAt = %q, want a's join token %q", first.StartedAt, stateA.JoinedAt)
	}

	_, err = database.SetVoiceChannelStatus(ctx, a, ch, "Helldivers, join!")
	mustDo(t, "SetVoiceChannelStatus", err)

	// b joins, a leaves, a comes back: the channel was never empty, so the session and status stay.
	mustDo(t, "join b", database.JoinVoiceChannelIfCapacity(ctx, b, ch, 10))
	mustDo(t, "leave a", database.LeaveVoiceChannel(ctx, a))
	mustDo(t, "rejoin a", database.JoinVoiceChannel(ctx, a, ch))
	// a's own takeover on another device (same channel) keeps it too.
	mustDo(t, "takeover a", database.JoinVoiceChannel(ctx, a, ch))

	now := mustSession(t, database, ch)
	if now.StartedAt != first.StartedAt || now.Status != "Helldivers, join!" {
		t.Fatalf("session changed while occupied: %+v, started as %+v", now, first)
	}
}

// Edge case 2 of the plan: everyone leaves, someone joins again.
func TestVoiceSession_EmptiedChannelStartsFreshOnNextJoin(t *testing.T) {
	database := testdb.Open(t)
	ctx := context.Background()
	a := seedVoiceUser(t, database, "fresh-a")
	b := seedVoiceUser(t, database, "fresh-b")
	ch := seedVoiceChannel(t, database, "fresh-vc")

	mustDo(t, "join a", database.JoinVoiceChannel(ctx, a, ch))
	set, err := database.SetVoiceChannelStatus(ctx, a, ch, "old news")
	mustDo(t, "SetVoiceChannelStatus", err)
	mustDo(t, "leave a", database.LeaveVoiceChannel(ctx, a))

	occupied, err := database.GetOccupiedVoiceChannelSessions(ctx)
	mustDo(t, "GetOccupiedVoiceChannelSessions", err)
	if len(occupied) != 0 {
		t.Fatalf("an empty channel is still listed: %+v", occupied)
	}

	mustDo(t, "join b", database.JoinVoiceChannel(ctx, b, ch))
	fresh := mustSession(t, database, ch)
	if fresh.Status != "" || fresh.StatusBy != nil {
		t.Fatalf("status survived the empty channel: %+v", fresh)
	}
	if fresh.StartedAt == set.StartedAt {
		t.Fatal("the new session kept the old start")
	}
	if fresh.Rev <= set.Rev {
		t.Fatalf("rev went from %d to %d; it must only rise", set.Rev, fresh.Rev)
	}
	occupied, err = database.GetOccupiedVoiceChannelSessions(ctx)
	mustDo(t, "GetOccupiedVoiceChannelSessions", err)
	if len(occupied) != 1 || occupied[0].ChannelID != ch {
		t.Fatalf("occupied sessions = %+v, want only %d", occupied, ch)
	}
}

func TestVoiceSession_SwitchingIntoAnEmptyChannelStartsItsSession(t *testing.T) {
	database := testdb.Open(t)
	ctx := context.Background()
	a := seedVoiceUser(t, database, "switch-a")
	ch1 := seedVoiceChannel(t, database, "switch-1")
	ch2 := seedVoiceChannel(t, database, "switch-2")

	mustDo(t, "join ch1", database.JoinVoiceChannel(ctx, a, ch1))
	mustDo(t, "switch to ch2", database.JoinVoiceChannel(ctx, a, ch2))
	s := mustSession(t, database, ch2)
	state, err := database.GetVoiceState(ctx, a)
	mustDo(t, "GetVoiceState", err)
	if s.StartedAt != state.JoinedAt {
		t.Fatalf("ch2 session started at %q, want the switch's token %q", s.StartedAt, state.JoinedAt)
	}
}

func TestVoiceSession_StatusNeedsMembershipAndRevRises(t *testing.T) {
	database := testdb.Open(t)
	ctx := context.Background()
	a := seedVoiceUser(t, database, "rev-a")
	outsider := seedVoiceUser(t, database, "rev-out")
	ch := seedVoiceChannel(t, database, "rev-vc")
	other := seedVoiceChannel(t, database, "rev-other")

	mustDo(t, "join a", database.JoinVoiceChannel(ctx, a, ch))
	mustDo(t, "join outsider elsewhere", database.JoinVoiceChannel(ctx, outsider, other))
	if _, err := database.SetVoiceChannelStatus(ctx, outsider, ch, "hi"); !errors.Is(err, db.ErrNotInVoiceChannel) {
		t.Fatalf("outsider set: err = %v, want ErrNotInVoiceChannel", err)
	}

	s1, err := database.SetVoiceChannelStatus(ctx, a, ch, "one")
	mustDo(t, "set one", err)
	s2, err := database.SetVoiceChannelStatus(ctx, a, ch, "")
	mustDo(t, "clear", err)
	if s2.Rev <= s1.Rev || s2.Status != "" || s1.StatusBy == nil || *s1.StatusBy != a {
		t.Fatalf("s1 = %+v, s2 = %+v", s1, s2)
	}
}

func TestVoiceSession_StatusOnAChannelWithoutARowStartsAtItsEarliestJoin(t *testing.T) {
	database := testdb.Open(t)
	ctx := context.Background()
	a := seedVoiceUser(t, database, "norow-a")
	ch := seedVoiceChannel(t, database, "norow-vc")
	mustDo(t, "join a", database.JoinVoiceChannel(ctx, a, ch))
	_, err := database.ExecContext(ctx, `DELETE FROM voice_channel_sessions`)
	mustDo(t, "drop row", err)

	s, err := database.SetVoiceChannelStatus(ctx, a, ch, "late")
	mustDo(t, "SetVoiceChannelStatus", err)
	state, err := database.GetVoiceState(ctx, a)
	mustDo(t, "GetVoiceState", err)
	if s.StartedAt != state.JoinedAt || s.Status != "late" {
		t.Fatalf("session = %+v, want start %q", s, state.JoinedAt)
	}
}

func TestVoiceJoinTime(t *testing.T) {
	database := testdb.Open(t)
	ctx := context.Background()
	a := seedVoiceUser(t, database, "time-a")
	ch := seedVoiceChannel(t, database, "time-vc")
	before := time.Now().Add(-time.Second)
	mustDo(t, "join", database.JoinVoiceChannel(ctx, a, ch))
	state, err := database.GetVoiceState(ctx, a)
	mustDo(t, "GetVoiceState", err)
	got, ok := db.VoiceJoinTime(state.JoinedAt)
	if !ok || got.Before(before) || got.After(time.Now().Add(time.Second)) {
		t.Fatalf("VoiceJoinTime(%q) = %v, %v", state.JoinedAt, got, ok)
	}
	for _, bad := range []string{"", "short", "not-a-time-at-all-but-long-enough-0001"} {
		if _, ok := db.VoiceJoinTime(bad); ok {
			t.Errorf("VoiceJoinTime(%q) ok = true", bad)
		}
	}
}

func TestVoiceSession_OnlyServerVoiceChannelsGetOne(t *testing.T) {
	database := testdb.Open(t)
	ctx := context.Background()
	a := seedVoiceUser(t, database, "sess-dm-a")
	dm := mustCreateChannel(t, database, "sess-dm", "dm", "", "", 0)

	mustDo(t, "join dm", database.JoinVoiceChannel(ctx, a, dm))
	s, err := database.GetVoiceChannelSession(ctx, dm)
	mustDo(t, "GetVoiceChannelSession", err)
	if s != nil {
		t.Fatalf("a DM call got a session: %+v", s)
	}
}
