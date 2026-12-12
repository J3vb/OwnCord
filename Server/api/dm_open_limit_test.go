package api_test

import (
	"fmt"
	"net/http"
	"testing"

	"github.com/J3vb/OwnCord/Server/api"
	"github.com/J3vb/OwnCord/Server/auth"
	"github.com/J3vb/OwnCord/Server/db"
	"github.com/J3vb/OwnCord/Server/internal/testdb"
	"github.com/J3vb/OwnCord/Server/service"
	"github.com/go-chi/chi/v5"
)

func buildDMOpenLimitRouter(database *db.DB, limiter *auth.RateLimiter) http.Handler {
	r := chi.NewRouter()
	svc := service.New(database, auth.NewRateLimiter())
	api.MountDMRoutes(r, svc, &mockBroadcaster{}, limiter, nil)
	api.MountDMRequestRoutes(r, svc, &mockBroadcaster{}, limiter)
	return r
}

// Opening a DM spends the account's per-minute action budget, whether the
// call creates the channel or returns the existing one; another account keeps
// its own budget.
func TestCreateDM_PerAccountMinuteLimit(t *testing.T) {
	t.Parallel()
	database := testdb.Open(t)
	router := buildDMOpenLimitRouter(database, auth.NewRateLimiter())
	alice := dmCreateToken(t, database, "open_limit_alice", 4)
	carol := dmCreateToken(t, database, "open_limit_carol", 4)
	_ = dmCreateToken(t, database, "open_limit_bob", 4)
	bob := mustUserID(t, database, "open_limit_bob")

	for i := range api.UserActionPerMinute {
		rr := dmPost(t, router, "/api/v1/dms", alice, map[string]any{"recipient_id": bob})
		if rr.Code != http.StatusCreated && rr.Code != http.StatusOK {
			t.Fatalf("call %d: status %d, body %s", i+1, rr.Code, rr.Body.String())
		}
	}
	requireStatus(t, dmPost(t, router, "/api/v1/dms", alice, map[string]any{"recipient_id": bob}), http.StatusTooManyRequests)

	rr := dmPost(t, router, "/api/v1/dms", carol, map[string]any{"recipient_id": bob})
	if rr.Code != http.StatusCreated && rr.Code != http.StatusOK {
		t.Fatalf("other account: status %d, body %s", rr.Code, rr.Body.String())
	}
}

// The message-request answers share one per-account budget across accept,
// ignore, delete and block, spent before the request is looked up.
func TestDMRequestActions_SharePerAccountMinuteLimit(t *testing.T) {
	t.Parallel()
	database := testdb.Open(t)
	router := buildDMOpenLimitRouter(database, auth.NewRateLimiter())
	tok := dmCreateToken(t, database, "req_limit_dave", 4)
	other := dmCreateToken(t, database, "req_limit_erin", 4)

	actions := []string{"accept", "ignore", "delete", "block"}
	for i := range api.UserActionPerMinute {
		path := fmt.Sprintf("/api/v1/dm-requests/%d/%s", 999_000+i, actions[i%len(actions)])
		requireStatus(t, dmPost(t, router, path, tok, map[string]any{}), http.StatusNotFound)
	}
	for _, action := range actions {
		path := fmt.Sprintf("/api/v1/dm-requests/999999/%s", action)
		requireStatus(t, dmPost(t, router, path, tok, map[string]any{}), http.StatusTooManyRequests)
	}

	requireStatus(t, dmPost(t, router, "/api/v1/dm-requests/999999/ignore", other, map[string]any{}), http.StatusNotFound)
}
