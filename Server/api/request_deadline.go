package api

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"regexp"
	"strings"
	"time"

	"github.com/J3vb/OwnCord/Server/httperr"
)

// A deadline on the non-streaming REST routes. A request waiting on a stalled database writer holds its
// goroutine and, past the 30 s WriteTimeout, loses its response. Every non-exempt request gets a context
// deadline of restRequestDeadline, leaving room to answer inside that timeout. A 500 or 503 written AFTER
// the deadline is the deadline's doing, so the writer wrapper turns it into 503 SERVICE_UNAVAILABLE with
// Retry-After (the client maps both: Client/src/lib/api.ts); statuses below 500 are never rewritten. It is
// a context deadline, not a handler kill, and can only fail a request before its commit, because
// post-commit steps are detached from the request context.

// requestDeadlineRewritable reports the statuses the deadline turns into 503: the generic 500 and 503 a
// cancelled handler answers. A specific 5xx code (502 UPDATE_CHECK_FAILED, 507 STORAGE_ERROR) is kept.
func requestDeadlineRewritable(code int) bool {
	return code == http.StatusInternalServerError || code == http.StatusServiceUnavailable
}

// restRequestDeadline bounds one non-exempt REST request; a var so tests can shrink it. The 30 s
// WriteTimeout leaves room to answer after it fires.
var restRequestDeadline = 15 * time.Second

const requestDeadlineRetryAfter = "2"

const requestDeadlineBody = `{"error":"` + string(httperr.CodeServiceUnavailable) + `","message":"the server is busy; try again"}` + "\n"

// requestDeadlineExemption is one route (or family) the deadline must not touch; method "" matches any,
// path matches the escaped path.
type requestDeadlineExemption struct {
	method string
	path   *regexp.Regexp
	reason string
}

// requestDeadlineExempt is every route that streams, holds a connection open or is deliberately long-running,
// derived from the rows of route_facts_*.go that declare DeadlineExempt (each with its reason).
// TestRequestDeadline_EveryRouteClassified fails on a route without a row; declare a new exempt route with a
// reason there rather than widening a pattern.
var requestDeadlineExempt = deriveRequestDeadlineExempt(routeFacts)

// requestDeadlineExemptPrefix holds, per requestDeadlineExempt row, the literal text every match of its
// pattern starts with, so the lookup runs a regexp only for a path that already shares it. Empty means
// no pre-check.
var requestDeadlineExemptPrefix = func() []string {
	out := make([]string, len(requestDeadlineExempt))
	for i, e := range requestDeadlineExempt {
		// Only a ^-anchored pattern's literal prefix is a prefix of the whole path.
		if strings.HasPrefix(e.path.String(), "^") {
			out[i], _ = e.path.LiteralPrefix()
		}
	}
	return out
}()

func requestDeadlineExemptRequest(method, escapedPath string) bool {
	for i, e := range requestDeadlineExempt {
		if (e.method == "" || e.method == method) && strings.HasPrefix(escapedPath, requestDeadlineExemptPrefix[i]) &&
			e.path.MatchString(escapedPath) {
			return true
		}
	}
	return false
}

// RequestDeadlineUnless gives every non-exempt request a context deadline of d (read per request so tests
// can shrink it) and rewrites a post-deadline 500 or 503 into 503 SERVICE_UNAVAILABLE with Retry-After.
func RequestDeadlineUnless(d func() time.Duration, exempt func(method, escapedPath string) bool) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if exempt(r.Method, r.URL.EscapedPath()) {
				next.ServeHTTP(w, r)
				return
			}
			ctx, cancel := context.WithTimeout(r.Context(), d())
			defer cancel()
			dw := &deadlineWriter{ResponseWriter: w, ctx: ctx, method: r.Method, path: r.URL.Path}
			next.ServeHTTP(dw, r.WithContext(ctx))
		})
	}
}

func requestDeadlineMiddleware() func(http.Handler) http.Handler {
	return RequestDeadlineUnless(func() time.Duration { return restRequestDeadline }, requestDeadlineExemptRequest)
}

// deadlineWriter rewrites a post-deadline 5xx; not safe for concurrent use. Unwrap keeps
// http.ResponseController reaching the connection.
type deadlineWriter struct {
	http.ResponseWriter
	ctx    context.Context
	method string
	path   string

	wroteHeader bool
	rewritten   bool
}

func (w *deadlineWriter) Unwrap() http.ResponseWriter { return w.ResponseWriter }

// WriteHeader passes a status through unless it is a 500/503 written after the deadline expired, which
// becomes the 503 with the handler's body dropped. 1xx statuses pass without committing.
func (w *deadlineWriter) WriteHeader(code int) {
	if code >= 100 && code < 200 && code != http.StatusSwitchingProtocols {
		w.ResponseWriter.WriteHeader(code)
		return
	}
	if w.wroteHeader {
		return
	}
	w.wroteHeader = true
	if requestDeadlineRewritable(code) && errors.Is(w.ctx.Err(), context.DeadlineExceeded) {
		w.rewritten = true
		slog.WarnContext(w.ctx, "request deadline exceeded; answering 503 instead of the handler's failure",
			"method", w.method, "path", logPath(w.path), "handler_status", code)
		h := w.Header()
		// Drop only what described the handler's own body; outer security headers and the request id stay.
		for _, k := range []string{"Content-Length", "Content-Encoding", "Content-Disposition", "ETag", "Last-Modified", "Location", "Set-Cookie"} {
			h.Del(k)
		}
		h.Set("Content-Type", "application/json")
		h.Set("Retry-After", requestDeadlineRetryAfter)
		h.Set("Cache-Control", "no-store")
		w.ResponseWriter.WriteHeader(http.StatusServiceUnavailable)
		_, _ = w.ResponseWriter.Write([]byte(requestDeadlineBody))
		return
	}
	w.ResponseWriter.WriteHeader(code)
}

// Write commits an implicit 200 like net/http and drops the body once the status was rewritten.
func (w *deadlineWriter) Write(p []byte) (int, error) {
	if !w.wroteHeader {
		w.WriteHeader(http.StatusOK)
	}
	if w.rewritten {
		return len(p), nil
	}
	return w.ResponseWriter.Write(p)
}

// Flush commits an implicit 200 and flushes, unless the response was rewritten.
func (w *deadlineWriter) Flush() {
	if !w.wroteHeader {
		w.WriteHeader(http.StatusOK)
	}
	if w.rewritten {
		return
	}
	_ = http.NewResponseController(w.ResponseWriter).Flush()
}

// truncateForLog bounds a client-controlled string before it becomes a log
// attribute, so it cannot inflate the retained ring-buffer entries.
func truncateForLog(s string, max int) string {
	if len(s) <= max {
		return s
	}
	return s[:max] + "...(truncated)"
}
