package main

import (
	"errors"
	"fmt"
	"math"
	"os"
	"strconv"
	"strings"
)

// The scale profile's shape, kept identical to Server/scripts/k6/ws-load.js
// so a run of this driver and a k6 run of the same commit compare window by
// window. The knobs are read from the same K6_* variables the workflow sets.
const (
	protocolEpoch = 2

	// The last connection is scheduled this long before steady opens.
	rampSettleS = 10
	rampDownS   = 20
	// One status flip per user per 10 minutes, typing at most once per 3 s,
	// as the desktop client does.
	presenceMS = 600000
	typingMS   = 3000

	// ws/hub_stats.go topicRateLimitPerSecond; the profile keeps half of it.
	topicLimitPerSecond = 100
	topicBudget         = topicLimitPerSecond / 2
	// service/message_crud.go admits at most 10 sends a second per user.
	sendLimitPerSecond = 10
	minSendIntervalMS  = 1000 / sendLimitPerSecond
)

var phases = []string{"ramp", "steady", "burst", "login", "herd", "ramp-down"}

type plan struct {
	wsURL      string
	httpURL    string
	userPrefix string
	password   string

	peak         int
	rampS        int
	steadyS      int
	burstS       int
	loginS       int
	herdS        int
	herdSpreadS  int
	logins       int
	loginSpreadS int

	activePermille int
	sendMS         int
	burstSendMS    int

	channels []int64
	tokens   []string

	// bounds[i] is where phases[i] starts, in seconds on the run clock.
	bounds [6]int
}

func (p *plan) runS() int     { return p.bounds[5] }
func (p *plan) totalS() int   { return p.bounds[5] + rampDownS }
func (p *plan) loginAtS() int { return p.bounds[3] }
func (p *plan) herdAtS() int  { return p.bounds[4] }

// phaseAt names the window a run-clock second falls in, [start, end).
func (p *plan) phaseAt(t float64) string {
	for i := len(phases) - 1; i > 0; i-- {
		if t >= float64(p.bounds[i]) {
			return phases[i]
		}
	}
	return phases[0]
}

// activeIn says whether user vu sends. Activity is spread within each
// channel: user n is on channel n % C, and it is active when it is one of the
// evenly spaced members of that channel the active fraction picks.
func (p *plan) activeIn(vu, channelCount int) bool {
	k := vu / channelCount
	return (k+1)*p.activePermille/1000 > k*p.activePermille/1000
}

func (p *plan) maxActivePerChannel(channelCount int) int {
	per := make([]int, channelCount)
	for vu := 1; vu <= p.peak; vu++ {
		if p.activeIn(vu, channelCount) {
			per[vu%channelCount]++
		}
	}
	best := 0
	for _, n := range per {
		best = max(best, n)
	}
	return best
}

func (p *plan) channelOf(vu int) int64 { return p.channels[vu%len(p.channels)] }

// herdOffsetMS is the user's slot inside the herd spread, presencePhaseMS its
// slot inside the presence period: the cohort is spread evenly over both.
func (p *plan) herdOffsetMS(vu int) int64 {
	return int64(math.Round(float64((vu-1)%p.peak) * float64(p.herdSpreadS) * 1000 / float64(p.peak)))
}

func (p *plan) presencePhaseMS(vu int) int64 {
	return int64(math.Round(float64((vu-1)%p.peak) * presenceMS / float64(p.peak)))
}

// rampStartMS is when user vu dials first: the cohort arrives linearly over
// the ramp, the last one rampSettleS before steady opens.
func (p *plan) rampStartMS(vu int) int64 {
	return int64(vu) * int64(p.rampS-rampSettleS) * 1000 / int64(p.peak)
}

// rampDownCloseMS is when user vu leaves: the cohort drains over rampDownS.
func (p *plan) rampDownCloseMS(vu int) int64 {
	return int64(p.runS())*1000 + int64(p.peak-vu)*rampDownS*1000/int64(p.peak)
}

// loginUser is the account the i-th login-burst sign-in (0-based) uses. The
// cohort holds loadtest1..N; N+1 is the id k6 gave its observer, so the
// burst takes N+2.. and the workflow's seeding (N + 1 + logins) covers it.
func (p *plan) loginUser(i int) int { return p.peak + 2 + i }

// minSamples is the deliberately loose validity floor on a send window: 30%
// of the planned sends, and of their deliveries to the smallest channel's
// other members.
func (p *plan) minSamples(durationS, sendMS int) (sends, deliveries int64) {
	planned := float64(p.peak) * float64(p.activePermille) / 1000 * (1000 / float64(sendMS)) * float64(durationS)
	recipients := float64(p.peak/len(p.channels) - 1)
	sends = max(1, int64(math.Floor(planned*0.3)))
	deliveries = max(1, int64(math.Floor(planned*recipients*0.3)))
	return sends, deliveries
}

func (p *plan) username(vu int) string { return p.userPrefix + strconv.Itoa(vu) }

func (p *plan) token(vu int) string {
	if vu-1 < len(p.tokens) {
		return p.tokens[vu-1]
	}
	return ""
}

// scaleAddress is the forwarded address of user vu (10.0.0.0/8), the same one
// the workflow registered it from, so the per-IP limits see distinct people.
func scaleAddress(vu int) string {
	return fmt.Sprintf("10.%d.%d.%d", (vu>>16)&255, (vu>>8)&255, vu&255)
}

type envFunc func(string) string

func intEnv(get envFunc, key string, def int) (int, error) {
	raw := get(key)
	if raw == "" {
		return def, nil
	}
	v, err := strconv.Atoi(raw)
	if err != nil {
		return 0, fmt.Errorf("%s must be a whole number (got %q): %w", key, raw, err)
	}
	return v, nil
}

func strEnv(get envFunc, key, def string) string {
	if v := get(key); v != "" {
		return v
	}
	return def
}

func parseChannels(raw string) ([]int64, error) {
	if raw == "" {
		return nil, errors.New("K6_SCALE_CHANNELS is required: a comma-separated list of text channel ids")
	}
	seen := map[int64]bool{}
	out := make([]int64, 0, strings.Count(raw, ",")+1)
	for part := range strings.SplitSeq(raw, ",") {
		id, err := strconv.ParseInt(strings.TrimSpace(part), 10, 64)
		if err != nil || id < 1 || seen[id] {
			return nil, fmt.Errorf("K6_SCALE_CHANNELS must list distinct positive ids (got %q)", raw)
		}
		seen[id] = true
		out = append(out, id)
	}
	return out, nil
}

// loadPlan reads and validates the profile, refusing every shape ws-load.js
// refuses, so a run cannot publish the topic limiter or the per-user send
// cap as a server result.
func loadPlan(get envFunc) (*plan, error) {
	if prof := get("K6_PROFILE"); prof != "" && prof != "scale" {
		return nil, fmt.Errorf("loadscale runs the scale profile only (K6_PROFILE=%s)", prof)
	}
	if get("K6_ROLE_FLIP_EVERY") != "" {
		return nil, errors.New("the role-flip scenario runs on k6 only (profile scale-role-flip)")
	}
	p := &plan{
		wsURL:      strEnv(get, "K6_WS_URL", "wss://localhost:8443/api/v1/ws"),
		httpURL:    strEnv(get, "K6_HTTP_URL", "https://localhost:8443"),
		userPrefix: strEnv(get, "K6_USERNAME", "loadtest"),
		password:   strEnv(get, "K6_PASSWORD", "LoadTest123!"),
	}
	ints := []struct {
		dst *int
		key string
		def int
	}{
		{&p.peak, "K6_PEAK_VUS", 2000},
		{&p.rampS, "K6_SCALE_RAMP_S", 180},
		{&p.steadyS, "K6_SCALE_STEADY_S", 180},
		{&p.burstS, "K6_SCALE_BURST_S", 60},
		{&p.loginS, "K6_SCALE_LOGIN_S", 90},
		{&p.herdS, "K6_SCALE_HERD_S", 90},
		{&p.herdSpreadS, "K6_SCALE_HERD_SPREAD_S", 15},
		{&p.logins, "K6_SCALE_LOGINS", 500},
		{&p.loginSpreadS, "K6_SCALE_LOGIN_SPREAD_S", 10},
		{&p.sendMS, "K6_SCALE_SEND_MS", 8000},
		{&p.burstSendMS, "K6_SCALE_BURST_SEND_MS", 2000},
	}
	for _, f := range ints {
		v, err := intEnv(get, f.key, f.def)
		if err != nil {
			return nil, err
		}
		*f.dst = v
	}
	active, err := strconv.ParseFloat(strEnv(get, "K6_SCALE_ACTIVE", "0.1"), 64)
	if err != nil || active <= 0 || active > 1 {
		return nil, fmt.Errorf("K6_SCALE_ACTIVE must be a fraction in (0, 1] (got %q)", get("K6_SCALE_ACTIVE"))
	}
	p.activePermille = int(math.Round(active * 1000))
	if p.channels, err = parseChannels(get("K6_SCALE_CHANNELS")); err != nil {
		return nil, err
	}
	p.bounds = [6]int{0, p.rampS, p.steadyS, p.burstS, p.loginS, p.herdS}
	for i := 1; i < len(p.bounds); i++ {
		p.bounds[i] += p.bounds[i-1]
	}
	if err := p.validate(); err != nil {
		return nil, err
	}
	if path := get("K6_SCALE_TOKENS"); path != "" {
		raw, err := os.ReadFile(path) // #nosec G304 -- the operator names the token file
		if err != nil {
			return nil, fmt.Errorf("reading K6_SCALE_TOKENS: %w", err)
		}
		p.tokens = strings.Split(strings.TrimRight(string(raw), "\n"), "\n")
	}
	return p, nil
}

func (p *plan) validate() error {
	if p.sendMS < minSendIntervalMS || p.burstSendMS < minSendIntervalMS {
		return fmt.Errorf("scale requires K6_SCALE_SEND_MS and K6_SCALE_BURST_SEND_MS >= %d (each user is capped at %d sends/second)",
			minSendIntervalMS, sendLimitPerSecond)
	}
	positive := []int{p.steadyS, p.burstS, p.loginS, p.herdS, p.herdSpreadS}
	for _, v := range positive {
		if v <= 0 {
			return errors.New("scale requires steady, burst, login, herd and herd spread over 0 s")
		}
	}
	if p.rampS <= rampSettleS || p.herdSpreadS >= p.herdS || p.loginSpreadS < 0 ||
		p.loginSpreadS >= p.loginS || p.logins < 1 || p.peak < 2 || p.peak+1+p.logins >= 1<<24 {
		return fmt.Errorf("scale requires a ramp over %d s, a herd spread shorter than the herd window, a login spread shorter than the login window, at least one login and at least two connections",
			rampSettleS)
	}
	slots := topicBudget / int(math.Ceil(1000/float64(min(p.sendMS, p.burstSendMS))))
	if slots == 0 || p.maxActivePerChannel(len(p.channels)) > slots {
		required := len(p.channels) + 1
		for slots > 0 && required < p.peak && p.maxActivePerChannel(required) > slots {
			required++
		}
		return fmt.Errorf("K6_SCALE_CHANNELS needs at least %d pre-seeded channels at this connection count, active fraction and burst interval (50%% topic-limit headroom)", required)
	}
	return nil
}
