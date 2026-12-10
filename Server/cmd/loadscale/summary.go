package main

import (
	"fmt"
	"strconv"
	"strings"
)

// threshold is one k6-style expression on one key: "p(95)<150", "count==0".
type threshold struct {
	key  string
	expr string
}

// thresholds are the scale profile's gates, the same as ws-load.js: the sanity
// gates every run carries, then the budgets on the windows they describe.
// Pass-through keys (they only make a window's series appear) are listed by
// summaryKeys instead.
func (p *plan) thresholds() []threshold {
	steadySends, steadyDeliveries := p.minSamples(p.steadyS, p.sendMS)
	burstSends, burstDeliveries := p.minSamples(p.burstS, p.burstSendMS)
	peak := strconv.Itoa(p.peak)
	gates := [][3]string{
		{"ws_authed", "count>0"},
		{"ws_ready", "count>0"},
		{"ws_deliveries", "count>0"},
		{"login_giveups", "count==0"},
		{"obs_ws_conn_rejects", "count==0"},
		// steady: the published budgets.
		{"ws_broadcast_latency_ms{phase:steady}", "p(95)<150", "p(99)<300"},
		{"ws_delivery_latency_ms{phase:steady}", "p(95)<200", "p(99)<400"},
		{"ws_auth_ok_time{phase:ramp}", "p(95)<200", "p(99)<500"},
		{"ws_connect_time{phase:ramp}", "p(95)<2000"},
		{"obs_population{phase:steady}", "min>=" + peak},
		{"ws_message_success{phase:steady}", "rate>0.95"},
		{"ws_messages_sent{phase:steady}", fmt.Sprintf("count>=%d", steadySends)},
		{"ws_deliveries{phase:steady}", fmt.Sprintf("count>=%d", steadyDeliveries)},
		// burst minute: the same p95 budgets at the raised rate.
		{"ws_broadcast_latency_ms{phase:burst}", "p(95)<150"},
		{"ws_delivery_latency_ms{phase:burst}", "p(95)<200"},
		{"ws_message_success{phase:burst}", "rate>0.95"},
		{"ws_messages_sent{phase:burst}", fmt.Sprintf("count>=%d", burstSends)},
		{"ws_deliveries{phase:burst}", fmt.Sprintf("count>=%d", burstDeliveries)},
		// herd: everyone ready within 30 s, per-connection ready p95 within 5 s, no kick.
		{"herd_ready_at_ms", "max<=30000"},
		{"herd_readies", "count>=" + peak},
		{"ws_ready_time{phase:herd}", "p(95)<=5000"},
		{"ws_connect_time{phase:herd}", "p(95)<2000"},
		{"obs_backpressure{phase:herd,kind:queue_disconnects}", "count==0"},
		// login burst: no user-visible failure, everyone in within 70 s.
		{"login_burst_giveups", "count==0"},
		{"login_burst_ok", fmt.Sprintf("count>=%d", p.logins)},
		{"login_burst_time", "max<=70000"},
	}
	var out []threshold
	for _, g := range gates {
		for _, e := range g[1:] {
			if e != "" {
				out = append(out, threshold{g[0], e})
			}
		}
	}
	return out
}

// evaluate applies one expression to a key's values, as k6 does: a missing
// stat reads as 0.
func evaluate(expr string, values map[string]float64) (bool, error) {
	ops := []string{"<=", ">=", "==", "!=", "<", ">"}
	for _, op := range ops {
		stat, raw, ok := strings.Cut(expr, op)
		if !ok {
			continue
		}
		want, err := strconv.ParseFloat(strings.TrimSpace(raw), 64)
		if err != nil {
			return false, fmt.Errorf("threshold %q: %w", expr, err)
		}
		got := values[strings.TrimSpace(stat)]
		switch op {
		case "<=":
			return got <= want, nil
		case ">=":
			return got >= want, nil
		case "==":
			return got == want, nil
		case "!=":
			return got != want, nil
		case "<":
			return got < want, nil
		default:
			return got > want, nil
		}
	}
	return false, fmt.Errorf("threshold %q has no comparison", expr)
}

// summaryKeys is every key the summary materializes: each window's series of
// each metric ws-load.js publishes per window, and the run totals.
func summaryKeys(r *registry) []string {
	trends := []string{"ws_broadcast_latency_ms", "ws_delivery_latency_ms", "ws_connect_time",
		"ws_auth_ok_time", "ws_ready_time", "auth_time"}
	counters := []string{"obs_db_writer_wait_count", "obs_db_writer_wait_seconds", "obs_db_reader_wait_count",
		"obs_db_reader_wait_seconds", "obs_ws_conn_rejects", "obs_topic_sheds", "ws_messages_sent",
		"ws_deliveries", "ws_connections", "herd_drops", "auth_rate_limited", "auth_admission_refused"}
	keys := make([]string, 0, len(r.metrics)+len(phases)*24)
	for name := range r.metrics {
		keys = append(keys, name)
	}
	for _, ph := range phases {
		for _, n := range append(append([]string{}, trends...), counters...) {
			keys = append(keys, tagKey(n, phaseTag(ph)))
		}
		for _, k := range []string{"queue_disconnects", "high_fallbacks", "low_drops"} {
			keys = append(keys, tagKey("obs_backpressure", []tag{{"phase", ph}, {"kind", k}}))
		}
		keys = append(keys, tagKey("obs_population", phaseTag(ph)), tagKey("ws_message_success", phaseTag(ph)))
	}
	return keys
}

type summaryMetric struct {
	Type       string                   `json:"type"`
	Contains   string                   `json:"contains"`
	Values     map[string]float64       `json:"values"`
	Thresholds map[string]thresholdView `json:"thresholds,omitempty"`
}

type thresholdView struct {
	OK bool `json:"ok"`
}

type trendView struct {
	P50   *float64 `json:"p50_ms"`
	P95   *float64 `json:"p95_ms"`
	P99   *float64 `json:"p99_ms"`
	Count int      `json:"sample_count"`
}

// buildSummary is k6's handleSummary data shape (metrics, state) plus the
// scale load_measurement block docs/capacity.md publishes from. failed lists
// every threshold that did not hold.
func buildSummary(p *plan, r *registry, runStartMS, runMS int64, gen generatorStats) (doc map[string]any, failed []string) {
	runSeconds := float64(runMS) / 1000
	metrics := map[string]summaryMetric{}
	for _, key := range summaryKeys(r) {
		name, tags := parseKey(key)
		m := r.metrics[name]
		contains := "default"
		if m.isTime {
			contains = "time"
		}
		metrics[key] = summaryMetric{Type: m.kind.String(), Contains: contains, Values: r.values(name, tags, runSeconds)}
	}
	for _, t := range p.thresholds() {
		sm, ok := metrics[t.key]
		if !ok {
			name, tags := parseKey(t.key)
			m := r.metrics[name]
			sm = summaryMetric{Type: m.kind.String(), Contains: "default", Values: r.values(name, tags, runSeconds)}
		}
		pass, err := evaluate(t.expr, sm.Values)
		if err != nil {
			pass = false
		}
		if sm.Thresholds == nil {
			sm.Thresholds = map[string]thresholdView{}
		}
		sm.Thresholds[t.expr] = thresholdView{OK: pass}
		metrics[t.key] = sm
		if !pass {
			failed = append(failed, t.key+" "+t.expr)
		}
	}
	doc = map[string]any{
		"metrics":          metrics,
		"state":            map[string]any{"testRunDurationMs": runMS},
		"load_measurement": p.measurement(metrics, runStartMS, gen),
	}
	return doc, failed
}

func (p *plan) measurement(metrics map[string]summaryMetric, runStartMS int64, gen generatorStats) map[string]any {
	vals := func(key string) map[string]float64 { return metrics[key].Values }
	trend := func(name, phase string) trendView {
		v := vals(tagKey(name, phaseTag(phase)))
		n := int(v["count"])
		if n == 0 {
			return trendView{}
		}
		return trendView{P50: new(v["med"]), P95: new(v["p(95)"]), P99: new(v["p(99)"]), Count: n}
	}
	optional := func(key, stat string) *float64 {
		v := vals(key)
		if v["count"] == 0 {
			return nil
		}
		return new(v[stat])
	}
	windows := make([]map[string]any, len(phases))
	for i, ph := range phases {
		var end any
		if i < len(phases)-1 {
			end = p.bounds[i+1]
		}
		windows[i] = map[string]any{
			"phase": ph, "start_s": p.bounds[i], "end_s": end,
			"acknowledgement":     trend("ws_broadcast_latency_ms", ph),
			"delivery":            trend("ws_delivery_latency_ms", ph),
			"auth_ok":             trend("ws_auth_ok_time", ph),
			"ready":               trend("ws_ready_time", ph),
			"login":               trend("auth_time", ph),
			"sent_count":          vals(tagKey("ws_messages_sent", phaseTag(ph)))["count"],
			"queue_disconnects":   vals(tagKey("obs_backpressure", []tag{{"phase", ph}, {"kind", "queue_disconnects"}}))["count"],
			"population_min":      optional(tagKey("obs_population", phaseTag(ph)), "min"),
			"writer_wait_seconds": vals(tagKey("obs_db_writer_wait_seconds", phaseTag(ph)))["count"],
		}
	}
	active := float64(p.peak) * float64(p.activePermille) / 1000
	return map[string]any{
		"profile":                            "scale",
		"driver":                             "loadscale",
		"boundary_clock":                     "seconds since scenario start; [start_s, end_s); samples assigned at receipt",
		"run_start_epoch_ms":                 runStartMS,
		"connections":                        p.peak,
		"active_fraction":                    float64(p.activePermille) / 1000,
		"send_interval_ms":                   p.sendMS,
		"burst_send_interval_ms":             p.burstSendMS,
		"planned_steady_messages_per_second": active * 1000 / float64(p.sendMS),
		"planned_burst_messages_per_second":  active * 1000 / float64(p.burstSendMS),
		"presence_flip_interval_ms":          presenceMS,
		"herd_spread_s":                      p.herdSpreadS,
		"logins":                             p.logins,
		"login_spread_s":                     p.loginSpreadS,
		"channel_ids":                        p.channels,
		"windows":                            windows,
		"herd": map[string]any{
			"drops":           vals("herd_drops")["count"],
			"readies":         vals("herd_readies")["count"],
			"all_ready_ms":    optional("herd_ready_at_ms", "max"),
			"ready_at_p95_ms": optional("herd_ready_at_ms", "p(95)"),
		},
		"login_burst": map[string]any{
			"ok":      vals("login_burst_ok")["count"],
			"giveups": vals("login_burst_giveups")["count"],
			"p50_ms":  optional("login_burst_time", "med"),
			"p95_ms":  optional("login_burst_time", "p(95)"),
			"max_ms":  optional("login_burst_time", "max"),
		},
		"generator": gen,
	}
}
