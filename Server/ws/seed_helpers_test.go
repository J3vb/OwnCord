package ws_test

import (
	"context"
	"testing"

	"github.com/J3vb/OwnCord/Server/db"
	"github.com/J3vb/OwnCord/Server/ws"
)

// seedUserWithRole inserts a user holding roleID and returns the stored row.
func seedUserWithRole(t testing.TB, database *db.DB, username string, roleID int) *db.User {
	t.Helper()
	if _, err := database.CreateUser(context.Background(), username, "hash", roleID); err != nil {
		t.Fatalf("CreateUser(%s): %v", username, err)
	}
	user, err := database.GetUserByUsername(context.Background(), username)
	if err != nil || user == nil {
		t.Fatalf("GetUserByUsername(%s): %v", username, err)
	}
	return user
}

// Seeding helpers shared with the internal tests; their implementations live
// in session_helpers_internal_test.go.
var (
	mustCreateUser    = ws.MustCreateUser
	mustJoinVoice     = ws.MustJoinVoice
	mustCreateChannel = ws.MustCreateChannel
	mustExec          = ws.MustExec
	mustGetUser       = ws.MustGetUser
	mustCreateMessage = ws.MustCreateMessage
	seedSessionToken  = ws.SeedSessionToken
)
