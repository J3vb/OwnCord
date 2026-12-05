package config

import (
	"errors"
	"fmt"
	"net"
	"net/netip"
	"strconv"
	"strings"
)

// DefaultMaxWSConnections is the server.max_ws_connections default: well above what the reference hardware
// carries (docs/capacity.md), so it only stops unbounded growth.
const DefaultMaxWSConnections = 4000

// ErrInvalidBindAddress marks a server.bind_address that is not a bare IP literal. The load fails rather
// than falling back to every interface, which would expose a server its owner meant to keep local.
var ErrInvalidBindAddress = errors.New("server.bind_address must be an IP address")

// normalizeBindAddress returns raw in canonical form, "" for every interface.
func normalizeBindAddress(raw string) (string, error) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return "", nil
	}
	if strings.HasPrefix(s, "[") && strings.HasSuffix(s, "]") {
		return "", fmt.Errorf("%w: write %q without the brackets", ErrInvalidBindAddress, s)
	}
	addr, err := netip.ParseAddr(s)
	if err != nil {
		hint := `use an address such as "127.0.0.1", "::1" or "0.0.0.0"; the port is server.port`
		if strings.EqualFold(s, "localhost") {
			hint = `use "127.0.0.1" (or "::1") for this machine only`
		}
		return "", fmt.Errorf("%w: %q is not an IP address; %s", ErrInvalidBindAddress, s, hint)
	}
	if addr.Zone() != "" || addr.IsLinkLocalUnicast() {
		return "", fmt.Errorf("%w: %q is link-local and needs an interface zone, which is not supported; use a routable or loopback address",
			ErrInvalidBindAddress, s)
	}
	return addr.Unmap().String(), nil
}

// ListenAddr is the host:port a listener on port binds: ":port" for every interface.
func (s *ServerConfig) ListenAddr(port int) string {
	return net.JoinHostPort(s.BindAddress, strconv.Itoa(port))
}

// SpecificBindAddress returns the bind address when it names one address, not every interface.
func (s *ServerConfig) SpecificBindAddress() (netip.Addr, bool) {
	addr, err := netip.ParseAddr(s.BindAddress)
	if err != nil || addr.IsUnspecified() {
		return netip.Addr{}, false
	}
	return addr, true
}

// LocalDialHost is the address a process on this host dials to reach a listener on bindAddress, for
// callers reading config.yaml without Load: anything that does not name one address dials 127.0.0.1.
func LocalDialHost(bindAddress string) string {
	addr, err := netip.ParseAddr(strings.TrimSpace(bindAddress))
	if err != nil || addr.IsUnspecified() || addr.Zone() != "" {
		return "127.0.0.1"
	}
	return addr.Unmap().String()
}

// LoopbackOnly reports whether only this machine can reach the listener.
func (s *ServerConfig) LoopbackOnly() bool {
	addr, ok := s.SpecificBindAddress()
	return ok && addr.IsLoopback()
}
