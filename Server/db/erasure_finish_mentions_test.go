package db_test

import (
	"context"
	"testing"

	"github.com/J3vb/OwnCord/Server/db"
	"github.com/J3vb/OwnCord/Server/internal/testdb"
)

// mentionFixture seeds unread mention badges by hand, the way the deferred
// mention worker leaves them: a mention_receipts row for each message that
// raised a reader's badge, and the matching read_states.mention_count.
type mentionFixture struct {
	t        *testing.T
	database *db.DB
	channel  int64
}

func (f mentionFixture) exec(query string, args ...any) {
	f.t.Helper()
	if _, err := f.database.ExecContext(context.Background(), query, args...); err != nil {
		f.t.Fatalf("%s: %v", query, err)
	}
}

// mention posts a message by author naming reader, so message_mentions holds
// the row that makes its receipt count.
func (f mentionFixture) mention(author, reader int64) int64 {
	f.t.Helper()
	return mustCreateMessageWithMentions(f.t, f.database, f.channel, author, "ping", nil, []int64{reader}, 0, false, nil).ID
}

// receipt records that msgID raised reader's badge, without touching the count.
func (f mentionFixture) receipt(reader, msgID int64) {
	f.t.Helper()
	f.exec(`INSERT INTO mention_receipts (user_id, channel_id, message_id) VALUES (?, ?, ?)`, reader, f.channel, msgID)
}

// setReadState writes reader's read pointer and badge for the channel.
func (f mentionFixture) setReadState(reader, lastMessageID, mentionCount int64) {
	f.t.Helper()
	f.exec(`INSERT INTO read_states (user_id, channel_id, last_message_id, mention_count) VALUES (?, ?, ?, ?)
	        ON CONFLICT(user_id, channel_id) DO UPDATE SET last_message_id = excluded.last_message_id, mention_count = excluded.mention_count`,
		reader, f.channel, lastMessageID, mentionCount)
}

func (f mentionFixture) badge(reader int64) int64 {
	f.t.Helper()
	var n int64
	mustDo(f.t, "read mention_count", f.database.QueryRowContext(context.Background(),
		`SELECT mention_count FROM read_states WHERE user_id = ? AND channel_id = ?`, reader, f.channel).Scan(&n))
	return n
}

// lockAndFinish runs the lock and finish stages with no drain between them,
// so the finish stage still finds the subject's messages and reverses their
// badges itself.
func lockAndFinish(t *testing.T, database *db.DB, subject int64) {
	t.Helper()
	ctx := context.Background()
	if _, err := database.EraseAccountLock(ctx, subject, true); err != nil {
		t.Fatalf("EraseAccountLock: %v", err)
	}
	if n := countRows(t, database, `SELECT COUNT(*) FROM messages WHERE user_id = ?`, subject); n == 0 {
		t.Fatal("the subject has no messages left before the finish stage; the test would not reach its reversal")
	}
	if _, err := database.EraseAccountFinish(ctx, subject, ""); err != nil {
		t.Fatalf("EraseAccountFinish: %v", err)
	}
	if n := countRows(t, database, `SELECT COUNT(*) FROM users WHERE id = ?`, subject); n != 0 {
		t.Fatalf("subject's users row still present after the finish stage")
	}
}

// An erasure whose drain never ran (or left messages behind) must still take
// the erased author's unread mentions off every badge, and only those: a
// bystander's mention in the same channel keeps counting.
func TestEraseAccountFinish_ReversesUnreadMentionBadgesFromUndrainedMessages(t *testing.T) {
	t.Parallel()
	database := testdb.Open(t)
	f := mentionFixture{t: t, database: database, channel: seedChannel(t, database, "mentions-erase")}
	subject := seedUser(t, database, "erased-author")
	bystander := seedUser(t, database, "bystander-author")
	reader := seedUser(t, database, "badge-reader")
	otherReader := seedUser(t, database, "second-reader")

	for _, id := range []int64{f.mention(subject, reader), f.mention(subject, reader), f.mention(bystander, reader)} {
		f.receipt(reader, id)
	}
	f.setReadState(reader, 0, 3)
	f.receipt(otherReader, f.mention(subject, otherReader))
	f.setReadState(otherReader, 0, 1)

	lockAndFinish(t, database, subject)

	if got := f.badge(reader); got != 1 {
		t.Errorf("reader's badge = %d, want 1 (the bystander's mention only)", got)
	}
	if got := f.badge(otherReader); got != 0 {
		t.Errorf("second reader's badge = %d, want 0", got)
	}
}

// The reversal subtracts only what the badge counted: a soft-deleted message
// (its reversal already ran), a mention at or before the read pointer (a read
// settled it), and a mention from an author the reader blocks (never counted)
// leave the badge alone, so a third user's live mention keeps counting. A
// badge lower than its counted receipts stops at zero.
func TestEraseAccountFinish_MentionReversalSkipsBlockedDeletedAndAlreadyReadMessages(t *testing.T) {
	t.Parallel()
	database := testdb.Open(t)
	ctx := context.Background()
	f := mentionFixture{t: t, database: database, channel: seedChannel(t, database, "mentions-skip")}
	subject := seedUser(t, database, "erased-author")
	third := seedUser(t, database, "third-author")
	deletedReader := seedUser(t, database, "deleted-reader")
	readReader := seedUser(t, database, "read-reader")
	blockingReader := seedUser(t, database, "blocking-reader")
	floorReader := seedUser(t, database, "floor-reader")

	// The subject's mentions, each with a receipt.
	deleted := f.mention(subject, deletedReader)
	f.receipt(deletedReader, deleted)
	mustDo(t, "DeleteMessage", database.DeleteMessage(ctx, deleted, subject, false))
	alreadyRead := f.mention(subject, readReader)
	f.receipt(readReader, alreadyRead)
	blocked := f.mention(subject, blockingReader)
	f.receipt(blockingReader, blocked)
	mustDo(t, "BlockUser", database.BlockUser(ctx, blockingReader, subject))
	// Two counted receipts against a badge of one: the backfill could overcount.
	for range 2 {
		f.receipt(floorReader, f.mention(subject, floorReader))
	}
	f.setReadState(floorReader, 0, 1)

	// A live mention from a third user, after every one of the subject's, is
	// the only thing on each remaining badge.
	for _, reader := range []int64{deletedReader, readReader, blockingReader} {
		f.receipt(reader, f.mention(third, reader))
	}
	f.setReadState(deletedReader, 0, 1)
	f.setReadState(readReader, alreadyRead, 1)
	f.setReadState(blockingReader, 0, 1)

	lockAndFinish(t, database, subject)

	for name, reader := range map[string]int64{"soft-deleted mention": deletedReader, "already-read mention": readReader, "blocked author": blockingReader} {
		if got := f.badge(reader); got != 1 {
			t.Errorf("%s: badge = %d, want 1 (the third user's live mention)", name, got)
		}
	}
	if got := f.badge(floorReader); got != 0 {
		t.Errorf("overcounted badge = %d, want 0, never negative", got)
	}
}
