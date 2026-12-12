package api

import (
	"net/http"
	"net/url"
	"testing"
)

// precheckPaths mixes exempt, near-miss and plain paths: encoded segments, trailing slashes, upper-case
// extensions, dots elsewhere in the path, and paths outside /api/v1.
var precheckPaths = []string{
	"/api/v1/ws", "/api/v1/ws/", "/api/v1/WS", "/api/v1/wsx",
	"/livekit/", "/livekit/rtc", "/livekit", "/LIVEKIT/rtc",
	"/api/v1/uploads", "/api/v1/uploads/", "/api/v1/users/me/avatar", "/api/v1/users/me/banner",
	"/api/v1/emoji/", "/api/v1/emoji", "/api/v1/stickers/", "/api/v1/dms/12/icon", "/api/v1/dms/x/icon",
	"/api/v1/files/abc", "/api/v1/files/abc/thumb", "/api/v1/files/abc/other", "/api/v1/files/a%2Fb",
	"/api/v1/files/abc.webp", "/api/v1/files/abc.WEBP", "/api/v1/files/abc.tar.gz", "/api/v1/files/abc.webp/thumb",
	"/api/v1/files/abc/thumb.png", "/api/v1/files/%61bc.webp", "/api/v1/files//x.png",
	"/api/v1/emoji/e1/image.gif", "/api/v1/stickers/s1/image.png", "/api/v1/stickers/s1/image.bmp.x",
	"/api/v1/link-previews/images/h4sh.jpeg", "/api/v1/link-previews/images/h.4sh.jpeg",
	"/api/v1/client-update/", "/api/v1/client-update/manifest.json", "/api/v1/client-update",
	"/admin/api/logs/stream", "/admin/api/archive", "/admin/api/archive/download", "/admin/api/archive/",
	"/admin/api/backup", "/admin/api/backups/b1/download", "/admin/api/backups/b1/restore",
	"/admin/api/discord-imports/upload", "/admin/api/updates/apply", "/admin/api/restart",
	"/admin/api/users/u1", "/admin/api/users/u1/x", "/admin/api/users/u%31",
	"/api/v1/admin/plugins/install", "/api/v1/admin/plugins/p1/enable", "/api/v1/admin/plugins/p1/disable",
	"/api/v1/admin/plugins/p1/other", "/api/v1/auth/account", "/api/v1/auth/account/",
	"/api/v1/channels/12/messages", "/api/v1/users/me", "/admin/api/stats", "/health", "/", "",
	"/x/api/v1/ws", "api/v1/ws", "/API/v1/ws",
}

var precheckMethods = []string{
	http.MethodGet, http.MethodPost, http.MethodDelete, http.MethodPut, http.MethodHead, "",
}

// TestRouteRegexpPrecheckMatchesPlainWalk pins that the literal-prefix shortcuts answer exactly as the
// plain regexp walk does, and that every exempt row is reached by at least one sample path.
func TestRouteRegexpPrecheckMatchesPlainWalk(t *testing.T) {
	hit := make([]bool, len(requestDeadlineExempt))
	for _, p := range precheckPaths {
		for _, m := range precheckMethods {
			want := false
			for i, e := range requestDeadlineExempt {
				if (e.method == "" || e.method == m) && e.path.MatchString(p) {
					want = true
					hit[i] = true
				}
			}
			if got := requestDeadlineExemptRequest(m, p); got != want {
				t.Errorf("requestDeadlineExemptRequest(%q, %q) = %v, plain regexp walk says %v", m, p, got, want)
			}
		}
	}
	for i, ok := range hit {
		if !ok {
			t.Errorf("no sample path matches exempt row %s", requestDeadlineExempt[i].path)
		}
	}

	matched := 0
	for _, p := range precheckPaths {
		want, wantOK := p, false
		if m := mediaSuffixPath.FindStringSubmatch(p); m != nil {
			want, wantOK = m[1], true
			matched++
		}
		got, ok := canonicalMediaPath(&url.URL{Path: p})
		if ok != wantOK || (ok && got != want) {
			t.Errorf("canonicalMediaPath(%q) = (%q, %v), plain regexp says (%q, %v)", p, got, ok, want, wantOK)
		}
	}
	if matched == 0 {
		t.Error("no sample path matches the media suffix pattern")
	}
}

func BenchmarkRequestDeadlineExempt(b *testing.B) {
	reqs := []struct{ method, path string }{
		{http.MethodGet, "/api/v1/channels/12/messages"},
		{http.MethodPost, "/api/v1/channels/12/messages"},
		{http.MethodGet, "/api/v1/users/me"},
		{http.MethodGet, "/admin/api/stats"},
		{http.MethodGet, "/api/v1/files/abcdef0123456789"},
		{http.MethodPost, "/api/v1/uploads"},
		{http.MethodGet, "/health"},
	}
	b.ReportAllocs()
	for i := 0; b.Loop(); i++ {
		r := reqs[i%len(reqs)]
		_ = requestDeadlineExemptRequest(r.method, r.path)
	}
}

func BenchmarkCanonicalMediaPath(b *testing.B) {
	urls := []*url.URL{
		{Path: "/api/v1/channels/12/messages"},
		{Path: "/api/v1/users/me"},
		{Path: "/admin/api/stats"},
		{Path: "/api/v1/files/abcdef0123456789"},
		{Path: "/api/v1/files/abcdef0123456789.webp"},
		{Path: "/api/v1/files/abcdef0123456789.tar.gz"},
		{Path: "/health"},
	}
	b.ReportAllocs()
	for i := 0; b.Loop(); i++ {
		_, _ = canonicalMediaPath(urls[i%len(urls)])
	}
}
