package db_test

import (
	"context"
	"fmt"
	"slices"
	"strings"
	"testing"

	"github.com/J3vb/OwnCord/Server/db"
	"github.com/J3vb/OwnCord/Server/internal/testdb"
)

// unreadCountsBeforeGuildIndexSQL is the unread-counts query as it was before
// migration 096: one pass over every channel row with a per-row DM EXISTS. The
// rewrite must return exactly what it returned.
const unreadCountsBeforeGuildIndexSQL = `SELECT c.id,
        (SELECT COALESCE(MAX(m.id), 0) FROM messages m
          WHERE m.channel_id = c.id AND m.deleted = 0) AS last_msg_id,
        (SELECT COUNT(*) FROM (SELECT 1 FROM messages m
          WHERE m.channel_id = c.id AND m.deleted = 0
            AND m.id > COALESCE((SELECT rs.last_message_id FROM read_states rs
                                  WHERE rs.channel_id = c.id AND rs.user_id = ?), 0)
          LIMIT 100)) AS unread,
        COALESCE((SELECT rs.mention_count FROM read_states rs
                   WHERE rs.channel_id = c.id AND rs.user_id = ?), 0) AS mentions,
        COALESCE((SELECT rs.last_message_id FROM read_states rs
                   WHERE rs.channel_id = c.id AND rs.user_id = ?), 0) AS last_read
 FROM channels c
 WHERE c.import_pending = 0
   AND (c.type IN ('text', 'announcement', 'voice')
        OR (c.type = 'dm' AND EXISTS (SELECT 1 FROM dm_participants dp
                                       WHERE dp.channel_id = c.id AND dp.user_id = ?)))`

type guildIndexFixture struct {
	database                      *db.DB
	viewer, other, third          int64
	text, hidden, voice, announce int64
	forum, importing, thread      int64
	dm, othersDM, group           int64
	othersGroup, importingDM      int64
}

// seedGuildIndexFixture builds every kind of channel row the table holds:
// guild channels (one the viewer's role is denied), a forum, a channel still
// being imported, a thread, one-to-one and group DMs with and without the
// viewer, and an imported DM, with deleted messages and a read marker.
func seedGuildIndexFixture(t *testing.T) guildIndexFixture {
	t.Helper()
	ctx := context.Background()
	database := testdb.Open(t)
	f := guildIndexFixture{database: database}
	f.viewer = mustCreateUser(t, database, "viewer", "x", 4)
	f.other = mustCreateUser(t, database, "other", "x", 4)
	f.third = mustCreateUser(t, database, "third", "x", 4)

	f.text = mustCreateChannel(t, database, "general", "text", "", "", 3)
	f.hidden = mustCreateChannel(t, database, "staff", "text", "", "", 1)
	f.voice = mustCreateChannel(t, database, "lounge", "voice", "", "", 2)
	f.announce = mustCreateChannel(t, database, "news", "announcement", "", "", 2)
	f.forum = mustCreateChannel(t, database, "ideas", "forum", "", "", 4)
	f.importing = mustCreateChannel(t, database, "imported", "text", "", "", 5)
	exec := func(query string, args ...any) {
		t.Helper()
		if _, err := database.ExecContext(ctx, query, args...); err != nil {
			t.Fatalf("%s: %v", query, err)
		}
	}
	exec(`INSERT INTO channel_overrides (channel_id, role_id, allow, deny) VALUES (?, 4, 0, ?)`, f.hidden, int64(1)<<62-1)
	exec(`UPDATE channels SET import_pending = 1 WHERE id = ?`, f.importing)

	textMsgs := make([]int64, 0, 6)
	for i := range 6 {
		textMsgs = append(textMsgs, mustCreateMessage(t, database, f.text, f.other, fmt.Sprintf("m%d", i), nil))
	}
	mustDo(t, "DeleteMessage newest", database.DeleteMessage(ctx, textMsgs[5], f.other, false))
	mustDo(t, "DeleteMessage middle", database.DeleteMessage(ctx, textMsgs[3], f.other, false))
	mustDo(t, "UpdateReadState", database.UpdateReadState(ctx, f.viewer, f.text, textMsgs[1]))
	mustCreateMessage(t, database, f.hidden, f.other, "staff only", nil)
	mustCreateMessage(t, database, f.importing, f.other, "not yet", nil)

	info, _, err := database.CreateThread(ctx, db.NewThread{ParentID: f.text, StarterMessageID: textMsgs[0], OwnerID: f.other, Name: "t", AutoArchiveMinutes: 1440})
	mustDo(t, "CreateThread", err)
	f.thread = info.ID
	mustCreateMessage(t, database, f.thread, f.other, "in thread", nil)

	dmWith := func(a, b int64) int64 {
		t.Helper()
		ch, _, err := database.GetOrCreateDMChannel(ctx, a, b)
		mustDo(t, "GetOrCreateDMChannel", err)
		return ch.ID
	}
	f.dm = dmWith(f.viewer, f.other)
	f.othersDM = dmWith(f.other, f.third)
	f.importingDM = dmWith(f.viewer, f.third)
	exec(`UPDATE channels SET import_pending = 1 WHERE id = ?`, f.importingDM)
	group, err := database.CreateGroupDMChannel(ctx, "trio", f.viewer, []int64{f.viewer, f.other, f.third})
	mustDo(t, "CreateGroupDMChannel viewer", err)
	f.group = group.ID
	othersGroup, err := database.CreateGroupDMChannel(ctx, "pair", f.other, []int64{f.other, f.third, f.viewer})
	mustDo(t, "CreateGroupDMChannel others", err)
	f.othersGroup = othersGroup.ID
	exec(`DELETE FROM dm_participants WHERE channel_id = ? AND user_id = ?`, f.othersGroup, f.viewer)
	for _, ch := range []int64{f.dm, f.othersDM, f.group, f.othersGroup, f.importingDM} {
		mustCreateMessage(t, database, ch, f.other, "hi", nil)
	}
	dmDeleted := mustCreateMessage(t, database, f.dm, f.viewer, "gone", nil)
	mustDo(t, "DeleteMessage dm", database.DeleteMessage(ctx, dmDeleted, f.viewer, false))
	return f
}

func unreadRows(t *testing.T, database *db.DB, query string, userID int64) []string {
	t.Helper()
	rows, err := database.SQLReaderDB().QueryContext(context.Background(), query, userID, userID, userID, userID)
	mustDo(t, "unread query", err)
	defer rows.Close()
	var out []string
	for rows.Next() {
		var id, last, unread, mentions, lastRead int64
		mustDo(t, "scan", rows.Scan(&id, &last, &unread, &mentions, &lastRead))
		out = append(out, fmt.Sprintf("%d:%d:%d:%d:%d", id, last, unread, mentions, lastRead))
	}
	mustDo(t, "rows", rows.Err())
	slices.Sort(out)
	return out
}

// The rewritten unread counts return the same rows as the single-pass query
// for every user, with and without the guild index, and the row set is the
// one the ready payload expects: guild text, voice and announcement channels
// (seen or not), and only the caller's own DMs.
func TestChannelUnreadCounts_GuildIndexRewriteMatchesOriginal(t *testing.T) {
	t.Parallel()
	f := seedGuildIndexFixture(t)
	check := func(label string) {
		t.Helper()
		for _, user := range []int64{f.viewer, f.other, f.third} {
			want := unreadRows(t, f.database, unreadCountsBeforeGuildIndexSQL, user)
			got := unreadRows(t, f.database, db.ChannelUnreadCountsSQLForTest, user)
			if !slices.Equal(got, want) {
				t.Errorf("%s user %d:\n got %v\nwant %v", label, user, got, want)
			}
		}
	}
	check("with idx_channels_guild")

	counts, err := f.database.GetChannelUnreadCounts(context.Background(), f.viewer)
	mustDo(t, "GetChannelUnreadCounts", err)
	ids := make([]int64, 0, len(counts))
	for id := range counts {
		ids = append(ids, id)
	}
	slices.Sort(ids)
	wantIDs := []int64{f.text, f.hidden, f.voice, f.announce, f.dm, f.group}
	slices.Sort(wantIDs)
	if !slices.Equal(ids, wantIDs) {
		t.Errorf("viewer's unread channels = %v, want %v", ids, wantIDs)
	}
	if c := counts[f.text]; c.UnreadCount != 2 || c.LastReadMessageID == 0 {
		t.Errorf("general unread = %+v, want 2 live messages after the marker", c)
	}

	if _, err := f.database.ExecContext(context.Background(), `DROP INDEX idx_channels_guild`); err != nil {
		t.Fatal(err)
	}
	check("without idx_channels_guild")
}

// The channel list is unchanged by the index: guild channels only, in
// position then id order.
func TestListChannels_GuildIndexKeepsRowsAndOrder(t *testing.T) {
	t.Parallel()
	f := seedGuildIndexFixture(t)
	list := func() []int64 {
		t.Helper()
		chs, err := f.database.ListChannels(context.Background())
		mustDo(t, "ListChannels", err)
		ids := make([]int64, 0, len(chs))
		for _, c := range chs {
			ids = append(ids, c.ID)
		}
		return ids
	}
	want := []int64{f.hidden, f.voice, f.announce, f.text, f.forum}
	if got := list(); !slices.Equal(got, want) {
		t.Errorf("ListChannels with the index = %v, want %v", got, want)
	}
	if _, err := f.database.ExecContext(context.Background(), `DROP INDEX idx_channels_guild`); err != nil {
		t.Fatal(err)
	}
	if got := list(); !slices.Equal(got, want) {
		t.Errorf("ListChannels without the index = %v, want %v", got, want)
	}
}

// Neither query may read the whole channels table: the guild side seeks
// idx_channels_guild and the DM side the caller's dm_participants rows, so
// their cost does not grow with the server's DMs and threads.
func TestGuildChannelReads_PlanUseGuildIndex(t *testing.T) {
	t.Parallel()
	f := seedGuildIndexFixture(t)
	if _, err := f.database.ExecContext(context.Background(), `ANALYZE`); err != nil {
		t.Fatal(err)
	}
	for name, tc := range map[string]struct {
		sql  string
		args []any
		want []string
	}{
		"GetChannelUnreadCounts": {
			sql:  db.ChannelUnreadCountsSQLForTest,
			args: []any{f.viewer, f.viewer, f.viewer, f.viewer},
			want: []string{"SCAN g USING INDEX idx_channels_guild", "SEARCH dp USING INDEX idx_dm_participants_user (user_id=?)"},
		},
		"ListChannels": {
			sql:  namedQuery(t, "queries/sqlite/channels.sql", "ListChannels"),
			want: []string{"SCAN c USING INDEX idx_channels_guild"},
		},
	} {
		plan := queryPlan(t, f.database, tc.sql, tc.args...)
		for _, step := range plan {
			fullRead := strings.HasPrefix(step, "SCAN ") && !strings.HasPrefix(step, "SCAN (subquery") &&
				!strings.Contains(step, "idx_channels_guild")
			if fullRead || strings.Contains(step, "TEMP B-TREE") {
				t.Errorf("%s plan has %q:\n%s", name, step, strings.Join(plan, "\n"))
			}
		}
		for _, w := range tc.want {
			if !planHas(plan, w) {
				t.Errorf("%s plan lacks %q:\n%s", name, w, strings.Join(plan, "\n"))
			}
		}
	}
}
