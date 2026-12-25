package ws

// reconnect_cold_channels_test.go: a resume served from the events table
// replays channel-scoped rows only for channels the user may read, and drops
// content from a labelled channel the user has not acknowledged.

import (
	"bytes"
	"context"
	"fmt"
	"testing"

	"github.com/J3vb/OwnCord/Server/permissions"
)

func TestReconnect_ColdTier_ReplaysOnlyReadableChannelContent(t *testing.T) {
	t.Parallel()
	e := newRingMissEnv(t, true)
	ctx := context.Background()

	readableID := mustCreateChannel(t, e.db, "cold-readable", "text")
	labelledID := mustCreateChannel(t, e.db, "cold-labelled", "text")
	mustExec(t, e.db, `UPDATE channels SET nsfw = 1 WHERE id = ?`, labelledID)
	hiddenID := mustCreateChannel(t, e.db, "cold-hidden", "text")
	if err := e.db.UpsertChannelOverride(ctx, hiddenID, 4, 0, permissions.ReadMessages); err != nil {
		t.Fatalf("UpsertChannelOverride: %v", err)
	}

	rows := []struct {
		seq       int64
		eventType string
		channelID int64
	}{
		{11, MsgTypeChatMessage, readableID},
		{12, MsgTypeChatMessage, labelledID},
		{13, MsgTypeChatMessage, hiddenID},
		{14, "broadcast", 0},
	}
	payloadOf := func(seq int64) []byte { return fmt.Appendf(nil, `{"seq":%d}`, seq) }
	for _, r := range rows {
		if err := e.db.PersistEvent(ctx, r.seq, r.eventType, r.channelID, payloadOf(r.seq)); err != nil {
			t.Fatalf("PersistEvent seq=%d: %v", r.seq, err)
		}
	}
	e.pushRing(11, 20) // oldest = 11, so lastSeq 10 misses the ring

	c := NewTestClient(e.hub, e.userID, make(chan []byte, 8))
	c.user = e.user
	allowed, readable, ok := e.hub.reconnectPrecheck(ctx, c, 10)
	if !ok {
		t.Fatal("reconnectPrecheck refused the resume")
	}
	events, source, _, _ := e.hub.reconnectSelectReplay(ctx, c, 10, allowed, readable)
	if source != "db" {
		t.Fatalf("replay source = %q, want db", source)
	}

	has := func(seq int64) bool {
		for _, evt := range events {
			if bytes.Equal(evt, payloadOf(seq)) {
				return true
			}
		}
		return false
	}
	if !has(11) {
		t.Error("the readable channel's chat_message was not replayed")
	}
	if has(12) {
		t.Error("the unacknowledged labelled channel's chat_message was replayed")
	}
	if has(13) {
		t.Error("the hidden channel's chat_message was replayed")
	}
	if !has(14) {
		t.Error("the global event was not replayed")
	}
}
