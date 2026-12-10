package main

import (
	"maps"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"

	"github.com/J3vb/OwnCord/Server/ws"
)

func channelList(n int) string {
	ids := make([]string, n)
	for i := range ids {
		ids[i] = strconv.Itoa(i + 1)
	}
	return strings.Join(ids, ",")
}

func envOf(m map[string]string) envFunc {
	return func(k string) string { return m[k] }
}

func scaleEnv(extra map[string]string) envFunc {
	m := map[string]string{"K6_SCALE_CHANNELS": channelList(20)}
	maps.Copy(m, extra)
	return envOf(m)
}

func TestProtocolEpochMatchesServer(t *testing.T) {
	if protocolEpoch != ws.ProtocolEpoch {
		t.Fatalf("the driver speaks epoch %d, the server %d", protocolEpoch, ws.ProtocolEpoch)
	}
}

func TestLoadPlanDefaultsMatchTheK6Profile(t *testing.T) {
	p, err := loadPlan(scaleEnv(nil))
	if err != nil {
		t.Fatal(err)
	}
	if p.peak != 2000 || p.activePermille != 100 || p.sendMS != 8000 || p.burstSendMS != 2000 || p.logins != 500 {
		t.Fatalf("defaults drifted: %+v", p)
	}
	want := [6]int{0, 180, 360, 420, 510, 600}
	if p.bounds != want {
		t.Fatalf("bounds %v, want %v", p.bounds, want)
	}
	if p.totalS() != 620 || p.loginAtS() != 420 || p.herdAtS() != 510 {
		t.Fatalf("run clock: total %d login %d herd %d", p.totalS(), p.loginAtS(), p.herdAtS())
	}
	for ts, ph := range map[float64]string{0: "ramp", 179.9: "ramp", 180: "steady", 400: "burst", 420: "login", 509: "login", 510: "herd", 600: "ramp-down", 700: "ramp-down"} {
		if got := p.phaseAt(ts); got != ph {
			t.Errorf("phaseAt(%v) = %s, want %s", ts, got, ph)
		}
	}
}

func TestLoadPlanRefusesShapesThatMeasureALimiter(t *testing.T) {
	cases := map[string]envFunc{
		"no channels":          envOf(nil),
		"one channel":          scaleEnv(map[string]string{"K6_SCALE_CHANNELS": "1"}),
		"duplicate channels":   scaleEnv(map[string]string{"K6_SCALE_CHANNELS": "1,1"}),
		"bad channel":          scaleEnv(map[string]string{"K6_SCALE_CHANNELS": "1,2oops"}),
		"burst over 10/s":      scaleEnv(map[string]string{"K6_SCALE_BURST_SEND_MS": "99"}),
		"send over 10/s":       scaleEnv(map[string]string{"K6_SCALE_SEND_MS": "50"}),
		"too fast a burst":     scaleEnv(map[string]string{"K6_SCALE_BURST_SEND_MS": "100"}),
		"active out of range":  scaleEnv(map[string]string{"K6_SCALE_ACTIVE": "1.5"}),
		"short ramp":           scaleEnv(map[string]string{"K6_SCALE_RAMP_S": "10"}),
		"herd spread too long": scaleEnv(map[string]string{"K6_SCALE_HERD_SPREAD_S": "90"}),
		"no logins":            scaleEnv(map[string]string{"K6_SCALE_LOGINS": "0"}),
		"other profile":        scaleEnv(map[string]string{"K6_PROFILE": "capacity"}),
		"role flip":            scaleEnv(map[string]string{"K6_ROLE_FLIP_EVERY": "30"}),
		"not a number":         scaleEnv(map[string]string{"K6_PEAK_VUS": "lots"}),
	}
	for name, env := range cases {
		if _, err := loadPlan(env); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
	_, err := loadPlan(scaleEnv(map[string]string{"K6_SCALE_BURST_SEND_MS": "100"}))
	if err == nil || !strings.Contains(err.Error(), "needs at least") {
		t.Fatalf("a too-fast burst names the channel count it needs: %v", err)
	}
}

func TestActiveUsersSpreadEvenlyAcrossChannels(t *testing.T) {
	p, err := loadPlan(scaleEnv(nil))
	if err != nil {
		t.Fatal(err)
	}
	per := make([]int, len(p.channels))
	total := 0
	for vu := 1; vu <= p.peak; vu++ {
		if p.activeIn(vu, len(p.channels)) {
			per[vu%len(p.channels)]++
			total++
		}
	}
	if total < 195 || total > 205 {
		t.Fatalf("%d active users, want about 10%% of 2000", total)
	}
	for c, n := range per {
		if n < 9 || n > 11 {
			t.Fatalf("channel %d has %d active users, want about 10", c, n)
		}
	}
}

func TestScheduleSlotsStayInsideTheirWindows(t *testing.T) {
	p, err := loadPlan(scaleEnv(map[string]string{"K6_PEAK_VUS": "1000"}))
	if err != nil {
		t.Fatal(err)
	}
	for _, vu := range []int{1, 2, 500, 1000} {
		if off := p.herdOffsetMS(vu); off < 0 || off >= int64(p.herdSpreadS)*1000 {
			t.Errorf("herd offset of %d: %d", vu, off)
		}
		if ph := p.presencePhaseMS(vu); ph < 0 || ph >= presenceMS {
			t.Errorf("presence phase of %d: %d", vu, ph)
		}
		if start := p.rampStartMS(vu); start < 0 || start > int64(p.rampS-rampSettleS)*1000 {
			t.Errorf("ramp start of %d: %d", vu, start)
		}
		if leave := p.rampDownCloseMS(vu); leave < int64(p.runS())*1000 || leave > int64(p.totalS())*1000 {
			t.Errorf("ramp-down close of %d: %d", vu, leave)
		}
	}
	if p.loginUser(0) != 1002 || p.loginUser(499) != 1501 {
		t.Fatalf("login burst accounts %d..%d, want 1002..1501 (seeded N + 1 + logins)", p.loginUser(0), p.loginUser(499))
	}
}

func TestScaleAddressMatchesTheWorkflowSeeding(t *testing.T) {
	for vu, want := range map[int]string{1: "10.0.0.1", 255: "10.0.0.255", 256: "10.0.1.0", 2501: "10.0.9.197", 70000: "10.1.17.112"} {
		if got := scaleAddress(vu); got != want {
			t.Errorf("scaleAddress(%d) = %s, want %s", vu, got, want)
		}
	}
}

func TestTokensAreReadInUserOrder(t *testing.T) {
	path := filepath.Join(t.TempDir(), "tokens.txt")
	if err := os.WriteFile(path, []byte("tok1\ntok2\ntok3\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	p, err := loadPlan(scaleEnv(map[string]string{"K6_SCALE_TOKENS": path}))
	if err != nil {
		t.Fatal(err)
	}
	if p.token(1) != "tok1" || p.token(3) != "tok3" || p.token(4) != "" {
		t.Fatalf("tokens %q", p.tokens)
	}
}

func TestMinSamplesMatchesTheK6Floor(t *testing.T) {
	p, err := loadPlan(scaleEnv(nil))
	if err != nil {
		t.Fatal(err)
	}
	// 200 active at one send per 8 s over 180 s = 4,500 sends; 99 recipients.
	sends, deliveries := p.minSamples(180, 8000)
	if sends != 1350 || deliveries != 133650 {
		t.Fatalf("steady floor %d sends, %d deliveries", sends, deliveries)
	}
}
