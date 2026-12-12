package api

import (
	"fmt"
	"net/http"
	"net/url"
	"regexp"
	"strings"
)

// Media routes also answer with a file extension on the last path part (/api/v1/files/{id}.webp), so
// request filters that skip paths ending in a media extension stop counting media as probing. The extension
// is only a label: it is dropped before routing and the reply still carries the file's real Content-Type.

// mediaSuffixExts is every extension a media URL may carry; anything else is left alone and 404s as before.
const mediaSuffixExts = "jpg|jpeg|png|gif|webp|avif|bmp|mp4|mp3|wav"

// mediaPathPrefix starts every media route.
const mediaPathPrefix = "/api/v1/"

// mediaPathShapes is the five media read routes: files (avatars and banners included), thumbnails, emoji and
// sticker images and link preview images. An id or hash is one segment without a dot.
const mediaPathShapes = mediaPathPrefix + `(?:` +
	`files/[^/.]+/thumb` +
	`|files/[^/.]+` +
	`|emoji/[^/.]+/image` +
	`|stickers/[^/.]+/image` +
	`|link-previews/images/[^/.]+` +
	`)`

// mediaSuffixPath matches the media path shapes with an extension. Group 1 is the canonical path; a dotted
// segment is never cut.
var mediaSuffixPath = regexp.MustCompile(`^(` + mediaPathShapes + `)\.(?:` + mediaSuffixExts + `)$`)

// mediaReadPath matches a canonical media path.
var mediaReadPath = regexp.MustCompile(`^` + mediaPathShapes + `$`)

// canonicalMediaPath returns the canonical path for a request URL carrying a media extension, and true. Any
// other URL, an encoded one included (RawPath is set), comes back as its escaped path and false, so only
// a path sent in plain form is ever rewritten.
func canonicalMediaPath(u *url.URL) (string, bool) {
	if u.RawPath != "" {
		return u.EscapedPath(), false
	}
	// Every match starts with the media prefix and contains a dot, so most paths skip the regexp.
	if strings.HasPrefix(u.Path, mediaPathPrefix) && strings.IndexByte(u.Path, '.') >= 0 {
		if m := mediaSuffixPath.FindStringSubmatch(u.Path); m != nil {
			return m[1], true
		}
	}
	return u.EscapedPath(), false
}

// mediaVaryWriter marks every reply to an extension path "Vary: *" when the header is written, so a shared
// cache that keys on the URL never stores it. Setting it here rather than before the handler keeps a
// handler's own Vary from replacing it.
type mediaVaryWriter struct {
	http.ResponseWriter
	wrote bool
}

func (w *mediaVaryWriter) mark() {
	if w.wrote {
		return
	}
	w.wrote = true
	h := w.Header()
	h.Del("Vary")
	h.Add("Vary", "*")
}

func (w *mediaVaryWriter) WriteHeader(code int) {
	w.mark()
	w.ResponseWriter.WriteHeader(code)
}

func (w *mediaVaryWriter) Write(b []byte) (int, error) {
	w.mark()
	n, err := w.ResponseWriter.Write(b)
	if err != nil {
		return n, fmt.Errorf("media reply write: %w", err)
	}
	return n, nil
}

func (w *mediaVaryWriter) Flush() {
	w.mark()
	_ = http.NewResponseController(w.ResponseWriter).Flush()
}

// Unwrap lets http.ResponseController reach the underlying writer.
func (w *mediaVaryWriter) Unwrap() http.ResponseWriter { return w.ResponseWriter }

// MediaSuffix rewrites a GET or HEAD for a media path that ends in a known extension to its canonical path
// before routing, so routing, auth and the request deadline all see the canonical path. The query string is
// untouched. Every reply to a rewritten request carries "Vary: *".
func MediaSuffix() func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Method == http.MethodGet || r.Method == http.MethodHead {
				if canonical, ok := canonicalMediaPath(r.URL); ok {
					// A copy of the request and URL: the access log keeps the path as it was sent.
					r2 := new(http.Request)
					*r2 = *r
					u := *r.URL
					u.Path = canonical
					u.RawPath = ""
					r2.URL = &u
					r = r2
					// Set up front as well, so a reply written outside this middleware (a recovered
					// panic's 500) still carries it; the wrapper keeps it the only Vary line.
					w.Header().Set("Vary", "*")
					w = &mediaVaryWriter{ResponseWriter: w}
				}
			}
			next.ServeHTTP(w, r)
		})
	}
}

// mediaSuffixForMIME picks the extension a file link carries for a stored MIME type; empty means none.
func mediaSuffixForMIME(mime string) string {
	mime = strings.ToLower(strings.TrimSpace(mime))
	switch mime {
	case "image/jpeg":
		return "jpg"
	case "image/png":
		return "png"
	case "image/gif":
		return "gif"
	case "image/webp":
		return "webp"
	case "image/avif":
		return "avif"
	case "image/bmp":
		return "bmp"
	case "audio/wav", "audio/x-wav":
		return "wav"
	}
	switch {
	case strings.HasPrefix(mime, "image/"):
		return "webp"
	case strings.HasPrefix(mime, "audio/"):
		return "mp3"
	case strings.HasPrefix(mime, "video/"):
		return "mp4"
	}
	return ""
}
