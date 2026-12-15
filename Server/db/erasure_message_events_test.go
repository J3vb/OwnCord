package db_test

import (
	"context"
	"fmt"
	"slices"
	"testing"
	"time"

	"github.com/J3vb/OwnCord/Server/db"
	"github.com/J3vb/OwnCord/Server/internal/testdb"
)

func userMessageIDs(t *testing.T, database *db.DB, uid int64) []int64 {
	t.Helper()
	rows, err := database.QueryContext(context.Background(), `SELECT id FROM messages WHERE user_id = ? ORDER BY id`, uid)
	mustDo(t, "select messages", err)
	defer rows.Close()
	var ids []int64
	for rows.Next() {
		var id int64
		mustDo(t, "scan", rows.Scan(&id))
		ids = append(ids, id)
	}
	mustDo(t, "rows", rows.Err())
	return ids
}

// seedMessageEvents writes an edit frame (no author on the wire) for each of the
// subject's messages, one for another user's message and a thread frame owned by
// another user; those last two must survive an erasure.
func seedMessageEvents(t *testing.T, database *db.DB, sub eraseSubject, own []int64, otherMsg int64) {
	t.Helper()
	seq := 1000
	insert := func(payload string) {
		seq++
		_, err := database.ExecContext(context.Background(),
			`INSERT INTO events (seq, event_type, payload, channel_id) VALUES (?1, json_extract(?2, '$.type'), ?2, ?3)`, seq, payload, sub.channel)
		mustDo(t, "seed event", err)
	}
	for _, id := range own {
		insert(fmt.Sprintf(`{"seq":%d,"type":"chat_edited","payload":{"id":%d,"content":"edited","edited_at":"t"}}`, seq+1, id))
		insert(fmt.Sprintf(`{"seq":%d,"type":"chat_edited","payload":{"message_id":%d,"kind":"x"}}`, seq+1, id))
	}
	insert(fmt.Sprintf(`{"seq":%d,"type":"chat_edited","payload":{"id":%d,"content":"theirs"}}`, seq+1, otherMsg))
	insert(fmt.Sprintf(`{"seq":%d,"type":"thread_changed","payload":{"thread":{"id":1,"owner_id":%d}}}`, seq+1, sub.other))
}

func countSeededEvents(t *testing.T, database *db.DB) int {
	t.Helper()
	var n int
	mustDo(t, "count", database.QueryRowContext(context.Background(), `SELECT COUNT(*) FROM events WHERE seq > 1000`).Scan(&n))
	return n
}

func otherMessageID(t *testing.T, database *db.DB, sub eraseSubject) int64 {
	t.Helper()
	var id int64
	mustDo(t, "other message", database.QueryRowContext(context.Background(),
		`SELECT id FROM messages WHERE user_id = ? ORDER BY id LIMIT 1`, sub.other).Scan(&id))
	return id
}

// An edit frame names its message and not its author, so the erasure matches it
// through the messages table; another user's edit and thread frames survive.
func TestEraseAccount_RemovesEditEventsOfErasedMessages(t *testing.T) {
	t.Parallel()
	database := testdb.Open(t)
	ctx := context.Background()
	sub := seedEraseSubject(t, database)
	own := userMessageIDs(t, database, sub.id)
	if len(own) == 0 {
		t.Fatal("subject has no messages")
	}
	seedMessageEvents(t, database, sub, own, otherMessageID(t, database, sub))

	if _, err := database.EraseAccount(ctx, sub.id, ""); err != nil {
		t.Fatalf("EraseAccount: %v", err)
	}
	if n := countSeededEvents(t, database); n != 2 {
		t.Errorf("seeded events left = %d, want the other user's edit and thread frames (2)", n)
	}
}

// A drain that stops after it has deleted some messages and is run again still
// leaves no edit frame for any of them.
func TestEraseAccountDrain_ResumedAfterCrashRemovesEditEvents(t *testing.T) {
	defer db.SetErasureChunkSizesForTest(1, 10)()
	database := testdb.Open(t)
	ctx := context.Background()
	sub := seedEraseSubject(t, database)
	for i := range 3 {
		mustCreateMessageWithMentions(t, database, sub.channel, sub.id, fmt.Sprintf("extra %d", i), nil, nil, 0, false, nil)
	}
	own := userMessageIDs(t, database, sub.id)
	seedMessageEvents(t, database, sub, own, otherMessageID(t, database, sub))
	if _, err := database.EraseAccountLock(ctx, sub.id, true); err != nil {
		t.Fatalf("EraseAccountLock: %v", err)
	}

	crash := fmt.Errorf("simulated crash")
	db.SetErasureChunkHookForTest(database, func(stage string, _ int) error {
		if stage != "chunk" {
			return nil
		}
		if len(userMessageIDs(t, database, sub.id)) < len(own) {
			return crash
		}
		return nil
	})
	if _, err := database.EraseAccountDrain(ctx, sub.id, time.Time{}); err == nil {
		t.Fatal("first drain did not stop mid-messages")
	}
	if left := len(userMessageIDs(t, database, sub.id)); left == 0 || left == len(own) {
		t.Fatalf("messages left after the interrupted drain = %d of %d, want a partial drain", left, len(own))
	}
	db.SetErasureChunkHookForTest(database, nil)
	if done, err := database.EraseAccountDrain(ctx, sub.id, time.Time{}); err != nil || !done {
		t.Fatalf("resumed drain = %v, %v", done, err)
	}
	if n := countSeededEvents(t, database); n != 2 {
		t.Errorf("seeded events left = %d, want 2 (the other user's)", n)
	}
}

// Edit frames that reach the table after the drain passed (an edit in flight at the
// lock, a persister queue flushed late) are removed by the orphan sweep, which needs
// nothing from the drain, so it works after a restart. Frames of messages that still
// exist, and frames from before the lock, are left to their own rules.
func TestDeleteOrphanMessageEvents_SweepsOnlyFramesOfGoneMessages(t *testing.T) {
	t.Parallel()
	database := testdb.Open(t)
	ctx := context.Background()
	sub := seedEraseSubject(t, database)
	own := userMessageIDs(t, database, sub.id)
	otherMsg := otherMessageID(t, database, sub)
	job, err := database.EraseAccountLock(ctx, sub.id, true)
	mustDo(t, "EraseAccountLock", err)
	done, err := database.EraseAccountDrain(ctx, sub.id, time.Time{})
	if err != nil || !done {
		t.Fatalf("Drain = %v, %v", done, err)
	}
	// Written after the drain: seeded now, so created_at is not before the lock.
	seedMessageEvents(t, database, sub, own, otherMsg)
	if n := countSeededEvents(t, database); n != 2*len(own)+2 {
		t.Fatalf("seeded %d late events, want %d", n, 2*len(own)+2)
	}
	ids, err := database.DeleteOrphanMessageEvents(ctx, job.ID)
	mustDo(t, "DeleteOrphanMessageEvents", err)
	if len(ids) != 2*len(own) {
		t.Errorf("swept ids = %v, want %d (two frames per erased message)", ids, 2*len(own))
	}
	for _, id := range ids {
		if !slices.Contains(own, id) {
			t.Errorf("swept id %d is not one of the erased user's messages %v", id, own)
		}
	}
	if n := countSeededEvents(t, database); n != 2 {
		t.Errorf("events left = %d, want the other user's edit and thread frames (2)", n)
	}
	missing, err := database.MissingMessageIDs(ctx, append(slices.Clone(own), otherMsg))
	mustDo(t, "MissingMessageIDs", err)
	if !slices.Equal(missing, own) {
		t.Errorf("missing ids = %v, want %v", missing, own)
	}
}

// The lock stage names the subject's newest messages per channel and the finish stage names the
// 1:1 DMs it closed with who they were closed for, so the service can tell connected clients.
func TestErasure_ReportsWhatConnectedClientsNeedToDrop(t *testing.T) {
	database := testdb.Open(t)
	sub := seedEraseSubject(t, database)
	ctx := context.Background()
	own := userMessageIDs(t, database, sub.id)

	locked, err := database.EraseAccountLock(ctx, sub.id, true)
	mustDo(t, "EraseAccountLock", err)
	var got []int64
	for _, ids := range locked.RecentMessages {
		got = append(got, ids...)
	}
	slices.Sort(got)
	if !slices.Equal(got, own) {
		t.Errorf("lock stage recent messages = %v, want %v", got, own)
	}
	if len(locked.RecentMessages[sub.channel]) == 0 {
		t.Errorf("recent messages not grouped by channel: %v", locked.RecentMessages)
	}

	done, err := database.EraseAccountDrain(ctx, sub.id, time.Time{})
	mustDo(t, "EraseAccountDrain", err)
	if !done {
		t.Fatal("drain did not finish")
	}
	job, err := database.EraseAccountFinish(ctx, sub.id, "")
	mustDo(t, "EraseAccountFinish", err)
	if len(job.ClosedDMs) != 1 || !slices.Equal(job.ClosedDMs[0].UserIDs, []int64{sub.other}) {
		t.Errorf("closed DMs = %+v, want one 1:1 closed for user %d", job.ClosedDMs, sub.other)
	}
}
