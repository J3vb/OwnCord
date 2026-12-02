package api

import (
	"net/http"
	"regexp"
	"strings"
)

// Media routes also answer with a file extension on the last path part (/api/v1/files/{id}.webp), so
// request filters that skip paths ending in a media extension stop counting media as probing. The extension
// is only a label: it is dropped before routing and the reply still carries the file's real Content-Type.

// mediaSuffixExts is every extension a media URL may carry; anything else is left alone and 404s as before.
const mediaSuffixExts = "jpg|jpeg|png|gif|webp|avif|bmp|mp4|mp3|wav"

// mediaSuffixPath matches the five media path shapes with an extension. Group 1 is the canonical path. An id
// or hash is one segment without a dot, so a dotted segment is never cut.
var mediaSuffixPath = regexp.MustCompile(`^(/api/v1/(?:` +
	`files/[^/.]+/thumb` +
	`|files/[^/.]+` +
	`|emoji/[^/.]+/image` +
	`|stickers/[^/.]+/image` +
	`|link-previews/images/[^/.]+` +
	`))\.(?:` + mediaSuffixExts + `)$`)

// MediaSuffix rewrites a GET or HEAD for a media path that ends in a known extension to its canonical path
// before routing, so routing, auth and the request deadline all see the canonical path. The query string is
// untouched.
func MediaSuffix() func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Method == http.MethodGet || r.Method == http.MethodHead {
				if m := mediaSuffixPath.FindStringSubmatch(r.URL.Path); m != nil {
					// A copy of the request and URL: the access log keeps the path as it was sent.
					r2 := new(http.Request)
					*r2 = *r
					u := *r.URL
					u.Path = m[1]
					u.RawPath = ""
					r2.URL = &u
					r = r2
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
