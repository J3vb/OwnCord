package api

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"mime"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/J3vb/OwnCord/Server/httperr"
	"github.com/J3vb/OwnCord/Server/syncutil"
	"github.com/go-chi/chi/v5"
	"github.com/go-chi/chi/v5/middleware"
)

// POST /api/v1/batch runs up to batchMaxEntries GET requests in one HTTP call. Each one is served through
// the whole root router, as a request of its own: it carries the caller's Authorization header and client
// address, so authentication, permissions, the WAF, deadlines, body caps, the route's own rate limit and
// the request log all apply exactly as when it comes alone. Because that re-enters the router with the
// caller's credential, the surface is deny by default: only a GET whose path matches batchAllowed runs, and
// the sub-request context carries nothing of the outer one except its deadline and cancellation.

const (
	batchMaxEntries     = 20
	batchMaxIDLen       = 32
	batchMaxPathLen     = 2048
	batchEntryBodyCap   = 1 << 20
	batchTotalBodyCap   = 4 << 20
	batchSubPathPrefix  = "/api/v1"
	batchTooLargeMsg    = "fetch this one on its own"
	batchRequestIDInfix = ".b"
	// batchMaxInFlightPerUser bounds the sub-response bodies one user can hold in memory at once.
	batchMaxInFlightPerUser = 2
)

// batchInflight counts the batches each user has running; an entry is removed when its count returns to 0.
type batchInflight struct {
	mu syncutil.Mutex // leaf lock: guards n only
	n  map[int64]int
}

func newBatchInflight() *batchInflight { return &batchInflight{n: make(map[int64]int)} }

// acquire reports whether the user may start another batch.
func (b *batchInflight) acquire(uid int64) bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.n[uid] >= batchMaxInFlightPerUser {
		return false
	}
	b.n[uid]++
	return true
}

func (b *batchInflight) release(uid int64) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.n[uid] <= 1 {
		delete(b.n, uid)
		return
	}
	b.n[uid]--
}

// batchAllowedRoute is one JSON read a batch may run. pattern matches the escaped request path without the
// query; route is the chi pattern it must resolve to and sample a path that resolves there.
// TestBatchAllowList_EveryEntryIsARealGETRoute fails when an entry matches no mounted GET route, so the
// list cannot drift from the router.
type batchAllowedRoute struct {
	pattern *regexp.Regexp
	route   string
	sample  string
}

func batchAllow(pattern, route, sample string) batchAllowedRoute {
	return batchAllowedRoute{pattern: regexp.MustCompile(pattern), route: route, sample: sample}
}

// batchAllowed is every route a batch can reach. Never add a file, image, link preview, outside content,
// search proxy, socket, LiveKit, admin, metrics, update, moderation queue, upload or health route, nor the
// batch itself: those stream, hold a connection, return non-JSON or are not reads the client fires together.
var batchAllowed = []batchAllowedRoute{
	batchAllow(`^/api/v1/auth/me$`, "/api/v1/auth/me", "/api/v1/auth/me"),
	batchAllow(`^/api/v1/users/me/recovery-kit$`, "/api/v1/users/me/recovery-kit", "/api/v1/users/me/recovery-kit"),
	batchAllow(`^/api/v1/users/me/sessions$`, "/api/v1/users/me/sessions", "/api/v1/users/me/sessions"),
	batchAllow(`^/api/v1/users/me/api-tokens$`, "/api/v1/users/me/api-tokens", "/api/v1/users/me/api-tokens"),
	batchAllow(`^/api/v1/users/me/privacy$`, "/api/v1/users/me/privacy", "/api/v1/users/me/privacy"),
	batchAllow(`^/api/v1/users/me/notes/[0-9]+$`, "/api/v1/users/me/notes/{userId}", "/api/v1/users/me/notes/7"),
	batchAllow(`^/api/v1/users/me/storage$`, "/api/v1/users/me/storage", "/api/v1/users/me/storage"),
	batchAllow(`^/api/v1/users/me/moderation$`, "/api/v1/users/me/moderation", "/api/v1/users/me/moderation"),
	batchAllow(`^/api/v1/dms/?$`, "/api/v1/dms/", "/api/v1/dms/"),
	batchAllow(`^/api/v1/dm-requests/?$`, "/api/v1/dm-requests/", "/api/v1/dm-requests/"),
	batchAllow(`^/api/v1/blocks/?$`, "/api/v1/blocks/", "/api/v1/blocks/"),
	batchAllow(`^/api/v1/emoji/?$`, "/api/v1/emoji/", "/api/v1/emoji/"),
	batchAllow(`^/api/v1/stickers/?$`, "/api/v1/stickers/", "/api/v1/stickers/"),
	batchAllow(`^/api/v1/gif/favorites$`, "/api/v1/gif/favorites", "/api/v1/gif/favorites"),
	batchAllow(`^/api/v1/push/vapid$`, "/api/v1/push/vapid", "/api/v1/push/vapid"),
	batchAllow(`^/api/v1/channels/[0-9]+/messages$`, "/api/v1/channels/{id}/messages", "/api/v1/channels/3/messages"),
	batchAllow(`^/api/v1/channels/[0-9]+/messages/around/[0-9]+$`, "/api/v1/channels/{id}/messages/around/{messageId}", "/api/v1/channels/3/messages/around/9"),
	batchAllow(`^/api/v1/channels/[0-9]+/pins$`, "/api/v1/channels/{id}/pins", "/api/v1/channels/3/pins"),
	batchAllow(`^/api/v1/channels/[0-9]+/threads$`, "/api/v1/channels/{id}/threads", "/api/v1/channels/3/threads"),
	batchAllow(`^/api/v1/reports/mine$`, "/api/v1/reports/mine", "/api/v1/reports/mine"),
	batchAllow(`^/api/v1/appeals/mine$`, "/api/v1/appeals/mine", "/api/v1/appeals/mine"),
}

// batchRow returns the allow-list row escapedPath matches.
func batchRow(escapedPath string) (batchAllowedRoute, bool) {
	for _, a := range batchAllowed {
		if a.pattern.MatchString(escapedPath) {
			return a, true
		}
	}
	return batchAllowedRoute{}, false
}

func batchPathAllowed(escapedPath string) bool {
	_, ok := batchRow(escapedPath)
	return ok
}

// batchCompressible reports whether every entry resolves to a route compressedRESTRoutes lists, so the
// reply puts nothing next to each other that is not already compressed on its own. One entry outside the
// list, refused ones included, keeps the whole reply plain.
func batchCompressible(entries []batchRequestEntry) bool {
	for _, e := range entries {
		pathPart, _, _ := strings.Cut(e.Path, "?")
		row, ok := batchRow(batchSubPathPrefix + pathPart)
		if !ok {
			return false
		}
		if _, listed := compressedRESTRoutes[http.MethodGet+" "+row.route]; !listed {
			return false
		}
	}
	return true
}

// batchSubKey marks a context as a batch sub-request's, so a nested batch is refused even if it were ever
// added to the allow-list.
type batchSubKey struct{}

func isBatchSub(ctx context.Context) bool {
	_, ok := ctx.Value(batchSubKey{}).(struct{})
	return ok
}

type batchRequestEntry struct {
	ID   string `json:"id"`
	Path string `json:"path"`
}

type batchRequestBody struct {
	Requests []batchRequestEntry `json:"requests"`
}

type batchResponseEntry struct {
	ID         string          `json:"id"`
	Status     int             `json:"status"`
	RetryAfter *int            `json:"retry_after,omitempty"`
	Body       json.RawMessage `json:"body"`
}

type batchResponseBody struct {
	Responses []batchResponseEntry `json:"responses"`
}

// batchEntryError is an entry result carrying the server's standard error body.
func batchEntryError(id string, status int, code httperr.Code, msg string) batchResponseEntry {
	rec := newBatchRecorder(batchEntryBodyCap)
	writeErr(rec, status, code, msg)
	return batchResponseEntry{ID: id, Status: status, Body: bytes.Clone(bytes.TrimSpace(rec.body.Bytes()))}
}

func validBatchID(id string) bool {
	if id == "" || len(id) > batchMaxIDLen {
		return false
	}
	for i := range len(id) {
		c := id[i]
		switch {
		case c >= 'a' && c <= 'z', c >= 'A' && c <= 'Z', c >= '0' && c <= '9', c == '_', c == '-':
		default:
			return false
		}
	}
	return true
}

// validBatchPath reports whether p is a well-formed path relative to /api/v1. It says nothing about
// whether the route is allowed.
func validBatchPath(p string) bool {
	if len(p) < 1 || len(p) > batchMaxPathLen || p[0] != '/' {
		return false
	}
	for i := range len(p) {
		if p[i] <= ' ' || p[i] == 0x7f || p[i] == '\\' || p[i] == '#' {
			return false
		}
	}
	pathPart, _, _ := strings.Cut(p, "?")
	if strings.Contains(pathPart, "..") || strings.Contains(pathPart, "//") {
		return false
	}
	lower := strings.ToLower(pathPart)
	for _, enc := range []string{"%2f", "%2e", "%5c", "%00"} {
		if strings.Contains(lower, enc) {
			return false
		}
	}
	return true
}

// validateBatchRequest checks the whole body; any failure refuses the batch before anything runs.
func validateBatchRequest(b *batchRequestBody) (msg string, ok bool) {
	n := len(b.Requests)
	if n < 1 || n > batchMaxEntries {
		return "requests must hold 1 to 20 entries", false
	}
	seen := make(map[string]struct{}, n)
	for _, e := range b.Requests {
		if !validBatchID(e.ID) {
			return "each id must be 1 to 32 characters of letters, digits, _ and -", false
		}
		if _, dup := seen[e.ID]; dup {
			return "ids must be unique within a batch", false
		}
		seen[e.ID] = struct{}{}
		if !validBatchPath(e.Path) {
			return "each path must be a plain path under /api/v1 starting with /", false
		}
	}
	return "", true
}

// batchRecorder captures one sub-response. It stops buffering once limit bytes are exceeded. It is
// deliberately minimal: Flush is a no-op and there is no Unwrap, so a middleware's
// http.ResponseController call gets ErrNotSupported rather than reaching the real connection.
type batchRecorder struct {
	header      http.Header
	status      int
	wroteHeader bool
	body        bytes.Buffer
	limit       int
	overflow    bool
}

func newBatchRecorder(limit int) *batchRecorder {
	return &batchRecorder{header: make(http.Header), limit: limit}
}

func (b *batchRecorder) Header() http.Header { return b.header }

func (b *batchRecorder) WriteHeader(code int) {
	if code >= 100 && code < 200 && code != http.StatusSwitchingProtocols {
		return
	}
	if b.wroteHeader {
		return
	}
	b.wroteHeader = true
	b.status = code
}

func (b *batchRecorder) Write(p []byte) (int, error) {
	if !b.wroteHeader {
		b.WriteHeader(http.StatusOK)
	}
	if b.overflow {
		return len(p), nil
	}
	if b.body.Len()+len(p) > b.limit {
		b.overflow = true
		b.body.Reset()
		return len(p), nil
	}
	return b.body.Write(p)
}

func (b *batchRecorder) Flush() {}

// entry converts the captured response; used is the number of body bytes it adds to the batch total.
func (b *batchRecorder) entry(id string) (e batchResponseEntry, used int) {
	if b.overflow {
		return batchEntryError(id, http.StatusRequestEntityTooLarge, httperr.CodePayloadTooLarge, batchTooLargeMsg), 0
	}
	status := b.status
	if !b.wroteHeader {
		status = http.StatusOK
	}
	e = batchResponseEntry{ID: id, Status: status}
	if v := b.header.Get("Retry-After"); v != "" {
		if secs, err := strconv.Atoi(strings.TrimSpace(v)); err == nil && secs >= 0 {
			e.RetryAfter = &secs
		}
	}
	raw := bytes.TrimSpace(b.body.Bytes())
	if len(raw) == 0 {
		e.Body = json.RawMessage("null")
		return e, 0
	}
	mt, _, err := mime.ParseMediaType(b.header.Get("Content-Type"))
	if (err != nil || mt != "application/json") && (status == http.StatusNotFound || status == http.StatusMethodNotAllowed) {
		// The router's own plain-text answer for a route this config does not mount: the status a direct
		// call gets, in the server's standard error body.
		if status == http.StatusNotFound {
			return batchEntryError(id, status, httperr.CodeNotFound, "not found"), 0
		}
		return batchEntryError(id, status, httperr.CodeBadRequest, "method not allowed"), 0
	}
	if err != nil || mt != "application/json" || b.header.Get("Content-Encoding") != "" || !json.Valid(raw) {
		return batchEntryError(id, http.StatusBadGateway, httperr.CodeBadGateway, "the route did not answer with JSON"), 0
	}
	e.Body = bytes.Clone(raw)
	return e, len(raw)
}

// batchSubRequest builds the sub-request for path. It copies only the credential and client identity
// headers; the context is built from the batch's own, never from the outer request's values.
func batchSubRequest(ctx context.Context, outer *http.Request, path, subID string) (*http.Request, bool) {
	u, err := url.ParseRequestURI(batchSubPathPrefix + path)
	if err != nil {
		return nil, false
	}
	h := make(http.Header)
	for _, k := range []string{"Authorization", "User-Agent", "Accept-Language", "X-Forwarded-For", "X-Real-Ip", "Forwarded"} {
		if vs := outer.Header.Values(k); len(vs) > 0 {
			h[http.CanonicalHeaderKey(k)] = append([]string(nil), vs...)
		}
	}
	h.Set("Accept", "application/json")
	if subID != "" {
		h.Set(middleware.RequestIDHeader, subID)
	}
	sub := &http.Request{
		Method:     http.MethodGet,
		URL:        u,
		Proto:      "HTTP/1.1",
		ProtoMajor: 1,
		ProtoMinor: 1,
		Header:     h,
		Body:       http.NoBody,
		Host:       outer.Host,
		RequestURI: u.RequestURI(),
		RemoteAddr: outer.RemoteAddr,
		TLS:        outer.TLS,
	}
	return sub.WithContext(ctx), true
}

// handleBatch serves the batch through root, the router the sub-requests re-enter.
func handleBatch(root http.Handler) http.HandlerFunc {
	inflight := newBatchInflight()
	return func(w http.ResponseWriter, r *http.Request) {
		if isBatchSub(r.Context()) {
			writeErr(w, http.StatusBadRequest, httperr.CodeInvalidInput, "a batch cannot be nested")
			return
		}
		if mt, _, err := mime.ParseMediaType(r.Header.Get("Content-Type")); err != nil || mt != "application/json" {
			writeErr(w, http.StatusBadRequest, httperr.CodeInvalidInput, "the body must be application/json")
			return
		}
		var body batchRequestBody
		if !decodeStrictJSON(w, r, &body) {
			return
		}
		if msg, ok := validateBatchRequest(&body); !ok {
			writeErr(w, http.StatusBadRequest, httperr.CodeInvalidInput, msg)
			return
		}
		// The slot is taken once the body is read, so a slow upload does not hold one.
		var uid int64
		if p, ok := principal(r); ok {
			uid = p.User.ID
		}
		if !inflight.acquire(uid) {
			w.Header().Set("Retry-After", "1")
			writeErr(w, http.StatusTooManyRequests, httperr.CodeRateLimited, "too many batches at once, please slow down")
			return
		}
		defer inflight.release(uid)

		// A fresh context: the outer one carries chi's route context and the caller's user and role, which
		// would make the sub-request look routed and authenticated. Only its deadline and cancellation pass.
		base := context.WithValue(context.Background(), batchSubKey{}, struct{}{})
		var cancel context.CancelFunc
		if dl, ok := r.Context().Deadline(); ok {
			base, cancel = context.WithDeadline(base, dl)
		} else {
			base, cancel = context.WithCancel(base)
		}
		defer cancel()
		// When the outer deadline passes, base's own deadline fires too; cancelling here as well could win
		// the race and turn the in-flight entry's deadline failure into a plain cancellation.
		stop := context.AfterFunc(r.Context(), func() {
			if errors.Is(r.Context().Err(), context.DeadlineExceeded) {
				return
			}
			cancel()
		})
		defer stop()

		outerID := middleware.GetReqID(r.Context())
		out := batchResponseBody{Responses: make([]batchResponseEntry, 0, len(body.Requests))}
		total := 0
		for i, e := range body.Requests {
			if r.Context().Err() != nil {
				out.Responses = append(out.Responses, batchEntryError(e.ID, http.StatusServiceUnavailable,
					httperr.CodeServiceUnavailable, "the batch was cut short; try this one again"))
				continue
			}
			entry, used := runBatchEntry(base, root, r, e, outerID, i, batchTotalBodyCap-total) //nolint:contextcheck // base is fresh on purpose: only the outer deadline and cancellation pass, never its values.
			total += used
			out.Responses = append(out.Responses, entry)
		}

		reply := http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			w.Header().Set("Cache-Control", "no-store")
			w.WriteHeader(http.StatusOK)
			enc := json.NewEncoder(w)
			enc.SetEscapeHTML(false)
			_ = enc.Encode(out)
		})
		if batchCompressible(body.Requests) {
			compressJSON(reply).ServeHTTP(w, r)
			return
		}
		reply(w, r)
	}
}

// logBatchRefused leaves a trace of a path the allow-list refused. Only the path part is logged: a query
// string can carry a credential.
func logBatchRefused(outer *http.Request, pathPart string) {
	slog.InfoContext(outer.Context(), "batch entry refused: path cannot be batched",
		"path", truncateForLog(pathPart, maxLoggedPathLen))
}

// batchSubRequestID is "<outer>.b<n>", with the outer part trimmed so the whole id stays within
// maxRequestIDLen; an id over that bound would be dropped and replaced by an unrelated one.
func batchSubRequestID(outerID string, idx int) string {
	if outerID == "" {
		return ""
	}
	suffix := batchRequestIDInfix + strconv.Itoa(idx+1)
	if keep := maxRequestIDLen - len(suffix); len(outerID) > keep {
		outerID = outerID[:keep]
	}
	return outerID + suffix
}

func runBatchEntry(ctx context.Context, root http.Handler, outer *http.Request, e batchRequestEntry, outerID string, idx, remaining int) (entry batchResponseEntry, used int) {
	pathPart, _, _ := strings.Cut(e.Path, "?")
	if !batchPathAllowed(batchSubPathPrefix + pathPart) {
		logBatchRefused(outer, pathPart)
		return batchEntryError(e.ID, http.StatusBadRequest, httperr.CodeInvalidInput, "this path cannot be batched"), 0
	}
	subID := batchSubRequestID(outerID, idx)
	sub, ok := batchSubRequest(ctx, outer, e.Path, subID)
	if !ok {
		return batchEntryError(e.ID, http.StatusBadRequest, httperr.CodeInvalidInput, "this path is not valid"), 0
	}
	if rawEsc := sub.URL.EscapedPath(); !batchPathAllowed(rawEsc) {
		logBatchRefused(outer, pathPart)
		return batchEntryError(e.ID, http.StatusBadRequest, httperr.CodeInvalidInput, "this path cannot be batched"), 0
	}
	limit := min(batchEntryBodyCap, max(remaining, 0))
	rec := newBatchRecorder(limit)
	root.ServeHTTP(rec, sub)
	return rec.entry(e.ID)
}

// mountBatch registers POST /api/v1/batch on r, which is also the router its sub-requests are served by.
func mountBatch(r chi.Router, d *routeDeps) {
	r.With(
		AuthMiddleware(d.svc.Sessions),
		RateLimitMiddleware(d.limiter, "batch:", 120, time.Minute, d.cfg.Server.TrustedProxies),
	).Post("/api/v1/batch", handleBatch(r))
}
