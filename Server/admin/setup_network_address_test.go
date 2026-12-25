package admin

import (
	"net/netip"
	"testing"

	"github.com/J3vb/OwnCord/Server/config"
)

func TestSetupNetworkAddress(t *testing.T) {
	addrs := []netip.Addr{
		netip.MustParseAddr("127.0.0.1"),
		netip.MustParseAddr("fd00::5"),
		netip.MustParseAddr("192.168.1.20"),
		netip.MustParseAddr("203.0.113.9"),
	}
	bound := func(a string) *config.Config {
		c := &config.Config{}
		c.Server.BindAddress = a
		return c
	}
	cases := []struct {
		name        string
		cfg         *config.Config
		inContainer bool
		want        string
	}{
		{"best private address", nil, false, "192.168.1.20"},
		{"any-interface bind", bound("0.0.0.0"), false, "192.168.1.20"},
		{"one bound address", bound("10.0.0.4"), false, "10.0.0.4"},
		{"loopback bind reaches no one", bound("127.0.0.1"), false, ""},
		{"a container's own address is not the host's", nil, true, ""},
	}
	for _, c := range cases {
		if got := setupNetworkAddress(c.cfg, c.inContainer, addrs); got != c.want {
			t.Errorf("%s: got %q, want %q", c.name, got, c.want)
		}
	}
	if got := setupNetworkAddress(nil, false, addrs[:1]); got != "" {
		t.Errorf("no private address: got %q", got)
	}
}
