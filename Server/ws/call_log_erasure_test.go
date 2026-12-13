package ws_test

import (
	"context"
	"fmt"
	"testing"

	"github.com/J3vb/OwnCord/Server/db"
	"github.com/J3vb/OwnCord/Server/internal/testdb"
	"github.com/J3vb/OwnCord/Server/ws"
)

// The ring buffer's check and the events table's predicate are one rule over
// two stores: they must agree on every frame, including a call log row, which
// names its participants under call.participants, and a group add or remove
// row, which names its target under group_event.target_user_id, a
// member_update_batch, which names each member under members[].user_id, and a
// join-to-create room's channel_update, which names its owner under temp_owner_id, and a
// voice_channel_session, which names the status line's setter under status_by.
func TestEventNamesUser_RingAndSQLPredicateAgree(t *testing.T) {
	t.Parallel()
	database := testdb.Open(t)
	ctx := context.Background()
	const uid, other = 42, 43
	frames := []struct {
		name    string
		payload string
		names   bool
	}{
		{"call start names a participant", fmt.Sprintf(`{"seq":1,"type":"chat_message","payload":{"id":5,"user":{"id":%d},"kind":"call","call":{"started_at":"s","ended_at":null,"participants":[%d,%d]}}}`, other, other, uid), true},
		{"call end names a participant", fmt.Sprintf(`{"seq":2,"type":"chat_edited","payload":{"message_id":5,"kind":"call","edited_at":null,"call":{"started_at":"s","ended_at":"e","participants":[%d]}}}`, uid), true},
		{"call without the user", fmt.Sprintf(`{"seq":3,"type":"chat_message","payload":{"id":6,"user":{"id":%d},"kind":"call","call":{"started_at":"s","ended_at":null,"participants":[%d]}}}`, other, other), false},
		{"call author is the user", fmt.Sprintf(`{"seq":4,"type":"chat_message","payload":{"id":7,"user":{"id":%d},"kind":"call","call":{"participants":[]}}}`, uid), true},
		{"group add names its target", fmt.Sprintf(`{"seq":7,"type":"chat_message","payload":{"id":8,"user":{"id":%d},"kind":"group_add","group_event":{"target_user_id":%d}}}`, other, uid), true},
		{"group add names another target", fmt.Sprintf(`{"seq":8,"type":"chat_message","payload":{"id":9,"user":{"id":%d},"kind":"group_add","group_event":{"target_user_id":%d}}}`, other, other), false},
		{"group leave has no target", fmt.Sprintf(`{"seq":9,"type":"chat_message","payload":{"id":10,"user":{"id":%d},"kind":"group_leave","group_event":{}}}`, other), false},
		{"empty participants", `{"seq":5,"type":"chat_edited","payload":{"message_id":5,"call":{"participants":[]}}}`, false},
		{"no call block", `{"seq":6,"type":"chat_edited","payload":{"message_id":5,"call":null}}`, false},
		{"member batch names a member", fmt.Sprintf(`{"seq":10,"type":"member_update_batch","payload":{"members":[{"user_id":%d,"role":"r"},{"user_id":%d,"role":"r","role_ids":[2]}]}}`, other, uid), true},
		{"room update names its temp owner", fmt.Sprintf(`{"seq":12,"type":"channel_update","payload":{"id":3,"name":"room","temp_room":true,"temp_owner_id":%d}}`, uid), true},
		{"room update with another owner", fmt.Sprintf(`{"seq":13,"type":"channel_update","payload":{"id":3,"name":"room","temp_room":true,"temp_owner_id":%d}}`, other), false},
		{"channel update with no owner", `{"seq":14,"type":"channel_update","payload":{"id":3,"name":"room","temp_room":false,"temp_owner_id":0}}`, false},
		{"voice session names its status setter", fmt.Sprintf(`{"seq":15,"type":"voice_channel_session","payload":{"channel_id":3,"started_at_ms":1,"status":"ranked","status_by":%d,"rev":2}}`, uid), true},
		{"voice session set by another user", fmt.Sprintf(`{"seq":16,"type":"voice_channel_session","payload":{"channel_id":3,"started_at_ms":1,"status":"ranked","status_by":%d,"rev":2}}`, other), false},
		{"voice session with no status", `{"seq":17,"type":"voice_channel_session","payload":{"channel_id":3,"started_at_ms":1,"status":"","status_by":0,"rev":3}}`, false},
		{"member batch without the user", fmt.Sprintf(`{"seq":11,"type":"member_update_batch","payload":{"members":[{"user_id":%d,"role":"r"}]}}`, other), false},
	}
	for i, f := range frames {
		if _, err := database.ExecContext(ctx, `INSERT INTO events (seq, event_type, payload, channel_id) VALUES (?, 'x', ?, 0)`, i+1, f.payload); err != nil {
			t.Fatalf("seed %q: %v", f.name, err)
		}
		var sqlHit int
		if err := database.QueryRowContext(ctx, `SELECT COUNT(*) FROM events WHERE seq = ?2 AND `+db.EventNamesUserPredicate, uid, i+1).Scan(&sqlHit); err != nil {
			t.Fatalf("predicate %q: %v", f.name, err)
		}
		ringHit := ws.EventNamesUserForTest([]byte(f.payload), uid)
		if (sqlHit == 1) != f.names || ringHit != f.names {
			t.Errorf("%s: sql=%v ring=%v, want %v", f.name, sqlHit == 1, ringHit, f.names)
		}
	}
}
