package app

import (
	"log/slog"
	"net/netip"

	"github.com/J3vb/OwnCord/Server/config"
	"github.com/J3vb/OwnCord/Server/netclass"
)

// bannerAddress picks the banner's address, its class, the extra LAN admin address ("" for none) and the
// line that qualifies it. A server.bind_address naming one address is the only address that answers, so
// it replaces the most reachable local one.
func bannerAddress(srv *config.ServerConfig, addrs []netip.Addr, port int) (ip string, kind netclass.Kind, lanIP, qualifier string) {
	bound, ok := srv.SpecificBindAddress()
	if !ok {
		ip, kind = pickBannerAddr(addrs)
		return ip, kind, pickBannerLANAddr(addrs), bannerQualifier(kind, ip, port)
	}
	ip, kind = bound.String(), netclass.Classify(bound)
	if bound.IsLoopback() {
		return ip, kind, "", "Bound to " + ip + " (server.bind_address): only this machine can reach the\n" +
			"             server, for example through a reverse proxy on this host."
	}
	return ip, kind, "", "Bound to " + ip + " only (server.bind_address). " + bannerQualifier(kind, ip, port)
}

// warnBindAddress logs the loopback-only setups that cannot work as the owner likely expects: a container
// publishes its ports to the container's own network address, and Let's Encrypt validates over the
// internet.
func warnBindAddress(log *slog.Logger, cfg *config.Config, inContainer bool) {
	if !cfg.Server.LoopbackOnly() {
		return
	}
	if inContainer {
		log.Warn("server.bind_address is a loopback address inside a container: published ports cannot reach the server; leave it empty in Docker",
			"bind_address", cfg.Server.BindAddress)
	}
	if cfg.TLS.Mode == "acme" {
		log.Warn("server.bind_address is a loopback address with tls.mode acme: Let's Encrypt cannot reach the port-80 challenge unless something on this host forwards it",
			"bind_address", cfg.Server.BindAddress)
	}
}
