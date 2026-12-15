package admin_test

import (
	"context"
	"net/http"
	"strings"
	"testing"

	"github.com/J3vb/OwnCord/Server/admin"
	"github.com/J3vb/OwnCord/Server/db"
	"github.com/J3vb/OwnCord/Server/internal/testdb"
	"github.com/J3vb/OwnCord/Server/permissions"
	"github.com/J3vb/OwnCord/Server/service"
)

// newWebhookAdminFixture is the admin API with a webhook service and one text channel to point webhooks at.
func newWebhookAdminFixture(t *testing.T) (*db.DB, *service.Services, http.Handler, int64) {
	t.Helper()
	database := testdb.Open(t)
	svc := newTestServices(database)
	svc.Webhooks = service.NewWebhookService(database, nil)
	handler := admin.NewAdminAPI(database, "1.0.0", &mockHub{}, nil, nil, nil, svc)
	chID, err := database.CreateChannel(context.Background(), "hook-target", "text", "", "", 0)
	if err != nil {
		t.Fatalf("CreateChannel: %v", err)
	}
	return database, svc, handler, chID
}

// The webhook management routes sit behind MANAGE_SERVER, not just the admin perimeter: a webhook speaks in a
// channel for whatever holds its URL. A moderator who passes the perimeter is refused on every one of the five,
// and a MANAGE_SERVER holder's list never carries a token, which only create and rotate answer with.
func TestWebhookRoutes_RequireManageServer(t *testing.T) {
	ctx := context.Background()
	database, svc, handler, chID := newWebhookAdminFixture(t)
	_, managerToken := createRoleUser(t, database, 23, "Server Manager", permissions.ManageServer, 45, "hookmanager")
	_, modToken := createRoleUser(t, database, 22, "Kicker", permissions.KickMembers, 40, "hookkicker")

	w := doRequest(t, handler, http.MethodPost, "/webhooks", managerToken, map[string]any{"channel_id": chID, "name": "Deploys"})
	requireStatus(t, w, http.StatusCreated)
	created := decodeBody[struct {
		Webhook struct {
			ID int64 `json:"id"`
		} `json:"webhook"`
		Token string `json:"token"`
	}](t, w)
	if created.Token == "" || created.Webhook.ID == 0 {
		t.Fatalf("create answer = %+v, want an id and a token", created)
	}
	id := itoa(created.Webhook.ID)

	// The perimeter admits the kick-only role, so a 403 below is the route's own gate.
	if w := doRequest(t, handler, http.MethodGet, "/stats", modToken, nil); w.Code != http.StatusOK {
		t.Fatalf("kick-only role GET /stats = %d, want 200 (inside the perimeter); body: %s", w.Code, w.Body.String())
	}
	for _, rt := range []struct {
		method, path string
		body         any
	}{
		{http.MethodGet, "/webhooks", nil},
		{http.MethodPost, "/webhooks", map[string]any{"channel_id": chID, "name": "Sneaky"}},
		{http.MethodPatch, "/webhooks/" + id, map[string]any{"name": "Renamed"}},
		{http.MethodPost, "/webhooks/" + id + "/rotate", map[string]any{}},
		{http.MethodDelete, "/webhooks/" + id, nil},
	} {
		w := doRequest(t, handler, rt.method, rt.path, modToken, rt.body)
		if w.Code != http.StatusForbidden {
			t.Errorf("kick-only role %s %s = %d, want 403; body: %s", rt.method, rt.path, w.Code, w.Body.String())
		}
		if created.Token != "" && strings.Contains(w.Body.String(), created.Token) {
			t.Errorf("kick-only role %s %s answer carries the token", rt.method, rt.path)
		}
	}

	w = doRequest(t, handler, http.MethodGet, "/webhooks", managerToken, nil)
	requireStatus(t, w, http.StatusOK)
	body := w.Body.String()
	if !strings.Contains(body, `"name":"Deploys"`) {
		t.Fatalf("manager list = %s, want the webhook", body)
	}
	if strings.Contains(body, created.Token) || strings.Contains(body, `"token"`) {
		t.Errorf("manager list carries a token: %s", body)
	}
	// Nothing the refused calls asked for happened.
	if list, err := svc.Webhooks.List(ctx); err != nil || len(list) != 1 || list[0].Name != "Deploys" {
		t.Errorf("webhooks after the refused calls = %+v, %v; want only the unchanged one", list, err)
	}
}

// An account holding the name webhooks need makes create a 409 that says so.
func TestWebhookRoutes_CreateWhenTheWebhookNameIsTakenIsConflict(t *testing.T) {
	database, _, handler, chID := newWebhookAdminFixture(t)
	mustCreateUser(t, database, db.WebhookAccountName, "$2a$12$placeholder", 4)
	_, managerToken := createRoleUser(t, database, 23, "Server Manager", permissions.ManageServer, 45, "hookmanager")

	w := doRequest(t, handler, http.MethodPost, "/webhooks", managerToken, map[string]any{"channel_id": chID, "name": "Deploys"})
	requireStatus(t, w, http.StatusConflict)
	if !strings.Contains(w.Body.String(), "an account already uses the name") {
		t.Errorf("409 body = %s, want the account clash named", w.Body.String())
	}
}
