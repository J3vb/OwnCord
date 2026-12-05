package admin_test

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/J3vb/OwnCord/Server/permissions"
)

// The backup folder acknowledgement is a host path: GET and PATCH /settings
// return it only to the owner or an ADMINISTRATOR, as GET /config does
// backup_dir. A MANAGE_SERVER-only caller gets every other row.
func TestAdminAPI_Settings_BackupDiskAckAdminOnly(t *testing.T) {
	database, handler, ownerToken := newAdminHarness(t)
	_, managerToken := createRoleUser(t, database, 12, "Manager", permissions.ManageServer, 50, "ackmanager")
	_, adminToken := createRoleUser(t, database, 13, "Administrator", permissions.Administrator|permissions.ManageServer, 60, "ackadmin")

	const folder = "/srv/owncord-backups"
	w := doRequest(t, handler, http.MethodPatch, "/settings", ownerToken, map[string]string{"backup_disk_ack": folder})
	requireStatus(t, w, http.StatusOK)
	if got := decodeBody[map[string]string](t, w)["backup_disk_ack"]; got != folder {
		t.Fatalf("owner PATCH reply backup_disk_ack = %q, want %q", got, folder)
	}

	for _, tc := range []struct {
		name     string
		token    string
		wantShow bool
	}{
		{"manage server only", managerToken, false},
		{"administrator", adminToken, true},
		{"owner", ownerToken, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			get := doRequest(t, handler, http.MethodGet, "/settings", tc.token, nil)
			requireStatus(t, get, http.StatusOK)
			patch := doRequest(t, handler, http.MethodPatch, "/settings", tc.token, map[string]string{"server_name": "Ack " + tc.name})
			requireStatus(t, patch, http.StatusOK)
			for route, rr := range map[string]*httptest.ResponseRecorder{"GET": get, "PATCH": patch} {
				got := decodeBody[map[string]string](t, rr)
				if _, ok := got["server_name"]; !ok {
					t.Errorf("%s reply missing server_name", route)
				}
				value, ok := got["backup_disk_ack"]
				if ok != tc.wantShow || (ok && value != folder) {
					t.Errorf("%s reply backup_disk_ack = %q (present %v), want present %v", route, value, ok, tc.wantShow)
				}
			}
		})
	}
}
