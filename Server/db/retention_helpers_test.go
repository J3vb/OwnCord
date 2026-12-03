package db_test

import (
	"context"
	"testing"

	"github.com/J3vb/OwnCord/Server/db"
)

// setChannelRetention writes a channel override through ApplyRetentionChange,
// the one production writer, at the current revision.
func setChannelRetention(t *testing.T, database *db.DB, channelID int64, days int, actorID int64) {
	t.Helper()
	applyChannelRetention(t, database, channelID, &days, actorID)
}

// clearChannelRetention removes a channel override the same way; it fails the
// test when the channel has none.
func clearChannelRetention(t *testing.T, database *db.DB, channelID int64, actorID int64) {
	t.Helper()
	applyChannelRetention(t, database, channelID, nil, actorID)
}

func applyChannelRetention(t *testing.T, database *db.DB, channelID int64, days *int, actorID int64) {
	t.Helper()
	ctx := context.Background()
	p, err := database.RetentionPolicySnapshot(ctx)
	mustDo(t, "RetentionPolicySnapshot", err)
	change := db.RetentionChange{Scope: "channel", ChannelID: channelID, Days: days}
	if _, err := database.ApplyRetentionChange(ctx, actorID, change, p.Revision); err != nil {
		t.Fatalf("ApplyRetentionChange(%+v): %v", change, err)
	}
}
