package db_test

import (
	"context"
	"strings"
	"testing"

	"github.com/J3vb/OwnCord/Server/internal/testdb"
)

// TestMentionQueries_ReportClosedDatabaseErrors proves every mention query
// wraps the driver's error with its own name once the handle is closed, rather
// than panicking or returning an empty result as if nothing matched.
func TestMentionQueries_ReportClosedDatabaseErrors(t *testing.T) {
	t.Parallel()
	database := testdb.Open(t)
	mustDo(t, "Close", database.Close())
	ctx := context.Background()

	calls := map[string]func() error{
		"CreateMessageWithMentions": func() error {
			_, err := database.CreateMessageWithMentions(ctx, 1, 1, "hi", nil, []int64{2}, 0, false, nil)
			return err
		},
		"ReplaceMessageMentions": func() error {
			_, err := database.ReplaceMessageMentions(ctx, 1, []int64{2}, true, nil)
			return err
		},
		"GetMentionsByMessageIDs": func() error {
			_, err := database.GetMentionsByMessageIDs(ctx, []int64{1})
			return err
		},
		"DecrementMentionCounts": func() error {
			_, err := database.DecrementMentionCounts(ctx, 1, []int64{1})
			return err
		},
		"GetMentionCount": func() error {
			_, err := database.GetMentionCount(ctx, 1, 1)
			return err
		},
		"GetUserIDsByUsernames": func() error {
			_, err := database.GetUserIDsByUsernames(ctx, []string{"alice"})
			return err
		},
		"ListMentionTargetsByRoles": func() error {
			_, err := database.ListMentionTargetsByRoles(ctx, []int64{1})
			return err
		},
		"ListMentionTargetsByUserIDs": func() error {
			_, err := database.ListMentionTargetsByUserIDs(ctx, []int64{1})
			return err
		},
		"ListBlockersOf": func() error {
			_, err := database.ListBlockersOf(ctx, 1)
			return err
		},
		"GetRoleMentionsByMessageIDs": func() error {
			_, err := database.GetRoleMentionsByMessageIDs(ctx, []int64{1})
			return err
		},
		"GetReachableUserIDs": func() error {
			_, err := database.GetReachableUserIDs(ctx, []int64{1})
			return err
		},
		"ListUserIDsByRoles": func() error {
			_, err := database.ListUserIDsByRoles(ctx, []int64{1})
			return err
		},
		"GetChannelOverrides": func() error {
			_, err := database.GetChannelOverrides(ctx, 1)
			return err
		},
	}
	for name, call := range calls {
		t.Run(name, func(t *testing.T) {
			err := call()
			if err == nil {
				t.Fatalf("%s on a closed database: want an error", name)
			}
			if !strings.Contains(err.Error(), name) {
				t.Errorf("%s error = %q, want it to name the method", name, err)
			}
		})
	}
}
