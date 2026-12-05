package config

// ModerationConfig holds the report queue's retention window.
type ModerationConfig struct {
	// ReportRetentionDays: Report content (evidence, notes, free-text detail) is deleted this many days after
	// a report closes while the row is kept; 0 never prunes. Open reports are never touched.
	ReportRetentionDays int `yaml:"report_retention_days"`
	// ActionRetentionDays retires warning rows this many days after acknowledged_at and timeout rows after
	// expires_at/lifted_at, unless an appeal references them or one still owns a voice mute. Ban, kick and
	// removal rows stay. 0 never retires.
	ActionRetentionDays int `yaml:"action_retention_days"`
}

// LinkPreviewsConfig controls the server-side link preview store: the text of a fetched page card in the
// database and its shrunk thumbnail on disk under <data_dir>/link-previews.
type LinkPreviewsConfig struct {
	// Enabled: Fetch links in new messages and keep their previews. false stops fetching only; the thumbnail
	// sweep still runs so turning it off reclaims disk down to ThumbnailCacheMB.
	Enabled bool `yaml:"enabled"`
	// ThumbnailCacheMB caps the thumbnails kept on disk, oldest-used first out. 0 keeps no thumbnails.
	ThumbnailCacheMB int `yaml:"thumbnail_cache_mb"`
	// ThumbnailUnusedDays drops a thumbnail nothing has shown for this many days, whatever the cap says.
	// Link cards no message names are pruned on the same clock, but never within seven days of use.
	ThumbnailUnusedDays int `yaml:"thumbnail_unused_days"`
}

// LoggingConfig controls log verbosity; Level gates both stdout and the admin panel's in-memory log view.
type LoggingConfig struct {
	// Level: The minimum level logged: "debug" | "info" | "warn" | "error". Override with
	// OWNCORD_LOGGING_LEVEL.
	Level string `yaml:"level"`
	// HistoryDays: Days of logs saved to <data_dir>/logs for the admin log history; 0 saves nothing.
	HistoryDays int `yaml:"history_days"`
	// HistoryMaxMB caps the saved log files' total size; the oldest go first.
	HistoryMaxMB int `yaml:"history_max_mb"`
}

// GIFConfig holds the server-side GIF (Klipy) proxy credentials; the key never reaches clients. An empty
// APIKey turns the feature OFF: 503 GIF_DISABLED and the client hides the picker.
type GIFConfig struct {
	APIKey string `yaml:"api_key"`
}

// PushConfig is the owner gate for Web Push device registration and sending. While Enabled is false (the
// default) every /api/v1/push route answers 503 PUSH_DISABLED after authentication. Turning it off later
// keeps existing rows and the staleness sweep still runs.
type PushConfig struct {
	// Enabled: The single owner opt-in: devices may register and the server sends to them. Sending opens
	// outbound HTTPS to each subscription's push service (see docs/architecture/diagnostics.md's egress
	// table). Routes are always mounted.
	Enabled bool `yaml:"enabled"`
	// SubscriptionTTLDays: A subscription whose last_seen_at is older than this is removed by the maintenance
	// sweep; clients keep a row alive by re-POSTing. Default 90, bounded to [1, 3650] in boundedKeys.
	SubscriptionTTLDays int `yaml:"subscription_ttl_days"`
	// DispatchEnabled: Deprecated and ignored; Enabled alone turns sending on. The field stays so a
	// config file or environment that still names the key loads without an unknown-key warning.
	DispatchEnabled bool `yaml:"dispatch_enabled"`
	// Contact: The operator contact a VAPID JWT's "sub" claim names (RFC 8292), sent as "mailto:"+Contact;
	// empty omits the claim, which some push services refuse.
	Contact string `yaml:"contact"`
}

// EventPersistenceConfig controls the tiered event log used for WebSocket reconnection replay.
type EventPersistenceConfig struct {
	Enabled               bool `yaml:"enabled"`
	RetentionHours        int  `yaml:"retention_hours"`
	BatchSize             int  `yaml:"batch_size"`
	BatchFlushMs          int  `yaml:"batch_flush_ms"`
	PrunerIntervalMinutes int  `yaml:"pruner_interval_minutes"`
	// ReplayRingSize: In-memory replay ring capacity; reconnects with a larger gap fall to the persisted log.
	ReplayRingSize int `yaml:"replay_ring_size"`
	// ReplayColdLimit caps persisted events replayed per reconnect; beyond it the client gets a full resync.
	ReplayColdLimit int `yaml:"replay_cold_limit"`
}

// TelemetryConfig controls the OpenTelemetry exporter.
type TelemetryConfig struct {
	// Enabled toggles the OTel SDK (false uses no-op providers); the built-in /api/v1/metrics endpoints exist
	// in every build regardless.
	Enabled      bool   `yaml:"enabled"`
	Exporter     string `yaml:"exporter"`
	OTLPEndpoint string `yaml:"otlp_endpoint"`
	// OTLPInsecure disables TLS for the OTLP gRPC connection; development / private networks only.
	OTLPInsecure bool   `yaml:"otlp_insecure"`
	ServiceName  string `yaml:"service_name"`
}

// PluginsConfig controls the Wazero plugin runtime. HTTPAllowlist is reserved and
// has no effect: no plugin host capability makes outbound requests. The key still
// loads and validates so existing config.yaml files keep working.
type PluginsConfig struct {
	Enabled       bool     `yaml:"enabled"`
	Directory     string   `yaml:"directory"`
	MaxMemoryMB   int      `yaml:"max_memory_mb"`
	CPUBudgetMs   int      `yaml:"cpu_budget_ms"`
	HTTPAllowlist []string `yaml:"http_allowlist"`
}

// GitHubConfig holds GitHub API settings for update checking; Owner/Repo name the public releases
// repository, which must stay publicly readable even when the source repository is private.
type GitHubConfig struct {
	Token string `yaml:"token"`
	Owner string `yaml:"owner"`
	Repo  string `yaml:"repo"`
}

// VoiceConfig holds LiveKit server connection and voice quality settings.
type VoiceConfig struct {
	LiveKitAPIKey     string `yaml:"livekit_api_key"`    // LiveKit API key
	LiveKitAPISecret  string `yaml:"livekit_api_secret"` // LiveKit API secret
	LiveKitURL        string `yaml:"livekit_url"`        // LiveKit server WebSocket URL (e.g. ws://localhost:7880)
	LiveKitBinaryPath string `yaml:"livekit_binary"`     // path to livekit-server binary; empty = don't auto-start
	// LiveKitMetricsURL: http(s) address of LiveKit's Prometheus page (livekit.yaml `prometheus: port:`),
	// e.g. http://livekit:6789/metrics, read by the admin Dashboard's LiveKit card. Empty reads the LiveKit
	// OwnCord runs, or tries port 6789 on the voice.livekit_url host.
	LiveKitMetricsURL string `yaml:"livekit_metrics_url"`
	// AutoDownloadLiveKit downloads a pinned, checksum-verified livekit-server release into
	// <data_dir>/livekit/ and runs it when no livekit_binary is configured. Fresh installs enable it in the
	// generated config.yaml; the compiled-in default stays false so existing configs keep their behaviour.
	AutoDownloadLiveKit bool `yaml:"auto_download_livekit"`
	// LiveKitVersion overrides the pinned livekit-server release version used
	// by auto-download (e.g. "1.13.11"). Empty = the built-in pin.
	LiveKitVersion string `yaml:"livekit_version"`
	NodeIP         string `yaml:"node_ip"` // public IP for WebRTC ICE candidates; empty = auto-detect
	// AdvertiseInternalIP also advertises internal (LAN) host candidates so local clients can connect while
	// remote ones use the public IP; keeps use_external_ip on in the generated livekit.yaml, so NodeIP is
	// ignored.
	AdvertiseInternalIP bool `yaml:"advertise_internal_ip"`
	// UDPPort carries all WebRTC media on one UDP port (LiveKit's udp_port) instead of the range below, so an
	// owner forwards one port. 0 keeps the range. Must not collide with the TCP media port (7881) or API port
	// (7880).
	UDPPort int    `yaml:"udp_port"`
	Quality string `yaml:"quality"` // low | medium | high
	// RestrictDataPublishing withholds the right to publish data packets from every voice grant, fresh,
	// refreshed and live alike; audio, camera and screen share are unchanged. Off by default. Read once at
	// start-up.
	RestrictDataPublishing bool `yaml:"restrict_data_publishing"`
}

// ServerConfig holds HTTP server settings.
type ServerConfig struct {
	Port int `yaml:"port"`
	// BindAddress: The IP address the HTTPS and WebSocket listener binds, and in ACME mode the port-80
	// challenge listener too. Empty (default), "0.0.0.0" and "::" listen on every interface, IPv4 and IPv6;
	// "127.0.0.1" or "::1" keep the server reachable from this machine only, for a reverse proxy on the
	// same host. Write a bare IP: no hostname, brackets, port or zone. Read once at start-up and never
	// editable from the admin panel, where a wrong value would lock the panel out. LiveKit's media ports
	// are not covered.
	BindAddress       string   `yaml:"bind_address"`
	Name              string   `yaml:"name"`
	DataDir           string   `yaml:"data_dir"`
	AllowedOrigins    []string `yaml:"allowed_origins"`
	TrustedProxies    []string `yaml:"trusted_proxies"`
	AdminAllowedCIDRs []string `yaml:"admin_allowed_cidrs"`
	WAFEnabled        bool     `yaml:"waf_enabled"` // Enable Coraza WAF (default: false)
	// BrowserClientEnabled: The owner opt-in for hosting the browser client. Off mounts nothing at / or
	// /assets/*; on serves the bundle embedded in the binary (Server/webclient) with its own CSP. A plain `go
	// build` carries only a placeholder.
	BrowserClientEnabled bool `yaml:"browser_client_enabled"`
	// ReachabilityReportEnabled: The owner opt-in for the `reachability` block on GET
	// /api/v1/diagnostics/connectivity (interface addresses, required forwarding rules). False by default:
	// the endpoint is admin-only because it reveals network topology. Nothing else is gated by this key.
	ReachabilityReportEnabled bool `yaml:"reachability_report_enabled"`
	// MinFreeDiskMB: The one definition of "low disk": headroom in MiB below which the startup banner logs an
	// error, /health reports degraded and uploads are refused with 507. Every backup copy must also leave
	// this much free. Default 256; 0 disables the floor.
	MinFreeDiskMB    int `yaml:"min_free_disk_mb"`
	WAFParanoiaLevel int `yaml:"waf_paranoia_level"` // OWASP CRS paranoia level 1-4 (default: 2)
	// WAFCRSMode: The OWASP CRS mode when the WAF is enabled: "off" (inline rules only), "detect" (log, never
	// block) or "block". Defaults to "detect" because chat text routinely false-positives the CRS; unknown
	// values fall back to it.
	WAFCRSMode string `yaml:"waf_crs_mode"`
	// MaxWSConnections caps concurrent WebSocket clients, including sockets still authenticating; excess
	// upgrades get 503. Default 4000, twice the 2,000-online sizing in docs/capacity.md, so a
	// flood of sockets cannot grow without bound. 0 is unlimited; every connection
	// costs goroutines and send queues, so size the ceiling to the host.
	MaxWSConnections int `yaml:"max_ws_connections"`
	// MetricsAllowedCIDRs gates the metrics endpoints and the otel build's Prometheus exporter separately
	// from the admin surface, so a scraper can be allowlisted without widening /admin. Empty falls back to
	// AdminAllowedCIDRs.
	MetricsAllowedCIDRs []string `yaml:"metrics_allowed_cidrs"`
	// PprofEnabled exposes pprof on a SEPARATE listener bound to 127.0.0.1:6060, never the main router:
	// profiling exposes heap contents and can burn CPU. Reach it via SSH port-forward; see
	// docs/server-configuration.md.
	PprofEnabled bool `yaml:"pprof_enabled"`
	// PprofBlockProfileRate: Average interval in nanoseconds between block samples
	// (runtime.SetBlockProfileRate); 100000 shows the single SQLite writer's contention a CPU profile cannot.
	// 0 disables.
	PprofBlockProfileRate int `yaml:"pprof_block_profile_rate"`
	// PprofMutexProfileFraction samples one in N contended mutex events (runtime.SetMutexProfileFraction); 0
	// disables.
	PprofMutexProfileFraction int `yaml:"pprof_mutex_profile_fraction"`
	// LiveKitWebhookAllowedCIDRs gates the LiveKit webhook and health endpoints. The webhook already verifies
	// LiveKit's JWT; this is defence in depth with its own key so an external LiveKit's IP need not join the
	// admin allowlist. Empty falls back to AdminAllowedCIDRs.
	LiveKitWebhookAllowedCIDRs []string `yaml:"livekit_webhook_allowed_cidrs"`
	// RestartMode: how a self-restart (update apply, backup restore, setup wizard) hands over to its
	// replacement once drained:
	//   - "supervised": exit cleanly and rely on the supervisor (systemd Restart=, NSSM AppExit, Docker policy).
	//   - "spawn": start the replacement binary directly before exiting (console, Task Scheduler).
	//   - "auto" (default): "supervised" when a supervisor or container is detected, otherwise "spawn".
	// Env override: OWNCORD_SERVER_RESTART_MODE. NSSM deployments must set "supervised": NSSM 2.24 is not
	// auto-detectable.
	RestartMode string `yaml:"restart_mode"`
}

// MetricsCIDRs returns the effective allowlist for the metrics surfaces.
func (s *ServerConfig) MetricsCIDRs() []string {
	if len(s.MetricsAllowedCIDRs) > 0 {
		return s.MetricsAllowedCIDRs
	}
	return s.AdminAllowedCIDRs
}

// LiveKitWebhookCIDRs returns the effective allowlist for the LiveKit webhook/health endpoints.
func (s *ServerConfig) LiveKitWebhookCIDRs() []string {
	if len(s.LiveKitWebhookAllowedCIDRs) > 0 {
		return s.LiveKitWebhookAllowedCIDRs
	}
	return s.AdminAllowedCIDRs
}

// DatabaseConfig holds database settings. SQLite is the only supported backend; any other Type fails
// startup (Server/internal/app/database.go) rather than being ignored.
type DatabaseConfig struct {
	Type string `yaml:"type"`

	Path string `yaml:"path"`

	// MaxReaders bounds the read-only pool; 0 keeps the automatic max(8, 2×NumCPU), clamped to [1, 64] since
	// more readers mostly buy queueing.
	MaxReaders int `yaml:"max_readers"`
}

// TLSConfig holds TLS/certificate settings.
type TLSConfig struct {
	Mode         string `yaml:"mode"`
	CertFile     string `yaml:"cert_file"`
	KeyFile      string `yaml:"key_file"`
	Domain       string `yaml:"domain"`
	AcmeCacheDir string `yaml:"acme_cache_dir"`

	// HTTPSPort: The port the HTTPS listener binds (cfg.Server.Port), set by the caller before
	// LoadOrGenerate; not a config key. ACME's HTTP->HTTPS redirect needs it because the port may not be 443.
	HTTPSPort int `yaml:"-"`
}

// UploadConfig holds file upload settings.
type UploadConfig struct {
	MaxSizeMB  int    `yaml:"max_size_mb"`
	StorageDir string `yaml:"storage_dir"`
	// UserQuotaMB caps the total bytes one user may hold in upload storage (attachments and avatars). Custom
	// emoji are excluded: they are bounded and still pass the disk-headroom floor. 0 (default) is unlimited.
	UserQuotaMB int `yaml:"user_quota_mb"`
	// ImportMaxMB caps one Discord export upload (.json or .zip) in the admin panel; separate from MaxSizeMB
	// because an export bundles many files.
	ImportMaxMB int `yaml:"import_max_mb"`
	// The storage.FileTypePolicy lists; an admin-panel value replaces each.
	BlockedExtensions []string `yaml:"blocked_extensions"`
	AllowedExtensions []string `yaml:"allowed_extensions"`
}

// UserQuotaBytes is the per-user quota in bytes; 0 means unlimited.
func (u UploadConfig) UserQuotaBytes() int64 { return int64(u.UserQuotaMB) << 20 }

// ImportMaxBytes is the Discord export upload cap in bytes; applyBounds keeps the MiB value so the shift
// fits.
func (u UploadConfig) ImportMaxBytes() int64 { return int64(u.ImportMaxMB) << 20 }

// MinFreeDiskBytes is the reserved-headroom floor in bytes; 0 means no floor.
func (s ServerConfig) MinFreeDiskBytes() uint64 {
	if s.MinFreeDiskMB <= 0 {
		return 0
	}
	return uint64(s.MinFreeDiskMB) << 20
}

// BackupConfig controls where backups are written; point Dir at another disk or off-host mount so backups
// don't share a failure point.
type BackupConfig struct {
	Dir string `yaml:"dir"`
}

// SecurityConfig tunes security-adjacent behavior that has safe compiled-in defaults.
type SecurityConfig struct {
	// AuthRateLimitMultiplier scales the per-IP auth rate limits and failure thresholds; defaults assume
	// about one person per IP, so a shared NAT hits them collectively. 0 or unset = 1.0; clamped to [0.1,
	// 100].
	AuthRateLimitMultiplier float64 `yaml:"auth_rate_limit_multiplier"`
	// ExpensiveAuthConcurrency bounds concurrent password-hash computations (the admission budget).
	// Login, registration and recovery-code checks over it queue for up to 10 s; a refused attempt
	// gets 429 AUTH_BUSY, runs no hash and consumes no lockout attempt. 0 or unset = twice the CPU count (min 4);
	// clamped to [1, 4096].
	ExpensiveAuthConcurrency int `yaml:"expensive_auth_concurrency"`
}
