package api_test

import (
	"context"
	"encoding/json"
	"github.com/J3vb/OwnCord/Server/internal/testdb"
	"github.com/J3vb/OwnCord/Server/ws"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"

	"github.com/J3vb/OwnCord/Server/config"
	"github.com/J3vb/OwnCord/Server/service"
	"github.com/J3vb/OwnCord/Server/storage"
)

// The upload route refuses a file by its name under the owner's file-type
// policy, with the existing blocked-file-type refusal, before any byte lands.

func fileTypeHarness(t *testing.T, policy storage.FileTypePolicy) *quotaHarness {
	t.Helper()
	h := newQuotaHarness(t, nil)
	h.uploads.SetStorageLimits(service.StorageLimits{Dir: h.dir, MaxUploadBytes: 10 << 20, FileTypes: policy})
	return h
}

func assertBlocked(t *testing.T, h *quotaHarness, filename string, content []byte, detail string) {
	t.Helper()
	rr := doUpload(t, h.router, h.token, "file", filename, content)
	assertErrorCode(t, rr, http.StatusBadRequest, "BAD_REQUEST")
	if want := "upload rejected: blocked file type: " + detail; !strings.Contains(rr.Body.String(), want) {
		t.Fatalf("upload %q: body = %s, want %q", filename, rr.Body.String(), want)
	}
	if n := h.filesOnDisk(t); n != 0 {
		t.Fatalf("upload %q: %d file(s) on disk after a refusal", filename, n)
	}
}

func TestUpload_BlockedExtensionRefused(t *testing.T) {
	t.Parallel()
	h := fileTypeHarness(t, storage.FileTypePolicy{Blocked: storage.DefaultBlockedExtensions})
	assertBlocked(t, h, "cleanup.BAT", []byte("@echo off\r\n"), ".bat")
	assertBlocked(t, h, "report.pdf.ps1", []byte("Get-ChildItem\n"), ".ps1")
	assertBlocked(t, h, "photo.jpg.hta", []byte("<html></html>"), ".hta")
	assertBlocked(t, h, "Page.HTM", []byte("<html></html>"), ".htm")
	assertBlocked(t, h, "notes.txt.mhtml", []byte("MIME-Version: 1.0\r\n"), ".mhtml")

	for _, name := range []string{"notes.txt", "www.amazon.com.txt", "notes.hta.txt"} {
		if rr := doUpload(t, h.router, h.token, "file", name, []byte("hello")); rr.Code != http.StatusCreated {
			t.Fatalf("%s: status %d, body %s", name, rr.Code, rr.Body.String())
		}
	}
}

func TestUpload_AllowOnlyMode(t *testing.T) {
	t.Parallel()
	h := fileTypeHarness(t, storage.FileTypePolicy{Allowed: []string{"txt", "exe"}})
	assertBlocked(t, h, "photo.png", []byte("not really a png"), ".png")
	assertBlocked(t, h, "README", []byte("hello"), "no file extension")
	if rr := doUpload(t, h.router, h.token, "file", "notes.TXT", []byte("hello")); rr.Code != http.StatusCreated {
		t.Fatalf("notes.TXT: status %d, body %s", rr.Code, rr.Body.String())
	}
}

var peBytes = []byte("MZ\x90\x00\x03\x00\x00\x00")

// A Windows program is refused by default, by name and by content.
func TestUpload_ExeRefusedByDefault(t *testing.T) {
	t.Parallel()
	h := fileTypeHarness(t, storage.FileTypePolicy{Blocked: storage.DefaultBlockedExtensions})
	assertBlocked(t, h, "tool.exe", peBytes, ".exe")
	assertBlocked(t, h, "tool.dll", peBytes, ".dll")
	assertBlocked(t, h, "photo.png", peBytes, "PE executable")
}

// Letting .exe or .dll through by name lifts the PE content block for files
// named that way only: a program under another name and every other content
// block still apply.
func TestUpload_OwnerUnblockedExeAccepted(t *testing.T) {
	t.Parallel()
	h := fileTypeHarness(t, storage.FileTypePolicy{Allowed: []string{"exe", "txt"}})
	if rr := doUpload(t, h.router, h.token, "file", "Tool.EXE", peBytes); rr.Code != http.StatusCreated {
		t.Fatalf("Tool.EXE: status %d, body %s", rr.Code, rr.Body.String())
	}
	assertBlockedKeeping(t, h, "notes.txt", peBytes, "PE executable", 1)
	assertBlockedKeeping(t, h, "tool.exe", []byte("#!/bin/sh\necho hi\n"), "shell script", 1)
	assertBlockedKeeping(t, h, "tool.dll", peBytes, ".dll", 1)
}

func TestUpload_SavedBlockedListWithoutExe(t *testing.T) {
	t.Parallel()
	h := fileTypeHarness(t, storage.FileTypePolicy{Blocked: storage.DefaultBlockedExtensions})
	if _, err := service.NewSettingsService(h.database).Patch(context.Background(), h.userID, map[string]string{
		service.UploadBlockedExtensionsKey: "bat, dll",
	}); err != nil {
		t.Fatalf("Patch: %v", err)
	}
	if rr := doUpload(t, h.router, h.token, "file", "setup.exe", peBytes); rr.Code != http.StatusCreated {
		t.Fatalf("setup.exe after the owner unblocked it: status %d, body %s", rr.Code, rr.Body.String())
	}
	assertBlockedKeeping(t, h, "setup.exe.txt", peBytes, "PE executable", 1)
	assertBlockedKeeping(t, h, "lib.dll", peBytes, ".dll", 1)
}

func assertBlockedKeeping(t *testing.T, h *quotaHarness, filename string, content []byte, detail string, onDisk int) {
	t.Helper()
	rr := doUpload(t, h.router, h.token, "file", filename, content)
	assertErrorCode(t, rr, http.StatusBadRequest, "BAD_REQUEST")
	if want := "upload rejected: blocked file type: " + detail; !strings.Contains(rr.Body.String(), want) {
		t.Fatalf("upload %q: body = %s, want %q", filename, rr.Body.String(), want)
	}
	if n := h.filesOnDisk(t); n != onDisk {
		t.Fatalf("upload %q: %d file(s) on disk, want %d", filename, n, onDisk)
	}
}

func TestUpload_SavedPolicyReplacesConfig(t *testing.T) {
	t.Parallel()
	h := fileTypeHarness(t, storage.FileTypePolicy{Blocked: storage.DefaultBlockedExtensions})
	if _, err := service.NewSettingsService(h.database).Patch(context.Background(), h.userID, map[string]string{
		service.UploadBlockedExtensionsKey: "txt",
	}); err != nil {
		t.Fatalf("Patch: %v", err)
	}
	assertBlocked(t, h, "notes.txt", []byte("hello"), ".txt")
	if rr := doUpload(t, h.router, h.token, "file", "build.bat", []byte("@echo off\r\n")); rr.Code != http.StatusCreated {
		t.Fatalf("build.bat after the owner unblocked it: status %d, body %s", rr.Code, rr.Body.String())
	}
}

// The first auth_ok after start-up carries config.yaml's lists: the hub fills
// its settings cache while StartRuntime builds it, before NewRouter runs.
func TestNewRouter_FirstAuthOKCarriesConfigFileTypes(t *testing.T) {
	t.Parallel()
	database := testdb.Open(t)
	cfg := &config.Config{
		Server: config.ServerConfig{Name: "Test Server", Port: 8443, DataDir: t.TempDir(), AllowedOrigins: []string{"*"}},
		Upload: config.UploadConfig{MaxSizeMB: 10, StorageDir: t.TempDir(), BlockedExtensions: []string{"bat", "ps1"}, AllowedExtensions: []string{"txt"}},
	}
	handler, _ := startRouter(t, cfg, database)
	srv := httptest.NewServer(handler)
	t.Cleanup(srv.Close)

	_, token := seedUserSession(t, database, "filetypes", 4)

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	conn, resp, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(srv.URL, "http")+"/api/v1/ws", nil)
	if resp != nil && resp.Body != nil {
		_ = resp.Body.Close()
	}
	if err != nil {
		t.Fatalf("websocket.Dial: %v", err)
	}
	t.Cleanup(func() { _ = conn.Close(websocket.StatusNormalClosure, "") })
	raw, _ := json.Marshal(map[string]any{"type": "auth", "payload": map[string]any{"token": token, "epoch": ws.ProtocolEpoch}})
	if err := conn.Write(ctx, websocket.MessageText, raw); err != nil {
		t.Fatalf("write auth: %v", err)
	}
	var authOK struct {
		Type    string `json:"type"`
		Payload struct {
			UploadPolicy struct {
				BlockedExtensions []string `json:"blocked_extensions"`
				AllowedExtensions []string `json:"allowed_extensions"`
				Thumbnails        bool     `json:"thumbnails"`
				StagedLifetime    int64    `json:"staged_lifetime_seconds"`
			} `json:"upload_policy"`
		} `json:"payload"`
	}
	_, msg, err := conn.Read(ctx)
	if err != nil {
		t.Fatalf("read auth_ok: %v", err)
	}
	if err := json.Unmarshal(msg, &authOK); err != nil || authOK.Type != "auth_ok" {
		t.Fatalf("auth_ok: %v; raw=%s", err, msg)
	}
	if got := authOK.Payload.UploadPolicy; !slices.Equal(got.BlockedExtensions, []string{"bat", "ps1"}) || !slices.Equal(got.AllowedExtensions, []string{"txt"}) {
		t.Fatalf("auth_ok upload_policy = %+v, want config.yaml's lists; raw=%s", got, msg)
	}
	// P4-08: the client asks for /thumb only when the server says it serves it.
	if !authOK.Payload.UploadPolicy.Thumbnails {
		t.Errorf("auth_ok upload_policy.thumbnails = false, want true; raw=%s", msg)
	}
	if got := authOK.Payload.UploadPolicy.StagedLifetime; got != int64(service.StagedUploadLifetime/time.Second) {
		t.Errorf("auth_ok upload_policy.staged_lifetime_seconds = %d, want %d; raw=%s", got, int64(service.StagedUploadLifetime/time.Second), msg)
	}
}
