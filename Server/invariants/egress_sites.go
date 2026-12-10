package invariants

import (
	"go/ast"
	"go/token"
	"slices"
	"strconv"
	"strings"
)

// egressSitesID is the rule's stable id.
const egressSitesID = "egress-sites"

// EgressEntry is one row of the egress inventory: why a
// production file — or the cmd/smoke CI harness, which the syntactic rule
// sees like any other — may open an outbound network connection, what
// triggers it, where it goes, and the configuration that gates it.
// docs/architecture/diagnostics.md is the prose form of this map — keep the
// two in step.
type EgressEntry struct {
	// Trigger is what makes the code run: "manual" (an admin or user acts),
	// "config" (only when an operator sets the named key), or "loopback"
	// (the destination is this machine by construction).
	Trigger     string
	Destination string
	Gate        string
	Note        string
	// Sites are the functions in the file that may reach out — a receiver
	// method as "(*T).Name", package-level declarations as "(file scope)".
	// A hit anywhere else in the file is a violation, so a new dial added
	// to a listed file has to be inventoried too.
	Sites []string
}

// EgressAllow is the inventory. A file that constructs an outbound client,
// request or dial and is not listed here fails egress-sites — the server's
// own production files, and the cmd/smoke harness that ships in no release;
// a listed file that stops doing so fails TestEgressAllowIsLive.
// Nothing here runs on its own with the compiled defaults: every row is
// manual, configuration-gated or loopback — which is what "no automatic
// telemetry" means at the code level, and what the runtime capture in
// internal/app (TestNoAutomaticTelemetry_Capture) checks at the wire.
var EgressAllow = map[string]EgressEntry{
	"updater/updater.go": {"manual", "api.github.com (github.owner/github.repo releases)", "an admin's update check, or a client asking /api/v1/client-update",
		"release metadata only; the optional github.token rides along for rate limits",
		[]string{"NewUpdater", "(*Updater).fetchLatestRelease"}},
	"updater/download.go": {"manual", "github.com release assets", "an admin applying an update",
		"downloads the pinned, checksum-verified server binary",
		[]string{"(*Updater).downloadFile"}},
	"livekitproc/download.go": {"config", "github.com/livekit/livekit release assets", "voice.auto_download_livekit (compiled default false; the generated config sets true) with voice.livekit_binary unset",
		"downloads the pinned, checksum-verified livekit-server binary once",
		[]string{"fetchLimited", "downloadTo"}},
	"ws/livekit.go": {"config", "voice.livekit_url (ws://localhost:7880 by default; a remote LiveKit when the operator points it there)", "voice.livekit_url",
		"the room-service client behind UpdateParticipant, RemoveParticipant and ListRooms; the SDK builds its own *http.Client, so only its construction is syntactically visible here",
		[]string{"NewLiveKitClient"}},
	"livekitproc/process.go": {"config", "voice.livekit_url (ws://localhost:7880 by default; a remote LiveKit when the operator points it there)", "voice.livekit_url",
		"health probes of the LiveKit process; loopback under the default, the operator's LiveKit host otherwise",
		[]string{"New", "(*Process).HealthCheck"}},
	"api/livekit_proxy.go": {"config", "voice.livekit_url (ws://localhost:7880 by default; a remote LiveKit when the operator points it there)", "voice.livekit_url; only while a signed-in client holds a voice session",
		"proxies a connected client's LiveKit signalling socket to the configured LiveKit; that signalling leaves the machine when the URL is remote",
		[]string{"proxyWebSocket"}},
	"lkstats/sampler.go": {"config", "voice.livekit_metrics_url (LiveKit's Prometheus page, typically a private Docker address such as http://livekit:6789/metrics), or when it is unset port 6789 on the host of voice.livekit_url", "voice.livekit_metrics_url, else the host of voice.livekit_url; none when voice is off or OwnCord runs LiveKit itself",
		"one GET every 10 s with a 2 s timeout, redirects and proxies off, at most 1 MiB read; the answer feeds the admin Dashboard's LiveKit card and goes nowhere else",
		[]string{"newClient", "fetchPage"}},
	"updater/assets.go": {"manual", "api.github.com and github.com release assets (github.owner/github.repo)", "an admin's update check or apply, or a client asking /api/v1/client-update",
		"release metadata and asset fetches for the two rows above; refuses a URL that is not https on a GitHub host, on every redirect hop too",
		[]string{"(*Updater).fetchBody"}},
	// The dialing moved out of api/gif_handler.go and into Server/safefetch,
	// so that row is gone and these two carry what it used to. Neither file
	// chooses a destination: safefetch has no configuration and no call sites
	// of its own, and its gate is whichever caller asked. The callers' own
	// gates are unchanged — gif.api_key (default empty = the route is not
	// mounted) for the GIF proxy, server.browser_client_enabled
	// (default false = the routes are not mounted) for the browser client's
	// external-content broker (externalcontent/) — so the compiled defaults
	// still reach nowhere.
	"safefetch/policy.go": {"config", "only a destination a caller passed in, and only an address ClassifyAddr accepted", "the caller's gate: gif.api_key or server.browser_client_enabled (the browser client's link previews and images)",
		"the shared client, transport and dialer; Fetcher.dial connects to the addresses the destination check vetted and to nothing else",
		[]string{"New", "defaultDial"}},
	"safefetch/fetch.go": {"config", "the same, one redirect hop at a time", "the caller's gate: gif.api_key or server.browser_client_enabled (the browser client's link previews and images)",
		"one bounded request per hop, under the deadline, byte ceilings and content-type allowlist in docs/trust-model.md's C-09 contract",
		[]string{"(*Fetcher).roundTrip"}},
	"internal/app/healthcheck.go": {"loopback", "this server's /health", "the --healthcheck CLI flag",
		"container orchestrators' liveness probe",
		[]string{"RunHealthcheckCLI"}},
	"cmd/smoke/fixture.go": {"loopback", "this harness's own server (defaultBaseURL, https://127.0.0.1:8443)", "someone invoking cmd/smoke",
		"the shared client and transport, plus the fixture's setup, upload, backup and re-download calls and the browser-client smoke's page fetches; the destination is a server this harness launched moments earlier on loopback, and this binary is a CI harness that ships in no release",
		[]string{"(file scope)", "request", "fetchAttachment", "getClient"}},
	"cmd/smoke/docker.go": {"loopback", "the same address, published on 127.0.0.1 by the container under test", "someone invoking cmd/smoke",
		"one /health probe confirming the drained container stopped answering; the destination is a server this harness launched moments earlier on loopback, and this binary is a CI harness that ships in no release",
		[]string{"serving"}},
	// The recovery drills (phases R, C and D): five HTTP probes against the same
	// loopback server — health while the disk is full, an authenticated read, a
	// read taken while a restore runs underneath it, and the upload and backup
	// routes the rehearsals drive — and one WebSocket dial. Same row shape as the
	// two above, for the same reason.
	"cmd/smoke/drills_probes.go": {"loopback", "the same address (defaultBaseURL, https://127.0.0.1:8443)", "someone invoking cmd/smoke",
		"the drills' own HTTP probes: /health under disk pressure, an authenticated read, a read while a restore runs, and the upload and backup routes the rehearsals drive; the destination is a server this harness launched moments earlier on loopback, and this binary is a CI harness that ships in no release",
		[]string{"healthOf", "authenticated", "readWhileRestoring", "uploadStatus", "backupStatus"}},
	// Phase B's own API calls and its full-archive download, to the server the
	// drill launched on loopback. Same row shape as the probes above.
	"cmd/smoke/drills_backup_api.go": {"loopback", "the same address (defaultBaseURL, https://127.0.0.1:8443)", "someone invoking cmd/smoke",
		"the full-backup drill's API calls (sign-in, TOTP, seeded messages, history, backup list) and its full-archive download; the destination is a server this harness launched moments earlier on loopback, and this binary is a CI harness that ships in no release",
		[]string{"postJSON", "downloadArchive"}},
	"cmd/smoke/drills_ws.go": {"loopback", "the /api/v1/ws that upgrades on the same address (defaultBaseURL, https://127.0.0.1:8443)", "someone invoking cmd/smoke",
		"the drills' WebSocket dial; the destination is a server this harness launched moments earlier on loopback, and this binary is a CI harness that ships in no release",
		[]string{"dialWS"}},
	// The scale profile's load driver: the same shape as the smoke rows, but
	// the destination is whatever server its invoker names (the load workflow
	// names the one it booted on loopback).
	"cmd/loadscale/net.go": {"manual", "the server under test named by K6_HTTP_URL and K6_WS_URL (https://127.0.0.1:8443 in load-baseline.yml)", "someone invoking cmd/loadscale",
		"the load driver's sign-ins, metrics polls and WebSocket dials; this binary is a CI load harness that ships in no release",
		[]string{"newClients", "(*clients).dialWS", "(*clients).do"}},
	"telemetry/telemetry_otel.go": {"config", "telemetry.otlp_endpoint", "-tags otel build with telemetry.enabled and exporter: otlp",
		"OpenTelemetry export; absent from the default build",
		[]string{"(file scope)"}},
}

// egressPackages maps import paths to the selectors that open a connection
// or build something that will. Syntactic on purpose (no type information):
// a file that spells any of these through the package name is an egress
// site whether or not the call is reachable.
var egressPackages = map[string]struct {
	calls    map[string]bool // pkg.Name( ... )
	literals map[string]bool // pkg.Name{ ... }
}{
	"net/http": {
		calls:    map[string]bool{"Get": true, "Post": true, "PostForm": true, "Head": true, "NewRequest": true, "NewRequestWithContext": true},
		literals: map[string]bool{"Client": true, "Transport": true},
	},
	"net": {
		calls:    map[string]bool{"Dial": true, "DialTimeout": true, "DialTCP": true, "DialUDP": true, "DialIP": true, "DialUnix": true},
		literals: map[string]bool{"Dialer": true},
	},
	"crypto/tls": {
		calls: map[string]bool{"Dial": true, "DialWithDialer": true},
	},
	"github.com/coder/websocket": {
		calls: map[string]bool{"Dial": true},
	},
	"google.golang.org/grpc": {
		calls: map[string]bool{"Dial": true, "DialContext": true, "NewClient": true},
	},
	"github.com/livekit/server-sdk-go/v2": {
		calls: map[string]bool{"NewRoomServiceClient": true},
	},
}

// egressImportPrefixes are packages whose mere import means the file exports
// somewhere: the OTLP exporters.
var egressImportPrefixes = []string{
	"go.opentelemetry.io/otel/exporters/otlp/",
}

var egressSites = Rule{
	ID: egressSitesID,
	Check: func(f *ast.File, fset *token.FileSet, rel string) []Violation {
		hits := egressHits(f, fset)
		if len(hits) == 0 {
			return nil
		}
		entry, listed := EgressAllow[rel]
		var out []Violation
		for _, h := range hits {
			if listed && slices.Contains(entry.Sites, h.site) {
				continue
			}
			where := rel + " is not in the B4-8 egress inventory"
			if listed {
				where = h.site + " is not one of " + rel + "'s inventoried sites"
			}
			out = append(out, Violation{
				Rule: egressSitesID,
				File: rel,
				Line: h.line,
				Msg: h.what + " opens an outbound network path, and " + where + " " +
					"(invariants.EgressAllow, docs/architecture/diagnostics.md). OwnCord sends no automatic telemetry " +
					"(BPR-055): every outbound path is manual, configuration-gated or loopback, and listed with its " +
					"trigger, gate and site. Add the row or the site — or route the call through an existing one.",
			})
		}
		return out
	},
}

type egressHit struct {
	line int
	what string
	site string // the enclosing function, or "(file scope)"
}

// egressSite names the function declaration enclosing line: "Name",
// "(*T).Name" or "T.Name" for methods, "(file scope)" outside any.
func egressSite(f *ast.File, fset *token.FileSet, line int) string {
	for _, decl := range f.Decls {
		fd, ok := decl.(*ast.FuncDecl)
		if !ok || line < fset.Position(fd.Pos()).Line || line > fset.Position(fd.End()).Line {
			continue
		}
		name := fd.Name.Name
		if fd.Recv != nil && len(fd.Recv.List) > 0 {
			if star, ok := fd.Recv.List[0].Type.(*ast.StarExpr); ok {
				if id := receiverIdent(star.X); id != "" {
					return "(*" + id + ")." + name
				}
			} else if id := receiverIdent(fd.Recv.List[0].Type); id != "" {
				return id + "." + name
			}
		}
		return name
	}
	return "(file scope)"
}

// receiverIdent is the receiver's type name with any generic instantiation
// stripped: T, T[K] and T[K, V] all name T.
func receiverIdent(e ast.Expr) string {
	switch x := e.(type) {
	case *ast.Ident:
		return x.Name
	case *ast.IndexExpr:
		return receiverIdent(x.X)
	case *ast.IndexListExpr:
		return receiverIdent(x.X)
	}
	return ""
}

// egressHits lists every outbound construct in f: calls and composite
// literals through the egress packages' bound names, and OTLP imports.
func egressHits(f *ast.File, fset *token.FileSet) []egressHit {
	var hits []egressHit
	for _, imp := range f.Imports {
		path, err := strconv.Unquote(imp.Path.Value)
		if err != nil {
			continue
		}
		for _, prefix := range egressImportPrefixes {
			if strings.HasPrefix(path, prefix) {
				hits = append(hits, egressHit{line: fset.Position(imp.Pos()).Line, what: "import " + path})
			}
		}
	}
	for importPath, spec := range egressPackages {
		names, dots := importNames(f, importPath)
		for _, d := range dots {
			hits = append(hits, egressHit{line: fset.Position(d.Pos()).Line, what: "dot-import of " + importPath})
		}
		if len(names) == 0 {
			continue
		}
		ast.Inspect(f, func(n ast.Node) bool {
			switch x := n.(type) {
			case *ast.CallExpr:
				if pkg, sym, ok := selector(x.Fun); ok && names[pkg] && spec.calls[sym] {
					hits = append(hits, egressHit{line: fset.Position(x.Pos()).Line, what: pkg + "." + sym + "()"})
				}
			case *ast.CompositeLit:
				if pkg, sym, ok := selector(x.Type); ok && names[pkg] && spec.literals[sym] {
					hits = append(hits, egressHit{line: fset.Position(x.Pos()).Line, what: pkg + "." + sym + "{}"})
				}
			}
			return true
		})
	}
	for i := range hits {
		hits[i].site = egressSite(f, fset, hits[i].line)
	}
	return hits
}

// selector splits pkg.Sym; ok is false for anything else.
func selector(e ast.Expr) (pkg, sym string, ok bool) {
	sel, isSel := e.(*ast.SelectorExpr)
	if !isSel {
		return "", "", false
	}
	id, isIdent := sel.X.(*ast.Ident)
	if !isIdent {
		return "", "", false
	}
	return id.Name, sel.Sel.Name, true
}
