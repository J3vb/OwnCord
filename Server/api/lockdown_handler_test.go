package api_test

import (
	"net/http"
	"testing"

	"github.com/J3vb/OwnCord/Server/api"
	"github.com/J3vb/OwnCord/Server/auth"
	"github.com/J3vb/OwnCord/Server/db"
	"github.com/J3vb/OwnCord/Server/internal/testdb"
	"github.com/J3vb/OwnCord/Server/service"
	"github.com/go-chi/chi/v5"
)

func buildLockdownRouter(database *db.DB) http.Handler {
	r := chi.NewRouter()
	limiter := auth.NewRateLimiter()
	svc := service.New(database, limiter)
	api.MountAuthRoutes(r, service.NewAuthService(database, limiter, testTOTPKey, nil), api.AuthMiddleware(svc.Sessions), limiter, nil)
	api.MountLockdownRoutes(r, svc, limiter, nil)
	return r
}

func TestLockdownRoutes_OnOffAndSignUpRefusal(t *testing.T) {
	t.Parallel()
	database := testdb.Open(t)
	router := buildLockdownRouter(database)
	setSetting(t, database, "registration_mode", "open")
	// Admin role (id=2) holds MANAGE_SERVER.
	token := loginAndGetToken(t, router, database, "serveradmin", 2)

	rr := getWithToken(t, router, "/api/v1/server/lockdown", token)
	expectStatus(t, rr, http.StatusOK)
	if got := decodeBody[service.LockdownState](t, rr); got.Active {
		t.Fatalf("initial state = %+v, want off", got)
	}

	rr = putJSON(t, router, "/api/v1/server/lockdown", token, map[string]any{"minutes": 60, "reason": "raid"})
	expectStatus(t, rr, http.StatusOK)
	if got := decodeBody[service.LockdownState](t, rr); !got.Active || got.Until == "" || got.Reason != "raid" {
		t.Fatalf("state after on = %+v", got)
	}

	rr = postJSON(t, router, "/api/v1/auth/register", map[string]any{"username": "newbie", "password": "securePass1"})
	wantErr(t, rr, http.StatusForbidden, "REGISTRATION_PAUSED", "this server is not taking new members right now")

	rr = deleteWithToken(t, router, "/api/v1/server/lockdown", token, nil)
	expectStatus(t, rr, http.StatusOK)
	if got := decodeBody[service.LockdownState](t, rr); got.Active {
		t.Fatalf("state after off = %+v", got)
	}
	rr = postJSON(t, router, "/api/v1/auth/register", map[string]any{"username": "newbie", "password": "securePass1"})
	expectStatus(t, rr, http.StatusCreated)
}

func TestLockdownRoutes_BadLengthIsRefused(t *testing.T) {
	t.Parallel()
	database := testdb.Open(t)
	router := buildLockdownRouter(database)
	token := loginAndGetToken(t, router, database, "serveradmin", 2)
	rr := putJSON(t, router, "/api/v1/server/lockdown", token, map[string]any{"minutes": 7})
	expectStatus(t, rr, http.StatusBadRequest)
	// A missing length is refused, not read as "until turned off".
	rr = putJSON(t, router, "/api/v1/server/lockdown", token, map[string]any{"reason": "raid"})
	expectStatus(t, rr, http.StatusBadRequest)
	rr = getWithToken(t, router, "/api/v1/server/lockdown", token)
	if got := decodeBody[service.LockdownState](t, rr); got.Active {
		t.Fatalf("state after refused PUTs = %+v, want off", got)
	}
}

func TestLockdownRoutes_MemberIsForbidden(t *testing.T) {
	t.Parallel()
	database := testdb.Open(t)
	router := buildLockdownRouter(database)
	// Member role (id=4) lacks MANAGE_SERVER.
	token := loginAndGetToken(t, router, database, "member", 4)
	expectStatus(t, getWithToken(t, router, "/api/v1/server/lockdown", token), http.StatusForbidden)
	expectStatus(t, putJSON(t, router, "/api/v1/server/lockdown", token, map[string]any{"minutes": 0}), http.StatusForbidden)
	expectStatus(t, deleteWithToken(t, router, "/api/v1/server/lockdown", token, nil), http.StatusForbidden)
}
