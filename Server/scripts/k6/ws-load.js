// k6 WebSocket load test for OwnCord server — the BPR-030 capacity profile
// (B6-9) plus the B6-10 operational profiles: reconnect storm + per-phase
// observer (`operational`), the connection-ceiling search (`ceiling-search`),
// and the restart drill (`restart`); and the P5-S01 `scale` profile.
//
// The wire protocol is the envelope format from docs/protocol.md: every
// client->server frame is {type, id?, payload:{...}} and the first frame MUST
// be an `auth` envelope. If you change protocol/schema.json, grep this
// script — it is not generated and CI does not run it, so it rots silently
// (it once drifted to pre-envelope framing and reported green while every
// auth failed). Every frame type used below was re-read against
// docs/protocol.md on 2026-09-12 for B6-9 and re-verified 2026-09-15 for
// B6-10: auth.last_seq (protocol.md:141), auth.active_channel_id
// (protocol.md:150-160, honoured on a resume and re-checked server-side),
// auth_ok.replay_source (protocol.md:192, none|buffer|db), the three-tier
// replay pipeline (protocol.md:305-315: in-memory ring 1000, events table
// 5000), channel_focus remaining idempotent after auth_ok (protocol.md:160),
// voice_join and its reply order (protocol.md:1241-1251), the voice_leave
// broadcast (protocol.md:1250-1276), voice_state (protocol.md:1323 — the
// sequenced broadcast carries user_id and username, and nothing the sender
// controls), and server_restart {reason, delay_seconds} (protocol.md:1815).
//
// K6_PROFILE selects the scenario set, and it is the only knob that changes
// scenarios or thresholds:
//
//   capacity (default) — the B6-9 run: same scenario, same thresholds, same
//     metric names. Every B6-10 code path below is gated on the other
//     profiles and emits nothing otherwise; the new metrics are only
//     *registered* on non-capacity profiles, so a capacity run's
//     k6-summary.json metric key set stays byte-identical. authenticate()'s
//     bounded login retry is gated too: on capacity it is one attempt, timed
//     whatever the outcome, a refusal counts one ws_error, and the caller
//     sleeps a second — B6-9's login path, unchanged.
//   operational — the 100-connection sustain PLUS, concurrently: the observer
//     VU polling /api/v1/metrics every 5 s (per-phase deltas), the reconnect
//     storm (every socket closes at K6_RAMP + K6_STORM_AT on the scenario
//     clock, reconnects with last_seq + active_channel_id and resumes), the voice churn (voice VUs leave+rejoin on a
//     K6_VOICE_CHURN_MS grid, spread across the cohort by default or aligned
//     on one instant under K6_VOICE_CHURN_PHASE=aligned), and the upload-admission scenario. No
//     voice-load.sh SFU cohort — the churn exercises the control plane, not
//     the media path.
//   restart — 100 connections at the capacity rate; the workflow (or the
//     operator) stops the server at K6_RESTART_AT (default 135 s from run
//     start) and boots it again on the same data dir. k6 keeps
//     sending through the frame's delay_seconds drain window, then reconnects
//     with last_seq + active_channel_id and measures the resume.
//   ceiling-search — one ramping-vus scenario stepping connections by
//     K6_CEILING_STEP from 100 to K6_CEILING_MAX, ramping each step in over
//     30 s and then holding it 60 s, sending at the capacity rate, with the
//     observer VU recording the writer-wait delta per step. Every trend is
//     tagged step=<n> (delivery and acknowledgement only during the hold —
//     the ramp-in is tagged step=<n>-ramp and folds into the aggregate); the
//     steps are informational and no threshold gates any of them.
//   scale — what 1,000-2,000 people online do (owner decision D2): N held
//     connections starting from session tokens minted at seeding, each VU on
//     its own X-Forwarded-For address; a small active fraction typing then
//     sending, presence only on a status flip; then a burst minute, a login
//     burst of fresh password logins, and a herd in which every socket drops
//     and redials a full `ready`. Every sample is tagged with its window
//     (scalePhaseAt); see the "scale (P5-S01)" block and docs/capacity.md,
//     "Scale profile".
//
// Logins are paced everywhere, never burst. POST /api/v1/auth/login sits
// behind a process-wide bcrypt admission budget of max(2*NumCPU, 4) — four
// slots on the constrained leg, ~13 admissions/s — and a per-IP window that
// counts REFUSED attempts too (api/middleware.go, "one timestamp per call").
// A hundred VUs logging in at the same instant therefore refuse each other,
// their retries burn the per-IP window, and the whole cohort gives up: the
// second B6-10 dispatch connected 189 of 500 ceiling sockets and lost every
// uploads VU that way. So the uploads scenario ramps its VUs in like the
// WebSocket scenario does, each ceiling step ramps in over 30 s, and a VU
// that still cannot log in sits the run out rather than iterating again.
//
// Prerequisites: the target server must already have the loadtest users
// (K6_USERNAME<vu-number>, all sharing K6_PASSWORD) registered, and the
// target channel readable by them. BPR-030's profile is 250 registered users
// while K6_PEAK_VUS of them are connected; seeding all 250 is the caller's job
// (.github/workflows/load-baseline.yml). k6 numbers VUs once per test, not
// per scenario, and every VU logs in as loadtest<its own id>, so the uploads
// VUs are loadtest accounts the WebSocket VUs never use (one VU, one account,
// all inside the 250 seeded) and per-user quota cycles cleanly: 4 admits →
// refuses at K6_UPLOAD_BYTES and user_quota_mb=1.
//
// Environment variables:
//   K6_PROFILE          - capacity (default) | operational | restart |
//                         ceiling-search | scale
//   K6_WS_URL           - WebSocket URL (default: wss://localhost:8443/api/v1/ws)
//   K6_HTTP_URL         - HTTP base URL (default: https://localhost:8443)
//   K6_USERNAME         - Test user prefix (default: loadtest)
//   K6_PASSWORD         - Test user password (default: LoadTest123!)
//   K6_CHANNEL_ID       - Text channel to send messages in (default: 1)
//   K6_PEAK_VUS         - Peak simultaneous connections (default: 100; 2000
//                         under scale)
//   K6_RAMP             - Ramp-up duration (default: 60s)
//   K6_SUSTAIN          - Duration at peak (default: 180s)
//   K6_SEND_INTERVAL_MS - Per-connection send interval (default: 2000).
//                         ceiling-search requires >= 100: the server admits at
//                         most 10 sends/second per user (service/message_crud.go)
//   K6_SEND_PHASE       - spread (default): each VU sends on the phase its
//                         first connection happened to take. aligned: every
//                         VU sends on the same epoch-aligned instant each
//                         period — a synchronized burst of PEAK_VUS sends
//                         (OC-0454). Changes timing only, never thresholds.
//   K6_VOICE_CHANNEL_ID - Voice channel id; unset disables the voice leg
//   K6_CEILING_CHANNELS - Comma-separated text channel ids the ceiling search
//                         spreads its cohort over. Must contain enough distinct
//                         pre-seeded ids for the configured maximum/rate; unsafe
//                         lists fail at init. See docs/capacity.md.
//   K6_RESTART_AT       - Restart drill: seconds from run start to the stop
//                         (default: the value that equalizes both windows)
//   K6_RESTART_RECOVERY_S - Restart drill: seconds of outage+reconnect after
//                         the stop, published as its own phase (default 30)
//   K6_VOICE_VUS        - How many VUs join voice (default: 25 when the
//                         voice channel is set, 0 otherwise)
//   K6_STORM_AT         - operational: seconds into the sustain (after
//                         K6_RAMP) at which every socket closes at once and
//                         reconnects — one wave, anchored on the scenario
//                         clock (default: 120)
//   K6_VOICE_CHURN_MS   - operational: voice leave+rejoin period (default: 10000)
//   K6_VOICE_CHURN_PHASE- operational: spread (default) staggers each voice
//                         VU's leave+rejoin through the period; aligned puts
//                         every voice VU on the same instant, the deliberate
//                         burst OC-0480 records
//   K6_UPLOAD_BYTES     - operational: per-upload payload size (default: 262144)
//   K6_CEILING_MAX      - ceiling-search: highest connection count probed (default: 500)
//   K6_CEILING_STEP     - ceiling-search: connection increment per step (default: 100)
//   K6_SCALE_CHANNELS   - scale: comma-separated pre-seeded text channel ids;
//                         too few for the active fraction's topic headroom
//                         fails at init
//   K6_SCALE_TOKENS     - scale: file of session tokens, line n-1 for
//                         loadtest<n>; unset, every VU logs in instead
//   K6_SCALE_ACTIVE     - scale: fraction of connections that send (default 0.1)
//   K6_SCALE_SEND_MS    - scale: active user's send interval (default 8000)
//   K6_SCALE_BURST_SEND_MS - scale: the same in the burst window (default 2000);
//                         both >= 100 (10 sends/second per user)
//   K6_SCALE_RAMP_S, K6_SCALE_STEADY_S, K6_SCALE_BURST_S, K6_SCALE_LOGIN_S,
//   K6_SCALE_HERD_S     - scale: window lengths in seconds (180, 180, 60, 90, 90)
//   K6_SCALE_HERD_SPREAD_S - scale: seconds the herd's drops spread over (15)
//   K6_SCALE_LOGINS     - scale: fresh logins in the login burst (500)
//   K6_SCALE_LOGIN_SPREAD_S - scale: seconds they spread over (10)
//   K6_ROLE_FLIP_EVERY  - scale: WP 4.4a, off unless set. Seconds between role
//                         changes: an admin VU flips one loadtest user's role
//                         and PATCHes the default role every N seconds, from
//                         the start of steady to the start of the herd
//   K6_ROLE_FLIP_TOKEN  - scale: file holding the admin session token the flip
//                         VU sends (required with K6_ROLE_FLIP_EVERY)
//   K6_ROLE_FLIP_USER   - scale: the user flipped (default loadtest<K6_PEAK_VUS>)
//   K6_ROLE_FLIP_ROLE   - scale: the role it flips to and from the default one
//                         (default Moderator)
//
// Self-signed TLS (the default server cert): run k6 with --insecure-skip-tls-verify.

import ws from "k6/ws";
import http from "k6/http";
import { check, sleep } from "k6";
import exec from "k6/execution";
import { SharedArray } from "k6/data";
import { Counter, Gauge, Rate, Trend } from "k6/metrics";

// Configuration
const PROFILE = __ENV.K6_PROFILE || "capacity";
// The wire epoch every auth frame declares (protocol/schema.json protocol_epoch); the server refuses
// any other. ws-load.test.mjs keeps it equal to the schema.
const PROTOCOL_EPOCH = 2;
// What the desktop client declares in its auth frame: voice_roster brings a
// voice join's other members in a few frames (docs/protocol.md, Client features).
const CLIENT_FEATURES = ["voice_roster"];
if (!["capacity", "operational", "restart", "ceiling-search", "scale"].includes(PROFILE)) {
  throw new Error(
    `K6_PROFILE must be "capacity", "operational", "restart", "ceiling-search" or "scale" (got: ${PROFILE})`,
  );
}
const IS_OPERATIONAL = PROFILE === "operational";
const IS_RESTART = PROFILE === "restart";
const IS_CEILING = PROFILE === "ceiling-search";
const IS_SCALE = PROFILE === "scale";
const IS_CAPACITY = PROFILE === "capacity";
// The B6-10 profiles. A metric registered under this flag must not exist on a
// capacity run: that summary's metric key set is B6-9's, byte for byte.
const IS_B6_10 = PROFILE !== "capacity";
// The observer scenario and its metrics run under operational,
// ceiling-search and restart — one measures per phase, the other per step,
// and the restart drill needs the per-phase writer-wait delta to exist on
// BOTH sides of the stop (OC-0446) or it cannot say what the stop cost.
// The scale profile runs it too: its phases are published per window.
const OBS_ON = IS_OPERATIONAL || IS_CEILING || IS_RESTART || IS_SCALE;
// k6 hands out VU ids test-wide from a pool filled in VU-init completion
// order, so which id the observer holds is NOT deterministic: a dispatch on
// 77fdce30 gave a WebSocket VU id 1, and the old `__VU - OBS_VUS` username
// logged it in as loadtest0 (never seeded, 401, login_giveups red). Every VU
// therefore logs in as loadtest<__VU> — one VU, one account, no arithmetic —
// and the caller seeds at least vus_max accounts. The "first VOICE_VUS VUs
// join voice" rule widens by the observer's slot, whichever id it took.
const OBS_VUS = OBS_ON ? 1 : 0;
// The resume path (last_seq + active_channel_id) runs under operational and
// restart: the storm closes and reopens sockets, the drill loses the process.
const RESUMES_ON = IS_OPERATIONAL || IS_RESTART;

// Custom metrics
const wsConnections = new Counter("ws_connections");
const wsAuthed = new Counter("ws_authed");
const wsReady = new Counter("ws_ready");
const wsMessages = new Counter("ws_messages_sent");
const wsAcks = new Counter("ws_send_acks");
const wsErrors = new Counter("ws_errors");
const wsConnectTime = new Trend("ws_connect_time", true);
const wsMessageRate = new Rate("ws_message_success");
const authTime = new Trend("auth_time", true);
const broadcastLatency = new Trend("ws_broadcast_latency_ms", true);

// B6-9 additions. Each one is a budget row in docs/capacity.md that had no
// measurement behind it.
//
// ws_auth_ok_time is NOT ws_connect_time: the latter stops the moment the
// socket opens, which is before the `auth` envelope has even been sent. The
// budget is "WebSocket open -> auth_ok received", i.e. the server's in-band
// session admission, so it needs its own clock.
const wsAuthOkTime = new Trend("ws_auth_ok_time", true);
// Recipient delivery, not sender acknowledgement. ws_broadcast_latency_ms is
// keyed off the sender's own chat_send_ok; the B3 carryover said so in as many
// words. This measures a chat_message arriving at a DIFFERENT connection.
const deliveryLatency = new Trend("ws_delivery_latency_ms", true);
const deliveries = new Counter("ws_deliveries");
// The OwnCord half of the voice-join budget: voice_join → voice_token. The
// LiveKit half needs a WebRTC stack k6 does not have; Server/scripts/voice-load.sh
// carries it and docs/capacity.md publishes the two halves separately.
const voiceJoinTime = new Trend("voice_join_time", true);
const voiceTokens = new Counter("voice_tokens");
// One per VU, on its first voice_token: voice_tokens alone cannot say that
// every VU joined (operational churn re-joins, and one VU can emit many).
const voiceVUsJoined = new Counter("voice_vus_joined");
// A ready socket that closed without this script closing it. Capacity-only:
// restart and operational close sockets by design (the drill, the storm).
const unexpectedCloses = new Counter("ws_unexpected_closes");

// B6-10 additions. Registered only on non-capacity profiles: a capacity
// run's summary metric key set stays byte-identical to the B6-9 script's.
// Measurement only — no new latency budgets; the only thresholds these get
// are count>0 / max==0 / count==0 sanity gates, profile-gated below.
const wsResumeTime = RESUMES_ON ? new Trend("ws_resume_time", true) : null;
const wsReplaySource = RESUMES_ON ? new Counter("ws_replay_source") : null;
const wsReplayGap = RESUMES_ON ? new Trend("ws_replay_gap", true) : null;
const voiceStateDelivery = IS_OPERATIONAL ? new Trend("voice_state_delivery_ms", true) : null;
const uploadAdmitTime = IS_OPERATIONAL ? new Trend("upload_admit_time", true) : null;
const uploadRefuseTime = IS_OPERATIONAL ? new Trend("upload_refuse_time", true) : null;
const uploadLowDisk = IS_OPERATIONAL ? new Counter("upload_low_disk") : null;
const uploadOversize = IS_OPERATIONAL ? new Counter("upload_oversize") : null;
const downloadTime = IS_OPERATIONAL ? new Trend("download_time", true) : null;

// The phase-happened gates. k6 rejects a `count` threshold on a Trend metric
// ("unsupported aggregation method count on metric of type trend"), so the
// count>0 sanity gates every new phase was to get live on paired counters,
// not on the trends themselves — a threshold on a trend can only say
// something about the values, never that the sample was non-empty.
const wsResumes = RESUMES_ON ? new Counter("ws_resumes") : null;
const voiceStates = IS_OPERATIONAL ? new Counter("voice_states") : null;
const uploadAdmits = IS_OPERATIONAL ? new Counter("upload_admits") : null;
const uploadRefuses = IS_OPERATIONAL ? new Counter("upload_refuses") : null;
const downloads = IS_OPERATIONAL ? new Counter("downloads") : null;

// The two 429s POST /api/v1/auth/login can answer with, split out so a refusal
// the server made on purpose is never counted as a WebSocket error.
//
// They are different gates and only one is about the server. The per-IP sliding
// window (api/middleware.go:251) answers RATE_LIMITED and fires because every
// generator shares one address — an artifact of this topology, which is what
// OWNCORD_SECURITY_AUTH_RATE_LIMIT_MULTIPLIER is for. The process-wide bcrypt
// admission budget (auth/admission.go) answers AUTH_BUSY once its bounded
// queue is full or a login has waited 10 s in it. It is sized max(2*NumCPU, 4),
// i.e. 4 concurrent compares on the constrained leg — a real operational
// signal, and the one that binds a simultaneous login burst. Both set
// Retry-After, so the error code is what tells them apart.
//
// Neither is a defect: both refuse before any bcrypt runs and charge no lockout
// attempt. Both cost the VU its token, so both have to be visible.
const authRateLimited = IS_B6_10 ? new Counter("auth_rate_limited") : null;
const authAdmissionRefused = IS_B6_10 ? new Counter("auth_admission_refused") : null;
// A VU that never obtained a token never connects, and a run full of those
// still reports green. This counter is the gate that says so.
const loginGiveUps = IS_B6_10 ? new Counter("login_giveups") : null;

// Restart-drill metrics (K6_PROFILE=restart). The frame is the sequenced
// server_restart broadcast (protocol.md:1815-1826, reason + delay_seconds);
// the 30 s drain budget it promises is what the workflow asserts from the
// outside (drain_ms, rc).
const serverRestartReceived = IS_RESTART ? new Counter("server_restart_received") : null;
const serverRestartLead = IS_RESTART ? new Trend("server_restart_lead_ms", true) : null;
const restartResumeTime = IS_RESTART ? new Trend("restart_resume_time", true) : null;
// Sends attempted after the server_restart frame and before the socket
// closes, classified acked / errored / unanswered; anything unanswered AND
// absent from every post-restart replay is a lost message (a ledger finding,
// never a doc number).
const drainSends = IS_RESTART ? new Counter("sends_during_drain") : null;
const sendsLost = IS_RESTART ? new Counter("sends_lost") : null;

// The observer's window onto the server, one poll every 5 s (operational and
// ceiling-search; the VU polls /api/v1/metrics — IP-restricted, and the load
// generator is on the same loopback — with no token). Each entry records the
// DELTA since the previous poll, tagged phase=<ramp|sustain|storm|upload>
// under operational and step=<n> under the search: a
// phase's count is its total delta over that window, which is what the
// document publishes, not the end-of-run cumulative B6-9 recorded.
// The observer's phase windows, in obsPhase()'s vocabulary. Declared here
// because the threshold block below runs at module init, before obsPhase.
const PHASES = ["ramp", "sustain", "storm", "upload"];
const obsPollTime = OBS_ON ? new Trend("obs_poll_time", true) : null;
const obsDbWriterWaitCount = OBS_ON ? new Counter("obs_db_writer_wait_count") : null;
const obsDbWriterWaitSeconds = OBS_ON ? new Counter("obs_db_writer_wait_seconds") : null;
const obsDbReaderWaitCount = OBS_ON ? new Counter("obs_db_reader_wait_count") : null;
const obsDbReaderWaitSeconds = OBS_ON ? new Counter("obs_db_reader_wait_seconds") : null;
const obsReconnectTier = IS_OPERATIONAL ? new Counter("obs_reconnect_tier") : null;
// Scale reads queue disconnects per phase: the herd's zero-kick gate.
const obsBackpressure = IS_OPERATIONAL || IS_SCALE ? new Counter("obs_backpressure") : null;
const obsConnRejects = OBS_ON ? new Counter("obs_ws_conn_rejects") : null;
// The ceiling search's per-step population, read from the server's own
// connected_users (api/metrics_handler.go). ws_connections cannot answer it:
// it counts ARRIVALS in a window, so a step that held 300 sockets opened by
// earlier steps records none of them. A level, so a Gauge.
const obsConnectedUsers = IS_CEILING ? new Gauge("obs_connected_users") : null;
const obsUploadStorage = IS_OPERATIONAL ? new Gauge("obs_upload_storage_used_mb") : null;

// Scale-profile metrics (P5-S01), registered on that profile only.
//
// ws_ready_time is dial -> `ready` (the client's own clock: TCP, TLS, auth and
// the full ready payload), which is what a user waits for after a restart.
// The herd's two figures are herd_ready_at_ms — from the herd's start to this
// VU's first `ready` after its drop, so its max is "time until all N are
// ready" — and ws_ready_time{phase:herd}, the per-connection p50/p95.
// herd_readies counts VUs, not connections: max over a partial population
// would pass, so the count gate says the whole herd got there.
const wsReadyTime = IS_SCALE ? new Trend("ws_ready_time", true) : null;
const herdDrops = IS_SCALE ? new Counter("herd_drops") : null;
const herdReadies = IS_SCALE ? new Counter("herd_readies") : null;
const herdReadyAt = IS_SCALE ? new Trend("herd_ready_at_ms", true) : null;
// The login burst: time from a VU's first attempt to its token, retries
// included, and the burst's own give-up count — kept apart from
// login_giveups, which says whether the connected population is complete.
const loginBurstTime = IS_SCALE ? new Trend("login_burst_time", true) : null;
const loginBurstOk = IS_SCALE ? new Counter("login_burst_ok") : null;
const loginBurstGiveUps = IS_SCALE ? new Counter("login_burst_giveups") : null;
// The server's connected_users on every poll. A Trend, not a Gauge: a Gauge
// thresholds only on its last value, and "held N for the whole window" needs
// the minimum.
const obsPopulation = IS_SCALE ? new Trend("obs_population") : null;
const obsTopicSheds = IS_SCALE ? new Counter("obs_topic_sheds") : null;

// --- configuration ---------------------------------------------------------

const WS_URL = __ENV.K6_WS_URL || "wss://localhost:8443/api/v1/ws";
const HTTP_URL = __ENV.K6_HTTP_URL || "https://localhost:8443";
const USERNAME_PREFIX = __ENV.K6_USERNAME || "loadtest";
const PASSWORD = __ENV.K6_PASSWORD || "LoadTest123!";
const CHANNEL_ID = parseInt(__ENV.K6_CHANNEL_ID || "1");
const PEAK_VUS = parseInt(__ENV.K6_PEAK_VUS || (IS_SCALE ? "2000" : "100"));
const RAMP = __ENV.K6_RAMP || "60s";
const SUSTAIN = __ENV.K6_SUSTAIN || "180s";
const RAMP_DOWN = "20s";
const SEND_INTERVAL_MS = parseInt(__ENV.K6_SEND_INTERVAL_MS || "2000");
const SEND_PHASE = __ENV.K6_SEND_PHASE || "spread";
if (!["spread", "aligned"].includes(SEND_PHASE)) {
  throw new Error(`K6_SEND_PHASE must be spread or aligned, got ${SEND_PHASE}`);
}
const VOICE_CHANNEL_ID = parseInt(__ENV.K6_VOICE_CHANNEL_ID || "0");
const VOICE_VUS = VOICE_CHANNEL_ID ? parseInt(__ENV.K6_VOICE_VUS || "25") : 0;
// B6-10 knobs. Each name was checked against k6's own option names (K6_VUS
// collided in B6-9); none is one.
const STORM_AT = parseInt(__ENV.K6_STORM_AT || "120"); // seconds
const CHURN_MS = parseInt(__ENV.K6_VOICE_CHURN_MS || "10000");
// PERF-02: how the voice cohort's leave+rejoin churn is scheduled.
//   spread (default) — each voice VU lands on its own offset within the
//     CHURN_MS period, so joins arrive as ordinary churn and the voice-join
//     budget measures a single join. A real population does not leave and
//     rejoin in unison.
//   aligned — every voice VU leaves and rejoins on the same epoch-aligned
//     CHURN_MS boundary: the deliberate 25-way burst OC-0480 records, kept
//     as a named mode rather than the default the operational profile ran.
// The default changed from aligned to spread (PERF-02): the published
// voice-join figures came from the aligned shape, which serialises 25 joins
// into one queue and so overstated the cost a budget is meant to bound.
const CHURN_PHASE = __ENV.K6_VOICE_CHURN_PHASE || "spread";
if (!["spread", "aligned"].includes(CHURN_PHASE)) {
  throw new Error(`K6_VOICE_CHURN_PHASE must be spread or aligned, got ${CHURN_PHASE}`);
}

// This VU's offset within the CHURN_MS period for its leave+rejoin tick.
// aligned: every VU at 0, the shared grid (the deliberate burst). spread:
// VU n sits at (n-1)/(VOICE_VUS + OBS_VUS) through the period — the voice
// cohort's ids span that many slots, whichever id the observer took — so the
// cohort's joins arrive staggered like an ordinary population's churn and the
// voice-join budget measures one join rather than 25 queued behind each other.
function churnOffsetMs(vuId) {
  if (CHURN_PHASE === "aligned" || VOICE_VUS <= 0) return 0;
  const slots = VOICE_VUS + OBS_VUS;
  return Math.round(((vuId - 1) % slots) * (CHURN_MS / slots));
}

// A voice_state frame names its sender by username (`loadtest<vuId>`), which
// is the only way a receiver can tell which VU's churn boundary it belongs
// to. Returns null for any name that is not this run's prefix + an int, so a
// differently-seeded run simply measures nothing rather than misattributing.
function voiceVuIdFromUsername(uname) {
  if (typeof uname !== "string" || !uname.startsWith(USERNAME_PREFIX)) return null;
  const rest = uname.slice(USERNAME_PREFIX.length);
  if (!/^\d+$/.test(rest)) return null;
  const id = Number(rest);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

const UPLOAD_BYTES = parseInt(__ENV.K6_UPLOAD_BYTES || "262144");
// Ceiling-search knobs. The search probes CEILING_START connections, then
// steps by K6_CEILING_STEP, ramping each step in over CEILING_RAMP_S and
// holding it CEILING_HOLD_S, up to K6_CEILING_MAX; the caller must have
// registered at least K6_CEILING_MAX loadtest users for the top step to
// fully connect. 100 logins over 30 s is ~3/s against the constrained leg's
// ~13 admissions/s; a 0 s jump was 100 logins at once, and the header above
// says what that did.
const CEILING_START = 100;
const CEILING_RAMP_S = 30;
const CEILING_HOLD_S = 60;
const CEILING_PERIOD_S = CEILING_RAMP_S + CEILING_HOLD_S;
// The uploads scenario's login ramp: PEAK_VUS logins over this many seconds,
// for the same reason. 30 s keeps it clear of the storm window.
const UPLOAD_RAMP_S = 30;
const CEILING_MAX = parseInt(__ENV.K6_CEILING_MAX || "500");
const CEILING_STEP = parseInt(__ENV.K6_CEILING_STEP || "100");
// 1 upload / 10 s = 6/min per user, inside the 10/min limit (docs/api.md:1965).
const UPLOAD_INTERVAL_S = 10;
// Uploads begin this many seconds into the sustain, so the observer has a
// clean sustain slice before upload pressure starts.
const UPLOADS_AT_S = 60;

// seconds parses k6's duration strings well enough for the knobs above.
function seconds(d) {
  if (d.endsWith("ms")) return parseFloat(d) / 1000;
  if (d.endsWith("m")) return parseFloat(d) * 60;
  return parseFloat(d);
}

const RAMP_S = seconds(RAMP);
const SUSTAIN_S = seconds(SUSTAIN);
const UPLOADS_START_S = RAMP_S + UPLOADS_AT_S;

// OC-0447: never silently run a ceiling search against the topic limiter.
// Budget HALF its sliding 1 s window, including a fully aligned sender burst.
// One periodic sender can emit ceil(1000 / interval) messages in that window.
// Typing uses the separate ephemeral PublishLow path (ws/handlers.go), and
// presence is global; neither consumes this sequenced channel-topic budget.
// This is generator shaping, not a change to the server's limit.
const TOPIC_LIMIT_PER_SECOND = 100; // ws/hub_stats.go; pinned by the offline test
const CEILING_TOPIC_BUDGET = TOPIC_LIMIT_PER_SECOND / 2;
// Each user is capped at 10 sends/second (service/message_crud.go
// `limiter.Allow(ratKey, 10, time.Second)`), so a send interval below the
// reciprocal makes the server admit only a subset -- the same "code cap
// masquerading as hardware" defect OC-0447 closed, one layer up. Pinned by the
// offline test.
const SEND_LIMIT_PER_SECOND = 10;
const MIN_SEND_INTERVAL_MS = 1000 / SEND_LIMIT_PER_SECOND;
let CHANNEL_IDS = [CHANNEL_ID];
// A comma-separated list of distinct, positive channel ids, or init fails.
function channelList(name) {
  const ids = (__ENV[name] || String(CHANNEL_ID)).split(",").map((v) => Number(v.trim()));
  if (ids.some((v) => !Number.isSafeInteger(v) || v <= 0) || new Set(ids).size !== ids.length) {
    throw new Error(`${name} must contain distinct positive integer channel ids`);
  }
  return ids;
}
let ceilingMaxVUsPerChannel = 0;
let ceilingBurstPerVU = 0;
if (IS_CEILING) {
  if (
    !Number.isInteger(CEILING_MAX) ||
    CEILING_MAX < CEILING_START ||
    !Number.isInteger(CEILING_STEP) ||
    CEILING_STEP <= 0 ||
    !Number.isInteger(SEND_INTERVAL_MS) ||
    SEND_INTERVAL_MS < MIN_SEND_INTERVAL_MS
  ) {
    throw new Error(
      `ceiling-search requires K6_CEILING_MAX >= 100, K6_CEILING_STEP > 0 and K6_SEND_INTERVAL_MS >= ${MIN_SEND_INTERVAL_MS} (each user is capped at ${SEND_LIMIT_PER_SECOND} sends/second)`,
    );
  }
  CHANNEL_IDS = channelList("K6_CEILING_CHANNELS");
  ceilingBurstPerVU = Math.ceil(1000 / SEND_INTERVAL_MS);
  const slotsPerChannel = Math.floor(CEILING_TOPIC_BUDGET / ceilingBurstPerVU);
  // The observer can own ANY id in the pool. Bound all max+1 ids, rather
  // than assuming the WebSocket cohort has consecutive ids at a given step.
  const required = Math.ceil((CEILING_MAX + OBS_VUS) / slotsPerChannel);
  if (!slotsPerChannel || CHANNEL_IDS.length < required) {
    throw new Error(
      `K6_CEILING_CHANNELS needs at least ${required} pre-seeded channels at this maximum/send interval (50% topic-limit headroom)`,
    );
  }
  ceilingMaxVUsPerChannel = Math.ceil((CEILING_MAX + OBS_VUS) / CHANNEL_IDS.length);
}

// --- scale (P5-S01) ---------------------------------------------------------
//
// What 1,000-2,000 people online actually do, as owner decision D2 defines it:
// N connected, a small active fraction sending now and then, typing only just
// before a send, presence only on a status flip. One run, five windows on the
// scenario clock, each published on its own:
//
//   ramp       [0, R)          N connect (fresh, full `ready`), paced
//   steady     [R, +S)         the population holds; ~25 msg/s at the defaults
//   burst      [.., +B)        the active users send at the burst interval
//   login      [.., +L)        K fresh password logins over the login spread,
//                              on top of the steady traffic
//   herd       [.., +H)        every socket drops on its own slot inside the
//                              herd spread and redials a full `ready`
//   ramp-down  [RUN, end)      draining
//
// The herd comes last because it may not settle: nothing measured after it
// would be attributable. Samples are assigned to a window at receipt.
const SCALE_RAMP_S = Number(__ENV.K6_SCALE_RAMP_S || "180");
const SCALE_STEADY_S = Number(__ENV.K6_SCALE_STEADY_S || "180");
const SCALE_BURST_S = Number(__ENV.K6_SCALE_BURST_S || "60");
const SCALE_LOGIN_S = Number(__ENV.K6_SCALE_LOGIN_S || "90");
const SCALE_HERD_S = Number(__ENV.K6_SCALE_HERD_S || "90");
const SCALE_HERD_SPREAD_S = Number(__ENV.K6_SCALE_HERD_SPREAD_S || "15");
const SCALE_LOGINS = Number(__ENV.K6_SCALE_LOGINS || "500");
const SCALE_LOGIN_SPREAD_S = Number(__ENV.K6_SCALE_LOGIN_SPREAD_S || "10");
const SCALE_ACTIVE = Number(__ENV.K6_SCALE_ACTIVE || "0.1");
const SCALE_SEND_MS = Number(__ENV.K6_SCALE_SEND_MS || "8000");
const SCALE_BURST_SEND_MS = Number(__ENV.K6_SCALE_BURST_SEND_MS || "2000");
// The last connection is scheduled this long before steady opens, so the
// steady window starts with the whole population connected.
const SCALE_RAMP_SETTLE_S = 10;
// One status flip per user per 10 minutes (C/lib/presence/presence.ts sends
// presence_update only on a change), and typing at most once per 3 s
// (C/components/MessageInput.ts), as the desktop client does.
const SCALE_PRESENCE_MS = 600000;
const SCALE_TYPING_MS = 3000;
const SCALE_PHASES = ["ramp", "steady", "burst", "login", "herd", "ramp-down"];
const SCALE_BOUNDS = [0, SCALE_RAMP_S, SCALE_STEADY_S, SCALE_BURST_S, SCALE_LOGIN_S, SCALE_HERD_S];
for (let i = 1; i < SCALE_BOUNDS.length; i++) SCALE_BOUNDS[i] += SCALE_BOUNDS[i - 1];
const SCALE_RUN_S = SCALE_BOUNDS[SCALE_BOUNDS.length - 1];
const SCALE_LOGIN_AT_S = SCALE_BOUNDS[3];
const SCALE_HERD_AT_S = SCALE_BOUNDS[4];

// --- role flip (WP 4.4a) ----------------------------------------------------
//
// Off unless K6_ROLE_FLIP_EVERY is set, and then only on scale. One admin VU,
// from the start of steady to the start of the herd (the herd's zero-kick gate
// stays about the herd), every N seconds: PATCH /admin/api/users/{id} moving
// one loadtest user between the default role and K6_ROLE_FLIP_ROLE, and PATCH
// /admin/api/roles/{default} renaming and re-masking the role every loadtest
// user holds. The second is the one that fans out to the whole server
// (member_update per holder, a refresh of every connected user's visibility),
// and its handler time is role_patch_time. The server-side counters the plan
// asks for ride the observer: obs_backpressure{kind:queue_disconnects},
// obs_broadcast_drops and obs_dispatch_lag_*_ms. Recorded, not gated: the
// baseline is read before and after WP 4.4b, so only validity is a threshold.
const ROLE_FLIP_RAW = __ENV.K6_ROLE_FLIP_EVERY || "";
const ROLE_FLIP_EVERY_S = ROLE_FLIP_RAW === "" ? 0 : Number(ROLE_FLIP_RAW);
const ROLE_FLIP_ON = IS_SCALE && ROLE_FLIP_EVERY_S > 0;
const ROLE_FLIP_USER = __ENV.K6_ROLE_FLIP_USER || `${USERNAME_PREFIX}${PEAK_VUS}`;
const ROLE_FLIP_ROLE = __ENV.K6_ROLE_FLIP_ROLE || "Moderator";
// The flip window: steady's start to the herd's start.
const ROLE_FLIP_FROM_S = SCALE_BOUNDS[1];
const ROLE_FLIP_UNTIL_S = SCALE_HERD_AT_S;
// The renamed default role: short enough for the 32-character role name limit.
// A slow handler is a measurement, not a status-0 error. The restoring ticks
// split what is left before the herd between their two PATCHes instead, so a
// restore that cannot finish times out as a counted error rather than being
// cut off unrecorded by the scenario's graceful stop.
const ROLE_FLIP_TIMEOUT = "120s";
const ROLE_FLIP_SUFFIX = "-lt";
// ADD_REACTIONS (0x0040): a bit that changes the role's mask without touching
// READ_MESSAGES or SEND_MESSAGES, so the load users keep posting.
const ROLE_FLIP_PERM_BIT = 0x40;
if (ROLE_FLIP_RAW !== "") {
  if (!IS_SCALE) {
    throw new Error(`K6_ROLE_FLIP_EVERY applies to the scale profile only (got: ${PROFILE})`);
  }
  if (
    !Number.isInteger(ROLE_FLIP_EVERY_S) ||
    ROLE_FLIP_EVERY_S < 1 ||
    ROLE_FLIP_EVERY_S >= ROLE_FLIP_UNTIL_S - ROLE_FLIP_FROM_S
  ) {
    throw new Error(
      `K6_ROLE_FLIP_EVERY must be a whole number of seconds shorter than the steady-to-herd window (got: ${ROLE_FLIP_RAW})`,
    );
  }
  if (!__ENV.K6_ROLE_FLIP_TOKEN) {
    throw new Error("K6_ROLE_FLIP_EVERY needs K6_ROLE_FLIP_TOKEN (a file holding the admin token)");
  }
}
// The admin token, read once in init so it never sits in the process
// environment. Empty when the scenario is off.
const ROLE_FLIP_TOKEN = ROLE_FLIP_ON ? String(open(__ENV.K6_ROLE_FLIP_TOKEN)).trim() : "";
// Registered on a role-flip run only, so every other scale run is unchanged.
const rolePatchTime = ROLE_FLIP_ON ? new Trend("role_patch_time", true) : null;
const userRolePatchTime = ROLE_FLIP_ON ? new Trend("user_role_patch_time", true) : null;
const rolePatches = ROLE_FLIP_ON ? new Counter("role_patches") : null;
const userRolePatches = ROLE_FLIP_ON ? new Counter("user_role_patches") : null;
const roleFlipErrors = ROLE_FLIP_ON ? new Counter("role_flip_errors") : null;
const obsBroadcastDrops = ROLE_FLIP_ON ? new Counter("obs_broadcast_drops") : null;
// The server's ws_dispatch_lag_ms is a cumulative distribution since boot, so
// each poll's p99 and max are the run so far; the window's last sample is the
// figure to read (its max trend stat), not a per-window delta.
const obsDispatchLagP99 = ROLE_FLIP_ON ? new Gauge("obs_dispatch_lag_p99_ms") : null;
const obsDispatchLagMax = ROLE_FLIP_ON ? new Gauge("obs_dispatch_lag_max_ms") : null;
// Every VU logs in as loadtest<__VU> and k6 hands ids out test-wide, so the
// id pool is the WebSocket cohort, the observer and the login-burst VUs.
const SCALE_VUS_MAX = PEAK_VUS + (IS_SCALE ? 1 : 0) + (ROLE_FLIP_ON ? 1 : 0) + SCALE_LOGINS;
const SCALE_ACTIVE_PERMILLE = Math.round(SCALE_ACTIVE * 1000);

// Activity is spread WITHIN each channel: VU n is on channel n % C, and it is
// active when it is one of the evenly spaced ids of that channel's members
// (k = floor(n / C)) that the active fraction picks. Spreading it globally
// instead would collide with the channel stride and park every active user
// on a few channels.
function scaleActiveIn(vu, channelCount) {
  const k = Math.floor(vu / channelCount);
  return (
    Math.floor(((k + 1) * SCALE_ACTIVE_PERMILLE) / 1000) >
    Math.floor((k * SCALE_ACTIVE_PERMILLE) / 1000)
  );
}

// The most active users any one channel can get across the whole id pool.
function scaleMaxActivePerChannel(channelCount) {
  const perChannel = new Array(channelCount).fill(0);
  for (let vu = 1; vu <= SCALE_VUS_MAX; vu++) {
    if (scaleActiveIn(vu, channelCount)) perChannel[vu % channelCount]++;
  }
  return Math.max(...perChannel);
}

if (IS_SCALE) {
  // service/message_crud.go admits at most 10 sends/second per user; a faster
  // interval would publish the admitted subset's latency (OC-0447, one layer
  // up — the same bound ceiling-search enforces).
  if (
    !Number.isInteger(SCALE_SEND_MS) ||
    SCALE_SEND_MS < MIN_SEND_INTERVAL_MS ||
    !Number.isInteger(SCALE_BURST_SEND_MS) ||
    SCALE_BURST_SEND_MS < MIN_SEND_INTERVAL_MS
  ) {
    throw new Error(
      `scale requires K6_SCALE_SEND_MS and K6_SCALE_BURST_SEND_MS >= ${MIN_SEND_INTERVAL_MS} (each user is capped at ${SEND_LIMIT_PER_SECOND} sends/second)`,
    );
  }
  if (!(SCALE_ACTIVE > 0 && SCALE_ACTIVE <= 1)) {
    throw new Error(`K6_SCALE_ACTIVE must be a fraction in (0, 1] (got: ${__ENV.K6_SCALE_ACTIVE})`);
  }
  const positive = [
    SCALE_STEADY_S,
    SCALE_BURST_S,
    SCALE_LOGIN_S,
    SCALE_HERD_S,
    SCALE_HERD_SPREAD_S,
  ];
  if (
    !positive.every((v) => Number.isInteger(v) && v > 0) ||
    !Number.isInteger(SCALE_RAMP_S) ||
    SCALE_RAMP_S <= SCALE_RAMP_SETTLE_S ||
    SCALE_HERD_SPREAD_S >= SCALE_HERD_S ||
    !Number.isInteger(SCALE_LOGIN_SPREAD_S) ||
    SCALE_LOGIN_SPREAD_S < 0 ||
    SCALE_LOGIN_SPREAD_S >= SCALE_LOGIN_S ||
    !Number.isInteger(SCALE_LOGINS) ||
    SCALE_LOGINS < 1 ||
    !Number.isInteger(PEAK_VUS) ||
    PEAK_VUS < 2 ||
    SCALE_VUS_MAX >= 1 << 24
  ) {
    throw new Error(
      `scale requires whole-second windows (a ramp over ${SCALE_RAMP_SETTLE_S} s; steady, burst, login and herd over 0), a herd spread shorter than the herd window, a login spread shorter than the login window, at least one login and at least two connections`,
    );
  }
  // OC-0447: the same half-of-the-topic-limit headroom ceiling-search keeps,
  // at the faster of the two send intervals, bounded over every id in the
  // pool (activation order is arbitrary). Typing and presence do not draw on
  // the sequenced topic budget.
  CHANNEL_IDS = channelList("K6_SCALE_CHANNELS");
  const slots = Math.floor(
    CEILING_TOPIC_BUDGET / Math.ceil(1000 / Math.min(SCALE_SEND_MS, SCALE_BURST_SEND_MS)),
  );
  if (!slots || scaleMaxActivePerChannel(CHANNEL_IDS.length) > slots) {
    let required = CHANNEL_IDS.length + 1;
    while (slots && required < SCALE_VUS_MAX && scaleMaxActivePerChannel(required) > slots) {
      required++;
    }
    throw new Error(
      `K6_SCALE_CHANNELS needs at least ${required} pre-seeded channels at this connection count, active fraction and burst interval (50% topic-limit headroom)`,
    );
  }
}

// The minted session tokens, one per line, line n-1 for loadtest<n>: a VU
// starts from its token as a returning desktop client does, so the measured
// windows hold no bcrypt except the login burst's. One copy for every VU.
const SCALE_TOKENS =
  IS_SCALE && __ENV.K6_SCALE_TOKENS
    ? new SharedArray("scale-tokens", () => open(__ENV.K6_SCALE_TOKENS).split("\n"))
    : null;

// One forwarded address per VU id (10.0.0.0/8, so no allowlist ever treats it
// as public), so the per-IP limits see distinct people rather than one host.
// The workflow seeds user n from this same address (scale_address there).
function scaleAddress(vu) {
  return `10.${(vu >> 16) & 255}.${(vu >> 8) & 255}.${vu & 255}`;
}
function scaleHeaders(vu) {
  return IS_SCALE ? { "X-Forwarded-For": scaleAddress(vu) } : undefined;
}

// Posting, focus, typing and resume all use the same channel. __VU is stable
// across reconnects; arbitrary activation order cannot exceed the pool bound.
const VU_CHANNEL_ID = IS_CEILING || IS_SCALE ? CHANNEL_IDS[__VU % CHANNEL_IDS.length] : CHANNEL_ID;

// Restart-drill phase boundaries (OC-0446). The drill's before and after
// windows are only comparable if they hold the same population for the same
// length, so the stop is placed to equalize them -- the caller derives
// RESTART_AT the same way and passes it, so the two cannot disagree:
//   ramp         0 .. RAMP_S                          population climbing
//   pre-restart  RAMP_S .. RESTART_AT                 full fan-out
//   recovery     RESTART_AT .. RESTART_AT+RECOVERY_S  the outage + reconnects
//   post-restart .. RUN_S                             full fan-out
//   ramp-down    RUN_S .. end                         population draining
// The ramp is excluded from both steady windows (a population still climbing
// is not the population under test); the outage is NOT excluded from the
// report -- it is published as its own phase, because the user-visible cost of
// a restart is exactly what burying it in a warm-up exclusion would erase.
const RESTART_RECOVERY_S = parseInt(__ENV.K6_RESTART_RECOVERY_S || "30");
const RUN_S = RAMP_S + SUSTAIN_S;
const RESTART_AT = parseInt(
  __ENV.K6_RESTART_AT || String(Math.round((RUN_S + RAMP_S - RESTART_RECOVERY_S) / 2)),
);
// The restart drill's phases, in the order they occur. Declared here, with the
// other restart constants, because the pass-through thresholds are built while
// `options` is still being evaluated (above) and a `const` referenced before
// its own line is a temporal-dead-zone error, not an empty value.
const RESTART_PHASES = ["ramp", "pre-restart", "recovery", "post-restart", "ramp-down"];
// A steady window that did not carry the workload cannot support a
// comparison. The floor is a fraction of the deliveries the window should have
// produced: every connection posts once per SEND_INTERVAL_MS and every OTHER
// connection receives it. Deliberately loose -- it exists to catch a window
// that stalled or was never filled, not to re-litigate the budget.
if (
  IS_RESTART &&
  (!Number.isFinite(RAMP_S) ||
    RAMP_S < 0 ||
    !Number.isFinite(SUSTAIN_S) ||
    !Number.isInteger(RESTART_AT) ||
    !Number.isInteger(RESTART_RECOVERY_S) ||
    RESTART_RECOVERY_S <= 0 ||
    RESTART_AT <= RAMP_S ||
    RESTART_AT + RESTART_RECOVERY_S >= RUN_S ||
    !Number.isInteger(PEAK_VUS) ||
    PEAK_VUS < 2 ||
    !Number.isInteger(SEND_INTERVAL_MS) ||
    SEND_INTERVAL_MS <= 0)
) {
  throw new Error(
    "restart requires nonempty pre-restart, recovery and post-restart windows, at least two VUs and a positive send interval",
  );
}
function minDeliveries(durationS) {
  return Math.max(
    1,
    Math.floor(PEAK_VUS * (1000 / SEND_INTERVAL_MS) * (PEAK_VUS - 1) * 0.3 * durationS),
  );
}
// The storm's fire time: K6_STORM_AT seconds into the sustain, on the
// scenario clock (scenarioStartMs is exec.scenario.startTime for the VU, the
// observer's own start for the phase window — both scenarios start at t=0).
// One shared instant, so the closes land as one wave. It used to be the next
// whole-minute WALL-CLOCK boundary after (hold end − K6_STORM_AT), which
// depends on when the run happened to start: on 77fdce30 that pushed 25 of
// 100 VUs past the ramp-down, and they never got the iteration that resumes.
function stormFireAt(scenarioStartMs) {
  return scenarioStartMs + (RAMP_S + STORM_AT) * 1000;
}

// The ceiling-search schedule. Each step is a CEILING_RAMP_S ramp to the
// target followed by a CEILING_HOLD_S hold at it; a trailing ramp-down drains
// the sockets the same way capacity drains. HOLD_MS below covers the whole
// search, so every VU holds one connection from its first step to the
// ramp-down and the executor's targets ARE the connection counts.
const CEILING_STEPS = [];
for (let v = CEILING_START; v <= CEILING_MAX; v += CEILING_STEP) {
  CEILING_STEPS.push(v);
}
// K6_CEILING_MAX is a probe target, not a grid offset: at max 250 / step 100
// the loop stops at 200 and the run never probes the number it was asked for.
// Everything downstream (stages, step clock, thresholds, total duration)
// iterates this array, so appending the remainder is the whole fix.
if (CEILING_STEPS[CEILING_STEPS.length - 1] < CEILING_MAX) {
  CEILING_STEPS.push(CEILING_MAX);
}
const CEILING_TOTAL_S = CEILING_STEPS.length * CEILING_PERIOD_S + seconds(RAMP_DOWN);
const CEILING_STAGES = CEILING_STEPS.flatMap((v) => [
  { duration: `${CEILING_RAMP_S}s`, target: v },
  { duration: `${CEILING_HOLD_S}s`, target: v },
]).concat([{ duration: RAMP_DOWN, target: 0 }]);
const TOTAL_S = IS_CEILING
  ? CEILING_TOTAL_S
  : IS_SCALE
    ? SCALE_RUN_S + seconds(RAMP_DOWN)
    : RAMP_S + SUSTAIN_S + seconds(RAMP_DOWN);
const SCALE_STAGES = [
  { duration: `${SCALE_RAMP_S - SCALE_RAMP_SETTLE_S}s`, target: PEAK_VUS },
  { duration: `${SCALE_RUN_S - SCALE_RAMP_S + SCALE_RAMP_SETTLE_S}s`, target: PEAK_VUS },
  { duration: RAMP_DOWN, target: 0 },
];

// A connection is held for the WHOLE run, not for a fixed 25 seconds.
// "100 simultaneous connections" is the claim under test: if each VU closed
// its socket mid-run and re-iterated, the peak would only hold in the gaps
// between iterations, and the number published would be a ceiling nobody
// sustained. Capacity VUs close their own socket at the start of ramp-down;
// other profiles leave whatever is still open to k6 during ramp-down.
const HOLD_MS = TOTAL_S * 1000;

export const options = {
  // k6's default trend stats requested for docs/capacity.md's p99 columns:
  // the threshold engine computes p(99) without putting it in the summary.
  summaryTrendStats: ["avg", "min", "med", "p(95)", "p(99)", "max", "count"],
  scenarios: {
    // BPR-030's profile: ramp to the peak, hold it, then drain.
    websocket_load: {
      executor: "ramping-vus",
      startVUs: 0,
      // Long enough to let a held socket be closed rather than killed; the
      // default would cut the ramp-down short at this hold length.
      gracefulRampDown: "30s",
      gracefulStop: "30s",
      // Capacity: ramp to the peak, hold, drain. Ceiling-search: ramp to
      // each step over CEILING_RAMP_S, hold it CEILING_HOLD_S, then the same
      // drain (CEILING_STAGES).
      stages: IS_CEILING
        ? CEILING_STAGES
        : IS_SCALE
          ? SCALE_STAGES
          : [
              { duration: RAMP, target: PEAK_VUS },
              { duration: SUSTAIN, target: PEAK_VUS },
              { duration: RAMP_DOWN, target: 0 },
            ],
    },
    // The observer runs under operational and ceiling-search, from t=0 so its
    // clock aligns with the run's phases and steps; the uploads scenario only
    // under operational, starting 60 s into the sustain.
    ...(OBS_ON
      ? {
          observer: {
            executor: "constant-vus",
            vus: 1,
            duration: `${TOTAL_S}s`,
            exec: "observerScenario",
          },
        }
      : {}),
    ...(IS_OPERATIONAL
      ? {
          // Ramped in, not started at once: PEAK_VUS logins in one instant
          // is the burst the header describes.
          uploads: {
            executor: "ramping-vus",
            startVUs: 0,
            stages: [
              { duration: `${UPLOAD_RAMP_S}s`, target: PEAK_VUS },
              { duration: `${TOTAL_S - UPLOADS_START_S - UPLOAD_RAMP_S}s`, target: PEAK_VUS },
            ],
            startTime: `${UPLOADS_START_S}s`,
            exec: "uploadsScenario",
            gracefulStop: "30s",
          },
        }
      : {}),
    ...(IS_SCALE
      ? {
          // K fresh password logins, one per VU so each comes from its own
          // address, staggered over K6_SCALE_LOGIN_SPREAD_S inside the VU (see
          // loginBurstScenario). One iteration each: a VU that gives up is
          // counted and done, never a retry loop (B6-10).
          login_burst: {
            executor: "per-vu-iterations",
            vus: SCALE_LOGINS,
            iterations: 1,
            startTime: `${SCALE_LOGIN_AT_S}s`,
            maxDuration: `${SCALE_RUN_S - SCALE_LOGIN_AT_S}s`,
            exec: "loginBurstScenario",
          },
        }
      : {}),
    ...(ROLE_FLIP_ON
      ? {
          // One admin VU through steady, burst and login, and stopped before
          // the herd so the herd's gates stay about the herd. It holds an id
          // in the account pool (the workflow seeds one more user for it).
          role_flip: {
            executor: "constant-vus",
            vus: 1,
            startTime: `${ROLE_FLIP_FROM_S}s`,
            duration: `${ROLE_FLIP_UNTIL_S - ROLE_FLIP_FROM_S}s`,
            exec: "roleFlipScenario",
            gracefulStop: "30s",
          },
        }
      : {}),
  },
  thresholds: {
    // The B6-9 capacity budgets. Under ceiling-search they do not gate the
    // run: the search is EXPECTED to find the step where a budget first
    // breaks, so gating the whole run on them would make every search red
    // the moment it works. The document, not the threshold engine, reads the
    // per-step percentiles; the ceiling run still asserts the run was sane
    // (authed/ready/deliveries below).
    // Nor under scale: its herd is expected to break a run-wide percentile
    // today, so each window is gated on its own (scaleThresholds) and a herd
    // miss can neither fail nor hide the steady result.
    ...(IS_CEILING || IS_SCALE
      ? {}
      : {
          ws_connect_time: ["p(95)<2000"], // 95% connect under 2s
          ws_message_success: ["rate>0.95"], // 95% of sends acked
          // The drill's outage window produces failed connect attempts and
          // error frames that are the drill working, not a defect, so
          // ws_errors does not gate a restart run.
          ...(IS_RESTART ? {} : { ws_errors: ["count<50"] }),
          // docs/capacity.md, "REST login". Tightened from the first
          // qualifying run (measured p95 307 / p99 344 on the constrained
          // leg); bcrypt cost 12 is the floor here, so the headroom left is
          // deliberate and not generous.
          auth_time: ["p(95)<600", "p(99)<1000"],
          // docs/capacity.md, "WebSocket open -> auth_ok received". Tightened
          // from measured p95 13 / p99 29 — the initial budget was 70x the
          // real figure.
          ws_auth_ok_time: ["p(95)<200", "p(99)<500"],
          // docs/capacity.md, "message send -> sender acknowledgement".
          // Tightened from measured p95 57 / p99 83.
          ws_broadcast_latency_ms: ["p(95)<150", "p(99)<300"],
          // docs/capacity.md, "message send -> recipient delivery". Tightened
          // from measured p95 60 / p99 85 over 1.14 million deliveries.
          ws_delivery_latency_ms: ["p(95)<200", "p(99)<400"],
        }),
    // A run where nobody authenticated, went ready, or received anyone
    // else's message is a broken run, no matter how green everything else
    // looks — this is the assertion that was missing when the script drifted
    // off the wire protocol. A percentile over an empty sample passes.
    ws_authed: ["count>0"],
    // Capacity gates the live peak, not "one socket": PEAK_VUS went ready, none
    // dropped (it never resumes), and deliveries reached the fan-out floor.
    ws_ready: [IS_CAPACITY ? `count>=${PEAK_VUS}` : "count>0"],
    ws_deliveries: [IS_CAPACITY ? `count>=${minDeliveries(SUSTAIN_S)}` : "count>0"],
    ...(IS_CAPACITY ? { ws_unexpected_closes: ["count==0"] } : {}),
    // ...and a run where the VUs that logged in did so is not enough on its
    // own. Under a simultaneous login burst the admission budget refuses most
    // of it (4 concurrent bcrypts on the constrained leg), and a VU that gives
    // up never connects — so the percentiles get computed over whoever made it
    // through, and the run is green while measuring the wrong population. This
    // is the gate that was missing when a ceiling run reported 173 sockets
    // against a vus_max of 501 and passed. Refusals are expected and are not
    // gated; a give-up means the measurement is incomplete.
    ...(IS_B6_10 ? { login_giveups: ["count==0"] } : {}),
    // Voice thresholds only exist when the voice leg does: a `count>0` on a
    // deliberately-disabled leg would fail every non-voice run, while a bare
    // p95 over zero samples would pass a run where voice was silently off.
    ...(VOICE_VUS > 0
      ? {
          // Tightened from measured p95 3 ms / p99 4 ms: this is an HMAC JWT
          // and a session lookup, not a network round trip to an SFU. Under
          // the aligned churn this budget does NOT gate (PERF-02 / owner
          // decision Q10): the burst is published unbudgeted, because the
          // 25-way simultaneous rejoin it produces is a harness shape, not a
          // single-join cost. The budget itself is never loosened — spread
          // churn keeps it.
          ...(IS_OPERATIONAL && CHURN_PHASE === "aligned"
            ? {}
            : { voice_join_time: ["p(95)<250", "p(99)<500"] }),
          voice_tokens: ["count>0"],
          voice_vus_joined: [`count>=${VOICE_VUS}`],
          // The churn's cross-VU voice_state delivery only happens when the
          // voice leg does — an operational run without K6_VOICE_CHANNEL_ID
          // has no voice VUs and must not fail on a leg it never ran.
          ...(IS_OPERATIONAL ? { voice_states: ["count>0"] } : {}),
        }
      : {}),
    // Pass-through thresholds (see passThroughThresholds) that only
    // materialize the tagged operational/restart series in the summary.
    ...(IS_OPERATIONAL || IS_RESTART ? passThroughThresholds() : {}),
    // B6-10 operational sanity gates. No latency budgets: the PRD excludes
    // new targets, so these only assert the phase happened and replay
    // integrity held. Under capacity none of these exist.
    ...(IS_OPERATIONAL
      ? {
          // The storm resumed, and on the tier the protocol documents for an
          // in-process gap: the ring (protocol.md:305-315). tier:none means a
          // resume that served no replay at all — a resume that measured the
          // wrong thing; tier:buffer count>0 proves the storm hit the
          // documented tier.
          // The count>0 gates live on the paired counters above — k6 rejects
          // a count threshold on a Trend.
          // The storm is every connection reconnecting, so the gate is the
          // whole cohort, not one survivor. `>=`, not `==`: a socket that
          // dropped for some other reason also resumes, and that is not a
          // failure of the storm.
          ws_resumes: [`count>=${PEAK_VUS}`],
          ws_replay_gap: ["max==0"],
          "ws_replay_source{tier:none}": ["count==0"],
          "ws_replay_source{tier:buffer}": [`count>=${PEAK_VUS}`],
          // Churn and upload admission: empty-sample traps. A percentile over
          // zero samples passes, so every phase asserts it happened.
          // (voice_states lives with the voice thresholds above: it only
          // exists when the voice leg does.)
          upload_admits: ["count>0"],
          upload_refuses: ["count>0"],
          // A 507 STORAGE_LOW_DISK or a 400 says the scenario or the runner is
          // wrong, not the server (the API's oversize answer is 400, not 413 —
          // docs/api.md:238).
          upload_low_disk: ["count==0"],
          upload_oversize: ["count==0"],
          downloads: ["count>0"],
        }
      : {}),
    // B6-10 restart drill. The drill's own gates: the frame reached every
    // connection, the drain sent something (a 30 s drain always does), and
    // no drain send was lost. Every post-restart resume is served tier none
    // — the per-boot seq floor (OC-0210) renumbers the space and the boot
    // marks visibility changed, so buffer/db replay after a restart is
    // fail-closed unreachable — which is why the gate is tier:none, not
    // tier:db. ws_replay_gap measures contiguity AFTER the post-resume
    // rebase; server_restart_lead_ms and restart_resume_time are
    // measurement-only — the PRD excludes new latency budgets.
    ...(IS_RESTART
      ? {
          // Every held connection, not merely one: the frame's contract is
          // that it reaches all of them, and a drill where 3 of 100 heard it
          // measured nothing. Exactly PEAK_VUS — one frame per connection,
          // counted once (restartReceivedAt guards a repeat).
          server_restart_received: [`count==${PEAK_VUS}`],
          ws_replay_gap: ["max==0"],
          "ws_replay_source{tier:none}": ["count>0"],
          sends_during_drain: ["count>0"],
          sends_lost: ["count==0"],
          // Pass-through thresholds (see passThroughThresholds) that only
          // materialize the pre/post-restart series in the summary.
          "ws_delivery_latency_ms{phase:ramp}": ["p(95)>=0"],
          "ws_delivery_latency_ms{phase:pre-restart}": ["p(95)>=0"],
          "ws_delivery_latency_ms{phase:recovery}": ["p(95)>=0"],
          "ws_delivery_latency_ms{phase:post-restart}": ["p(95)>=0"],
          "ws_delivery_latency_ms{phase:ramp-down}": ["p(95)>=0"],
          "ws_broadcast_latency_ms{phase:ramp}": ["p(95)>=0"],
          "ws_broadcast_latency_ms{phase:pre-restart}": ["p(95)>=0"],
          "ws_broadcast_latency_ms{phase:recovery}": ["p(95)>=0"],
          "ws_broadcast_latency_ms{phase:post-restart}": ["p(95)>=0"],
          "ws_broadcast_latency_ms{phase:ramp-down}": ["p(95)>=0"],
          // Validity, not a budget (OC-0446): the drill compares two windows,
          // and the comparison means nothing if either did not carry the
          // workload. A window that stalled, or that the generator never
          // filled, fails here instead of publishing a percentile computed
          // from whatever few frames happened to arrive.
          "ws_deliveries{phase:pre-restart}": [`count>=${minDeliveries(RESTART_AT - RAMP_S)}`],
          "ws_deliveries{phase:post-restart}": [
            `count>=${minDeliveries(RUN_S - RESTART_AT - RESTART_RECOVERY_S)}`,
          ],
        }
      : {}),
    // A cap in config must never be published as the hardware ceiling. Only
    // the max_ws_connections guardrail increments this counter (its one
    // increment site is in ws/serve.go), so count==0 asserts the cap never bound —
    // which is what makes "the search found the server's ceiling" a claim with
    // evidence behind it rather than an assumption. The workflow sets the cap
    // at twice the probe maximum for exactly this check.
    ...(IS_CEILING || IS_SCALE ? { obs_ws_conn_rejects: ["count==0"] } : {}),
    // B6-10 ceiling-search. The steps are informational — no threshold gates
    // any of them, and the capacity budgets (above) are not re-gated here: the
    // document, not the threshold engine, reads the per-step percentiles. The
    // base sanity gates already assert the run was sane; what ceiling adds are
    // pass-through thresholds (p(95)>=0 / count>=0 always hold, and an empty
    // series passes) whose only job is to materialize each step as a
    // first-class series in the summary — k6 collapses tagged samples into the
    // aggregate in handleSummary unless a threshold names the sub-metric.
    ...(IS_CEILING ? ceilingStepThresholds() : {}),
    ...(IS_SCALE ? scaleThresholds() : {}),
  },
}; // envelope wraps a client->server frame in the protocol's outer shape.

// --- ceiling-search step clock ----------------------------------------------

// The run anchor is the executor's own start time. Module scope in k6 is
// per VU, so a `let runStart` set on first use would be each VU's FIRST
// ITERATION, and a VU that joins at step 300 would tag the rest of its run
// two steps low. Both ceiling scenarios (websocket_load and observer) start
// at t=0, so their scenario start times are the same anchor.
function runElapsedS() {
  return (Date.now() - exec.scenario.startTime) / 1000;
}
function runStep() {
  const i = Math.floor(runElapsedS() / CEILING_PERIOD_S);
  return CEILING_STEPS[Math.min(Math.max(i, 0), CEILING_STEPS.length - 1)];
}
function inStepRamp() {
  return runElapsedS() % CEILING_PERIOD_S < CEILING_RAMP_S;
}
// Sample tags for the current step, or undefined outside ceiling-search:
// passing undefined tags to add() leaves the sample untagged, which is what
// the capacity profile wants. Connection-establishment samples (connect,
// login, auth_ok, the connection count) belong to the step whose ramp opened
// them; with holdOnly the delivery and acknowledgement trends tag the ramp-in
// as step=<n>-ramp instead, so a step's published p95/p99 is the 60 s it was
// held at that count and not the 30 s of bcrypt that got it there.
function stepTags(holdOnly) {
  if (!IS_CEILING) return undefined;
  const v = runStep();
  return { step: holdOnly && inStepRamp() ? `${v}-ramp` : String(v) };
}

// restartPhase names the window a sample landed in, from the run clock.
// Time-based rather than resume-based (OC-0446): "has this connection
// resumed?" is true for every sample taken after the stop, including those
// taken while the rest of the cohort was still reconnecting, so it cannot
// separate the outage from the steady state that follows it. A sample's own
// clock can, and the boundaries it compares against are the ones the caller
// scheduled.
//
// The run is RAMP_S + SUSTAIN_S + RAMP_DOWN, so the steady windows end at
// RUN_S, NOT at the end of the run: the trailing ramp-down is still draining
// PEAK_VUS to zero, and tagging that as post-restart would fold a falling
// population into the percentile the pre-restart window is compared against
// (Codex P2 on #1629). It gets its own phase, exactly like the ramp.
function restartPhaseAt(t) {
  if (t < RAMP_S) return "ramp";
  if (t < RESTART_AT) return "pre-restart";
  if (t < RESTART_AT + RESTART_RECOVERY_S) return "recovery";
  if (t < RUN_S) return "post-restart";
  return "ramp-down";
}

function restartPhase() {
  return restartPhaseAt(runElapsedS());
}

// Restart-drill phase tags, so the document can say whether a missed budget
// was the drained server, the outage and its reconnects, or the rebooted
// server holding the same load.
function restartTags() {
  return IS_RESTART ? { phase: restartPhase() } : undefined;
}

// --- scale clock ------------------------------------------------------------

// The window a sample landed in, [start, end) seconds on the scenario clock.
function scalePhaseAt(t) {
  for (let i = SCALE_PHASES.length - 1; i > 0; i--) {
    if (t >= SCALE_BOUNDS[i]) return SCALE_PHASES[i];
  }
  return SCALE_PHASES[0];
}

// A scenario with a startTime reports its OWN start as exec.scenario.startTime,
// so the login-burst VUs add their offset to share the run clock.
let vuScaleOffsetS = 0;
function scaleTags() {
  return IS_SCALE ? { phase: scalePhaseAt(runElapsedS() + vuScaleOffsetS) } : undefined;
}

// Each VU's slot inside the herd spread, and inside the presence period:
// (vu - 1) % N spreads the WebSocket cohort evenly whichever ids it holds.
function herdOffsetMs(vu) {
  return Math.round((((vu - 1) % PEAK_VUS) * SCALE_HERD_SPREAD_S * 1000) / PEAK_VUS);
}
function presencePhaseMs(vu) {
  return Math.round((((vu - 1) % PEAK_VUS) * SCALE_PRESENCE_MS) / PEAK_VUS);
}
function herdStartMs() {
  return exec.scenario.startTime + SCALE_HERD_AT_S * 1000;
}

// The scale gates: the existing budgets on the windows they describe, and the
// herd and login-burst budgets of owner decision D3 (2026-09-30). The
// pass-through keys (see ceilingStepThresholds) come first so a real gate on
// the same key replaces them; every window's p50/p95/p99 and counts reach
// k6-summary.json either way.
function scaleThresholds() {
  const out = {};
  const stats = ["med>=0", "p(95)>=0", "p(99)>=0"];
  const trends = [
    "ws_broadcast_latency_ms",
    "ws_delivery_latency_ms",
    "ws_connect_time",
    "ws_auth_ok_time",
    "ws_ready_time",
    "auth_time",
  ];
  const counters = [
    "obs_db_writer_wait_count",
    "obs_db_writer_wait_seconds",
    "obs_db_reader_wait_count",
    "obs_db_reader_wait_seconds",
    "obs_ws_conn_rejects",
    "obs_topic_sheds",
    "ws_messages_sent",
    "ws_deliveries",
    "ws_connections",
    "herd_drops",
    "auth_rate_limited",
    "auth_admission_refused",
  ];
  for (const p of SCALE_PHASES) {
    for (const t of trends) out[`${t}{phase:${p}}`] = stats;
    for (const c of counters) out[`${c}{phase:${p}}`] = ["count>=0"];
    for (const k of ["queue_disconnects", "high_fallbacks", "low_drops"]) {
      out[`obs_backpressure{phase:${p},kind:${k}}`] = ["count>=0"];
    }
    out[`obs_population{phase:${p}}`] = ["min>=0"];
    out[`ws_message_success{phase:${p}}`] = ["rate>=0"];
  }
  if (ROLE_FLIP_ON) {
    // Recorded, not gated (WP 4.4a): the baseline is read before and after the
    // refresh worker. Pass-through keys put every window's figures in the
    // summary; the two gates below are validity only.
    for (const p of SCALE_PHASES) {
      for (const t of ["role_patch_time", "user_role_patch_time"]) {
        out[`${t}{phase:${p}}`] = stats;
      }
      out[`obs_broadcast_drops{phase:${p}}`] = ["count>=0"];
      for (const t of ["obs_dispatch_lag_p99_ms", "obs_dispatch_lag_max_ms"]) {
        out[`${t}{phase:${p}}`] = ["value>=0"];
      }
    }
    out.role_patches = ["count>=1"];
    out.role_flip_errors = ["count==0"];
  }
  const steady = scaleMinSamples(SCALE_STEADY_S, SCALE_SEND_MS);
  const burst = scaleMinSamples(SCALE_BURST_S, SCALE_BURST_SEND_MS);
  return {
    ...out,
    // (a) steady: the published budgets. Its connections open during the
    // ramp, so auth_ok is read there; the population must hold all window.
    "ws_broadcast_latency_ms{phase:steady}": ["p(95)<150", "p(99)<300", "med>=0"],
    "ws_delivery_latency_ms{phase:steady}": ["p(95)<200", "p(99)<400", "med>=0"],
    "ws_auth_ok_time{phase:ramp}": ["p(95)<200", "p(99)<500", "med>=0"],
    "ws_connect_time{phase:ramp}": ["p(95)<2000", "med>=0", "p(99)>=0"],
    "obs_population{phase:steady}": [`min>=${PEAK_VUS}`],
    "ws_message_success{phase:steady}": ["rate>0.95"],
    // Validity, not a budget (OC-0446): a window that did not carry its
    // planned load publishes a percentile over whatever few samples arrived.
    "ws_messages_sent{phase:steady}": [`count>=${steady.sends}`],
    "ws_deliveries{phase:steady}": [`count>=${steady.deliveries}`],
    // (b) burst minute: the same p95 budgets at the raised rate.
    "ws_broadcast_latency_ms{phase:burst}": ["p(95)<150", "med>=0", "p(99)>=0"],
    "ws_delivery_latency_ms{phase:burst}": ["p(95)<200", "med>=0", "p(99)>=0"],
    "ws_message_success{phase:burst}": ["rate>0.95"],
    "ws_messages_sent{phase:burst}": [`count>=${burst.sends}`],
    "ws_deliveries{phase:burst}": [`count>=${burst.deliveries}`],
    // (c) herd (D3): every VU ready within 30 s of the herd's start, the
    // per-connection ready p95 within 5 s, and no backpressure kick.
    herd_ready_at_ms: ["max<=30000"],
    herd_readies: [`count>=${PEAK_VUS}`],
    "ws_ready_time{phase:herd}": ["p(95)<=5000", "med>=0", "p(99)>=0"],
    "ws_connect_time{phase:herd}": ["p(95)<2000", "med>=0", "p(99)>=0"],
    "obs_backpressure{phase:herd,kind:queue_disconnects}": ["count==0"],
    // (d) login burst (D3): no user-visible failure, everyone in within 70 s.
    login_burst_giveups: ["count==0"],
    login_burst_ok: [`count>=${SCALE_LOGINS}`],
    login_burst_time: ["max<=70000"],
    // Reported, not gated: in a rush the successful attempt's time is queue
    // wait, bounded by the password-hash rate of 2 vCPU (about 8 a second), so
    // the user-facing budget is login_burst_time above (owner decision, 2026-11-21).
    "auth_time{phase:login}": ["med>=0", "p(95)>=0", "p(99)>=0"],
  };
}

// A deliberately loose floor on a send window's samples, as minDeliveries:
// 30% of the planned sends, and of their deliveries to the smallest channel's
// other members.
function scaleMinSamples(durationS, sendMs) {
  const sends = ((PEAK_VUS * SCALE_ACTIVE_PERMILLE) / 1000) * (1000 / sendMs) * durationS;
  const recipients = Math.floor(PEAK_VUS / CHANNEL_IDS.length) - 1;
  return {
    sends: Math.max(1, Math.floor(sends * 0.3)),
    deliveries: Math.max(1, Math.floor(sends * recipients * 0.3)),
  };
}

// The pass-through thresholds, one per (metric, step) pair.
function ceilingStepThresholds() {
  const trends = [
    "ws_connect_time",
    "ws_auth_ok_time",
    "auth_time",
    "ws_broadcast_latency_ms",
    "ws_delivery_latency_ms",
  ];
  // ws_connections belongs here for the same reason as the writer-wait pair —
  // it is the step's arrivals, i.e. how many sockets that step's ramp opened.
  // The population the step actually HELD is obs_connected_users, the server's
  // own count, because sockets opened by an earlier step are still up.
  // A step whose population fell short of its label is generator-limited, and
  // the table has to be able to say so.
  const counters = ["obs_db_writer_wait_count", "obs_db_writer_wait_seconds", "ws_connections"];
  const out = {};
  for (const v of CEILING_STEPS) {
    for (const t of trends) out[`${t}{step:${v}}`] = ["p(95)>=0"];
    for (const c of counters) out[`${c}{step:${v}}`] = ["count>=0"];
    // A Gauge aggregates as value; informational like every step key here.
    out[`obs_connected_users{step:${v}}`] = ["value>=0"];
    for (const channel of CHANNEL_IDS) {
      out[`ws_messages_sent{step:${v},channel:${channel}}`] = ["count>=0"];
    }
  }
  return out;
}

// The operational/restart pass-through thresholds, the same trick as
// ceilingStepThresholds(): k6 collapses a tagged sample into its parent metric
// in handleSummary unless a threshold names the sub-metric, and docs/capacity.md
// quotes every series below. count>=0 (Counter), value>=0 (Gauge) and
// p(95)>=0 (Trend) always hold, and an empty series passes — these gate
// nothing, they only make the sub-metric exist in k6-summary.json. Spread
// BEFORE the real gates so a real threshold on the same key wins.
function passThroughThresholds() {
  const out = {};
  const tiers = ["buffer", "db", "none"];
  for (const t of tiers) out[`ws_replay_source{tier:${t}}`] = ["count>=0"];
  const perPhase = [
    "obs_db_writer_wait_count",
    "obs_db_writer_wait_seconds",
    "obs_db_reader_wait_count",
    "obs_db_reader_wait_seconds",
    "obs_ws_conn_rejects",
  ];
  if (IS_RESTART) {
    for (const o of ["acked", "errored", "unanswered"]) {
      out[`sends_during_drain{outcome:${o}}`] = ["count>=0"];
    }
    // The restart drill runs the observer too, and its per-phase writer-wait
    // and reader-wait deltas are the evidence that says what the stop cost.
    // Those samples are tagged with the RESTART phases (see obsPhase), so the
    // keys have to name those — the operational PHASES below would materialize
    // series this run never produces and collapse the ones it does.
    for (const p of RESTART_PHASES) {
      for (const c of perPhase) out[`${c}{phase:${p}}`] = ["count>=0"];
    }
    return out;
  }
  for (const p of PHASES) {
    for (const c of perPhase) out[`${c}{phase:${p}}`] = ["count>=0"];
    // The one Gauge among the observer's metrics; a Gauge aggregates as value.
    out[`obs_upload_storage_used_mb{phase:${p}}`] = ["value>=0"];
    // The per-phase acknowledgement/delivery series (operationalTags). The
    // run-wide budgets above stay the gate; these only materialize. p(99) as
    // well as p(95): the operational ack tail is the published concern
    // (capacity.md), and a sub-metric only reaches the summary when a
    // threshold names the stat.
    out[`ws_broadcast_latency_ms{phase:${p}}`] = ["p(95)>=0", "p(99)>=0"];
    out[`ws_delivery_latency_ms{phase:${p}}`] = ["p(95)>=0", "p(99)>=0"];
  }
  // Tier and backpressure come in two shapes: the run total per tier/kind,
  // and the per-phase delta (a sub-metric key takes several comma-separated
  // tags, and a sample matches a key whose tags are a subset of its own, so
  // the same sample feeds both). The per-phase pair is what the storm row
  // publishes; the totals stay because the tier split is also a run figure.
  const reconnectTiers = ["buffer", "db", "full"];
  const kinds = ["queue_disconnects", "high_fallbacks", "low_drops"];
  for (const t of reconnectTiers) out[`obs_reconnect_tier{tier:${t}}`] = ["count>=0"];
  for (const k of kinds) out[`obs_backpressure{kind:${k}}`] = ["count>=0"];
  for (const p of PHASES) {
    for (const t of reconnectTiers) out[`obs_reconnect_tier{phase:${p},tier:${t}}`] = ["count>=0"];
    for (const k of kinds) out[`obs_backpressure{phase:${p},kind:${k}}`] = ["count>=0"];
  }
  return out;
}

// A chat_send client_message_id: exactly "<13-digit ms>:<lowercase UUID v4>"
// (docs/protocol.md, chat_send). Uniqueness is all the server needs of it;
// crypto is k6's global WebCrypto.
function clientMessageId() {
  return `${Date.now()}:${crypto.randomUUID()}`;
}

// envelope wraps a client->server frame in the protocol's outer shape.
function envelope(type, payload) {
  return JSON.stringify({ type: type, payload: payload });
}

// sentAt / sentBy read the send timestamp and sender back out of a
// chat_message's content.
//
// The timestamp rides in the content rather than in client_message_id because
// that field is validated to exactly 50 characters of
// "<13-digit ms>:<lowercase UUID v4>" (service/message_delivery.go), and every
// keyed send also commits a delivery-receipt row — a second code path under
// measurement for free. Content is echoed verbatim by the broadcast
// (docs/protocol.md, chat_message) and sanitisation leaves "t=1757..." alone.
//
// Every VU shares one k6 process and one wall clock, so a timestamp written by
// VU 7 is directly comparable in VU 52.
const SENT_AT = /\bt=(\d{13})\b/;
const SENT_BY = /\bv=(\d+)\b/;
function sentAt(content) {
  const t = SENT_AT.exec(content || "");
  return t ? parseInt(t[1]) : 0;
}
function sentBy(content) {
  const v = SENT_BY.exec(content || "");
  return v ? parseInt(v[1]) : 0;
}

// How many times authenticate() will re-attempt one login before giving up,
// and so the ceiling on how long a VU can spend getting a token. Sized against
// the constrained leg's admission budget (4 concurrent bcrypts at cost 12 ≈ 16
// admissions/s), not against the budget itself — the budget is the server's
// and does not move for a test. Twelve attempts with the backoff below span
// ~45 s.
const LOGIN_ATTEMPTS = 12;

// The app's own busy retry (Client loginShared.ts, loginFormSubmit.ts): an
// AUTH_BUSY refusal waits the larger of Retry-After and 15 s, plus up to 1 s of
// jitter clipped to the budget, until that wait (before jitter) would overrun
// 70 s from the first attempt. The login burst uses it, because its give-up
// count stands for people who saw the sign-in fail, and the app does not stop
// after 12 attempts.
const APP_RETRY_BUDGET_MS = 70000;
const APP_MIN_RETRY_MS = 15000;
const APP_RETRY_JITTER_MS = 1000;

// The app's wait before its next attempt, or null when the app would give up.
function appRetryWaitMs(res, deadline) {
  const hinted = parseInt(res.headers["Retry-After"] || "0", 10);
  const minWait = Math.max(Number.isFinite(hinted) ? hinted * 1000 : 0, APP_MIN_RETRY_MS);
  const left = deadline - Date.now();
  if (minWait > left) return null;
  return Math.min(minWait + Math.random() * APP_RETRY_JITTER_MS, left);
}

// Login and get session token.
//
// The retry lives here rather than in the callers, because there are two of
// them (the WebSocket loop and the uploads scenario) and a refusal has to be
// handled identically in both. This is the bug that invalidated B6-10's first
// three runs: an unbounded `sleep(1); return` at a call site means ONE
// transient 429 converts that VU into a permanent ~1/s login-hammering loop,
// and the loop is self-sustaining — every retry is refused because every other
// stuck VU is retrying too — so it never recovers on its own.
//
// The artifact counts bear it out. Refusals arrive at a *steady* 24.78/s in the
// operational run and ~224/s in the ceiling run, which is a stuck population,
// not a startup burst. In the operational run the WebSocket side was intact
// (ws_connections and ws_authed both 200 against 100 WS VUs, i.e. every VU
// connected and the storm reconnected each one) — the refusals came from a
// minority of the 100 uploads VUs. In the ceiling run they came from the
// majority: 173 sockets opened against a vus_max of 501, and the run passed
// anyway, because nothing asserted that the VUs had got on the wire.
//
// appRetry follows the app's schedule above instead of the bounded one.
function authenticate(username, extraHeaders, appRetry = false) {
  const deadline = Date.now() + APP_RETRY_BUDGET_MS;
  for (let attempt = 0; appRetry || attempt < LOGIN_ATTEMPTS; attempt++) {
    const start = Date.now();
    const res = http.post(
      `${HTTP_URL}/api/v1/auth/login`,
      JSON.stringify({ username, password: PASSWORD }),
      { headers: { "Content-Type": "application/json", ...extraHeaders } },
    );

    // Capacity is B6-9's login verbatim: one attempt, timed whatever the
    // outcome, any non-200 (429 included) one ws_error, plain return — the
    // caller's sleep(1) follows. Everything below this line is B6-10's.
    if (!IS_B6_10) {
      authTime.add(Date.now() - start);
      if (res.status !== 200) {
        wsErrors.add(1);
        return null;
      }
      return JSON.parse(res.body).token;
    }

    // A 429 is the server shedding load on purpose, and it is retryable — the
    // admission queue drains a slot every ~250 ms. It is NOT a ws_error:
    // that counter backs the published "0 WebSocket errors" claim, and a run
    // that counted refusals there published a defect that did not exist while
    // hiding the one that did (VUs that never connected).
    if (res.status === 429) {
      // The body's code draws the distinction this split exists for; a body
      // that is not the JSON error shape counts as the per-IP refusal.
      let code = null;
      try {
        code = res.json("error");
      } catch {
        code = null;
      }
      if (code === "AUTH_BUSY") authAdmissionRefused.add(1, scaleTags());
      else authRateLimited.add(1, scaleTags());
      if (appRetry) {
        // The app retries only the admission refusal; anything else is shown.
        const wait = code === "AUTH_BUSY" ? appRetryWaitMs(res, deadline) : null;
        if (wait === null) return null;
        sleep(wait / 1000);
        continue;
      }
      // Backoff, so the retries of many stuck VUs de-synchronise instead of
      // arriving in lockstep and re-colliding on the same slots.
      if (attempt < LOGIN_ATTEMPTS - 1) sleep(1 + attempt * 0.5);
      continue;
    }
    if (res.status !== 200) {
      // Counted whatever happens next: a failed login attempt is a real error
      // and the published "0 WebSocket errors" claim has to see it.
      wsErrors.add(1);
      // A transport failure (k6 reports status 0) or a 5xx is transient, and
      // one of them cost the self_signed operational leg on eb344cc8 its run:
      // zero 429s all run, one login answered non-200, and this function gave
      // up on the first attempt — one VU of a hundred took login_giveups to 1
      // and the whole run red. A refusal the server MEANT (400/401/403) is not
      // retryable and still returns at once.
      if ((res.status === 0 || res.status >= 500) && attempt < LOGIN_ATTEMPTS - 1) {
        sleep(1 + attempt * 0.5);
        continue;
      }
      return null;
    }

    // Timed on success only. A refusal returns in ~0 ms, so timing every
    // attempt would drag the auth_time percentiles down and flatter the budget
    // — and "REST login" means a login, not an attempt.
    authTime.add(Date.now() - start, stepTags() ?? scaleTags());

    return JSON.parse(res.body).token;
  }
  return null;
} // Per-VU state. Module scope in k6 is per-VU and persists across
// iterations — the resume path relies on this: when a socket ends, the next
// iteration of the same VU reconnects with the state it kept.
let vuToken = null; // stored session token (a resume does not re-login)
let vuLastSeq = 0; // highest seq this VU has seen on any connection
let vuHoldEnd = 0; // wall-clock ms when this VU's first connection ends
let vuStormDone = false; // the storm already fired for this VU
// Scale herd: this VU's socket has been dropped for the herd, and it has
// since reached `ready` again.
let vuHerdDropped = false;
let vuHerdReady = false;
let vuLastTypingAt = 0; // scale: typing is throttled like the client's
let vuPresence = "online"; // scale: the status the next flip leaves
// The phase (ms offset within the period) each periodic client timer took on
// this VU's FIRST connection — see phasedInterval.
const vuTimerPhase = {};

// phasedInterval is setInterval whose ticks keep the phase the VU's first
// connection established, across reconnects. The storm reopens every socket
// in the same instant, and a plain setInterval started from that instant
// would have all 100 users press Enter in the same few milliseconds every
// SEND_INTERVAL_MS for the rest of the run — a metronome no population
// produces, and one that queues N simultaneous sends behind the single
// SQLite writer (OC-0445: ack p95 went from ~50 ms to ~600 ms at the storm
// and stayed there, at unchanged throughput and an unchanged 0.4 ms per
// write). A reconnect changes when a user is connected, not when they type,
// so the timer re-anchors on its original phase instead.
//
// K6_SEND_PHASE=aligned pins every VU's send phase to 0 on the epoch grid
// instead, so all connected users send in the same instant each period: the
// deliberate burst OC-0454 measures, not a population shape.
function phasedInterval(socket, name, periodMs, fn) {
  const now = Date.now();
  if (!(name in vuTimerPhase)) {
    if (name !== "send" || SEND_PHASE !== "aligned") {
      vuTimerPhase[name] = now % periodMs;
      socket.setInterval(fn, periodMs);
      return;
    }
    vuTimerPhase[name] = 0;
  }
  const delay = (((vuTimerPhase[name] - now) % periodMs) + periodMs) % periodMs;
  socket.setTimeout(function () {
    fn();
    socket.setInterval(fn, periodMs);
  }, delay);
}
let vuVoiceCounted = false; // this VU already counted into voice_vus_joined
let vuInVoice = false; // this VU believes it holds a voice session
// Restart drill: contents of this VU's drain sends that got neither an ack
// nor an error before the socket closed. VU scope on purpose — the socket
// they were sent on is gone, and the check happens on the next iteration.
let vuDrainUnanswered = [];

// After the restart, is every unanswered drain send in the channel history?
// The post-restart resume is a full re-sync (tier none), so no replay will
// ever show them; the persisted history is the only place a message that
// was sent-but-never-acked can be found. Pages back through
// GET /api/v1/channels/{id}/messages until the oldest message on the page
// predates the drain (every content carries its send time as t=<ms>), then
// anything still unseen is a lost message.
function accountForDrainSends(token) {
  const unseen = vuDrainUnanswered.slice();
  const oldest = Math.min(...unseen.map(sentAt));
  let before = 0;
  for (let page = 0; page < 50 && unseen.length; page++) {
    const q = `limit=100${before ? `&before=${before}` : ""}`;
    const res = http.get(`${HTTP_URL}/api/v1/channels/${VU_CHANNEL_ID}/messages?${q}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (res.status !== 200) {
      // The first post-drain iteration usually lands while the server is
      // still booting: an unreadable history says nothing about loss, so
      // keep the list and check again on the next iteration.
      wsErrors.add(1);
      return;
    }
    const msgs = res.json("messages") || [];
    if (!msgs.length) break;
    for (const m of msgs) {
      const at = unseen.indexOf(m.content);
      if (at !== -1) unseen.splice(at, 1);
    }
    const last = msgs[msgs.length - 1];
    if (sentAt(last.content) && sentAt(last.content) < oldest) break;
    before = last.id;
  }
  vuDrainUnanswered = [];
  sendsLost.add(unseen.length);
}

export default function () {
  const vuId = __VU;
  const username = `${USERNAME_PREFIX}${vuId}`;
  // The first VOICE_VUS WebSocket VUs join voice; the observer, when on,
  // holds one of the low ids, so the cut-off makes room for it.
  const joinsVoice = VOICE_VUS > 0 && vuId <= VOICE_VUS + OBS_VUS;

  // A resume is any connection opened after this VU has seen a seq — i.e.
  // every storm reconnect. Capacity never resumes: vuLastSeq stays 0.
  const resumed = RESUMES_ON && vuLastSeq > 0;

  // Resume iterations reuse the stored token (no re-login on resume). Under
  // scale the first one is the token minted at seeding, when there is one.
  let token = vuToken || (SCALE_TOKENS && SCALE_TOKENS[vuId - 1]) || null;
  if (!token) {
    token = authenticate(username, scaleHeaders(vuId));
    if (!token) {
      // Give up loudly, then sit the run out. The threshold on login_giveups
      // fails the run, because every number in it was measured over a
      // population missing this VU; returning here would start the next
      // iteration at once and turn one give-up into a login loop for the
      // rest of the run (1758 give-ups from 500 VUs, second dispatch).
      // Capacity keeps B6-9's one-second retry loop instead.
      loginGiveUps?.add(1);
      sleep(IS_B6_10 ? TOTAL_S : 1);
      return;
    }
    vuToken = token;
  }

  if (IS_RESTART && vuDrainUnanswered.length) {
    accountForDrainSends(token);
  }

  // Scale herd: a VU that is dialling when its slot passes (kicked, or late)
  // joins the herd with this dial. Until it is ready again, every dial is a
  // herd redial.
  const herdDropAt = herdStartMs() + herdOffsetMs(vuId);
  if (IS_SCALE && !vuHerdDropped && Date.now() >= herdDropAt) vuHerdDropped = true;
  const herdConn = IS_SCALE && vuHerdDropped && !vuHerdReady;

  const connectStart = Date.now();
  const connectParams = IS_SCALE ? { headers: scaleHeaders(vuId) } : null;
  const res = ws.connect(WS_URL, connectParams, function (socket) {
    const openAt = Date.now();
    wsConnectTime.add(openAt - connectStart, stepTags() ?? scaleTags());
    // One ARRIVAL, tagged with the step whose ramp opened it — not the
    // population the step held: a socket opened at step 100 is still up at
    // step 300 and is counted by neither. Arrivals are what says whether a
    // step's VUs got on the wire at all (a step where most never got a token
    // is otherwise indistinguishable from one that connected and degraded —
    // how a contaminated ceiling run passed); the population each step held
    // is obs_connected_users, read from the server. Untagged on capacity
    // (stepTags() is undefined there, and k6 leaves an undefined tag off).
    wsConnections.add(1, stepTags() ?? scaleTags());

    let authed = false;
    let ready = false;
    let selfClosed = false; // this script closed the socket (not a drop)
    let msgCount = 0;
    let voiceJoinSent = 0;
    let pendingSends = {}; // send-id -> Date.now() at send
    // Restart-drill per-connection state.
    let restartReceivedAt = 0; // Date.now() when server_restart arrived
    let drainPending = {}; // send-id -> content, sent after the frame
    // Per-connection resume bookkeeping.
    const resumedConn = resumed;
    let resumeStartedAt = 0;
    let resumeGap = 0;
    let gapRecorded = false;
    // Post-restart the server's per-boot seq floor (OC-0210) renumbers the
    // sequence space and the boot marks visibility changed, so every
    // post-restart resume is served tier none (full re-sync). The client
    // rebases: the first sequenced frame after such a resume anchors
    // contiguity, and the gap metric only counts skips from there on.
    let rebasing = false;

    let closeIn;
    if (resumedConn) {
      // A resumed connection holds until the ORIGINAL hold end: the VU
      // re-enters the same hold it never left, it just changed sockets.
      closeIn = Math.max(30000, vuHoldEnd - openAt);
    } else {
      vuHoldEnd = openAt + HOLD_MS;
      closeIn = HOLD_MS;
      if (IS_CAPACITY) {
        // Capacity holds to the start of ramp-down, not the end of the run:
        // a VU that ramped in late would otherwise still own its socket when
        // k6 tears it down, and that teardown reads as an unexpected close.
        const rampDownAt = exec.scenario.startTime + (RAMP_S + SUSTAIN_S) * 1000;
        closeIn = Math.max(1, Math.min(HOLD_MS, rampDownAt - 1000 - openAt));
        vuHoldEnd = openAt + closeIn;
      }
    }

    // First frame must be the auth envelope (serve_auth.go). The clock for
    // ws_auth_ok_time starts here, after the socket is open.
    const authSentAt = Date.now();
    if (resumedConn) {
      // Resume (protocol.md:141,150): last_seq replays everything this VU
      // has not seen; active_channel_id keeps the channel subscribed across
      // the auth_ok round trip — without it the protocol documents a
      // broadcast gap between auth_ok and channel_focus.
      socket.send(
        envelope("auth", {
          token: token,
          last_seq: vuLastSeq,
          active_channel_id: VU_CHANNEL_ID,
          epoch: PROTOCOL_EPOCH,
          features: CLIENT_FEATURES,
        }),
      );
      resumeStartedAt = Date.now();
    } else {
      socket.send(
        envelope("auth", { token: token, epoch: PROTOCOL_EPOCH, features: CLIENT_FEATURES }),
      );
    }

    socket.on("message", function (msg) {
      try {
        const data = JSON.parse(msg);

        // Track the highest seq on any sequenced frame (the resuming
        // profiles only; capacity never tracks and never resumes). A resumed connection
        // checks contiguity against its stored last_seq: every skipped seq
        // is a lost frame — a defect, not a latency number. A seq at or
        // below vuLastSeq is replay overlap — already accounted, ignored.
        if (RESUMES_ON && typeof data.seq === "number" && data.seq > 0) {
          if (rebasing) {
            // New numbering: anchor on the first sequenced frame after the
            // full re-sync; the renumbering itself is not a lost frame.
            vuLastSeq = data.seq;
            rebasing = false;
          } else if (data.seq > vuLastSeq) {
            if (resumedConn) resumeGap += data.seq - vuLastSeq - 1;
            vuLastSeq = data.seq;
          }
        }

        switch (data.type) {
          case "auth_ok":
            authed = true;
            wsAuthed.add(1);
            if (resumedConn) {
              wsResumes.add(1);
              wsResumeTime.add(Date.now() - resumeStartedAt);
              // Which tier served the resume (protocol.md:192).
              const tier = (data.payload && data.payload.replay_source) || "none";
              wsReplaySource.add(1, { tier: tier });
              // Post-restart, the per-boot seq floor renumbered the space and
              // the boot marks visibility changed, so tier none is the
              // designed post-restart resume (full re-sync); the client
              // rebases its seq anchor (internal/app/persistence.go:105,
              // OC-0210).
              if (IS_RESTART && tier === "none") {
                rebasing = true;
              }
              // channel_focus after auth_ok is idempotent (protocol.md:160).
              socket.send(envelope("channel_focus", { channel_id: VU_CHANNEL_ID }));
              if (IS_RESTART) {
                restartResumeTime.add(Date.now() - resumeStartedAt);
              }
            } else {
              wsAuthOkTime.add(Date.now() - authSentAt, stepTags() ?? scaleTags());
            }
            break;
          case "auth_error":
            wsErrors.add(1);
            selfClosed = true;
            socket.close();
            break;
          case "ready":
            ready = true;
            wsReady.add(1);
            if (IS_SCALE) {
              wsReadyTime.add(Date.now() - connectStart, scaleTags());
              if (herdConn) {
                herdReadies.add(1);
                herdReadyAt.add(Date.now() - herdStartMs());
                vuHerdReady = true;
              }
            }
            // The channel subscription comes from this round trip: before it
            // completes, nothing broadcast to the channel reaches this
            // connection at all (docs/protocol.md, active_channel_id).
            socket.send(envelope("channel_focus", { channel_id: VU_CHANNEL_ID }));
            if (joinsVoice && !IS_OPERATIONAL) {
              // Capacity joins once on ready, as B6-9. Under operational the
              // churn timer owns every join, so all joins land on the per-VU
              // churn grid (churnOffsetMs) that voice_state_delivery_ms reads.
              voiceJoinSent = Date.now();
              socket.send(envelope("voice_join", { channel_id: VOICE_CHANNEL_ID }));
            }
            break;
          case "chat_send_ok":
            wsAcks.add(1);
            wsMessageRate.add(true, scaleTags());
            if (data.id && pendingSends[data.id]) {
              broadcastLatency.add(
                Date.now() - pendingSends[data.id],
                stepTags(true) ?? restartTags() ?? operationalTags() ?? scaleTags(),
              );
              delete pendingSends[data.id];
            }
            if (IS_RESTART && data.id && drainPending[data.id]) {
              drainSends.add(1, { outcome: "acked" });
              delete drainPending[data.id];
            }
            break;
          case "chat_message": {
            // Recipient delivery. A sender also receives its own broadcast,
            // and timing that would measure the sender's round trip a second
            // time — the budget says recipient, so own echoes are skipped.
            // The <30 s gate keeps replayed frames out of the live-delivery
            // metrics: replay carries old embedded timestamps, live delivery
            // is always well under 30 s (inert in capacity, which never
            // replays).
            const content = data.payload && data.payload.content;
            const from = sentBy(content);
            const at = sentAt(content);
            if (at && from && from !== vuId && Date.now() - at < 30 * 1000) {
              deliveryLatency.add(
                Date.now() - at,
                stepTags(true) ?? restartTags() ?? operationalTags() ?? scaleTags(),
              );
              deliveries.add(1, restartTags() ?? scaleTags());
            }
            break;
          }
          case "voice_state": {
            // Sequenced voice_state broadcast (protocol.md:1323). The
            // measurement is operational-only; capacity falls through and
            // ignores the frame, as B6-9 did.
            if (IS_OPERATIONAL && typeof data.seq === "number") {
              const uname = data.payload && data.payload.username;
              // Every join is a churn-tick join. The sender's tick sits on
              // its own grid: at offset churnOffsetMs(vuId) within every
              // CHURN_MS period (0 for every VU under aligned, so the grid is
              // the epoch grid). A voice_state from ANOTHER user at receipt
              // time R was broadcast by that user's most recent tick, at
              // O + floor((R - O) / CHURN_MS) * CHURN_MS, so R minus that is
              // the delivery time. The < CHURN_MS/2 gate only accepts frames
              // that attribute to the right tick unambiguously.
              const senderVu = voiceVuIdFromUsername(uname);
              if (senderVu !== null && uname !== username) {
                const r = Date.now();
                const offset = churnOffsetMs(senderVu);
                const boundary = offset + Math.floor((r - offset) / CHURN_MS) * CHURN_MS;
                const delta = r - boundary;
                if (delta < CHURN_MS / 2) {
                  voiceStates.add(1);
                  voiceStateDelivery.add(delta);
                }
              }
            }
            break;
          }
          case "voice_token":
            // voice_join's first reply (docs/protocol.md, reply order 1-4).
            // This is the OwnCord half of the voice-join budget: session
            // admission plus the LiveKit JWT, with no SFU connect in it.
            if (voiceJoinSent) {
              voiceJoinTime.add(Date.now() - voiceJoinSent);
              voiceJoinSent = 0;
            }
            voiceTokens.add(1);
            // joinsVoice, not vuId <= VOICE_VUS: the observer holds any one id
            // (see OBS_VUS), so the joining ws VUs are not always the first ones.
            if (!vuVoiceCounted) {
              vuVoiceCounted = true;
              voiceVUsJoined.add(1);
            }
            break;
          case "server_restart":
            // Sequenced broadcast, protocol.md:1815-1826 (reason +
            // delay_seconds). The socket's close comes from the server's own
            // drain, not from us; lead_ms measures frame arrival to actual
            // close and should be >= delay_seconds.
            if (IS_RESTART && !restartReceivedAt) {
              restartReceivedAt = Date.now();
              serverRestartReceived.add(1);
            }
            break;
          case "error":
            wsErrors.add(1);
            wsMessageRate.add(false, scaleTags());
            // A drain send the server refused classifies as errored: error
            // envelopes echo the request id (protocol.md:1837).
            if (IS_RESTART && data.id && drainPending[data.id]) {
              drainSends.add(1, { outcome: "errored" });
              delete drainPending[data.id];
            }
            break;
          default:
            // Broadcast traffic (presence, typing, seq'd frames) — receiving
            // it is the point of the load, no assertion.
            break;
        }
      } catch (_e) {
        wsErrors.add(1);
      }
    });

    socket.on("error", function (_e) {
      wsErrors.add(1);
    });

    // ws_replay_gap: the seq values skipped between the stored last_seq and
    // the live stream that follows the replay, 0 when contiguity held. The
    // server writes auth_ok and THEN the replayed events (ws/replay.go,
    // reconnectWriteReplay), so the sample is taken 20 s after the resume —
    // a 1000-frame ring replays in well under a second — rather than at the
    // first frame after auth_ok, which would be the first replayed one.
    // Recording only at close under-reported it: k6's ramp-down kills most
    // held sockets before their own close fires (37 samples for 100 resumes
    // in the second dispatch); close remains the fallback for a resumed
    // socket that went away sooner.
    const recordGap = function () {
      if (resumedConn && !gapRecorded) {
        wsReplayGap.add(resumeGap);
        gapRecorded = true;
      }
    };
    if (RESUMES_ON && resumedConn) {
      socket.setTimeout(recordGap, 20000);
    }
    // The drill's drain sends classify at close: acked/errored removed
    // earlier; the rest are unanswered, their contents kept for the next
    // iteration's history check.
    socket.on("close", function () {
      if (IS_CAPACITY && ready && !selfClosed) unexpectedCloses.add(1);
      if (RESUMES_ON) recordGap();
      if (IS_RESTART && restartReceivedAt) {
        serverRestartLead.add(Date.now() - restartReceivedAt);
        for (const id of Object.keys(drainPending)) {
          drainSends.add(1, { outcome: "unanswered" });
          vuDrainUnanswered.push(drainPending[id]);
        }
      }
    });

    // B6-10 reconnect storm: the VU closes its own socket deliberately — this
    // is not an error and must not count into ws_errors — and the next
    // iteration of the same VU reconnects with last_seq + active_channel_id.
    // Every VU fires at the same scenario-clock instant (stormFireAt), which
    // is what makes it a storm rather than smeared churn. Skipped when it
    // would leave too short a resumed window.
    if (IS_OPERATIONAL && !vuStormDone) {
      const fireAt = stormFireAt(exec.scenario.startTime);
      const inMs = fireAt - openAt;
      if (inMs > 30000) {
        socket.setTimeout(function () {
          vuStormDone = true;
          selfClosed = true;
          socket.close();
        }, inMs);
      }
    }

    // Scale herd: at its slot inside the herd spread the VU drops its own
    // socket (deliberately, as the storm does; not a ws_error), and the next
    // iteration redials with the token alone: no last_seq, so a full `ready`,
    // which is what every client gets after a server restart.
    if (IS_SCALE && !vuHerdDropped) {
      socket.setTimeout(
        function () {
          vuHerdDropped = true;
          herdDrops.add(1, scaleTags());
          selfClosed = true;
          socket.close();
        },
        // A dial that opened after its slot drops on the next tick: k6
        // refuses a timer that is not in the future.
        Math.max(1, herdDropAt - openAt),
      );
    }

    // B6-10 voice churn: every K6_VOICE_CHURN_MS the VU leaves and rejoins,
    // so the voice control plane (voice_join -> voice_token, voice_state
    // broadcasts, voice_leave) is exercised continuously instead of 25 VUs
    // joining once and sitting. K6_VOICE_CHURN_PHASE decides where in the
    // period this VU's tick sits: spread (default) staggers the cohort,
    // aligned puts every VU on the shared epoch grid so the join burst
    // OC-0480 records can be published as its own mode. voice_state_delivery_ms
    // reads the same per-VU grid. (protocol.md:1241-1275; the 5/s per-user
    // limit is far away at one join per 10 s.)
    if (IS_OPERATIONAL && joinsVoice) {
      const offset = churnOffsetMs(vuId);
      // Floored modulo: JS `%` keeps the dividend's sign, so
      // (offset - now) % CHURN_MS goes negative whenever now is partway
      // through a period; the positive form is what "time to the next tick
      // at this offset" needs. A zero result is a boundary exactly now, so
      // wait a full period rather than firing twice on it.
      const nextDelay = () => {
        const d = (((offset - Date.now()) % CHURN_MS) + CHURN_MS) % CHURN_MS;
        return d === 0 ? CHURN_MS : d;
      };
      const churnTick = function () {
        if (authed) {
          if (vuInVoice) {
            // voice_leave broadcast, protocol.md:1250-1276.
            socket.send(envelope("voice_leave", {}));
          }
          voiceJoinSent = Date.now();
          socket.send(envelope("voice_join", { channel_id: VOICE_CHANNEL_ID }));
          vuInVoice = true;
        }
        socket.setTimeout(churnTick, nextDelay());
      };
      socket.setTimeout(churnTick, nextDelay());
    }

    // Send messages periodically (respecting rate limits). Gated on the
    // session being established: ready on a fresh connection, auth_ok on a
    // resume (a replay resume sends no ready frame, protocol.md:305-315).
    // The interval keeps running for the whole hold — there is no message
    // cap, because the sustained fan-out IS the load being measured.
    const sendChat = function () {
      // A resumed socket's first phased tick can land before auth_ok; a
      // frame sent before that is refused, so wait for the session.
      if (!ready && !(resumedConn && authed)) {
        return;
      }
      const id = `${vuId}-${msgCount}-${Date.now()}`;
      pendingSends[id] = Date.now();
      // Built once: two Date.now() reads could straddle a millisecond, and the
      // drain-send accounting matches the SENT content against channel history
      // by string — a one-ms difference would publish a false sends_lost.
      // t= and v= are read back by every other connection; see sentAt.
      const content = `Load test message ${vuId}-${msgCount} t=${Date.now()} v=${vuId}`;
      if (IS_RESTART && restartReceivedAt) {
        drainPending[id] = content;
      }
      // Scale sends as the desktop client does, with a client_message_id,
      // so the delivery-receipt write every real send makes is under load.
      const payload = { channel_id: VU_CHANNEL_ID, content: content };
      if (IS_SCALE) payload.client_message_id = clientMessageId();
      socket.send(JSON.stringify({ type: "chat_send", id: id, payload: payload }));
      wsMessages.add(
        1,
        IS_CEILING ? { ...stepTags(true), channel: String(VU_CHANNEL_ID) } : scaleTags(),
      );
      msgCount++;
    }; // chat_send is 10/sec; 1 per SEND_INTERVAL_MS (2 s) is well under it

    if (IS_SCALE) {
      // Only the active fraction sends: typing first (at most once per 3 s),
      // then the message. Two timers on their own phases, each silent in the
      // other's window, so the burst raises the rate without re-aligning
      // anyone (OC-0445: phasedInterval keeps both phases across the herd).
      const scaleSend = function () {
        if (!ready) return;
        const now = Date.now();
        if (now - vuLastTypingAt >= SCALE_TYPING_MS) {
          vuLastTypingAt = now;
          socket.send(envelope("typing_start", { channel_id: VU_CHANNEL_ID }));
        }
        sendChat();
      };
      if (scaleActiveIn(vuId, CHANNEL_IDS.length)) {
        phasedInterval(socket, "send", SCALE_SEND_MS, function () {
          if (scaleTags().phase !== "burst") scaleSend();
        });
        phasedInterval(socket, "burst", SCALE_BURST_SEND_MS, function () {
          if (scaleTags().phase === "burst") scaleSend();
        });
      }
      // Presence only on a status flip, once per 10 min, each VU on its own
      // slot of that period so the population flips at N / 600 s inside the
      // run instead of all at connect + 10 min.
      if (!("presence" in vuTimerPhase)) vuTimerPhase.presence = presencePhaseMs(vuId);
      phasedInterval(socket, "presence", SCALE_PRESENCE_MS, function () {
        if (authed) {
          vuPresence = vuPresence === "idle" ? "online" : "idle";
          socket.send(envelope("presence_update", { status: vuPresence }));
        }
      });
    } else {
      phasedInterval(socket, "send", SEND_INTERVAL_MS, sendChat);

      // Typing indicators (client->server type is typing_start, not "typing").
      phasedInterval(socket, "typing", 4000, function () {
        if (ready || (resumedConn && authed)) {
          socket.send(envelope("typing_start", { channel_id: VU_CHANNEL_ID }));
        }
      });

      // Presence updates (client->server type is presence_update; bare
      // "presence" is the server->client broadcast).
      phasedInterval(socket, "presence", 15000, function () {
        if (authed) {
          socket.send(envelope("presence_update", { status: "online" }));
        }
      });
    }

    // Leave voice before the socket goes, so the run exercises the leave path
    // rather than relying on disconnect cleanup to tidy up 25 voice states.
    // Capacity-only: under operational the churn timer owns every leave.
    if (joinsVoice && !IS_OPERATIONAL) {
      socket.setTimeout(
        function () {
          socket.send(envelope("voice_leave", {}));
        },
        Math.max(1, closeIn - 2000),
      );
    }

    // Hold the connection for the whole run (see HOLD_MS); a resumed
    // connection holds to the original hold end.
    socket.setTimeout(function () {
      selfClosed = true;
      socket.close();
    }, closeIn);
  });

  check(res, {
    "WebSocket status is 101": (r) => r && r.status === 101,
  });

  if (!res || res.status !== 101) {
    wsErrors.add(1);
    // Under the drill, a refused connect during the outage is the drill
    // working; it must not drag down the send-success rate that still gates
    // the run (ws_errors is already exempt there for the same reason).
    if (!IS_RESTART) wsMessageRate.add(false, scaleTags());
  }

  // Capacity closes early (see closeIn); keep the VU occupied to the scenario's
  // end, or ramping-vus starts a new iteration that redials during ramp-down.
  if (IS_CAPACITY) {
    const endMs = exec.scenario.startTime + (RAMP_S + SUSTAIN_S + seconds(RAMP_DOWN)) * 1000;
    sleep(Math.max(1, (endMs - Date.now()) / 1000));
  } else {
    sleep(1);
  }
} // The observer: one VU, the whole run, /api/v1/metrics every 5 s. It records
// the DELTA of the server's counters since the previous poll, tagged
// phase=<ramp|sustain|storm|upload>, so the document can publish per-phase
// deltas (the run-total is what B6-9 already had). The observer's elapsed
// clock is aligned with the run's phase windows because the observer scenario
// starts at t=0.
let obsStart = 0;
let obsPrev = null;

// The four windows, in priority order:
//   ramp    — run start to the end of the ramp (K6_RAMP);
//   storm   — the wave: stormFireAt() plus 30 s for the reconnects to land.
//             The same function the VU timers use, so it cannot drift off them;
//   upload  — the uploads scenario's start (K6_RAMP + 60 s) to the end of the
//             run: the uploads VUs keep uploading until the run drains, so
//             booking only the first 30 s would leave most of the pressure
//             tagged `sustain`;
//   sustain — the peak before either of those.
function obsPhase(nowMs) {
  return obsPhaseAt(nowMs, obsStart);
}

// operationalTags is the per-phase tag for sender acknowledgement and
// recipient delivery under the operational profile (OC-0445): the same
// boundaries the observer's obsPhase draws, anchored on this VU's own
// scenario start (both scenarios start at t=0, as stormFireAt relies on), so a
// run says WHICH phase missed the budget rather than only that one did.
function operationalTags() {
  if (!IS_OPERATIONAL) return undefined;
  return { phase: obsPhaseAt(Date.now(), exec.scenario.startTime) };
}

function obsPhaseAt(nowMs, startMs) {
  const t = (nowMs - startMs) / 1000;
  // The restart drill runs the observer too (OC-0446), and the evidence it is
  // there for is the per-phase writer-wait delta either side of the stop — so
  // its samples carry the RESTART phases. Falling through to the operational
  // names below would tag everything from UPLOADS_START_S onward as "upload"
  // on a run with no upload leg, leaving no pre/post-restart split at all.
  if (IS_RESTART) return restartPhaseAt(t);
  if (IS_SCALE) return scalePhaseAt(t);
  if (t < RAMP_S) return "ramp";
  if (IS_OPERATIONAL && nowMs >= stormFireAt(startMs) && nowMs <= stormFireAt(startMs) + 30000) {
    return "storm";
  }
  if (t >= UPLOADS_START_S) return "upload";
  return "sustain";
}

export function observerScenario() {
  if (!obsStart) {
    obsStart = exec.scenario.startTime;
  }
  const start = Date.now();
  const res = http.get(`${HTTP_URL}/api/v1/metrics`);
  obsPollTime.add(Date.now() - start);
  let body;
  try {
    body = res.json();
    if (IS_RESTART && (res.status !== 200 || !Number.isFinite(body?.uptime_seconds))) {
      sleep(5);
      return;
    }
  } catch (_e) {
    sleep(5);
    return;
  }

  // The first poll is the baseline: without it the "delta" would be the
  // server's cumulative count since boot (the seeding's bcrypt and writes),
  // booked to the first phase or step.
  if (!obsPrev) {
    obsPrev = body;
    sleep(5);
    return;
  }
  // A restart resets process-lifetime counters. Never subtract the old boot
  // from the new one (negative wait deltas would hide recovery contention).
  const rebooted = IS_RESTART && body.uptime_seconds < obsPrev.uptime_seconds;
  const d = (k) => (body[k] || 0) - (rebooted ? 0 : obsPrev[k] || 0);

  if (IS_CEILING) {
    // The per-step deltas: the writer-wait pair is the plan's Task 2 observer
    // row; the reader pair and the reject counter ride the same grid.
    const stepTag = { step: String(runStep()) };
    obsDbWriterWaitCount.add(d("db_writer_wait_count"), stepTag);
    obsDbWriterWaitSeconds.add(d("db_writer_wait_seconds"), stepTag);
    obsDbReaderWaitCount.add(d("db_reader_wait_count"), stepTag);
    obsDbReaderWaitSeconds.add(d("db_reader_wait_seconds"), stepTag);
    obsConnRejects.add(d("ws_conn_rejects"), stepTag);
    obsConnectedUsers.add(body.connected_users || 0, stepTag);
  } else {
    const phase = obsPhase(Date.now());
    obsDbWriterWaitCount.add(d("db_writer_wait_count"), { phase });
    obsDbWriterWaitSeconds.add(d("db_writer_wait_seconds"), { phase });
    obsDbReaderWaitCount.add(d("db_reader_wait_count"), { phase });
    obsDbReaderWaitSeconds.add(d("db_reader_wait_seconds"), { phase });
    // Tagged with the phase as well as the tier/kind: the storm's tier split
    // and backpressure delta are per-phase figures (a run total cannot say
    // which phase the reconnects or the drops happened in), and k6 sub-metric
    // keys take both tags — `obs_reconnect_tier{phase:storm,tier:buffer}`.
    //
    // These three are registered for the operational profile only, and the
    // restart drill reaches this branch too (OC-0446 runs the observer under
    // restart so the writer-wait deltas exist on both sides of the stop).
    // Dereferencing a null metric here would throw on the observer's second
    // poll and kill the VU, taking the writer-wait evidence above with it —
    // which is the whole reason restart runs an observer. A null metric is
    // skipped instead.
    if (obsReconnectTier) {
      obsReconnectTier.add(d("reconnect_tier_buffer"), { phase, tier: "buffer" });
      obsReconnectTier.add(d("reconnect_tier_db"), { phase, tier: "db" });
      obsReconnectTier.add(d("reconnect_tier_full"), { phase, tier: "full" });
    }
    if (obsBackpressure) {
      obsBackpressure.add(d("backpressure_queue_disconnects"), {
        phase,
        kind: "queue_disconnects",
      });
      obsBackpressure.add(d("backpressure_high_fallbacks"), {
        phase,
        kind: "high_fallbacks",
      });
      obsBackpressure.add(d("backpressure_low_drops"), { phase, kind: "low_drops" });
    }
    obsConnRejects.add(d("ws_conn_rejects"), { phase });
    if (obsBroadcastDrops) {
      obsBroadcastDrops.add(d("broadcast_drops"), { phase });
      const lag = body.ws_dispatch_lag_ms;
      if (lag && Number.isFinite(lag.p99)) {
        obsDispatchLagP99.add(lag.p99, { phase });
        obsDispatchLagMax.add(lag.max, { phase });
      }
    }
    if (obsPopulation) {
      obsPopulation.add(body.connected_users || 0, { phase });
      obsTopicSheds.add(d("topic_sheds_total"), { phase });
    }
    if (obsUploadStorage && body.upload_storage_used_mb !== undefined) {
      obsUploadStorage.add(body.upload_storage_used_mb, { phase });
    }
  }
  obsPrev = body;

  sleep(5);
}

// The upload-admission scenario: PEAK_VUS users each uploading one
// K6_UPLOAD_BYTES file every UPLOAD_INTERVAL_S (6/min, inside the 10/min
// limit, docs/api.md:1965) with OWNCORD_UPLOAD_USER_QUOTA_MB=1 on the server,
// so each user's quota crosses inside the run: four admits, then refusals.
// Its VU ids are handed out above the WebSocket scenario's (k6 numbers VUs
// test-wide), so it uses loadtest accounts the WebSocket VUs never touch and
// the per-user quota cycles cleanly. It runs concurrently with the WebSocket sustain: the
// point is the interaction (the writer charging quotas while the
// recipient-delivery trend is measured).
//
// Classification is by response BODY, not status family (docs/api.md:238):
//   201                          -> upload_admit_time
//   507 + STORAGE_QUOTA_EXCEEDED -> upload_refuse_time (the quota bound)
//   507 + STORAGE_LOW_DISK       -> upload_low_disk (the runner is full, not the server)
//   400                          -> upload_oversize (a scenario bug; 400, not 413)
//   anything else                -> ws_errors
const UPLOAD_BLOB = "0".repeat(UPLOAD_BYTES);
let upToken = null;
let upCount = 0;
let upFileId = null;

export function uploadsScenario() {
  const username = `${USERNAME_PREFIX}${__VU}`;
  if (!upToken) {
    upToken = authenticate(username);
    if (!upToken) {
      // As in the WebSocket loop: count it once and sit the run out.
      loginGiveUps?.add(1);
      sleep(TOTAL_S);
      return;
    }
  }

  const start = Date.now();
  const res = http.post(
    `${HTTP_URL}/api/v1/uploads`,
    { file: http.file(UPLOAD_BLOB, "loadtest.bin", "application/octet-stream") },
    { headers: { Authorization: `Bearer ${upToken}` } },
  );
  const dt = Date.now() - start;

  let body = {};
  try {
    body = res.json();
  } catch (_e) {
    // A non-JSON body classifies below by status alone.
  }

  if (res.status === 201) {
    uploadAdmits.add(1);
    uploadAdmitTime.add(dt);
    upFileId = body.id;
    // Download what this VU just admitted, Bearer-authenticated; one in four
    // with a Range header to exercise the range path (docs/api.md:1996).
    upCount++;
    const dstart = Date.now();
    const dres = http.get(`${HTTP_URL}/api/v1/files/${upFileId}`, {
      headers: {
        Authorization: `Bearer ${upToken}`,
        ...(upCount % 4 === 0 ? { Range: "bytes=0-1023" } : {}),
      },
    });
    if (dres.status === 200 || dres.status === 206) {
      downloads.add(1);
      downloadTime.add(Date.now() - dstart);
    } else {
      wsErrors.add(1);
    }
  } else if (res.status === 507) {
    const err = body && body.error;
    if (err === "STORAGE_QUOTA_EXCEEDED") {
      uploadRefuses.add(1);
      uploadRefuseTime.add(dt);
    } else if (err === "STORAGE_LOW_DISK") {
      uploadLowDisk.add(1);
    } else {
      // 507 STORAGE_ERROR or an unmapped 507: a real error.
      wsErrors.add(1);
    }
  } else if (res.status === 400) {
    // The scenario sent something the API refuses — oversize is 400, not 413
    // (docs/api.md:238). Never a quota measurement.
    uploadOversize.add(1);
  } else {
    wsErrors.add(1);
  }

  sleep(UPLOAD_INTERVAL_S);
}

// The login burst (scale): each VU is one person logging in with a password
// from its own address, the K of them spread evenly over the login spread.
// authenticate() retries a busy refusal on the app's schedule, so a give-up is
// a sign-in the app would have shown as failed; login_burst_time is first
// attempt to token, retries included, which is what the user waits.
export function loginBurstScenario() {
  vuScaleOffsetS = SCALE_LOGIN_AT_S;
  sleep((exec.scenario.iterationInTest * SCALE_LOGIN_SPREAD_S) / SCALE_LOGINS);
  const start = Date.now();
  const token = authenticate(`${USERNAME_PREFIX}${__VU}`, scaleHeaders(__VU), true);
  if (!token) {
    loginBurstGiveUps.add(1);
    return;
  }
  loginBurstTime.add(Date.now() - start);
  loginBurstOk.add(1);
}

// The role-flip VU (WP 4.4a). Each iteration is one tick: move the flipped user
// to the other role, then PATCH the default role every loadtest user holds, and
// sleep out the rest of the period. The first iteration resolves the ids; if it
// cannot, the failure is counted and the next tick tries again, so one slow
// admin call cannot silently turn the scenario into a no-op.
let rfIds = null;
// What the last successful PATCH left in place (false = the original state).
let rfUserFlipped = false;
let rfRoleFlipped = false;

function roleFlipHeaders() {
  return { Authorization: `Bearer ${ROLE_FLIP_TOKEN}`, "Content-Type": "application/json" };
}

function roleFlipResolve() {
  const headers = roleFlipHeaders();
  const roles = http.get(`${HTTP_URL}/admin/api/roles`, { headers });
  if (roles.status !== 200) return null;
  const list = roles.json();
  const base = list.find((r) => r.is_default);
  const other = list.find((r) => r.name === ROLE_FLIP_ROLE && !r.is_default);
  if (!base || !other) return null;
  // The listing is substring-matched and capped at 500, so page until the
  // exact username shows up.
  let user = null;
  for (let offset = 0; !user && offset < 5000; offset += 500) {
    const page = http.get(
      `${HTTP_URL}/admin/api/users?q=${encodeURIComponent(ROLE_FLIP_USER)}&limit=500&offset=${offset}`,
      { headers },
    );
    if (page.status !== 200) return null;
    const rows = page.json();
    user = rows.find((u) => u.username === ROLE_FLIP_USER) || null;
    if (rows.length < 500) break;
  }
  // Only a user starting in the default role can be restored to where it began.
  if (!user || user.role_id !== base.id) return null;
  return { base, other, userId: user.id };
}

export function roleFlipScenario() {
  vuScaleOffsetS = ROLE_FLIP_FROM_S;
  const tickStart = Date.now();
  const headers = roleFlipHeaders();
  if (!rfIds) rfIds = roleFlipResolve();
  const nowS = runElapsedS() + ROLE_FLIP_FROM_S;
  // A tick whose successor could not finish before the herd is the last one.
  // It only restores: once everything is back to the original state, later
  // ticks do nothing, so the herd never sees a role change in flight and the
  // run ends with the default role, its mask and the user as they started.
  const last = nowS + ROLE_FLIP_EVERY_S > ROLE_FLIP_UNTIL_S - ROLE_FLIP_EVERY_S;
  if (!rfIds) {
    roleFlipErrors.add(1, scaleTags());
  } else if (!(last && !rfUserFlipped && !rfRoleFlipped)) {
    const tags = scaleTags();
    // The target of each change is the opposite of what was last applied, and
    // the state moves only on a 200, so a failed PATCH is retried, not skipped.
    const flipUser = last ? false : !rfUserFlipped;
    const flipRole = last ? false : !rfRoleFlipped;
    const timeout = last
      ? `${Math.max(1, Math.floor((ROLE_FLIP_UNTIL_S - nowS) / 2))}s`
      : ROLE_FLIP_TIMEOUT;
    const slow = { headers, timeout };

    let t0 = Date.now();
    const userRes = http.patch(
      `${HTTP_URL}/admin/api/users/${rfIds.userId}`,
      JSON.stringify({ role_id: flipUser ? rfIds.other.id : rfIds.base.id }),
      slow,
    );
    userRolePatchTime.add(Date.now() - t0, tags);
    if (userRes.status === 200) {
      userRolePatches.add(1, tags);
      rfUserFlipped = flipUser;
    } else {
      roleFlipErrors.add(1, tags);
    }

    // Rename and re-mask together so one request takes both fan-outs: the
    // per-holder member_update and the refresh of every connected user.
    const name = flipRole ? `${rfIds.base.name}${ROLE_FLIP_SUFFIX}` : rfIds.base.name;
    const permissions = flipRole
      ? rfIds.base.permissions ^ ROLE_FLIP_PERM_BIT
      : rfIds.base.permissions;
    t0 = Date.now();
    const roleRes = http.patch(
      `${HTTP_URL}/admin/api/roles/${rfIds.base.id}`,
      JSON.stringify({ name, permissions }),
      slow,
    );
    rolePatchTime.add(Date.now() - t0, tags);
    if (roleRes.status === 200) {
      rolePatches.add(1, tags);
      rfRoleFlipped = flipRole;
    } else {
      roleFlipErrors.add(1, tags);
    }
  }
  sleep(Math.max(0.1, (ROLE_FLIP_EVERY_S * 1000 - (Date.now() - tickStart)) / 1000));
}

// k6's own text summary is not importable from a script without jslib, so an
// overridden handleSummary can only emit JSON. The file is the artifact the
// workflow uploads; stdout carries the same bytes for a local run.
// These are planned windows/rates plus observed samples, not a declaration
// that the server recovered on time or that the topic limiter never fired.
// The workflow's log gate and population evidence still decide run validity.
function measurementSummary(data) {
  const metrics = data.metrics || {};
  if (IS_SCALE) return scaleSummary(data, metrics);
  if (IS_CEILING) {
    return {
      profile: PROFILE,
      topic_limit_per_second: TOPIC_LIMIT_PER_SECOND,
      topic_budget_per_second: CEILING_TOPIC_BUDGET,
      send_interval_ms: SEND_INTERVAL_MS,
      channel_ids: CHANNEL_IDS,
      steps: CEILING_STEPS.map((connections, i) => ({
        connections,
        hold_start_s: i * CEILING_PERIOD_S + CEILING_RAMP_S,
        hold_end_s: (i + 1) * CEILING_PERIOD_S,
        planned_total_messages_per_second: (connections * 1000) / SEND_INTERVAL_MS,
        planned_mean_messages_per_second_per_channel:
          (connections * 1000) / SEND_INTERVAL_MS / CHANNEL_IDS.length,
        // Conservative at every step: k6 does not promise activation in id order.
        max_vus_per_channel: Math.min(connections, ceilingMaxVUsPerChannel),
        max_scheduled_messages_per_channel_in_1s:
          Math.min(connections, ceilingMaxVUsPerChannel) * ceilingBurstPerVU,
        channels: CHANNEL_IDS.map((channel) => {
          const count =
            metrics[`ws_messages_sent{step:${connections},channel:${channel}}`]?.values?.count || 0;
          return {
            channel_id: channel,
            sent_count: count,
            observed_send_attempts_per_second: count / CEILING_HOLD_S,
          };
        }),
      })),
    };
  }
  const boundaries = [0, RAMP_S, RESTART_AT, RESTART_AT + RESTART_RECOVERY_S, RUN_S, TOTAL_S];
  const samples = (metric, phase) => {
    const values = metrics[`${metric}{phase:${phase}}`]?.values;
    const count = values?.count || 0;
    return { p95_ms: count ? values["p(95)"] : null, sample_count: count };
  };
  return {
    profile: PROFILE,
    boundary_clock: "seconds since scenario start; [start_s, end_s); samples assigned at receipt",
    scheduled_end_s: TOTAL_S,
    windows: RESTART_PHASES.map((phase, i) => ({
      phase,
      role: phase === "post-restart" ? "settled" : phase,
      start_s: boundaries[i],
      end_s: phase === "ramp-down" ? null : boundaries[i + 1],
      duration_s: phase === "ramp-down" ? null : boundaries[i + 1] - boundaries[i],
      delivery: samples("ws_delivery_latency_ms", phase),
      acknowledgement: samples("ws_broadcast_latency_ms", phase),
    })),
  };
}

// The scale profile's per-window numbers, in the shape docs/capacity.md
// publishes. run_start_epoch_ms anchors the windows on the wall clock, so the
// workflow can slice its 5 s CPU samples (server and generator) by window.
function scaleSummary(data, metrics) {
  const values = (key) => metrics[key]?.values || {};
  const trend = (metric, phase) => {
    const v = values(`${metric}{phase:${phase}}`);
    const n = v.count || 0;
    return {
      p50_ms: n ? v.med : null,
      p95_ms: n ? v["p(95)"] : null,
      p99_ms: n ? v["p(99)"] : null,
      sample_count: n,
    };
  };
  const count = (key) => values(key).count || 0;
  const activeUsers = (PEAK_VUS * SCALE_ACTIVE_PERMILLE) / 1000;
  return {
    profile: PROFILE,
    boundary_clock: "seconds since scenario start; [start_s, end_s); samples assigned at receipt",
    run_start_epoch_ms: Date.now() - (data.state?.testRunDurationMs || 0),
    connections: PEAK_VUS,
    active_fraction: SCALE_ACTIVE_PERMILLE / 1000,
    send_interval_ms: SCALE_SEND_MS,
    burst_send_interval_ms: SCALE_BURST_SEND_MS,
    planned_steady_messages_per_second: (activeUsers * 1000) / SCALE_SEND_MS,
    planned_burst_messages_per_second: (activeUsers * 1000) / SCALE_BURST_SEND_MS,
    presence_flip_interval_ms: SCALE_PRESENCE_MS,
    herd_spread_s: SCALE_HERD_SPREAD_S,
    logins: SCALE_LOGINS,
    login_spread_s: SCALE_LOGIN_SPREAD_S,
    channel_ids: CHANNEL_IDS,
    windows: SCALE_PHASES.map((phase, i) => {
      const last = i === SCALE_PHASES.length - 1;
      return {
        phase,
        start_s: SCALE_BOUNDS[i],
        end_s: last ? null : SCALE_BOUNDS[i + 1],
        acknowledgement: trend("ws_broadcast_latency_ms", phase),
        delivery: trend("ws_delivery_latency_ms", phase),
        auth_ok: trend("ws_auth_ok_time", phase),
        ready: trend("ws_ready_time", phase),
        login: trend("auth_time", phase),
        sent_count: count(`ws_messages_sent{phase:${phase}}`),
        queue_disconnects: count(`obs_backpressure{phase:${phase},kind:queue_disconnects}`),
        population_min: values(`obs_population{phase:${phase}}`).min ?? null,
        writer_wait_seconds: count(`obs_db_writer_wait_seconds{phase:${phase}}`),
      };
    }),
    herd: {
      drops: count("herd_drops"),
      readies: count("herd_readies"),
      all_ready_ms: values("herd_ready_at_ms").max ?? null,
      ready_at_p95_ms: values("herd_ready_at_ms")["p(95)"] ?? null,
    },
    ...(ROLE_FLIP_ON
      ? {
          role_flip: {
            every_s: ROLE_FLIP_EVERY_S,
            from_s: ROLE_FLIP_FROM_S,
            until_s: ROLE_FLIP_UNTIL_S,
            user: ROLE_FLIP_USER,
            role: ROLE_FLIP_ROLE,
            role_patches: count("role_patches"),
            user_role_patches: count("user_role_patches"),
            errors: count("role_flip_errors"),
            windows: SCALE_PHASES.map((phase) => ({
              phase,
              role_patch: trend("role_patch_time", phase),
              user_role_patch: trend("user_role_patch_time", phase),
              broadcast_drops: count(`obs_broadcast_drops{phase:${phase}}`),
              queue_disconnects: count(`obs_backpressure{phase:${phase},kind:queue_disconnects}`),
              dispatch_lag_p99_ms: values(`obs_dispatch_lag_p99_ms{phase:${phase}}`).value ?? null,
              dispatch_lag_max_ms: values(`obs_dispatch_lag_max_ms{phase:${phase}}`).value ?? null,
            })),
          },
        }
      : {}),
    login_burst: {
      ok: count("login_burst_ok"),
      giveups: count("login_burst_giveups"),
      p50_ms: values("login_burst_time").med ?? null,
      p95_ms: values("login_burst_time")["p(95)"] ?? null,
      max_ms: values("login_burst_time").max ?? null,
    },
  };
}

export function handleSummary(data) {
  // Capacity's metric keys and summary shape stay unchanged; existing tagged
  // metrics also remain intact for consumers of earlier restart/ceiling runs.
  const summary =
    IS_CEILING || IS_RESTART || IS_SCALE
      ? { ...data, load_measurement: measurementSummary(data) }
      : data;
  const json = JSON.stringify(summary, null, 2);
  return { stdout: json, "reports/k6-summary.json": json };
}
