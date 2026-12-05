package api

import (
	"bytes"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// The admin panel polls its own API and a client loads dozens of images per
// screen, so a successful admin read or media read must not appear at INFO in
// the Live log; failures and writes still do.
func TestRequestLogger_Levels(t *testing.T) {
	cases := []struct {
		name   string
		method string
		path   string
		status int
		level  string
	}{
		{"admin read 200 is debug", http.MethodGet, "/admin/api/system/stats", http.StatusOK, "level=DEBUG"},
		{"admin write 200 is info", http.MethodPost, "/admin/api/users/1/ban", http.StatusOK, "level=INFO"},
		{"admin 403 is warn", http.MethodGet, "/admin/api/system/stats", http.StatusForbidden, "level=WARN"},
		{"admin 500 is error", http.MethodGet, "/admin/api/system/stats", http.StatusInternalServerError, "level=ERROR"},
		{"other 200 is info", http.MethodGet, "/api/v1/channels", http.StatusOK, "level=INFO"},
		{"prefix lookalike is info", http.MethodGet, "/admin/apix", http.StatusOK, "level=INFO"},
		{"bare prefix is info", http.MethodGet, "/admin/api", http.StatusOK, "level=INFO"},
		{"file read 200 is debug", http.MethodGet, "/api/v1/files/0b6f5c1e-2a8d-4c1f-9e2b-7d3a4f5e6a7b?size=128", http.StatusOK, "level=DEBUG"},
		{"file head 200 is debug", http.MethodHead, "/api/v1/files/abc", http.StatusOK, "level=DEBUG"},
		{"file 304 is debug", http.MethodGet, "/api/v1/files/abc", http.StatusNotModified, "level=DEBUG"},
		{"thumbnail 200 is debug", http.MethodGet, "/api/v1/files/abc/thumb", http.StatusOK, "level=DEBUG"},
		{"thumbnail with extension is debug", http.MethodGet, "/api/v1/files/abc/thumb.webp", http.StatusOK, "level=DEBUG"},
		{"emoji image 200 is debug", http.MethodGet, "/api/v1/emoji/12/image", http.StatusOK, "level=DEBUG"},
		{"sticker image 200 is debug", http.MethodGet, "/api/v1/stickers/12/image.png", http.StatusOK, "level=DEBUG"},
		{"link preview image 200 is debug", http.MethodGet, "/api/v1/link-previews/images/ab12cd", http.StatusOK, "level=DEBUG"},
		{"file 404 is warn", http.MethodGet, "/api/v1/files/abc", http.StatusNotFound, "level=WARN"},
		{"thumbnail 403 is warn", http.MethodGet, "/api/v1/files/abc/thumb", http.StatusForbidden, "level=WARN"},
		{"emoji image 500 is error", http.MethodGet, "/api/v1/emoji/12/image", http.StatusInternalServerError, "level=ERROR"},
		{"file link post is info", http.MethodPost, "/api/v1/files/abc/link", http.StatusOK, "level=INFO"},
		{"emoji list is info", http.MethodGet, "/api/v1/emoji/", http.StatusOK, "level=INFO"},
		{"sticker list is info", http.MethodGet, "/api/v1/stickers", http.StatusOK, "level=INFO"},
		{"emoji delete is info", http.MethodDelete, "/api/v1/emoji/12", http.StatusOK, "level=INFO"},
		{"sticker patch is info", http.MethodPatch, "/api/v1/stickers/12", http.StatusOK, "level=INFO"},
		{"media lookalike is info", http.MethodGet, "/api/v1/files/abc/thumb/x", http.StatusOK, "level=INFO"},
		{"unknown extension is info", http.MethodGet, "/api/v1/files/abc.exe", http.StatusOK, "level=INFO"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			var logs bytes.Buffer
			captureDebugLogs(t, &logs)

			h := requestLogger(nil, nil)(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				w.WriteHeader(tc.status)
			}))
			h.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(tc.method, tc.path, nil))

			var line string
			for l := range strings.SplitSeq(logs.String(), "\n") {
				if strings.Contains(l, `msg="http request"`) {
					line = l
				}
			}
			if !strings.Contains(line, tc.level) {
				t.Fatalf("request line = %q, want %s", line, tc.level)
			}
		})
	}
}
