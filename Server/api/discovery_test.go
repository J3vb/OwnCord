package api_test

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"

	"github.com/J3vb/OwnCord/Server/auth"
	"github.com/J3vb/OwnCord/Server/db"
	"github.com/J3vb/OwnCord/Server/service"
)

// discoveryStore counts the reads of the settings table and can fail them.
type discoveryStore struct {
	*db.DB
	reads atomic.Int32
	err   error
}

func (s *discoveryStore) GetAllSettings(ctx context.Context) (map[string]string, error) {
	s.reads.Add(1)
	if s.err != nil {
		return nil, s.err
	}
	return s.DB.GetAllSettings(ctx)
}

func setupDiscovery(t *testing.T, store *discoveryStore, rows map[string]string) http.Handler {
	t.Helper()
	return setupRouterWithServices(t, func(svc *service.Services, database *db.DB) {
		store.DB = database
		svc.Settings = service.NewSettingsService(store)
		for key, value := range rows {
			if err := database.SetSetting(t.Context(), key, value); err != nil {
				t.Fatalf("SetSetting %s: %v", key, err)
			}
		}
	})
}

func getDiscovery(router http.Handler) *httptest.ResponseRecorder {
	return serveRequest(router, httptest.NewRequest(http.MethodGet, "/api/v1/discovery", nil))
}

func TestDiscovery_OffIs404(t *testing.T) {
	t.Parallel()
	router := setupDiscovery(t, &discoveryStore{}, map[string]string{
		service.DiscoveryDescriptionKey: "Not published",
	})
	rec := getDiscovery(router)
	requireStatus(t, rec, http.StatusNotFound)
	if strings.Contains(rec.Body.String(), "Not published") {
		t.Error("the answer for a server that is not listed holds its description")
	}
}

func TestDiscovery_OnShowsTheListingAndNeverTheToken(t *testing.T) {
	t.Parallel()
	const token = "the-owners-apply-code"
	router := setupDiscovery(t, &discoveryStore{}, map[string]string{
		service.DiscoveryEnabledKey: "true", service.DiscoveryDescriptionKey: "A place to play",
		service.DiscoveryTagsKey: "gaming,music", service.DiscoveryRegionKey: "EU",
		service.DiscoveryApplyTokenKey: token, "registration_mode": "open",
	})
	rec := getDiscovery(router)
	requireStatus(t, rec, http.StatusOK)
	want := `{"description":"A place to play","tags":["gaming","music"],"languages":[],"region":"EU",` +
		`"accepts_new_members":true,"apply_token_hash":"` + auth.HashToken(token) + `"}`
	if got := strings.TrimSpace(rec.Body.String()); got != want {
		t.Errorf("body = %s\nwant %s", got, want)
	}
}

// A 404 takes the server out of the public list, so settings that cannot be read must answer 500.
func TestDiscovery_ReadErrorIs500(t *testing.T) {
	t.Parallel()
	store := &discoveryStore{err: errors.New("private storage failure")}
	router := setupDiscovery(t, store, nil)
	for range 2 {
		rec := getDiscovery(router)
		requireStatus(t, rec, http.StatusInternalServerError)
		if strings.Contains(rec.Body.String(), store.err.Error()) {
			t.Fatal("public error response leaked storage details")
		}
	}
	if got := store.reads.Load(); got != 1 {
		t.Errorf("settings reads = %d, want 1: a failure is cached too", got)
	}
}

func TestDiscovery_CachesForFiveSeconds(t *testing.T) {
	t.Parallel()
	store := &discoveryStore{}
	router := setupDiscovery(t, store, map[string]string{service.DiscoveryEnabledKey: "true"})
	synctest.Test(t, func(t *testing.T) {
		requireStatus(t, getDiscovery(router), http.StatusOK)
		if err := store.SetSetting(t.Context(), service.DiscoveryEnabledKey, "false"); err != nil {
			t.Fatal(err)
		}
		requireStatus(t, getDiscovery(router), http.StatusOK)
		if got := store.reads.Load(); got != 1 {
			t.Errorf("settings reads = %d, want 1 for two requests", got)
		}
		time.Sleep(5 * time.Second)
		requireStatus(t, getDiscovery(router), http.StatusNotFound)
	})
}

func TestDiscovery_RateLimited(t *testing.T) {
	t.Parallel()
	router := setupDiscovery(t, &discoveryStore{}, map[string]string{service.DiscoveryEnabledKey: "true"})
	for range 30 {
		requireStatus(t, getDiscovery(router), http.StatusOK)
	}
	requireStatus(t, getDiscovery(router), http.StatusTooManyRequests)
	requireStatus(t, serveRequest(router, httptest.NewRequest(http.MethodGet, "/api/v1/server-info", nil)), http.StatusOK)
}
