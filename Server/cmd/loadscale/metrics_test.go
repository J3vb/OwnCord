package main

import (
	"math"
	"testing"
)

func TestPercentileInterpolatesLikeK6(t *testing.T) {
	sorted := []float64{1, 2, 3, 4, 5, 6, 7, 8, 9, 10}
	for p, want := range map[float64]float64{0.5: 5.5, 0.95: 9.55, 0.99: 9.91, 1: 10} {
		if got := percentile(sorted, p); math.Abs(got-want) > 1e-9 {
			t.Errorf("p(%v) = %v, want %v", p, got, want)
		}
	}
	if percentile(nil, 0.95) != 0 || percentile([]float64{7}, 0.95) != 7 {
		t.Fatal("empty and single-sample percentiles")
	}
}

func TestSubMetricsSelectByTagSubset(t *testing.T) {
	r := newRegistry()
	r.add("obs_backpressure", []tag{{"phase", "herd"}, {"kind", "queue_disconnects"}}, 2)
	r.add("obs_backpressure", []tag{{"phase", "herd"}, {"kind", "low_drops"}}, 5)
	r.add("obs_backpressure", []tag{{"phase", "steady"}, {"kind", "queue_disconnects"}}, 1)
	for key, want := range map[string]float64{
		"obs_backpressure":                                    8,
		"obs_backpressure{phase:herd}":                        7,
		"obs_backpressure{phase:herd,kind:queue_disconnects}": 2,
		"obs_backpressure{kind:queue_disconnects}":            3,
		"obs_backpressure{phase:burst}":                       0,
	} {
		name, tags := parseKey(key)
		if got := r.values(name, tags, 1)["count"]; got != want {
			t.Errorf("%s = %v, want %v", key, got, want)
		}
	}
	r.success(phaseTag("steady"), true)
	r.success(phaseTag("steady"), false)
	if got := r.values("ws_message_success", phaseTag("steady"), 1)["rate"]; got != 0.5 {
		t.Fatalf("rate %v", got)
	}
}

func TestThresholdExpressions(t *testing.T) {
	values := map[string]float64{"p(95)": 120, "count": 0, "max": 30000, "rate": 0.96, "min": 2000}
	for expr, want := range map[string]bool{
		"p(95)<150": true, "p(95)<100": false, "count==0": true, "count>0": false,
		"max<=30000": true, "rate>0.95": true, "min>=2000": true, "min>=2001": false, "med>=0": true,
	} {
		got, err := evaluate(expr, values)
		if err != nil || got != want {
			t.Errorf("%s: %v %v, want %v", expr, got, err, want)
		}
	}
	if _, err := evaluate("p(95)", values); err == nil {
		t.Fatal("an expression with no comparison is refused")
	}
}

func TestSummaryGatesAndWindows(t *testing.T) {
	p, err := loadPlan(scaleEnv(map[string]string{"K6_PEAK_VUS": "100", "K6_SCALE_LOGINS": "2"}))
	if err != nil {
		t.Fatal(err)
	}
	r := newRegistry()
	_, failed := buildSummary(p, r, 0, 1000, generatorStats{})
	if len(failed) == 0 {
		t.Fatal("an empty run passed its gates")
	}
	for _, ph := range phases {
		r.add("obs_population", phaseTag(ph), 100)
	}
	r.add("ws_authed", nil, 100)
	r.add("ws_ready", nil, 200)
	r.add("herd_readies", nil, 100)
	r.add("herd_ready_at_ms", nil, 9000)
	r.add("login_burst_ok", nil, 2)
	r.add("login_burst_time", nil, 800)
	r.add("ws_ready_time", phaseTag("herd"), 4000)
	for range 2000 {
		r.add("ws_messages_sent", phaseTag("steady"), 1)
		r.add("ws_messages_sent", phaseTag("burst"), 1)
		r.success(phaseTag("steady"), true)
		r.success(phaseTag("burst"), true)
		r.add("ws_broadcast_latency_ms", phaseTag("steady"), 20)
	}
	for range 30000 {
		r.add("ws_deliveries", phaseTag("steady"), 1)
		r.add("ws_deliveries", phaseTag("burst"), 1)
	}
	doc, failed := buildSummary(p, r, 1234, 1000, generatorStats{})
	if len(failed) != 0 {
		t.Fatalf("a run that met every gate failed %v", failed)
	}
	lm := doc["load_measurement"].(map[string]any)
	if lm["run_start_epoch_ms"] != int64(1234) {
		t.Fatalf("run start %v", lm["run_start_epoch_ms"])
	}
	windows := lm["windows"].([]map[string]any)
	steady := windows[1]["acknowledgement"].(trendView)
	if steady.Count != 2000 || *steady.P95 != 20 {
		t.Fatalf("steady acknowledgement %+v", steady)
	}
	if windows[0]["acknowledgement"].(trendView).P95 != nil {
		t.Fatal("an empty window publishes null, not 0")
	}
	r.add("ws_ready_time", phaseTag("herd"), 9000)
	r.add("ws_ready_time", phaseTag("herd"), 9000)
	if _, failed := buildSummary(p, r, 0, 1000, generatorStats{}); len(failed) != 1 || failed[0] != "ws_ready_time{phase:herd} p(95)<=5000" {
		t.Fatalf("a slow herd fails exactly its own gate, got %v", failed)
	}
}
