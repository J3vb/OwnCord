package api

import (
	"io/fs"
	"log/slog"
	"net/http"
	"regexp"

	"github.com/J3vb/OwnCord/Server/invitepage"
	"github.com/go-chi/chi/v5"
)

// The invite page: an https link a member can send anywhere. It opens in any browser, offers the app (through
// an owncord:// link it builds), the download, and the browser client when this server hosts one. The page
// is static: the code is read from the path in the page, and the server name from /api/v1/server-info.

// invitePageCode is a well-formed invite code; anything else is a plain 404. The page never says whether a
// code exists.
var invitePageCode = regexp.MustCompile(`^[A-Za-z0-9_-]{4,64}$`)

const (
	invitePageCSP = "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; " +
		"img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
	invitePageCache  = "no-cache"
	inviteAssetCache = "public, max-age=3600"
)

// MountInvitePage serves GET /invite/{code} and its two assets under /invite-assets/.
func MountInvitePage(r chi.Router) {
	files := invitepage.Files()
	page, err1 := fs.ReadFile(files, invitepage.Page)
	script, err2 := fs.ReadFile(files, invitepage.Script)
	style, err3 := fs.ReadFile(files, invitepage.Style)
	if err1 != nil || err2 != nil || err3 != nil {
		slog.Error("invite page files missing from this build; /invite links answer 404")
		return
	}
	r.Get("/invite/{code}", func(w http.ResponseWriter, req *http.Request) {
		if !invitePageCode.MatchString(chi.URLParam(req, "code")) {
			http.NotFound(w, req)
			return
		}
		h := w.Header()
		h.Set("Content-Security-Policy", invitePageCSP)
		h.Set("Referrer-Policy", "no-referrer")
		writeInviteFile(w, "text/html; charset=utf-8", invitePageCache, page)
	})
	r.Get("/invite-assets/invite.js", func(w http.ResponseWriter, _ *http.Request) {
		writeInviteFile(w, "text/javascript; charset=utf-8", inviteAssetCache, script)
	})
	r.Get("/invite-assets/invite.css", func(w http.ResponseWriter, _ *http.Request) {
		writeInviteFile(w, "text/css; charset=utf-8", inviteAssetCache, style)
	})
}

func writeInviteFile(w http.ResponseWriter, contentType, cache string, body []byte) {
	h := w.Header()
	h.Set("Content-Type", contentType)
	h.Set("Cache-Control", cache)
	h.Set("X-Content-Type-Options", "nosniff")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(body)
}
