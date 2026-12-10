package main

import (
	"math"
	"slices"
	"sort"
	"strings"
	"sync"
)

// The metric store mirrors k6's semantics closely enough that this driver's
// k6-summary.json reads like a k6 one: a sample is stored once under its full
// tag set, and a key such as "ws_ready_time{phase:herd}" is every sample whose
// tags include the named ones.

type metricKind int

const (
	kindCounter metricKind = iota
	kindTrend
	kindRate
	kindGauge
)

func (k metricKind) String() string {
	switch k {
	case kindCounter:
		return "counter"
	case kindTrend:
		return "trend"
	case kindRate:
		return "rate"
	default:
		return "gauge"
	}
}

// tag is one name:value pair; the order a sample lists them in is the order a
// key spells them in.
type tag struct{ k, v string }

func phaseTag(phase string) []tag { return []tag{{"phase", phase}} }

func tagKey(name string, tags []tag) string {
	if len(tags) == 0 {
		return name
	}
	parts := make([]string, len(tags))
	for i, t := range tags {
		parts[i] = t.k + ":" + t.v
	}
	return name + "{" + strings.Join(parts, ",") + "}"
}

type series struct {
	tags    []tag
	values  []float64 // trend samples
	sum     float64   // counter total
	passes  int       // rate
	total   int       // rate samples, gauge samples
	last    float64   // gauge
	min     float64   // gauge
	max     float64   // gauge
	touched bool
}

type metric struct {
	kind   metricKind
	isTime bool
	series map[string]*series
}

type registry struct {
	mu      sync.Mutex
	metrics map[string]*metric
}

func newRegistry() *registry {
	r := &registry{metrics: map[string]*metric{}}
	for _, name := range []string{
		"ws_connections", "ws_authed", "ws_ready", "ws_messages_sent", "ws_send_acks", "ws_errors",
		"ws_deliveries", "herd_drops", "herd_readies", "login_burst_ok", "login_burst_giveups",
		"login_giveups", "auth_rate_limited", "auth_admission_refused",
		"obs_db_writer_wait_count", "obs_db_writer_wait_seconds", "obs_db_reader_wait_count",
		"obs_db_reader_wait_seconds", "obs_ws_conn_rejects", "obs_topic_sheds", "obs_backpressure",
	} {
		r.metrics[name] = &metric{kind: kindCounter, series: map[string]*series{}}
	}
	for _, name := range []string{
		"ws_connect_time", "auth_time", "ws_broadcast_latency_ms", "ws_auth_ok_time",
		"ws_delivery_latency_ms", "ws_ready_time", "herd_ready_at_ms", "login_burst_time", "obs_poll_time",
	} {
		r.metrics[name] = &metric{kind: kindTrend, isTime: true, series: map[string]*series{}}
	}
	r.metrics["obs_population"] = &metric{kind: kindTrend, series: map[string]*series{}}
	r.metrics["ws_message_success"] = &metric{kind: kindRate, series: map[string]*series{}}
	return r
}

func (r *registry) sample(name string, tags []tag) *series {
	m, ok := r.metrics[name]
	if !ok {
		panic("loadscale: unregistered metric " + name)
	}
	key := tagKey("", tags)
	s, ok := m.series[key]
	if !ok {
		s = &series{tags: tags}
		m.series[key] = s
	}
	s.touched = true
	return s
}

func (r *registry) add(name string, tags []tag, v float64) {
	r.mu.Lock()
	defer r.mu.Unlock()
	s := r.sample(name, tags)
	switch r.metrics[name].kind {
	case kindCounter:
		s.sum += v
	case kindTrend:
		s.values = append(s.values, v)
	case kindGauge:
		if s.total == 0 || v < s.min {
			s.min = v
		}
		if s.total == 0 || v > s.max {
			s.max = v
		}
		s.last = v
		s.total++
	case kindRate:
		s.total++
		if v != 0 {
			s.passes++
		}
	}
}

// success records one send outcome into ws_message_success.
func (r *registry) success(tags []tag, ok bool) {
	v := 0.0
	if ok {
		v = 1
	}
	r.add("ws_message_success", tags, v)
}

// matches is true when every tag of want is among have.
func matches(have, want []tag) bool {
	for _, w := range want {
		if !slices.Contains(have, w) {
			return false
		}
	}
	return true
}

// percentile is k6's: linear interpolation between the closest ranks of the
// sorted samples, 0 for no samples.
func percentile(sorted []float64, p float64) float64 {
	n := len(sorted)
	switch n {
	case 0:
		return 0
	case 1:
		return sorted[0]
	}
	i := p * float64(n-1)
	lo := int(math.Floor(i))
	if lo >= n-1 {
		return sorted[n-1]
	}
	return sorted[lo] + (sorted[lo+1]-sorted[lo])*(i-float64(lo))
}

// values computes the k6 summary values of name restricted to want.
func (r *registry) values(name string, want []tag, runSeconds float64) map[string]float64 {
	r.mu.Lock()
	defer r.mu.Unlock()
	m := r.metrics[name]
	var all []float64
	var sum float64
	var passes, total int
	gauge := map[string]float64{}
	for _, s := range m.series {
		if !matches(s.tags, want) {
			continue
		}
		all = append(all, s.values...)
		sum += s.sum
		passes += s.passes
		if m.kind == kindRate {
			total += s.total
		}
		if m.kind == kindGauge && s.total > 0 {
			gauge["value"] = s.last
			if v, ok := gauge["min"]; !ok || s.min < v {
				gauge["min"] = s.min
			}
			if v, ok := gauge["max"]; !ok || s.max > v {
				gauge["max"] = s.max
			}
		}
	}
	switch m.kind {
	case kindCounter:
		return map[string]float64{"count": sum, "rate": sum / max(runSeconds, 1)}
	case kindRate:
		rate := 0.0
		if total > 0 {
			rate = float64(passes) / float64(total)
		}
		return map[string]float64{"rate": rate, "passes": float64(passes), "fails": float64(total - passes)}
	case kindGauge:
		return gauge
	default:
		return trendValues(all)
	}
}

func trendValues(all []float64) map[string]float64 {
	sort.Float64s(all)
	out := map[string]float64{
		"count": float64(len(all)),
		"min":   0,
		"max":   0,
		"avg":   0,
		"med":   percentile(all, 0.5),
		"p(95)": percentile(all, 0.95),
		"p(99)": percentile(all, 0.99),
	}
	if len(all) > 0 {
		var sum float64
		for _, v := range all {
			sum += v
		}
		out["min"], out["max"], out["avg"] = all[0], all[len(all)-1], sum/float64(len(all))
	}
	return out
}

// parseKey splits "name{a:b,c:d}" into the metric and its tag filter.
func parseKey(key string) (name string, tags []tag) {
	open := strings.IndexByte(key, '{')
	if open < 0 || !strings.HasSuffix(key, "}") {
		return key, nil
	}
	for part := range strings.SplitSeq(key[open+1:len(key)-1], ",") {
		k, v, _ := strings.Cut(part, ":")
		tags = append(tags, tag{k, v})
	}
	return key[:open], tags
}
