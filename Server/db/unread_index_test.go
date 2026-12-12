package db_test

import (
	"context"
	"strings"
	"testing"

	"github.com/J3vb/OwnCord/Server/db"
	"github.com/J3vb/OwnCord/Server/internal/testdb"
)

// Both message subqueries of the unread counts, in its guild and its DM branch,
// must read the live-message index alone. Falling back to idx_messages_channel
// reads every row to check its deleted flag, which made the query four times
// slower on a large channel.
func TestChannelUnreadCounts_PlanUsesLiveIndex(t *testing.T) {
	t.Parallel()
	database := testdb.Open(t)
	plan := queryPlan(t, database, db.ChannelUnreadCountsSQLForTest, 1, 1, 1, 1)
	covering := 0
	for _, step := range plan {
		if strings.Contains(step, "USING COVERING INDEX idx_messages_channel_live") {
			covering++
		}
	}
	if covering != 4 {
		t.Errorf("message subqueries on idx_messages_channel_live = %d, want 4; plan:\n%s",
			covering, strings.Join(plan, "\n"))
	}
}

// MoveReadPointer's two channel bounds run under the writer on every
// mark-read, so each must read its index alone, never fetch message rows.
func TestMoveReadPointer_BoundsPlansUseIndexes(t *testing.T) {
	t.Parallel()
	database := testdb.Open(t)
	for name, tc := range map[string]struct{ sql, index string }{
		"any":  {db.ChannelMaxAnySQLForTest, "idx_messages_channel "},
		"live": {db.ChannelMaxLiveSQLForTest, "idx_messages_channel_live "},
	} {
		plan := queryPlan(t, database, tc.sql, 1)
		if len(plan) != 1 || !strings.Contains(plan[0], "SEARCH messages USING COVERING INDEX "+tc.index) {
			t.Errorf("%s bound plan, want one covering seek on %s:\n%s", name, tc.index, strings.Join(plan, "\n"))
		}
	}
}

func queryPlan(t *testing.T, database *db.DB, query string, args ...any) []string {
	t.Helper()
	rows, err := database.SQLReaderDB().QueryContext(context.Background(), "EXPLAIN QUERY PLAN "+query, args...)
	mustDo(t, "EXPLAIN QUERY PLAN", err)
	defer rows.Close()
	var plan []string
	for rows.Next() {
		var id, parent, notUsed int
		var detail string
		mustDo(t, "scan plan row", rows.Scan(&id, &parent, &notUsed, &detail))
		plan = append(plan, detail)
	}
	mustDo(t, "plan rows", rows.Err())
	return plan
}
