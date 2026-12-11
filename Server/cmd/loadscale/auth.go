package main

import (
	"context"
	"encoding/json"
	"math/rand/v2"
	"net/http"
	"strconv"
	"sync"
	"time"
)

const (
	// Attempts before a cohort login gives up (~45 s with the backoff).
	loginAttempts = 12
	// The app's own busy retry (Client loginShared.ts): an AUTH_BUSY refusal
	// waits the larger of Retry-After and 15 s plus up to 1 s of jitter, until
	// that wait would overrun 70 s from the first attempt.
	appRetryBudget = 70 * time.Second
	appMinRetry    = 15 * time.Second
	appRetryJitter = time.Second
)

// run is what every part of a run shares: the plan, the clock, the metrics.
type run struct {
	p       *plan
	c       *clients
	m       *registry
	startMS int64
	// burst is the login burst's timeline, nil outside it.
	burst *loginTimeline
}

func (r *run) nowMS() int64 { return time.Now().UnixMilli() }

func (r *run) phaseNow() []tag {
	return phaseTag(r.p.phaseAt(float64(r.nowMS()-r.startMS) / 1000))
}

// sleepCtx waits d or until ctx ends, and says whether the wait completed.
func sleepCtx(ctx context.Context, d time.Duration) bool {
	if d <= 0 {
		return ctx.Err() == nil
	}
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-ctx.Done():
		return false
	case <-t.C:
		return true
	}
}

// appRetryWait is the app's wait before its next attempt, or false when the
// app would give up.
func appRetryWait(retryAfter string, deadline time.Time) (time.Duration, bool) {
	hinted, _ := strconv.Atoi(retryAfter)
	minWait := max(time.Duration(hinted)*time.Second, appMinRetry)
	left := time.Until(deadline)
	if minWait > left {
		return 0, false
	}
	jitter := time.Duration(rand.Int64N(int64(appRetryJitter))) // #nosec G404 -- retry jitter, not a secret
	return min(minWait+jitter, left), true
}

// authenticate is ws-load.js's login: a 429 is the server shedding load on
// purpose and is retried (counted by its code, never as an error); a
// transport failure or 5xx is retried; any other refusal returns at once.
// appRetry follows the app's schedule instead of the bounded one. auth_time
// is timed on success only.
func (r *run) authenticate(ctx context.Context, vu int, appRetry bool) string {
	deadline := time.Now().Add(appRetryBudget)
	body := map[string]string{"username": r.p.username(vu), "password": r.p.password}
	for attempt := 0; appRetry || attempt < loginAttempts; attempt++ {
		start := time.Now()
		res := r.c.do(ctx, http.MethodPost, r.p.httpURL+"/api/v1/auth/login", scaleAddress(vu), body, loginWait(appRetry)...)
		if ctx.Err() != nil {
			return ""
		}
		backoff := time.Second + time.Duration(attempt)*500*time.Millisecond
		switch {
		case res.status == http.StatusTooManyRequests:
			var e struct {
				Error string `json:"error"`
			}
			_ = json.Unmarshal(res.body, &e)
			if e.Error == "AUTH_BUSY" {
				r.m.add("auth_admission_refused", r.phaseNow(), 1)
				r.noteBurst(appRetry, "busy")
			} else {
				r.m.add("auth_rate_limited", r.phaseNow(), 1)
			}
			if appRetry {
				wait, ok := appRetryWait(res.retryAfter, deadline)
				if e.Error != "AUTH_BUSY" || !ok || !sleepCtx(ctx, wait) {
					return ""
				}
				continue
			}
			if attempt < loginAttempts-1 && !sleepCtx(ctx, backoff) {
				return ""
			}
		case res.status != http.StatusOK:
			r.m.add("ws_errors", nil, 1)
			if (res.status == 0 || res.status >= 500) && attempt < loginAttempts-1 {
				if !sleepCtx(ctx, backoff) {
					return ""
				}
				continue
			}
			return ""
		default:
			var ok struct {
				Token string `json:"token"`
			}
			if json.Unmarshal(res.body, &ok) != nil || ok.Token == "" {
				r.m.add("ws_errors", nil, 1)
				return ""
			}
			r.m.add("auth_time", r.phaseNow(), float64(time.Since(start).Microseconds())/1000)
			r.noteBurst(appRetry, "ok")
			return ok.Token
		}
	}
	return ""
}

// appLoginWait is the queue wait the app asks for on a sign-in, kept under
// httpTimeout so the reply always arrives inside one request.
const appLoginWait = "55"

// loginWait is the app's sign-in wait header for a burst login; cohort logins
// keep the server's default.
func loginWait(burst bool) [][2]string {
	if !burst {
		return nil
	}
	return [][2]string{{"X-OwnCord-Login-Wait", appLoginWait}}
}

// noteBurst books a login-burst reply on the timeline; cohort logins are not on it.
func (r *run) noteBurst(burst bool, kind string) {
	if burst {
		r.burst.add(kind, time.Now())
	}
}

// loginBurst is K fresh password logins at the login window's start, each
// from its own address, spread evenly over the login spread. A give-up is a
// sign-in the app would have shown as failed; login_burst_time is first
// attempt to token, retries included.
func (r *run) loginBurst(ctx context.Context) {
	ctx, cancel := context.WithDeadline(ctx, time.UnixMilli(r.startMS+int64(r.p.runS())*1000))
	defer cancel()
	if !sleepCtx(ctx, time.Until(time.UnixMilli(r.startMS+int64(r.p.loginAtS())*1000))) {
		return
	}
	r.burst.begin()
	var wg sync.WaitGroup
	for i := range r.p.logins {
		wg.Go(func() {
			offset := time.Duration(int64(i) * int64(r.p.loginSpreadS) * int64(time.Second) / int64(r.p.logins))
			if !sleepCtx(ctx, offset) {
				return
			}
			start := time.Now()
			if r.authenticate(ctx, r.p.loginUser(i), true) == "" {
				// A sign-in the run's end cut off is not one the app gave up on.
				if ctx.Err() == nil {
					r.m.add("login_burst_giveups", nil, 1)
					r.burst.add("giveup", start)
				}
				return
			}
			r.m.add("login_burst_time", nil, float64(time.Since(start).Microseconds())/1000)
			r.m.add("login_burst_ok", nil, 1)
		})
	}
	wg.Wait()
}

// observe polls /api/v1/metrics every 5 s and books the delta of the server's
// counters since the previous poll to the window it landed in. The first
// poll is the baseline, so seeding's writes are not booked to the ramp.
func (r *run) observe(ctx context.Context) {
	var prev map[string]any
	for {
		start := time.Now()
		res := r.c.do(ctx, http.MethodGet, r.p.httpURL+"/api/v1/metrics", "", nil)
		if ctx.Err() != nil {
			return
		}
		r.m.add("obs_poll_time", nil, float64(time.Since(start).Microseconds())/1000)
		var body map[string]any
		if res.status == http.StatusOK && json.Unmarshal(res.body, &body) == nil {
			if prev != nil {
				r.book(body, prev)
			}
			prev = body
		}
		if !sleepCtx(ctx, 5*time.Second) {
			return
		}
	}
}

func num(m map[string]any, k string) float64 {
	v, _ := m[k].(float64)
	return v
}

func (r *run) book(body, prev map[string]any) {
	tags := r.phaseNow()
	d := func(k string) float64 { return num(body, k) - num(prev, k) }
	r.m.add("obs_db_writer_wait_count", tags, d("db_writer_wait_count"))
	r.m.add("obs_db_writer_wait_seconds", tags, d("db_writer_wait_seconds"))
	r.m.add("obs_db_reader_wait_count", tags, d("db_reader_wait_count"))
	r.m.add("obs_db_reader_wait_seconds", tags, d("db_reader_wait_seconds"))
	for _, k := range []string{"queue_disconnects", "high_fallbacks", "low_drops"} {
		r.m.add("obs_backpressure", append(append([]tag{}, tags...), tag{"kind", k}), d("backpressure_"+k))
	}
	r.m.add("obs_ws_conn_rejects", tags, d("ws_conn_rejects"))
	r.m.add("obs_population", tags, num(body, "connected_users"))
	r.m.add("obs_topic_sheds", tags, d("topic_sheds_total"))
}
