import type { Page } from "@playwright/test";
import type { TestServer } from "./server";
import { installHttpFetchArgs } from "./httpFetchArgs";
import { startLiveKitTunnel, type LiveKitTunnel } from "./livekitTunnel";

type TestEnvelope = { type: string; id?: string; payload?: Record<string, unknown> };
/** What `save_credential` is called with, kept as the stored sign-in. */
type SavedCredentialArgs = { username: string; token: string; password?: string | null };

/** The path token the test tunnel hands out, standing in for the native one. */
export const TUNNEL_TOKEN = "e2e-tunnel";

type HttpSend = { path: string; method: string };
type HttpFilter = (request: HttpSend) => boolean;

/** The requests one send stands for: itself and, for a batch, one GET per entry, so a filter sees the
 * reads the client asked for whether or not they shared a round trip. */
function httpSends(forward: URL, method: string, data: number[] | null): HttpSend[] {
  const sends = [{ path: forward.pathname, method }];
  if (method !== "POST" || !forward.pathname.endsWith("/batch") || data === null) return sends;
  const prefix = forward.pathname.slice(0, -"/batch".length);
  try {
    const body = JSON.parse(new TextDecoder().decode(new Uint8Array(data))) as {
      requests?: { path?: unknown }[];
    };
    for (const entry of body.requests ?? []) {
      if (typeof entry.path === "string")
        sends.push({ path: prefix + entry.path.split("?")[0]!, method: "GET" });
    }
  } catch {
    // Not a batch body: the send stands for itself only.
  }
  return sends;
}

/** Whether a filter selects any of the sends. Every send is offered, so a spy records them all; a batch
 * is failed or held as a whole when any of its entries is selected. */
const selects = (filter: HttpFilter | undefined, sends: HttpSend[]): boolean =>
  filter !== undefined && sends.map(filter).some(Boolean);

/** `pttKeyPolling`: the host reports that it can watch the push-to-talk key, as
 *  the Windows app's key poller does, and `pressPttKey` sends its edges. */
type TransportOptions = { pttKeyPolling?: boolean };

/** Test-only replacement for native IPC. HTTP/WS bytes go to the real server;
 * no responses, auth, messages, membership or E2EE offers are fabricated.
 * Windows native tests separately cover the Rust IPC/TLS boundary. */
export async function installRealTransport(
  page: Page,
  server: TestServer,
  { pttKeyPolling = false }: TransportOptions = {},
) {
  const errors: string[] = [];
  const requests = new Map<
    number,
    { url: string; method: string; headers: [string, string][]; data: number[] | null }
  >();
  const bodies = new Map<number, number[]>();
  const settings: Record<string, unknown> = {};
  const secrets = new Map<string, unknown>();
  let resource = 0;
  let socket: WebSocket | undefined;
  let online = true;
  let closed = false;
  let receiveFilter: ((message: TestEnvelope) => boolean) | undefined;
  let sendObserver: ((message: TestEnvelope) => void) | undefined;
  let httpFailure: HttpFilter | undefined;
  let httpHold: { filter: HttpFilter; gate: Promise<void> } | undefined;
  let responseHold: { filter: HttpFilter; gate: Promise<void> } | undefined;
  const pendingEvents = new Set<Promise<void>>();
  let livekitTunnel: Promise<LiveKitTunnel> | undefined;
  // Main-frame navigations replace the document, and with it the frontend that
  // owned the current socket. The native proxy's frames for that document then
  // have no receiver: drop the stale socket so it stops delivering, and never
  // record a `page.evaluate` rejection caused by the document it was replacing.
  let documents = 0;
  page.on("request", (request) => {
    if (!request.isNavigationRequest() || request.frame() !== page.mainFrame()) return;
    documents++;
    const stale = socket;
    socket = undefined;
    stale?.close();
  });
  const emit = (event: string, payload: unknown) => {
    if (closed) return;
    const sentTo = documents;
    const pending = page
      .evaluate(
        ({ event, payload }) => {
          (window as unknown as { __ocEmit: (event: string, payload: unknown) => void }).__ocEmit(
            event,
            payload,
          );
        },
        { event, payload },
      )
      .catch((error: Error) => {
        // A closed page (a test that ends with page.close()) has no frontend
        // left to deliver to; the server may still be sending to its socket.
        if (!closed && sentTo === documents && !page.isClosed()) errors.push(error.message);
      });
    pendingEvents.add(pending);
    void pending.finally(() => pendingEvents.delete(pending));
  };
  page.on("pageerror", (error) => errors.push(error.message));
  await page.exposeBinding(
    "__ocInvoke",
    async (_source, command: string, args: Record<string, any> = {}) => {
      switch (command) {
        case "start_http_proxy":
          return { port: server.port, token: TUNNEL_TOKEN };
        case "start_livekit_proxy":
          livekitTunnel ??= startLiveKitTunnel(server, TUNNEL_TOKEN);
          return { port: (await livekitTunnel).port, token: TUNNEL_TOKEN };
        case "plugin:http|fetch": {
          const request = args.clientConfig;
          const url = new URL(request.url);
          if (url.origin !== server.origin)
            throw new Error(`Unexpected real-stack destination: ${url.origin}`);
          // The native tunnel serves only paths under its token.
          if (!url.pathname.startsWith(`/${TUNNEL_TOKEN}/`))
            throw new Error(`Request without the tunnel token: ${url.pathname}`);
          const id = ++resource;
          requests.set(id, request);
          return id;
        }
        case "plugin:http|fetch_send": {
          const request = requests.get(args.rid);
          if (!request) throw new Error(`Unknown HTTP resource ${args.rid}`);
          requests.delete(args.rid);
          if (!online) throw new Error("Test transport offline");
          // ...and strips it before forwarding, as the native tunnel does.
          const forward = new URL(request.url);
          forward.pathname = forward.pathname.slice(TUNNEL_TOKEN.length + 1);
          const sends = httpSends(forward, request.method, request.data);
          if (selects(httpFailure, sends)) throw new Error("Test transport HTTP failure");
          if (httpHold && selects(httpHold.filter, sends)) await httpHold.gate;
          const response = await fetch(forward.href, {
            method: request.method,
            headers: request.headers,
            body: request.data === null ? undefined : new Uint8Array(request.data),
            signal: AbortSignal.timeout(15_000),
          });
          const id = ++resource;
          bodies.set(id, Array.from(new Uint8Array(await response.arrayBuffer())));
          if (responseHold && selects(responseHold.filter, sends)) await responseHold.gate;
          return {
            status: response.status,
            statusText: response.statusText,
            url: request.url,
            headers: Array.from(response.headers),
            rid: id,
          };
        }
        case "plugin:http|fetch_read_body": {
          const body = bodies.get(args.rid);
          bodies.delete(args.rid);
          return body ? [...body, 0] : [1];
        }
        case "plugin:http|fetch_cancel":
          requests.delete(args.rid);
          return;
        case "plugin:http|fetch_cancel_body":
          bodies.delete(args.rid);
          return;
        case "ws_connect": {
          if (!online) throw new Error("Test transport offline");
          socket?.close();
          const url = new URL(args.url);
          if (url.host !== new URL(server.origin).host)
            throw new Error(`Unexpected WS host: ${url.host}`);
          url.protocol = "ws:";
          const own = new WebSocket(url);
          socket = own;
          own.addEventListener("open", () => {
            if (socket === own) emit("ws-state", "open");
          });
          own.addEventListener("message", (event) => {
            if (socket !== own) return;
            const raw = String(event.data);
            if (receiveFilter && !receiveFilter(JSON.parse(raw) as TestEnvelope)) return;
            emit("ws-message", raw);
          });
          own.addEventListener("close", () => {
            if (socket === own) emit("ws-state", "closed");
          });
          own.addEventListener("error", () => {
            /* close is the reconnect signal */
          });
          return;
        }
        case "ws_send":
          if (!socket || socket.readyState !== WebSocket.OPEN) throw new Error("WS is not open");
          sendObserver?.(JSON.parse(args.message) as TestEnvelope);
          socket.send(args.message);
          return;
        case "ws_disconnect":
          socket?.close();
          socket = undefined;
          return;
        case "get_settings":
          return settings;
        case "save_settings":
          settings[args.key] = args.value;
          return;
        case "save_identity_key":
          secrets.set(`identity:${args.host}`, args.key);
          return;
        case "load_identity_key":
          return secrets.get(`identity:${args.host}`) ?? null;
        case "delete_identity_key":
          secrets.delete(`identity:${args.host}`);
          return;
        case "store_identity_pin":
          secrets.set(`pin:${args.host}:${args.userId}`, args.pin);
          return;
        case "get_identity_pin":
          return secrets.get(`pin:${args.host}:${args.userId}`) ?? null;
        case "save_credential":
          secrets.set(`credential:${args.host}`, args);
          return;
        case "load_credential": {
          const stored = secrets.get(`credential:${args.host}`) as SavedCredentialArgs | undefined;
          return stored
            ? { username: stored.username, has_password: typeof stored.password === "string" }
            : null;
        }
        case "resume_saved_session": {
          const stored = secrets.get(`credential:${args.host}`) as SavedCredentialArgs | undefined;
          return stored
            ? { outcome: "resumed", username: stored.username, token: stored.token }
            : null;
        }
        case "delete_credential":
          secrets.delete(`credential:${args.host}`);
          return;
        case "save_pending_messages":
          secrets.set(`pending:${JSON.stringify([args.host, args.userId])}`, args.value);
          return;
        case "load_pending_messages":
          return secrets.get(`pending:${JSON.stringify([args.host, args.userId])}`) ?? null;
        case "delete_pending_messages":
          secrets.delete(`pending:${JSON.stringify([args.host, args.userId])}`);
          return;
        case "check_client_update":
          return { available: false, version: null, body: null };
        // Close to tray / Start minimized (WP 2B-3): the host's defaults.
        case "get_window_prefs":
          return { minimizeToTray: true, startMinimized: false };
        // The app's own title bar: the system frame stays, so specs keep their layout.
        case "window_frame_info":
          return { frameless: false, tiling: false };
        case "window_frame_snap_target":
          return null;
        case "set_window_pref":
        case "show_next_launch":
          return null;
        // A fresh start, not an app restart: no start-up link was copied.
        case "restart_startup_link":
          return null;
        // Graphics card for video: no cards, so the row stays hidden.
        case "get_gpu_adapters":
          return {
            cards: [],
            saved: "auto",
            active: null,
            notFound: false,
            resetAfterCrash: false,
          };
        case "set_gpu_adapter":
          return null;
        case "plugin:path|resolve_directory":
          return "/test-logs";
        case "plugin:path|join":
          return args.paths.join("/");
        case "plugin:fs|read_dir":
        case "plugin:window|available_monitors":
          return [];
        case "ptt_polling_supported":
          return pttKeyPolling;
        case "plugin:fs|exists":
        case "voice_shortcuts_supported":
        case "plugin:autostart|is_enabled":
          return false;
        case "global_keys_status":
          return {
            backend: "none",
            portalVersion: 0,
            triggers: { ptt: null, mute: null, deafen: null },
            canConfigure: false,
          };
        case "plugin:app|version":
          return "e2e";
        case "plugin:deep-link|get_current":
        case "plugin:deep-link|register":
        case "plugin:fs|mkdir":
        case "plugin:fs|write_text_file":
        case "plugin:fs|remove":
        case "stop_livekit_proxy":
        case "ptt_set_key":
        case "ptt_start":
        case "ptt_stop":
        case "voice_shortcuts_start":
        case "voice_shortcuts_set_keys":
        case "frontend_ready":
        case "plugin:window|set_title":
        case "plugin:window|is_maximized":
        case "plugin:window|set_focus":
        case "plugin:window|show":
        case "plugin:window|inner_size":
        case "plugin:window|outer_position":
        // Taskbar attention flash on a notification while unfocused: no real
        // window exists in this stack, so there is nothing to flash.
        case "plugin:window|request_user_attention":
        case "plugin:notification|is_permission_granted":
        // Auto-idle's OS idle poll: "the OS cannot say", in-window idle only.
        case "system_idle_ms":
        // The OS region: unknown, dates follow the browser language.
        case "system_region_locale":
        // The game scan (WP 8.3): no game is running here.
        case "detect_game":
        // The taskbar/tray unread badge (DP-27): nothing to draw here.
        case "set_unread_badge":
        // A ring that ends withdraws its OS call toast; none is shown here.
        case "clear_call_notification":
          return null;
        // The song read (WP 8.10): nothing is playing here.
        case "detect_media":
          return { state: "none" };
        // The "Add a game" picker's program list: nothing is running here.
        case "list_running_programs":
          return [];
        // Streamer mode's OBS check: no streaming program runs here.
        case "streaming_app_running":
          return false;
        // Windows per-app share audio (6.7): no WASAPI host here, so the
        // share picker offers no "Share the app's sound" switch.
        case "app_audio_available":
          return false;
        // Windows own screen capture: none here, so a share takes the web path.
        case "host_capture_available":
          return false;
        // The window's attention request reaches the desktop (not Wayland).
        case "window_attention_supported":
          return true;
        case "external_preview":
        case "external_image":
        case "external_server_list":
          // No external network in this stack: the broker refuses. Teardown
          // also names a fresh partition with an empty-URL preview.
          throw new Error("unavailable");
        default: {
          const message = `Unexpected real-stack IPC: ${command}`;
          errors.push(message);
          throw new Error(message);
        }
      }
    },
  );
  const installInternals = () => {
    const w = window as unknown as Record<string, any>;
    w.isTauri = true;
    const callbacks = new Map<number, (event: unknown) => void>();
    const listeners = new Map<string, Set<number>>();
    let id = 0;
    w.__ocEmit = (event: string, payload: unknown) => {
      for (const callback of listeners.get(event) ?? [])
        callbacks.get(callback)?.({ event, payload, id: callback });
    };
    w.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
      unregisterListener(event: string, id: number) {
        listeners.get(event)?.delete(id);
        callbacks.delete(id);
      },
    };
    w.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } },
      transformCallback(callback: (event: unknown) => void) {
        callbacks.set(++id, callback);
        return id;
      },
      unregisterCallback(callback: number) {
        callbacks.delete(callback);
      },
      convertFileSrc(path: string) {
        return path;
      },
      async invoke(command: string, args: Record<string, any> = {}) {
        if (command === "plugin:event|listen") {
          const set = listeners.get(args.event) ?? new Set<number>();
          set.add(args.handler);
          listeners.set(args.event, set);
          return args.handler;
        }
        if (command === "plugin:event|unlisten") {
          listeners.get(args.event)?.delete(args.eventId);
          callbacks.delete(args.eventId);
          return;
        }
        return w.__ocInvoke(command, args);
      },
    };
  };
  await page.addInitScript(
    `(${installInternals.toString()})();(${installHttpFetchArgs.toString()})();`,
  );
  return {
    errors,
    /** Fail selected HTTP sends at the native transport boundary. */
    failHttpRequests(filter?: HttpFilter) {
      httpFailure = filter;
    },
    /** Hold selected HTTP sends at the transport boundary until the returned release runs. */
    holdHttpRequests(filter: HttpFilter) {
      let release!: () => void;
      httpHold = { filter, gate: new Promise<void>((resolve) => (release = resolve)) };
      return () => {
        httpHold = undefined;
        release();
      };
    },
    /** Let selected HTTP sends reach the server now, but hold their answers back until the returned release runs. */
    holdHttpResponses(filter: HttpFilter) {
      let release!: () => void;
      responseHold = { filter, gate: new Promise<void>((resolve) => (release = resolve)) };
      return () => {
        responseHold = undefined;
        release();
      };
    },
    /** Drop selected actual frames after server processing to model lost delivery. */
    filterServerMessages(filter?: (message: TestEnvelope) => boolean) {
      receiveFilter = filter;
    },
    /** Observe real commands without modifying their contents or fabricating ACKs. */
    observeClientMessages(observer?: (message: TestEnvelope) => void) {
      sendObserver = observer;
    },
    /** The native key poller's press (`true`) or release (`false`) event. */
    pressPttKey(pressed: boolean) {
      emit("ptt-state", pressed);
    },
    async offline() {
      online = false;
      socket?.close();
    },
    online() {
      online = true;
    },
    async close() {
      closed = true;
      socket?.close();
      socket = undefined;
      await Promise.all(pendingEvents);
      await livekitTunnel?.then(
        (tunnel) => tunnel.close(),
        () => undefined,
      );
    },
  };
}

/** Record every HTTP request and broker invocation the page makes from now on,
 *  with the tunnel's path token removed so lines read as server paths. */
export async function recordTraffic(page: Page): Promise<void> {
  await page.evaluate((token) => {
    const w = window as unknown as {
      __TAURI_INTERNALS__: { invoke: (c: string, a?: Record<string, unknown>) => Promise<unknown> };
      __traffic: string[];
    };
    w.__traffic = [];
    const inner = w.__TAURI_INTERNALS__.invoke.bind(w.__TAURI_INTERNALS__);
    w.__TAURI_INTERNALS__.invoke = (command, args = {}) => {
      if (command === "plugin:http|fetch") {
        const { method, url } = args.clientConfig as { method: string; url: string };
        const { pathname, search } = new URL(url);
        const path = pathname.startsWith(`/${token}/`)
          ? pathname.slice(token.length + 1)
          : pathname;
        w.__traffic.push(`${method} ${path}${search}`);
      } else if (command.startsWith("external_")) {
        w.__traffic.push(`broker ${command}`);
      }
      return inner(command, args);
    };
  }, TUNNEL_TOKEN);
}

/** The lines `recordTraffic` has collected so far. */
export const traffic = (page: Page): Promise<string[]> =>
  page.evaluate(() => (window as unknown as { __traffic: string[] }).__traffic);
