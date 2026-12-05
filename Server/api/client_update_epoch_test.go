package api_test

// client_update_epoch_test.go — the client-update endpoint offers only a
// release whose signed manifest declares an epoch the handshake accepts, in
// [ws.MinClientEpoch, ws.ProtocolEpoch]. Newer would auto-update the client
// into a refused handshake (B2-2); older, or a release with no manifest at all
// (epoch 0, everything before v1.2.0-alpha.5), would install a client the
// server refuses since epoch 2. A manifest that does not verify is withheld
// too: its epoch cannot be trusted.

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/J3vb/OwnCord/Server/api"
	"github.com/J3vb/OwnCord/Server/updater"
	"github.com/J3vb/OwnCord/Server/ws"
	"github.com/go-chi/chi/v5"
)

// fakeGitHubReleaseWithManifest is fakeGitHubRelease plus a server-update
// manifest and signature, served with the given bytes.
func fakeGitHubReleaseWithManifest(t *testing.T, tag string, manifest, sig []byte) *httptest.Server {
	t.Helper()
	var srv *httptest.Server
	mux := http.NewServeMux()
	assetNames := []string{
		"OwnCord_1.0.0_x64-setup.nsis.zip",
		"OwnCord_1.0.0_x64-setup.nsis.zip.sig",
		"server-update-manifest.json",
		"server-update-manifest.json.sig",
	}
	mux.HandleFunc("/repos/test/repo/releases/latest", func(w http.ResponseWriter, _ *http.Request) {
		assets := make([]map[string]any, 0, len(assetNames))
		for _, name := range assetNames {
			assets = append(assets, map[string]any{"name": name, "browser_download_url": srv.URL + "/download/" + name})
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{"tag_name": tag, "body": "notes", "html_url": "x", "assets": assets})
	})
	mux.HandleFunc("/download/", func(w http.ResponseWriter, r *http.Request) {
		switch {
		case strings.HasSuffix(r.URL.Path, "server-update-manifest.json"):
			_, _ = w.Write(manifest)
		case strings.HasSuffix(r.URL.Path, "server-update-manifest.json.sig"):
			_, _ = w.Write(sig)
		case strings.HasSuffix(r.URL.Path, ".sig"):
			_, _ = w.Write([]byte("dW50cnVzdGVkIGNvbW1lbnQ="))
		default:
			http.NotFound(w, r)
		}
	})
	srv = httptest.NewServer(mux)
	t.Cleanup(srv.Close)
	return srv
}

func TestClientUpdate_UnverifiableManifestIsNotAdvertised(t *testing.T) {
	t.Parallel()
	// The manifest claims this server's epoch (compatible) but its signature
	// is garbage: the claim is untrusted, so the release is withheld.
	manifest := fmt.Appendf(nil, `{"version":"v2.0.0","asset":"chatserver.exe","sha256":"00","protocol_epoch":%d}`, ws.ProtocolEpoch)
	srv := fakeGitHubReleaseWithManifest(t, "v2.0.0", manifest, []byte("not a signature"))
	u := updater.NewUpdater("1.0.0", "", "test", "repo")
	u.SetBaseURL(srv.URL)

	req := httptest.NewRequest(http.MethodGet, "/api/v1/client-update/windows-x86_64-nsis/1.0.0", nil)
	rr := serveRequest(buildVerifyingClientUpdateRouter(u), req)

	requireStatus(t, rr, http.StatusNoContent)
}

func TestClientUpdate_ReleaseWithoutManifestIsNotAdvertised(t *testing.T) {
	t.Parallel()
	// No manifest reads as epoch 0, below the handshake floor: offering it
	// would install a client this server refuses.
	srv := fakeGitHubRelease(t, "v2.0.0")
	u := updater.NewUpdater("1.0.0", "", "test", "repo")
	u.SetBaseURL(srv.URL)

	req := httptest.NewRequest(http.MethodGet, "/api/v1/client-update/windows-x86_64-nsis/1.0.0", nil)
	rr := serveRequest(buildVerifyingClientUpdateRouter(u), req)

	requireStatus(t, rr, http.StatusNoContent)
}

func TestClientUpdate_OffersOnlyEpochsTheHandshakeAccepts(t *testing.T) {
	t.Parallel()
	srv := fakeGitHubRelease(t, "v2.0.0")
	cases := []struct {
		epoch int
		want  int
	}{
		{0, http.StatusNoContent},
		{ws.MinClientEpoch - 1, http.StatusNoContent},
		{ws.MinClientEpoch, http.StatusOK},
		{ws.ProtocolEpoch, http.StatusOK},
		{ws.ProtocolEpoch + 1, http.StatusNoContent},
	}
	for _, tc := range cases {
		u := updater.NewUpdater("1.0.0", "", "test", "repo")
		u.SetBaseURL(srv.URL)
		r := chi.NewRouter()
		api.MountClientUpdateRouteWithSignedEpochForTest(r, u, tc.epoch)
		req := httptest.NewRequest(http.MethodGet, "/api/v1/client-update/windows-x86_64-nsis/1.0.0", nil)
		rr := serveRequest(r, req)
		if rr.Code != tc.want {
			t.Errorf("manifest epoch %d: status = %d, want %d", tc.epoch, rr.Code, tc.want)
		}
		if got := api.ClientEpochOfferedForTest(tc.epoch); got != (tc.want == http.StatusOK) {
			t.Errorf("clientEpochOffered(%d) = %v, want %v", tc.epoch, got, tc.want == http.StatusOK)
		}
	}
}

func TestClientUpdate_HandshakeFloorIsTheCurrentEpoch(t *testing.T) {
	t.Parallel()
	// Epoch 2 accepts only itself: no epoch-1 client is offered or admitted.
	if ws.MinClientEpoch != ws.ProtocolEpoch {
		t.Fatalf("MinClientEpoch = %d, want ProtocolEpoch (%d)", ws.MinClientEpoch, ws.ProtocolEpoch)
	}
}
