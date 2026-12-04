package clientip

// SRE-11: the proxy-aware client-IP resolution api/middleware.go owned
// privately is extracted here so the WebSocket handshake can use the same
// algorithm instead of logging and auditing r.RemoteAddr (the reverse proxy's
// address). api/middleware.go now delegates to it and its own clientip_test.go
// still pins the behaviour end to end.
//
// The security model is unchanged from the copy that used to live in api:
//   - Always parse the connecting address from r.RemoteAddr.
//   - Only honour X-Real-IP/X-Forwarded-For when the connecting address
//     matches a trusted network, so a client cannot forge its IP.
//   - With no trusted networks (the default), RemoteAddr is always used.

import (
	"bytes"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func req(remote string, headers map[string]string) *http.Request {
	r := httptest.NewRequest(http.MethodGet, "/", nil)
	r.RemoteAddr = remote
	for k, v := range headers {
		r.Header.Set(k, v)
	}
	return r
}

// TestResolve_NoTrustedProxies pins the default: RemoteAddr is used and a
// client-supplied header cannot move it.
func TestResolve_NoTrustedProxies(t *testing.T) {
	got := Resolve(req("203.0.113.5:4321", map[string]string{
		"X-Forwarded-For": "1.2.3.4",
		"X-Real-IP":       "1.2.3.4",
	}), nil)
	if got != "203.0.113.5" {
		t.Errorf("Resolve with no trusted proxies = %q, want 203.0.113.5", got)
	}
}

// TestResolve_TrustedProxyUsesXFF pins the fix: from a trusted proxy, the
// rightmost non-proxy X-Forwarded-For entry is the client.
func TestResolve_TrustedProxyUsesXFF(t *testing.T) {
	nets := ParseCIDRList([]string{"10.0.0.0/8"})
	got := Resolve(req("10.0.0.9:4321", map[string]string{
		"X-Forwarded-For": "203.0.113.7, 10.0.0.9",
	}), nets)
	if got != "203.0.113.7" {
		t.Errorf("Resolve from a trusted proxy = %q, want 203.0.113.7", got)
	}
}

// TestResolve_UntrustedSourceIgnoresHeaders pins the spoof guard: an untrusted
// connecting address never lets a header override RemoteAddr.
func TestResolve_UntrustedSourceIgnoresHeaders(t *testing.T) {
	nets := ParseCIDRList([]string{"10.0.0.0/8"})
	got := Resolve(req("8.8.8.8:12345", map[string]string{
		"X-Forwarded-For": "203.0.113.7",
		"X-Real-IP":       "192.168.1.1",
	}), nets)
	if got != "8.8.8.8" {
		t.Errorf("Resolve from an untrusted source = %q, want 8.8.8.8", got)
	}
}

// TestResolve_SpoofedLeadingXFFWalkedPast pins BUG-112: an attacker-prepended
// IP must not win the right-to-left walk.
func TestResolve_SpoofedLeadingXFFWalkedPast(t *testing.T) {
	nets := ParseCIDRList([]string{"10.0.0.0/8"})
	got := Resolve(req("10.0.0.9:4321", map[string]string{
		"X-Forwarded-For": "192.0.2.66, 203.0.113.7, 10.0.0.9",
	}), nets)
	if got != "203.0.113.7" {
		t.Errorf("Resolve = %q, want the proxy-appended 203.0.113.7 (not the spoofed leading IP)", got)
	}
}

// TestResolve_XRealIPLastResort pins that X-Real-IP is only used when
// X-Forwarded-For is absent or wholly unusable, and is validated.
func TestResolve_XRealIPLastResort(t *testing.T) {
	nets := ParseCIDRList([]string{"10.0.0.0/8"})
	if got := Resolve(req("10.0.0.9:4321", map[string]string{"X-Real-IP": "203.0.113.42"}), nets); got != "203.0.113.42" {
		t.Errorf("Resolve with only X-Real-IP = %q, want 203.0.113.42", got)
	}
	if got := Resolve(req("10.0.0.9:4321", map[string]string{"X-Real-IP": "not-an-ip"}), nets); got != "10.0.0.9" {
		t.Errorf("Resolve with a malformed X-Real-IP = %q, want RemoteAddr 10.0.0.9", got)
	}
}

// TestResolve_BroadTrustedCIDRKeepsClientsDistinct pins the LAN-clients case:
// when every XFF entry is inside trustedNets, the leftmost valid entry is the
// best distinct per-client key, not RemoteAddr (which would collapse all
// clients behind the proxy into one bucket).
func TestResolve_BroadTrustedCIDRKeepsClientsDistinct(t *testing.T) {
	nets := ParseCIDRList([]string{"10.0.0.0/8"})
	got := Resolve(req("10.0.0.9:4321", map[string]string{
		"X-Forwarded-For": "10.1.2.3, 10.0.0.9",
	}), nets)
	if got != "10.1.2.3" {
		t.Errorf("Resolve with a broad trusted CIDR = %q, want the leftmost 10.1.2.3", got)
	}
}

// TestResolve_RemoteAddrWithoutPort pins the Unix-socket/test-stub case.
func TestResolve_RemoteAddrWithoutPort(t *testing.T) {
	if got := Resolve(req("203.0.113.5", nil), nil); got != "203.0.113.5" {
		t.Errorf("Resolve with a portless RemoteAddr = %q, want 203.0.113.5", got)
	}
}

// TestParseCIDRList_SkipsInvalid pins the warn-never-fail contract: an invalid
// entry is skipped without error.
func TestParseCIDRList_SkipsInvalid(t *testing.T) {
	if nets := ParseCIDRList([]string{"not-a-cidr", "10.0.0.0/8"}); len(nets) != 1 {
		t.Errorf("ParseCIDRList = %d nets, want 1 (invalid skipped)", len(nets))
	}
}

// TestParseCIDRListWarn_WarnsOncePerInvalidEntry pins that the operator-facing
// parse returns the same networks and names each bad entry in one warning.
// Not parallel: it swaps the default logger.
func TestParseCIDRListWarn_WarnsOncePerInvalidEntry(t *testing.T) {
	logged := new(bytes.Buffer)
	defer slog.SetDefault(slog.Default())
	slog.SetDefault(slog.New(slog.NewTextHandler(logged, nil)))

	nets := ParseCIDRListWarn([]string{"not-a-cidr", "10.0.0.0/8", "10.0.0.1", "fd00::/8"})
	if len(nets) != 2 || nets[0].String() != "10.0.0.0/8" || nets[1].String() != "fd00::/8" {
		t.Errorf("ParseCIDRListWarn = %v, want [10.0.0.0/8 fd00::/8]", nets)
	}
	out := logged.String()
	if n := strings.Count(out, "ignoring invalid CIDR entry"); n != 2 {
		t.Errorf("logged %d warnings, want 2:\n%s", n, out)
	}
	if !strings.Contains(out, "cidr=not-a-cidr") || !strings.Contains(out, "cidr=10.0.0.1") {
		t.Errorf("warnings do not name the bad entries:\n%s", out)
	}
}

// TestResolve_MultipleXFFLinesWalkedAsOne pins that a proxy appending its own
// X-Forwarded-For header line (rather than extending the client's) is read:
// every line is joined before the right-to-left walk, so the client's own
// leading line cannot pick the result.
func TestResolve_MultipleXFFLinesWalkedAsOne(t *testing.T) {
	nets := ParseCIDRList([]string{"10.0.0.0/8"})
	r := req("10.0.0.9:4321", nil)
	r.Header.Add("X-Forwarded-For", "192.0.2.66")
	r.Header.Add("X-Forwarded-For", "203.0.113.7")
	if got := Resolve(r, nets); got != "203.0.113.7" {
		t.Errorf("Resolve = %q, want the proxy-appended 203.0.113.7 from the last line", got)
	}
}

// TestRateKey pins per-IP bucket keys: IPv6 addresses aggregate to their /64
// (one subscriber allocation), IPv4 and IPv4-mapped addresses stay whole.
func TestRateKey(t *testing.T) {
	cases := []struct{ in, want string }{
		{"203.0.113.5", "203.0.113.5"},
		{"::ffff:203.0.113.5", "203.0.113.5"},
		{"2001:db8:1:2:aaaa::1", "2001:db8:1:2::/64"},
		{"2001:db8:1:2:ffff:ffff:ffff:ffff", "2001:db8:1:2::/64"},
		{"not-an-ip", "not-an-ip"},
	}
	for _, tc := range cases {
		if got := RateKey(tc.in); got != tc.want {
			t.Errorf("RateKey(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}
}

// TestFirstCatchAll pins which trusted-proxy entries count as covering every
// address: a zero-length prefix in either family and the IPv4-mapped form that
// matches every IPv4 client. Short but partial prefixes and unparsable entries
// do not count.
func TestFirstCatchAll(t *testing.T) {
	cases := []struct {
		cidrs []string
		want  string
		found bool
	}{
		{[]string{"0.0.0.0/0"}, "0.0.0.0/0", true},
		{[]string{"::/0"}, "::/0", true},
		{[]string{"10.0.0.2/32", "::ffff:0.0.0.0/96"}, "::ffff:0.0.0.0/96", true},
		{[]string{"::ffff:0:0/96"}, "::ffff:0:0/96", true},
		{[]string{"192.0.2.9/0"}, "192.0.2.9/0", true},
		{[]string{"0.0.0.0/1", "128.0.0.0/1"}, "", false},
		{[]string{"::/1", "::/80", "::ffff:0.0.0.0/97"}, "", false},
		{[]string{"10.0.0.0/8", "fd00::/8"}, "", false},
		{[]string{"not-a-cidr", " 0.0.0.0/0"}, "", false},
		{nil, "", false},
	}
	for _, tc := range cases {
		got, found := FirstCatchAll(tc.cidrs)
		if got != tc.want || found != tc.found {
			t.Errorf("FirstCatchAll(%q) = %q, %v; want %q, %v", tc.cidrs, got, found, tc.want, tc.found)
		}
	}
}
