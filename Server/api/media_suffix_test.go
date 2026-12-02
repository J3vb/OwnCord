package api_test

import (
	"bytes"
	"context"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"strings"
	"testing"

	"github.com/J3vb/OwnCord/Server/api"
	"github.com/J3vb/OwnCord/Server/config"
	"github.com/J3vb/OwnCord/Server/db"
	"github.com/J3vb/OwnCord/Server/linkpreview"
)

// rewriteOf runs one request through MediaSuffix and returns the path and raw path the next handler saw.
func rewriteOf(method, target string) (path, raw, query string) {
	var gotPath, gotRaw, gotQuery string
	h := api.MediaSuffix()(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
		gotPath, gotRaw, gotQuery = r.URL.Path, r.URL.RawPath, r.URL.RawQuery
	}))
	h.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(method, target, nil))
	return gotPath, gotRaw, gotQuery
}

func TestMediaSuffix_RewriteTable(t *testing.T) {
	t.Parallel()
	shapes := []struct{ sent, canonical string }{
		{"/api/v1/files/0b9f1c2e-aaaa-4bbb-8ccc-123456789abc.%s", "/api/v1/files/0b9f1c2e-aaaa-4bbb-8ccc-123456789abc"},
		{"/api/v1/files/abc/thumb.%s", "/api/v1/files/abc/thumb"},
		{"/api/v1/emoji/12/image.%s", "/api/v1/emoji/12/image"},
		{"/api/v1/stickers/7/image.%s", "/api/v1/stickers/7/image"},
		{"/api/v1/link-previews/images/" + strings.Repeat("ab", 32) + ".%s", "/api/v1/link-previews/images/" + strings.Repeat("ab", 32)},
	}
	exts := []string{"jpg", "jpeg", "png", "gif", "webp", "avif", "bmp", "mp4", "mp3", "wav"}
	for _, s := range shapes {
		for _, ext := range exts {
			for _, method := range []string{http.MethodGet, http.MethodHead} {
				sent := strings.Replace(s.sent, "%s", ext, 1)
				got, raw, _ := rewriteOf(method, sent)
				if got != s.canonical || raw != "" {
					t.Errorf("%s %s -> %q (raw %q), want %q", method, sent, got, raw, s.canonical)
				}
			}
		}
	}

	t.Run("query is kept", func(t *testing.T) {
		t.Parallel()
		got, _, q := rewriteOf(http.MethodGet, "/api/v1/files/abc/thumb.webp?size=128&link=tok")
		if got != "/api/v1/files/abc/thumb" || q != "size=128&link=tok" {
			t.Errorf("got %q ? %q", got, q)
		}
	})

	untouched := []string{
		"/api/v1/files/abc.exe",
		"/api/v1/files/abc.PNG",
		"/api/v1/files/abc.svg",
		"/api/v1/files/abc.png.png",
		"/api/v1/files/a.b.png",
		"/api/v1/files/abc/thumb.exe",
		"/api/v1/files/abc/link.png",
		"/api/v1/files/.png",
		"/api/v1/files/abc/def.png",
		"/api/v1/emoji/1/image",
		"/api/v1/emoji/1.png",
		"/api/v1/emoji/1/other.png",
		"/api/v1/stickers/1.1/image.png",
		"/api/v1/link-previews/images/a/b.png",
		"/api/v1/users/me.png",
		"/other/api/v1/files/abc.png",
	}
	for _, p := range untouched {
		if got, _, _ := rewriteOf(http.MethodGet, p); got != p {
			t.Errorf("%s was rewritten to %q", p, got)
		}
	}

	for _, method := range []string{http.MethodPost, http.MethodPut, http.MethodDelete, http.MethodPatch} {
		if got, _, _ := rewriteOf(method, "/api/v1/files/abc.png"); got != "/api/v1/files/abc.png" {
			t.Errorf("%s was rewritten to %q", method, got)
		}
	}
}

func TestMediaSuffix_EncodedPathIsNotRewritten(t *testing.T) {
	t.Parallel()
	for _, target := range []string{
		"/api/v1/files/a%2Fb.png",
		"/api/v1/%66iles/abc.png",
		"/api/v1/files/abc%2Fthumb.png",
		"/api/v1/files%2Fabc/thumb.png",
		"/api/v1/emoji/1%2Fimage.png",
	} {
		u, err := url.Parse(target)
		if err != nil {
			t.Fatal(err)
		}
		got, raw, _ := rewriteOf(http.MethodGet, target)
		if got != u.Path || raw != u.RawPath || raw == "" {
			t.Errorf("%s reached the handler as %q (raw %q), want it as sent: %q (raw %q)", target, got, raw, u.Path, u.RawPath)
		}
	}
}

// requireVaryStar fails unless the reply carries exactly one Vary line, and it is "*".
func requireVaryStar(t *testing.T, rr *httptest.ResponseRecorder) {
	t.Helper()
	if got := rr.Header().Values("Vary"); len(got) != 1 || got[0] != "*" {
		t.Errorf("status %d: Vary = %q, want [\"*\"]", rr.Code, got)
	}
}

// mediaFixture is the production router with a member, an image attachment in a channel the member reads,
// and the owner who uploaded it.
type mediaFixture struct {
	router   http.Handler
	database *db.DB
	dataDir  string
	member   string
	fileID   string
	content  []byte
}

func newMediaFixture(t *testing.T) mediaFixture {
	t.Helper()
	var dataDir string
	router, database := fullRouterWithConfig(t, func(c *config.Config) { dataDir = c.Server.DataDir })
	member := createUserToken(t, database, "media-suffix-token-", "mediamember", 4)
	content := pngBytes(t, 20, 20)
	rr := doUpload(t, router, member, "file", "pic.png", content)
	requireStatus(t, rr, http.StatusCreated)
	fileID, _ := decodeBody[map[string]any](t, rr)["id"].(string)
	ctx := context.Background()
	for _, q := range []string{
		`INSERT OR IGNORE INTO channels (id, name, type) VALUES (1, 'general', 'text')`,
		`INSERT INTO messages (channel_id, user_id, content) SELECT 1, id, 'hi' FROM users WHERE username = 'mediamember'`,
		`UPDATE attachments SET message_id = (SELECT MAX(id) FROM messages) WHERE id = '` + fileID + `'`,
	} {
		if _, err := database.ExecContext(ctx, q); err != nil {
			t.Fatalf("%s: %v", q, err)
		}
	}
	return mediaFixture{router: router, database: database, dataDir: dataDir, member: member, fileID: fileID, content: content}
}

func TestMediaSuffix_FileThroughRouter(t *testing.T) {
	t.Parallel()
	f := newMediaFixture(t)
	canonical := "/api/v1/files/" + f.fileID
	suffixed := canonical + ".webp"

	t.Run("no token is 401 with the canonical body and Vary *", func(t *testing.T) {
		want := doAPI(t, f.router, http.MethodGet, canonical, "", nil)
		requireStatus(t, want, http.StatusUnauthorized)
		got := doAPI(t, f.router, http.MethodGet, suffixed, "", nil)
		requireStatus(t, got, http.StatusUnauthorized)
		if got.Body.String() != want.Body.String() {
			t.Errorf("suffixed 401 body = %q, canonical %q", got.Body.String(), want.Body.String())
		}
		requireVaryStar(t, got)
		if v := want.Header().Values("Vary"); len(v) == 1 && v[0] == "*" {
			t.Errorf("canonical 401 carries Vary *")
		}
	})

	t.Run("replies to the suffixed path carry Vary *", func(t *testing.T) {
		for _, p := range []string{suffixed, canonical + "/thumb.webp?size=128", "/api/v1/files/unknown-id.png"} {
			rr := doAPI(t, f.router, http.MethodGet, p, f.member, nil)
			if p == "/api/v1/files/unknown-id.png" {
				requireStatus(t, rr, http.StatusNotFound)
			} else {
				requireStatus(t, rr, http.StatusOK)
			}
			requireVaryStar(t, rr)
		}
	})

	t.Run("a conditional request answers 304 with Vary *", func(t *testing.T) {
		first := doAPI(t, f.router, http.MethodGet, suffixed, f.member, nil)
		requireStatus(t, first, http.StatusOK)
		lm := first.Header().Get("Last-Modified")
		etag := first.Header().Get("ETag")
		if lm == "" && etag == "" {
			t.Skip("file reply carries no validator")
		}
		req := httptest.NewRequest(http.MethodGet, suffixed, nil)
		req.Header.Set("Authorization", "Bearer "+f.member)
		if etag != "" {
			req.Header.Set("If-None-Match", etag)
		} else {
			req.Header.Set("If-Modified-Since", lm)
		}
		got := serveRequest(f.router, req)
		requireStatus(t, got, http.StatusNotModified)
		requireVaryStar(t, got)
	})

	t.Run("the canonical path keeps Vary Origin", func(t *testing.T) {
		rr := doAPI(t, f.router, http.MethodGet, canonical, f.member, nil)
		requireStatus(t, rr, http.StatusOK)
		if got := rr.Header().Values("Vary"); len(got) != 1 || got[0] != "Origin" {
			t.Errorf("canonical Vary = %q, want [Origin]", got)
		}
	})

	t.Run("bearer gets the same bytes and type as the canonical path", func(t *testing.T) {
		want := doAPI(t, f.router, http.MethodGet, canonical, f.member, nil)
		requireStatus(t, want, http.StatusOK)
		got := doAPI(t, f.router, http.MethodGet, suffixed, f.member, nil)
		requireStatus(t, got, http.StatusOK)
		if !bytes.Equal(got.Body.Bytes(), want.Body.Bytes()) || !bytes.Equal(got.Body.Bytes(), f.content) {
			t.Errorf("suffixed body is %d bytes, want the %d uploaded", got.Body.Len(), len(f.content))
		}
		if g, w := got.Header().Get("Content-Type"), want.Header().Get("Content-Type"); g != w || g != "image/png" {
			t.Errorf("Content-Type = %q, canonical %q, want image/png for both", g, w)
		}
	})

	t.Run("an unknown extension is not routed", func(t *testing.T) {
		requireStatus(t, doAPI(t, f.router, http.MethodGet, canonical+".exe", f.member, nil), http.StatusNotFound)
	})

	t.Run("thumb with a size", func(t *testing.T) {
		want := doAPI(t, f.router, http.MethodGet, canonical+"/thumb?size=128", f.member, nil)
		requireStatus(t, want, http.StatusOK)
		got := doAPI(t, f.router, http.MethodGet, canonical+"/thumb.webp?size=128", f.member, nil)
		requireStatus(t, got, http.StatusOK)
		if !bytes.Equal(got.Body.Bytes(), want.Body.Bytes()) || got.Header().Get("Content-Type") != want.Header().Get("Content-Type") {
			t.Errorf("suffixed thumb differs from the canonical one")
		}
	})
}

func TestMediaSuffix_LinkReturnsSuffixedPathThatStreams(t *testing.T) {
	t.Parallel()
	f := newMediaFixture(t)
	rr := doAPI(t, f.router, http.MethodPost, "/api/v1/files/"+f.fileID+"/link", f.member, nil)
	requireStatus(t, rr, http.StatusOK)
	path := decodeBody[struct {
		Path string `json:"path"`
	}](t, rr).Path
	prefix := "/api/v1/files/" + f.fileID + ".png?link="
	if !strings.HasPrefix(path, prefix) {
		t.Fatalf("link path = %q, want prefix %q", path, prefix)
	}

	req := httptest.NewRequest(http.MethodGet, path, nil)
	req.Header.Set("Range", "bytes=2-9")
	got := serveRequest(f.router, req)
	requireStatus(t, got, http.StatusPartialContent)
	if want := string(f.content[2:10]); got.Body.String() != want {
		t.Errorf("range body = %q, want %q", got.Body.String(), want)
	}

	t.Run("unknown link on the suffixed path is 403", func(t *testing.T) {
		bad := "/api/v1/files/" + f.fileID + ".png?link=" + strings.Repeat("0", 64)
		rr := serveRequest(f.router, httptest.NewRequest(http.MethodGet, bad, nil))
		requireStatus(t, rr, http.StatusForbidden)
		requireVaryStar(t, rr)
	})

	t.Run("a link for another file is 403", func(t *testing.T) {
		token := path[strings.Index(path, "link=")+len("link="):]
		other := "/api/v1/files/other-file.png?link=" + token
		requireStatus(t, serveRequest(f.router, httptest.NewRequest(http.MethodGet, other, nil)), http.StatusForbidden)
	})
}

func TestMediaSuffix_ExpiredLinkOnSuffixedPathIs403(t *testing.T) {
	restore := api.SetFileLinkTTLForTest(-1)
	defer restore()
	f := newMediaFixture(t)
	rr := doAPI(t, f.router, http.MethodPost, "/api/v1/files/"+f.fileID+"/link", f.member, nil)
	requireStatus(t, rr, http.StatusOK)
	path := decodeBody[struct {
		Path string `json:"path"`
	}](t, rr).Path
	if !strings.Contains(path, ".png?link=") {
		t.Fatalf("link path = %q, want a suffixed path", path)
	}
	requireStatus(t, serveRequest(f.router, httptest.NewRequest(http.MethodGet, path, nil)), http.StatusForbidden)
}

func TestMediaSuffix_EmojiAndStickerThroughRouter(t *testing.T) {
	t.Parallel()
	router, database := fullRouterWithDB(t)
	owner := createUserToken(t, database, "media-suffix-owner-", "mediaowner", 1)
	member := createUserToken(t, database, "media-suffix-member-", "mediamem", 4)
	content := gifBytes(t, 40, 40)

	post := func(path string, fields map[string]string) *httptest.ResponseRecorder {
		body := &bytes.Buffer{}
		w := multipart.NewWriter(body)
		for k, v := range fields {
			if err := w.WriteField(k, v); err != nil {
				t.Fatal(err)
			}
		}
		part, err := w.CreateFormFile("file", "image.bin")
		if err != nil {
			t.Fatal(err)
		}
		if _, err := part.Write(content); err != nil {
			t.Fatal(err)
		}
		if err := w.Close(); err != nil {
			t.Fatal(err)
		}
		req := httptest.NewRequest(http.MethodPost, path, body)
		req.Header.Set("Content-Type", w.FormDataContentType())
		req.Header.Set("Authorization", "Bearer "+owner)
		return serveLocal(router, req)
	}

	emoji := post("/api/v1/emoji", map[string]string{"shortcode": "wave"})
	requireStatus(t, emoji, http.StatusCreated)
	sticker := post("/api/v1/stickers", map[string]string{"name": "Wave"})
	requireStatus(t, sticker, http.StatusCreated)
	type created struct {
		URL string `json:"url"`
	}
	urls := map[string]string{
		"emoji":   decodeBody[created](t, emoji).URL,
		"sticker": decodeBody[created](t, sticker).URL,
	}
	for name, canonical := range urls {
		suffixed := strings.TrimSuffix(canonical, "/image") + "/image.webp"
		requireStatus(t, doAPI(t, router, http.MethodGet, suffixed, "", nil), http.StatusUnauthorized)
		got := doAPI(t, router, http.MethodGet, suffixed, member, nil)
		requireStatus(t, got, http.StatusOK)
		requireVaryStar(t, got)
		if !bytes.Equal(got.Body.Bytes(), content) || got.Header().Get("Content-Type") != "image/gif" {
			t.Errorf("%s: suffixed image = %d bytes, %q; want the upload as image/gif", name, got.Body.Len(), got.Header().Get("Content-Type"))
		}
	}
}

func TestMediaSuffix_LinkPreviewImageThroughRouter(t *testing.T) {
	t.Parallel()
	var dataDir string
	router, database := fullRouterWithConfig(t, func(c *config.Config) { dataDir = c.Server.DataDir })
	token := createUserToken(t, database, "media-suffix-lp-", "lpviewer", 4)
	store, err := linkpreview.NewStore(database, filepath.Join(dataDir, linkpreview.DirName))
	if err != nil {
		t.Fatal(err)
	}
	body := []byte("stored preview bytes")
	hash, err := store.PutImage(t.Context(), body, "image/jpeg", 10, 10)
	if err != nil {
		t.Fatal(err)
	}
	path := "/api/v1/link-previews/images/" + hash + ".jpg"
	requireStatus(t, doAPI(t, router, http.MethodGet, path, "", nil), http.StatusUnauthorized)
	got := doAPI(t, router, http.MethodGet, path, token, nil)
	requireStatus(t, got, http.StatusOK)
	requireVaryStar(t, got)
	if got.Body.String() != string(body) || got.Header().Get("Content-Type") != "image/jpeg" {
		t.Errorf("got %q as %q", got.Body.String(), got.Header().Get("Content-Type"))
	}
}

func TestMediaSuffixForMIME(t *testing.T) {
	t.Parallel()
	cases := map[string]string{
		"image/jpeg": "jpg", "image/png": "png", "image/gif": "gif", "image/webp": "webp",
		"image/avif": "avif", "image/bmp": "bmp", "image/heic": "webp", "image/tiff": "webp",
		"audio/wav": "wav", "audio/x-wav": "wav", "audio/mpeg": "mp3", "audio/ogg": "mp3",
		"video/mp4": "mp4", "video/webm": "mp4",
		"text/plain": "", "application/pdf": "", "": "",
	}
	for mime, want := range cases {
		if got := api.MediaSuffixForMIMEForTest(mime); got != want {
			t.Errorf("%q -> %q, want %q", mime, got, want)
		}
	}
}
