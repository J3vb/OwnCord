package api_test

import (
	"net/http"
	"testing"

	"github.com/go-chi/chi/v5"

	"github.com/J3vb/OwnCord/Server/api"
	"github.com/J3vb/OwnCord/Server/auth"
	"github.com/J3vb/OwnCord/Server/db"
	"github.com/J3vb/OwnCord/Server/internal/testdb"
	"github.com/J3vb/OwnCord/Server/service"
)

const deviceCodePassword = "DeviceCodePass1!"

func newDeviceCodeEnv(t *testing.T) (*db.DB, http.Handler, string) {
	t.Helper()
	database, limiter := testdb.Open(t), auth.NewRateLimiter()
	r := chi.NewRouter()
	api.MountDeviceCodeRoutes(r, service.NewAuthService(database, limiter, testTOTPKey, nil),
		api.AuthMiddleware(service.NewSessionService(database)), limiter, nil)
	uid := seedUser(t, database, "ann", deviceCodePassword, 4)
	return database, r, issueSessionToken(t, database, uid)
}

func textField(t *testing.T, body map[string]any, key string) string {
	t.Helper()
	v, ok := body[key].(string)
	if !ok || v == "" {
		t.Fatalf("body = %v, want a %q", body, key)
	}
	return v
}

func TestDeviceCode_SignedOutDeviceIsApproved(t *testing.T) {
	t.Parallel()
	_, router, token := newDeviceCodeEnv(t)

	rr := postJSON(t, router, "/api/v1/auth/device-code", nil)
	requireStatus(t, rr, http.StatusCreated)
	opened := decodeBody[map[string]any](t, rr)
	code, secret := textField(t, opened, "code"), textField(t, opened, "secret")
	if opened["expires_in"] != float64(120) {
		t.Fatalf("expires_in = %v, want 120", opened["expires_in"])
	}
	poll := func(want string) map[string]any {
		t.Helper()
		rr := postJSON(t, router, "/api/v1/auth/device-code/poll", map[string]string{"secret": secret})
		requireStatus(t, rr, http.StatusOK)
		body := decodeBody[map[string]any](t, rr)
		if body["status"] != want {
			t.Fatalf("poll = %v, want status %q", body, want)
		}
		return body
	}
	poll("waiting")

	requireStatus(t, postJSON(t, router, "/api/v1/users/me/device-codes/scan", map[string]string{"code": code}), http.StatusUnauthorized)
	rr = postJSONWithToken(t, router, "/api/v1/users/me/device-codes/scan", token, map[string]string{"code": code})
	requireStatus(t, rr, http.StatusOK)
	scanned := decodeBody[map[string]any](t, rr)
	if scanned["same_address"] != true || scanned["number"] != nil {
		t.Fatalf("scan body = %v, want same_address and no number", scanned)
	}
	path := "/api/v1/users/me/device-codes/" + textField(t, scanned, "id")

	number := textField(t, poll("confirm"), "number")
	requireStatus(t, postJSONWithToken(t, router, path+"/approve", token, map[string]string{"number": number}), http.StatusNoContent)
	done := poll("approved")
	session := textField(t, done, "token")
	if user, _ := done["user"].(map[string]any); user["username"] != "ann" {
		t.Fatalf("approved body = %v, want ann's account", done)
	}

	rr = getWithToken(t, router, path, token)
	requireStatus(t, rr, http.StatusOK)
	if got := decodeBody[map[string]any](t, rr)["status"]; got != "done" {
		t.Fatalf("approver sees %v, want done", got)
	}
	// The new session works, and is not the one that approved this request.
	requireStatus(t, getWithToken(t, router, path, session), http.StatusNotFound)
}

func TestDeviceCode_SignedInDeviceAddsOne(t *testing.T) {
	t.Parallel()
	_, router, token := newDeviceCodeEnv(t)

	rr := postJSONWithToken(t, router, "/api/v1/users/me/device-codes", token, map[string]string{"password": "wrong"})
	requireStatus(t, rr, http.StatusBadRequest)
	add := func() (path, code string) {
		t.Helper()
		rr := postJSONWithToken(t, router, "/api/v1/users/me/device-codes", token, map[string]string{"password": deviceCodePassword})
		requireStatus(t, rr, http.StatusCreated)
		body := decodeBody[map[string]any](t, rr)
		return "/api/v1/users/me/device-codes/" + textField(t, body, "id"), textField(t, body, "code")
	}

	path, code := add()
	rr = postJSON(t, router, "/api/v1/auth/device-code/claim", map[string]string{"code": code})
	requireStatus(t, rr, http.StatusOK)
	claimed := decodeBody[map[string]any](t, rr)
	if claimed["username"] != "ann" {
		t.Fatalf("claim body = %v, want ann", claimed)
	}
	requireStatus(t, postJSON(t, router, "/api/v1/auth/device-code/claim", map[string]string{"code": code}), http.StatusNotFound)
	requireStatus(t, postJSONWithToken(t, router, path+"/approve", token, map[string]string{"number": "00"}), http.StatusBadRequest)
	rr = postJSON(t, router, "/api/v1/auth/device-code/poll", map[string]string{"secret": textField(t, claimed, "secret")})
	requireStatus(t, rr, http.StatusOK)
	if got := decodeBody[map[string]any](t, rr)["status"]; got != "refused" {
		t.Fatalf("status after a wrong number = %v, want refused", got)
	}

	path, code = add()
	requireStatus(t, deleteWithToken(t, router, path, token, nil), http.StatusNoContent)
	requireStatus(t, postJSON(t, router, "/api/v1/auth/device-code/claim", map[string]string{"code": code}), http.StatusNotFound)
	requireStatus(t, getWithToken(t, router, path, token), http.StatusNotFound)
	requireStatus(t, postJSON(t, router, "/api/v1/auth/device-code/poll", map[string]string{"secret": "unknown"}), http.StatusNotFound)
}

// An API token can neither open a request nor approve one.
func TestDeviceCode_RefusesAPITokens(t *testing.T) {
	t.Parallel()
	database, router, _ := newDeviceCodeEnv(t)
	user, err := database.GetUserByUsername(t.Context(), "ann")
	if err != nil {
		t.Fatalf("GetUserByUsername: %v", err)
	}
	apiToken := issueAPIToken(t, database, user.ID)
	for _, path := range []string{"", "/scan", "/x/approve"} {
		rr := postJSONWithToken(t, router, "/api/v1/users/me/device-codes"+path, apiToken, map[string]string{})
		requireStatus(t, rr, http.StatusForbidden)
	}
}

func TestDeviceCode_OpenIsRateLimited(t *testing.T) {
	t.Parallel()
	_, router, _ := newDeviceCodeEnv(t)
	for range 10 {
		requireStatus(t, postJSON(t, router, "/api/v1/auth/device-code", nil), http.StatusCreated)
	}
	requireStatus(t, postJSON(t, router, "/api/v1/auth/device-code", nil), http.StatusTooManyRequests)
}
