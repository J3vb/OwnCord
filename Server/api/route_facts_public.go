package api

// publicRouteFacts are the routes that answer without a bearer token. The list can only shrink: adding a row
// is a product decision that changes the no-anonymous-access proof and needs docs/trust-model.md updated first.
var publicRouteFacts = []*RouteFact{
	publicRoute("GET /health", "liveness probe; unauthenticated by design and answers status/uptime only (TestHealthEndpoint*)"),
	publicRoute("GET /api/v1/discovery", "what the owner wrote for the public server list, only while the owner has Discovery on, else 404; the apply code as a hash alone, no user data, per-IP rate-limited (TestDiscovery*, docs/trust-model.md)"),
	publicRoute("GET /api/v1/health", "the same probe under the versioned prefix"),
	publicRoute("GET /api/v1/info", "server name only, for the client's handshake; no version (C-2) and no user data (TestAPIV1Info*)"),
	publicRoute("GET /api/v1/server-icon", "the owner-uploaded server icon PNG, same exposure as server-info; 404 when none, nosniff, five-minute cache (TestServerIcon*)"),
	publicRoute("GET /api/v1/server-info", "server name, protocol epoch, browser-hosting flag, registration mode, server-default message retention (B7-15a) and the upload transfer lifetime; no channel overrides, version (C-2) or user data (TestAPIV1ServerInfo*)"),
	publicRoute("GET /invite/{code}", "the static page an https invite link opens; the same bytes for every well-formed code, it reads nothing and never says whether a code exists (TestInvitePage*)"),
	publicRoute("GET /invite-assets/invite.js", "the invite page's script; static"),
	publicRoute("GET /invite-assets/invite.css", "the invite page's style sheet; static"),

	publicRoute("POST /api/v1/auth/login", "the credential entry point; rate-limited and lockout-guarded (TestLogin_*)"),
	publicRoute("POST /api/v1/auth/register", "the invite-gated account entry point (TestRegister_*); registration_mode is B4-1's"),
	publicRoute("POST /api/v1/auth/verify-totp", "second step of login; consumes a partial-auth token in-band (TestVerifyTOTP_*)"),
	publicRoute("POST /api/v1/auth/recover", "account recovery with the locally held kit (B4-5); uniform 401s, rate-limited and lockout-guarded like login (TestRecoveryKit_*)"),
	publicRoute("POST /api/v1/auth/device-code", "a device without a session asks for a QR code to show; it grants nothing until a signed-in device approves it, per-IP rate-limited (TestDeviceCode*, docs/trust-model.md)"),
	publicRoute("POST /api/v1/auth/device-code/claim", "a device without a session joins the QR code a signed-in device shows; the single-use code is the credential, a bad one is a uniform 404, per-IP rate-limited (TestDeviceCode*, docs/trust-model.md)"),
	publicRoute("POST /api/v1/auth/device-code/poll", "authenticated in-band by the secret the open or claim handed out; answers its own request's state and, once approved, the session; an unknown secret is a uniform 404 and is per-IP rate-limited, a known one is not (TestDeviceCode*, docs/trust-model.md)"),

	publicRoute("GET /api/v1/client-update/{target}/{current_version}", "the desktop updater's manifest; unauthenticated, per-IP rate-limited, signature checked client-side").exemptMatching("desktop update manifest and installer relay: streamed from a remote source", "", `^/api/v1/client-update/`),

	publicRoute("POST /api/webhooks/{id}/{token}", "an incoming webhook post; the unguessable id and token pair in the path is the credential, checked against a stored hash, and a bad pair is a uniform 404, per-IP rate-limited before the handler reads the body (TestWebhook*, docs/trust-model.md)").skipWAF("chat text, like a WebSocket message: code snippets and shell lines in it are ordinary content; only the body is skipped, the URI, the headers and the per-IP limiter still apply"),
	publicRoute("POST /api/v1/webhooks/{id}/{token}", "the same post under the versioned prefix").skipWAF("chat text, like a WebSocket message: code snippets and shell lines in it are ordinary content; only the body is skipped, the URI, the headers and the per-IP limiter still apply"),
	publicRoute("GET /api/webhooks/{id}/{token}", "the webhook's own address read back to the caller holding its token; same id and token check and uniform 404 as the post, no post limit spent"),
	publicRoute("GET /api/v1/webhooks/{id}/{token}", "the same route under the versioned prefix"),
	publicRoute("POST /api/webhooks/{id}/{token}/slack", "the post in Slack's format; same credential, 404 and limits as the post").skipWAF("chat text, like a WebSocket message: code snippets and shell lines in it are ordinary content; only the body is skipped, the URI, the headers and the per-IP limiter still apply"),
	publicRoute("POST /api/v1/webhooks/{id}/{token}/slack", "the same route under the versioned prefix").skipWAF("chat text, like a WebSocket message: code snippets and shell lines in it are ordinary content; only the body is skipped, the URI, the headers and the per-IP limiter still apply"),
	publicRoute("POST /api/webhooks/{id}/{token}/github", "the post as a GitHub event; same credential, 404 and limits as the post").skipWAF("chat text, like a WebSocket message: code snippets and shell lines in it are ordinary content; only the body is skipped, the URI, the headers and the per-IP limiter still apply"),
	publicRoute("POST /api/v1/webhooks/{id}/{token}/github", "the same route under the versioned prefix").skipWAF("chat text, like a WebSocket message: code snippets and shell lines in it are ordinary content; only the body is skipped, the URI, the headers and the per-IP limiter still apply"),
	publicRoute("GET /api/webhooks/{id}/{token}/messages/{msg}", "a message this webhook posted in its current channel; same credential, any other message is the same 404"),
	publicRoute("GET /api/v1/webhooks/{id}/{token}/messages/{msg}", "the same route under the versioned prefix"),
	publicRoute("PATCH /api/webhooks/{id}/{token}/messages/{msg}", "edits a message this webhook posted; token and ownership re-checked in the write, shares the post limit").skipWAF("chat text, like a WebSocket message: code snippets and shell lines in it are ordinary content; only the body is skipped, the URI, the headers and the per-IP limiter still apply"),
	publicRoute("PATCH /api/v1/webhooks/{id}/{token}/messages/{msg}", "the same route under the versioned prefix").skipWAF("chat text, like a WebSocket message: code snippets and shell lines in it are ordinary content; only the body is skipped, the URI, the headers and the per-IP limiter still apply"),
	publicRoute("DELETE /api/webhooks/{id}/{token}/messages/{msg}", "deletes a message this webhook posted; token and ownership re-checked in the write, shares the post limit"),
	publicRoute("DELETE /api/v1/webhooks/{id}/{token}/messages/{msg}", "the same route under the versioned prefix"),

	publicRoute("GET /api/v1/ws", "in-band handshake authentication: the first frame carries the token and an anonymous socket is closed — TestProtocolFixtures/auth-failure pins the close").exempt("the WebSocket upgrade: r.Context() is the socket's lifetime, so a deadline would close every connection at 15 s"),

	publicRoute("* /admin/*", "the admin panel's static files and login page, behind AdminIPRestrict (admin_allowed_cidrs, private networks by default); every /admin/api route beneath is RequireAdminAuth-gated and has its own row"),
	publicRoute("GET /admin/", "the admin panel's index, same perimeter as /admin/*"),
	publicRoute("POST /admin/api/setup", "first-run bootstrap: creates the owner on an empty server and answers 403 once one exists (Server/admin/setup_handler.go, TestSetup*)"),
	publicRoute("GET /admin/api/setup/status", "whether first-run setup is still open; no user data"),
	publicRoute("GET /admin/api/archive/download", "the full-archive download, authenticated in-band by the single-use link token from the Owner-only POST /admin/api/archive/link; a missing, unknown, expired, consumed or revoked token answers a uniform 403 (Server/admin/archive_link.go, TestArchiveLink_*, docs/security.md)").exempt("link-token archive download, under the archive progress deadline"),
	publicRoute("GET /admin/api/backups/{name}/download", "one backup file, authenticated in-band by the single-use link token from the Owner-only POST /admin/api/backups/{name}/link, bound to that file; a missing, unknown, expired, consumed, revoked or other-file token answers a uniform 403 (Server/admin/archive_link.go, TestBackupLink_*, docs/security.md)").exempt("backup file download: streamed"),

	publicRoute("GET /api/v1/metrics", "operational counters for a scraper, behind AdminIPRestrict (metrics_allowed_cidrs); no per-user data"),
	publicRoute("GET /api/v1/metrics/prometheus", "the same counters in Prometheus text format, in every build, behind the same AdminIPRestrict (metrics_allowed_cidrs); no per-user data (TestPrometheusMetrics_*)"),
	publicRoute("GET /api/v1/livekit/health", "LiveKit reachability, behind the webhook perimeter (livekit_webhook_allowed_cidrs)").optional(optVoice),
	publicRoute("POST /api/v1/livekit/webhook", "LiveKit's webhook; authenticated in-band by the LiveKit JWT signature, plus the same perimeter").optional(optVoice),
	publicRoute("* /livekit/*", "the LiveKit signalling proxy; authenticated in-band by the LiveKit access token, which the hub verifies and admits against current voice membership before LiveKit sees the request (ws.Hub.AdmitVoiceSession), rate-limited (see router.go)").exempt("the LiveKit proxy, signalling sockets included (and the Linux native voice Bearer path)").optional(optVoice),

	// The OpenTelemetry Prometheus exporter, in an otel build with exporter = prometheus.
	publicRoute("* /metrics/*", "the OpenTelemetry Prometheus exporter, behind AdminIPRestrict (metrics_allowed_cidrs)").optional(optOtel),

	// The hosted browser client (server.browser_client_enabled).
	publicRoute("GET /", "the hosted browser client's entry page: the static bundle, the same bytes for everyone, no user data; the app signs in after it loads; off by default, the owner's opt-in (docs/server-configuration.md server.browser_client_enabled, docs/known-limitations.md)").optional(optBrowserClient),
	publicRoute("* /assets/*", "the hosted browser client's hashed asset files: static, immutable, no user data; same opt-in as GET /").optional(optBrowserClient),
}
