package app

import (
	"bytes"
	"log/slog"
	"net"
	"net/netip"
	"strings"
	"testing"

	"github.com/J3vb/OwnCord/Server/config"
	"github.com/J3vb/OwnCord/Server/netclass"
)

// startHTTP must bind the configured address, not every interface.
func TestStartHTTP_BindsTheConfiguredAddress(t *testing.T) {
	for _, bind := range []string{"127.0.0.1", "::1"} {
		t.Run(bind, func(t *testing.T) {
			if bind == "::1" {
				probe, err := net.Listen("tcp", "[::1]:0")
				if err != nil {
					t.Skip("no IPv6 loopback on this host")
				}
				_ = probe.Close()
			}
			a := newTestApp()
			a.cfg = &config.Config{Server: config.ServerConfig{BindAddress: bind}}
			if err := a.startHTTP(); err != nil {
				t.Fatalf("startHTTP() = %v", err)
			}
			t.Cleanup(func() { _ = a.ln.Close() })
			got := a.ln.Addr().(*net.TCPAddr).AddrPort().Addr()
			if got != netip.MustParseAddr(bind) {
				t.Errorf("listener bound %v, want %s", got, bind)
			}
		})
	}
}

func TestStartHTTP_EmptyBindAddressKeepsEveryInterface(t *testing.T) {
	a := newTestApp()
	a.cfg = &config.Config{}
	if err := a.startHTTP(); err != nil {
		t.Fatalf("startHTTP() = %v", err)
	}
	t.Cleanup(func() { _ = a.ln.Close() })
	if !a.ln.Addr().(*net.TCPAddr).AddrPort().Addr().IsUnspecified() {
		t.Errorf("listener bound %v, want the unspecified address", a.ln.Addr())
	}
}

func TestBannerAddress_FollowsASpecificBind(t *testing.T) {
	addrs := []netip.Addr{netip.MustParseAddr("192.168.1.10"), netip.MustParseAddr("93.184.216.34")}

	ip, kind, lan, qualifier := bannerAddress(&config.ServerConfig{}, addrs, 8443)
	if ip != "93.184.216.34" || kind != netclass.KindGlobal || lan != "192.168.1.10" {
		t.Errorf("every-interface banner = %s %v lan=%s, want the public address and the LAN line", ip, kind, lan)
	}
	if strings.Contains(qualifier, "bind_address") {
		t.Errorf("every-interface qualifier mentions bind_address: %q", qualifier)
	}

	ip, _, lan, qualifier = bannerAddress(&config.ServerConfig{BindAddress: "127.0.0.1"}, addrs, 8443)
	if ip != "127.0.0.1" || lan != "" {
		t.Errorf("loopback banner = %s lan=%q, want 127.0.0.1 and no LAN line", ip, lan)
	}
	if !strings.Contains(qualifier, "only this machine") || !strings.Contains(qualifier, "server.bind_address") {
		t.Errorf("loopback qualifier %q must say only this machine can connect, and why", qualifier)
	}

	ip, _, lan, qualifier = bannerAddress(&config.ServerConfig{BindAddress: "192.168.1.10"}, addrs, 8443)
	if ip != "192.168.1.10" || lan != "" || !strings.Contains(qualifier, "192.168.1.10") {
		t.Errorf("LAN bind banner = %s lan=%q qualifier=%q, want the bound address only", ip, lan, qualifier)
	}
}

func TestWarnBindAddress(t *testing.T) {
	cases := []struct {
		name        string
		bind, mode  string
		inContainer bool
		want        []string
	}{
		{"every interface is quiet", "", "acme", true, nil},
		{"loopback in a container", "127.0.0.1", "self_signed", true, []string{"container"}},
		{"loopback with acme", "::1", "acme", false, []string{"Let's Encrypt"}},
		{"loopback behind a proxy is quiet", "127.0.0.1", "off", false, nil},
		{"LAN address is quiet", "192.168.1.10", "acme", false, nil},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			var buf bytes.Buffer
			cfg := &config.Config{Server: config.ServerConfig{BindAddress: tc.bind}, TLS: config.TLSConfig{Mode: tc.mode}}
			warnBindAddress(slog.New(slog.NewTextHandler(&buf, nil)), cfg, tc.inContainer)
			if len(tc.want) == 0 && buf.Len() > 0 {
				t.Errorf("unexpected warning: %s", buf.String())
			}
			for _, w := range tc.want {
				if !strings.Contains(buf.String(), w) {
					t.Errorf("warning %q does not mention %q", buf.String(), w)
				}
			}
		})
	}
}
