package admin_test

import (
	"net/http"
	"testing"

	"github.com/J3vb/OwnCord/Server/permissions"
)

// Discovery is the owner's: nobody else can switch it on, and nobody else is shown the apply code, which proves
// who runs the server. Other admins still see that the server is listed.
func TestAdminAPI_Settings_DiscoveryOwnerOnly(t *testing.T) {
	database, handler, ownerToken := newAdminHarness(t)
	_, adminToken := createRoleUser(t, database, 13, "Administrator", permissions.Administrator|permissions.ManageServer, 60, "listadmin")

	on := map[string]string{"discovery_enabled": "true"}
	requireStatus(t, doRequest(t, handler, http.MethodPatch, "/settings", adminToken, on), http.StatusForbidden)

	w := doRequest(t, handler, http.MethodPatch, "/settings", ownerToken, on)
	requireStatus(t, w, http.StatusOK)
	token := decodeBody[map[string]string](t, w)["discovery_apply_token"]
	if token == "" {
		t.Fatal("the owner's save reply holds no apply code")
	}
	get := doRequest(t, handler, http.MethodGet, "/settings", ownerToken, nil)
	if got := decodeBody[map[string]string](t, get)["discovery_apply_token"]; got != token {
		t.Errorf("owner GET apply code = %q, want %q", got, token)
	}

	replies := map[string]map[string]string{
		"GET":   decodeBody[map[string]string](t, doRequest(t, handler, http.MethodGet, "/settings", adminToken, nil)),
		"PATCH": decodeBody[map[string]string](t, doRequest(t, handler, http.MethodPatch, "/settings", adminToken, map[string]string{"motd": "Hi"})),
	}
	for route, all := range replies {
		if all["discovery_enabled"] != "true" {
			t.Errorf("%s hides from an administrator that the server is listed", route)
		}
		if _, ok := all["discovery_apply_token"]; ok {
			t.Errorf("%s shows an administrator the apply code", route)
		}
	}
}
