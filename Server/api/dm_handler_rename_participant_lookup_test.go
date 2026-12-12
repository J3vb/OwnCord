package api_test

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"

	"github.com/J3vb/OwnCord/Server/api"
	"github.com/J3vb/OwnCord/Server/auth"
	"github.com/J3vb/OwnCord/Server/db"
	"github.com/J3vb/OwnCord/Server/internal/testdb"
	"github.com/J3vb/OwnCord/Server/service"
	"github.com/go-chi/chi/v5"
)

// cancelAfterArm is a context.Context whose Done()/Err() behave as
// "never cancelled" until Cancel() is called, at which point they behave as
// an ordinary cancelled context from then on. It simulates a request context
// that gets cancelled *partway through* handling a request (e.g. the client
// disconnecting right after a DB commit), deterministically rather than via
// a wall-clock race.
type cancelAfterArm struct {
	context.Context
	armed atomic.Bool
	done  chan struct{}
}

func newCancelAfterArm(parent context.Context) *cancelAfterArm {
	return &cancelAfterArm{Context: parent, done: make(chan struct{})}
}

func (c *cancelAfterArm) Cancel() {
	if c.armed.CompareAndSwap(false, true) {
		close(c.done)
	}
}

func (c *cancelAfterArm) Done() <-chan struct{} {
	if c.armed.Load() {
		return c.done
	}
	return nil
}

func (c *cancelAfterArm) Err() error {
	if c.armed.Load() {
		return context.Canceled
	}
	return nil
}

// cancelAfterRenameStore wraps the real *db.DB. Its SetGroupDMName commits the
// rename and then cancels reqCtx, standing in for the client hanging up right
// after the rename's DB commit. Everything the service and handler do after
// that point (the follow-up reads and the fan-out) must run on a context
// detached from the request: if any of it observed the cancellation, the
// survivors would never be told.
//
// Because reqCtx is also the *http.Request's own context, every later
// r.Context()-based call in the handler (e.g. the final DMSummaryFor) is
// realistically affected too, matching a real dropped connection, where
// everything downstream of the disconnect point shares the same fate. Only
// the fan-out (broadcastDMOpen / MarkVisibilityChanged) is this finding's
// concern; the eventual HTTP response is moot once the client is gone, so
// the test does not assert on it.
type cancelAfterRenameStore struct {
	*db.DB
	reqCtx *cancelAfterArm
}

func (s *cancelAfterRenameStore) SetGroupDMName(ctx context.Context, channelID, actorID int64, name, content string) (*db.GroupChange, error) {
	change, err := s.DB.SetGroupDMName(ctx, channelID, actorID, name, content)
	s.reqCtx.Cancel()
	return change, err
}

// OC-0222: handleRenameGroupDM's post-rename fan-out — the per-viewer
// dm_channel_open refresh *and* the visibility-watermark bump nested inside
// broadcastDMOpen — is gated on a participant lookup that (before the fix)
// runs on the still-cancellable r.Context(). The rename has already
// committed by then, so if the request context is cancelled in the gap
// (client disconnects right after the write), the lookup fails and the
// entire fan-out is silently skipped: survivors keep rendering the stale
// name, and since dm_channel_open is unsequenced/targeted, only a full
// resync — never a warm reconnect's seq replay — would repair it.
func TestRenameGroupDM_FanOutSurvivesContextCancelledAfterCommit(t *testing.T) {
	t.Parallel()
	database := testdb.Open(t)
	bc := &watermarkVoiceBroadcaster{mockBroadcaster: &mockBroadcaster{}}

	// Build the group DM up front over an ordinary router/context so fixture
	// setup is unaffected by the special context used for the rename request
	// itself.
	setupRouter := chi.NewRouter()
	setupSvc := service.New(database, auth.NewRateLimiter())
	api.MountDMRoutes(setupRouter, setupSvc, bc, nil, nil)
	tokens := []string{
		dmCreateToken(t, database, "rn_alice", 4),
		dmCreateToken(t, database, "rn_bob", 4),
		dmCreateToken(t, database, "rn_carol", 4),
	}
	group := decodeDMInfo(t, dmPost(t, setupRouter, "/api/v1/dms/group", tokens[0], map[string]any{
		"recipient_ids": []int64{2, 3},
	}))
	bc.sent = nil
	bc.markCalls = 0

	// Now build a router whose DMService cancels the *request's own* context
	// the instant the rename has committed.
	reqCtx := newCancelAfterArm(context.Background())
	renameRouter := chi.NewRouter()
	renameSvc := service.New(database, auth.NewRateLimiter())
	renameSvc.DMs = service.NewDMService(&cancelAfterRenameStore{DB: database, reqCtx: reqCtx}, renameSvc.Permissions)
	api.MountDMRoutes(renameRouter, renameSvc, bc, nil, nil)

	body, _ := json.Marshal(map[string]any{"name": "Renamed after disconnect"})
	req := httptest.NewRequest(http.MethodPatch, fmt.Sprintf("/api/v1/dms/%d", group.ChannelID), bytes.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+tokens[1])
	req.RemoteAddr = "127.0.0.1:9999"
	req = req.WithContext(reqCtx)
	serveRequest(renameRouter, req)

	if !reqCtx.armed.Load() {
		t.Fatal("test bug: the request context was never armed/cancelled — this run does not exercise the repro")
	}

	// The rename mutation itself must have committed — the finding is
	// explicitly about the fan-out after a successful commit, not about the
	// commit itself. Read it back independently of rr's (possibly errored,
	// and irrelevant once the "client" is gone) HTTP response.
	ch, err := database.GetChannel(context.Background(), group.ChannelID)
	if err != nil || ch == nil {
		t.Fatalf("GetChannel after rename: %v (ch=%v)", err, ch)
	}
	if ch.Name != "Renamed after disconnect" {
		t.Fatalf("expected the rename to have committed despite the later context cancellation, got name %q", ch.Name)
	}

	if len(bc.sent) != 3 {
		t.Errorf("expected all 3 participants notified of the rename despite the post-commit context cancellation, got %d sends", len(bc.sent))
	}
	if bc.markCalls < 1 {
		t.Errorf("MarkVisibilityChanged calls = %d, want at least 1: without it a warm reconnect after the dropped fan-out can never observe the rename via seq replay", bc.markCalls)
	}
}
