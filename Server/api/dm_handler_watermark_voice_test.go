package api_test

import (
	"context"
	"fmt"
	"net/http"
	"testing"

	"github.com/J3vb/OwnCord/Server/internal/testdb"
	"github.com/J3vb/OwnCord/Server/ws"
)

// watermarkVoiceBroadcaster wraps mockBroadcaster and additionally implements
// the optional MarkVisibilityChanged and DisconnectFromVoiceInChannel
// capabilities api's DM handlers check for via type assertions
// (dmVisibilityMarker, dmVoiceEvictor).
type watermarkVoiceBroadcaster struct {
	*mockBroadcaster
	markCalls  int
	evictCalls []evictCall
}

type evictCall struct {
	userID    int64
	channelID int64
	reason    string
}

func (b *watermarkVoiceBroadcaster) MarkVisibilityChanged() {
	b.markCalls++
}

func (b *watermarkVoiceBroadcaster) DisconnectFromVoiceInChannel(ctx context.Context, userID, channelID int64, reason string) bool {
	b.evictCalls = append(b.evictCalls, evictCall{userID, channelID, reason})
	return true
}

// A group DM create is an unsequenced, targeted event — a recipient offline
// or dropping the connection right now can never have it replayed by the
// ordinary seq-based resume, so warm reconnects must be forced onto the
// full-ready path instead (v035).
func TestCreateGroupDM_BumpsVisibilityWatermark(t *testing.T) {
	t.Parallel()
	database := testdb.Open(t)
	bc := &watermarkVoiceBroadcaster{mockBroadcaster: &mockBroadcaster{}}
	router := buildDMRouter(database, bc)
	tokens := []string{
		dmCreateToken(t, database, "alice", 4),
		dmCreateToken(t, database, "bob", 4),
		dmCreateToken(t, database, "carol", 4),
	}

	rr := dmPost(t, router, "/api/v1/dms/group", tokens[0], map[string]any{
		"recipient_ids": []int64{2, 3},
	})
	requireStatus(t, rr, http.StatusCreated)

	if bc.markCalls < 1 {
		t.Fatalf("MarkVisibilityChanged calls = %d, want at least 1", bc.markCalls)
	}
}

// Leaving a group DM must evict the leaver's voice-call connection, scoped to
// that channel — otherwise they keep hearing and speaking to a room they are
// no longer a member of (v031).
func TestLeaveGroupDM_EvictsLeaverFromVoice(t *testing.T) {
	t.Parallel()
	database := testdb.Open(t)
	bc := &watermarkVoiceBroadcaster{mockBroadcaster: &mockBroadcaster{}}
	router := buildDMRouter(database, bc)
	tokens := []string{
		dmCreateToken(t, database, "alice", 4),
		dmCreateToken(t, database, "bob", 4),
		dmCreateToken(t, database, "carol", 4),
	}

	group := createGroupDM(t, router, tokens[0])
	bc.evictCalls = nil

	rr := dmDelete(t, router, fmt.Sprintf("/api/v1/dms/%d", group.ChannelID), tokens[1])
	requireStatus(t, rr, http.StatusNoContent)

	want := evictCall{2, group.ChannelID, ws.VoiceLeaveReasonDMLeave}
	if len(bc.evictCalls) != 1 || bc.evictCalls[0] != want {
		t.Fatalf("DisconnectFromVoiceInChannel calls = %+v, want exactly %+v", bc.evictCalls, want)
	}
}

// Closing a 1:1 DM is a hide, not a leave — the closer's DM membership is
// unchanged, so their voice session (if any) must not be touched.
func TestCloseDM_OneToOneDoesNotEvictVoice(t *testing.T) {
	t.Parallel()
	database := testdb.Open(t)
	bc := &watermarkVoiceBroadcaster{mockBroadcaster: &mockBroadcaster{}}
	router := buildDMRouter(database, bc)
	tokens := []string{
		dmCreateToken(t, database, "alice", 4),
		dmCreateToken(t, database, "bob", 4),
	}
	rr := dmPost(t, router, "/api/v1/dms", tokens[0], map[string]any{"recipient_id": 2})
	created := decodeBody[struct {
		ChannelID int64 `json:"channel_id"`
	}](t, rr)

	if delRR := dmDelete(t, router, fmt.Sprintf("/api/v1/dms/%d", created.ChannelID), tokens[0]); delRR.Code != http.StatusNoContent {
		t.Fatalf("close: %d", delRR.Code)
	}

	if len(bc.evictCalls) != 0 {
		t.Fatalf("DisconnectFromVoiceInChannel calls = %+v, want none for a 1:1 close", bc.evictCalls)
	}
}

// Blocking a user must evict them from the pair's live 1:1 DM voice call
// (audit-2026-08-19 F-1): the block gate otherwise runs only on voice_join
// and voluntary voice_token_refresh, so a blocked user already in the call
// would stay in it indefinitely.
func TestBlockUser_EvictsBlockedUserFromSharedDMVoice(t *testing.T) {
	t.Parallel()
	database := testdb.Open(t)
	bc := &watermarkVoiceBroadcaster{mockBroadcaster: &mockBroadcaster{}}
	router := buildDMRouter(database, bc)
	tokens := []string{
		dmCreateToken(t, database, "alice", 4),
		dmCreateToken(t, database, "bob", 4),
	}
	rr := dmPost(t, router, "/api/v1/dms", tokens[0], map[string]any{"recipient_id": 2})
	created := decodeBody[struct {
		ChannelID int64 `json:"channel_id"`
	}](t, rr)
	bc.evictCalls = nil

	if blockRR := dmPut(t, router, "/api/v1/blocks/2", tokens[0]); blockRR.Code != http.StatusOK {
		t.Fatalf("block: %d %s", blockRR.Code, blockRR.Body.String())
	}

	want := evictCall{2, created.ChannelID, ws.VoiceLeaveReasonBlocked}
	if len(bc.evictCalls) != 1 || bc.evictCalls[0] != want {
		t.Fatalf("DisconnectFromVoiceInChannel calls = %+v, want exactly %+v", bc.evictCalls, want)
	}
}

// A block between users with no shared 1:1 DM has no call to sever — the
// eviction capability must not fire at all.
func TestBlockUser_NoSharedDM_NoEviction(t *testing.T) {
	t.Parallel()
	database := testdb.Open(t)
	bc := &watermarkVoiceBroadcaster{mockBroadcaster: &mockBroadcaster{}}
	router := buildDMRouter(database, bc)
	alice := dmCreateToken(t, database, "alice", 4)
	dmCreateToken(t, database, "bob", 4)

	if blockRR := dmPut(t, router, "/api/v1/blocks/2", alice); blockRR.Code != http.StatusOK {
		t.Fatalf("block: %d %s", blockRR.Code, blockRR.Body.String())
	}

	if len(bc.evictCalls) != 0 {
		t.Fatalf("DisconnectFromVoiceInChannel calls = %+v, want none without a shared 1:1 DM", bc.evictCalls)
	}
}

// Group DM calls are exempt from block enforcement (matching
// RequireDMReachable's group exemption), so blocking a co-member of a group
// must not evict them from the group's call.
func TestBlockUser_GroupDMOnly_NoEviction(t *testing.T) {
	t.Parallel()
	database := testdb.Open(t)
	bc := &watermarkVoiceBroadcaster{mockBroadcaster: &mockBroadcaster{}}
	router := buildDMRouter(database, bc)
	tokens := []string{
		dmCreateToken(t, database, "alice", 4),
		dmCreateToken(t, database, "bob", 4),
		dmCreateToken(t, database, "carol", 4),
	}
	if rr := dmPost(t, router, "/api/v1/dms/group", tokens[0], map[string]any{
		"recipient_ids": []int64{2, 3},
	}); rr.Code != http.StatusCreated {
		t.Fatalf("create group dm: %d %s", rr.Code, rr.Body.String())
	}
	bc.evictCalls = nil

	if blockRR := dmPut(t, router, "/api/v1/blocks/2", tokens[0]); blockRR.Code != http.StatusOK {
		t.Fatalf("block: %d %s", blockRR.Code, blockRR.Body.String())
	}

	if len(bc.evictCalls) != 0 {
		t.Fatalf("DisconnectFromVoiceInChannel calls = %+v, want none for a group-only relationship", bc.evictCalls)
	}
}
