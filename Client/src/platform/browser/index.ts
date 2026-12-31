// The browser platform implementation: every `Platform` member.
// Transport, storage and identity are real browser adapters, one file
// each, used only in a secure context: on a page that is not one, they stay
// inert, so the app reaches no host and stores nothing rather than half-work.
// The rest: notifications (Web Notification API, also secure-context
// only), file save (a download), logs (a memory ring), invite deep links
// (`?invite=`), external content (through the server's broker, secure context
// only) and the URL opener (a new tab) are
// browser adapters, one file each; every other member either refuses (a rejected promise, or the typed
// "unavailable" answer its contract defines) or does nothing, exactly as its
// contract allows, and the four contracts a Settings control sits on say so
// through `available: false`. Push-to-talk stays unsupported: an in-tab key
// cannot gate the mic while the tab is in the background, which is the point of
// the feature. The web vite config sends the
// native registry's import here (`vite.config.web.ts`), which is why the
// registry is also exported under the name callers import. This tree must never import a native host package or
// anything from the native implementation tree (eslint and the registry test
// enforce it).
import type {
  AppAudio,
  HostCapture,
  MusicAudio,
  AppMetadata,
  AppProcess,
  AppUpdater,
  Autostart,
  CallService,
  ShareSheet,
  CredentialStore,
  DevTools,
  ExternalContentBroker,
  GameDetector,
  MediaDetector,
  MobileAudio,
  PushRegistration,
  NativeFiles,
  GlobalShortcuts,
  HttpClient,
  IdentityStore,
  NativeProxies,
  Notifier,
  PendingMessageStore,
  Platform,
  PushToTalk,
  ServerScope,
  SettingsStore,
  SocketTransport,
  SystemIdle,
  SystemRegion,
  TrayStatus,
  WindowControl,
  WindowPrefs,
  WindowFrame,
  GpuAdapter,
} from "../contracts";
import type { SocketConnection } from "../contracts/socket";
import { credentials as browserCredentials } from "./credentials";
import { deepLinks } from "./deepLinks";
import { externalContent as browserExternalContent } from "./externalContent";
import { fileSaver } from "./fileSave";
import { http as browserHttp } from "./http";
import { identity as browserIdentity } from "./identity";
import { logFiles } from "./logFiles";
import { nativeProxies as browserNativeProxies } from "./nativeProxies";
import { nativeVoice } from "./nativeVoice";
import { notifier as browserNotifier } from "./notifications";
import { pendingMessages as browserPendingMessages } from "./pendingMessages";
import { settings as browserSettings } from "./settings";
import { socket as browserSocket } from "./socket";
import { inertUnsubscribe, refuse, UnsupportedKeysError } from "./unavailable";
import { urlOpener } from "./urlOpener";

const musicAudio: MusicAudio = {
  support: async () => ({ ok: false, reason: "browser" }),
  listApps: async () => ({ ok: false, code: "unavailable" }),
  start: async () => ({ ok: false, code: "unavailable" }),
  stop: async () => undefined,
};

const appAudio: AppAudio = {
  available: async () => false,
  start: async () => ({ ok: false, code: "unavailable" }),
  stop: async () => undefined,
};

// A browser tab shares through the browser's own picker.
const hostCapture: HostCapture = {
  available: async () => false,
  sources: async () => null,
  start: async () => ({ ok: false, code: "unavailable" }),
  update: async () => false,
  stop: async () => undefined,
};

// A browser tab has no service to keep a call alive in the background, no
// call notification with buttons, and no phone lock to follow.
const callService: CallService = {
  update: () => undefined,
  onAction: () => undefined,
  onLock: () => undefined,
  unlock: () => undefined,
};

// A tab plays a call wherever the browser does, and hears of no phone call.
const mobileAudio: MobileAudio = {
  watch: () => undefined,
  setSession: () => undefined,
  setRoute: () => undefined,
  refresh: () => undefined,
};

// A tab gets no push to wake it: the server does not push to the web client.
const pushRegistration: PushRegistration = {
  supported: false,
  status: async () => null,
  choose: async () => false,
  register: async () => ({ ok: false, reason: "failed" }),
  unregister: async () => undefined,
  unregisterHost: async () => undefined,
  setLive: async () => undefined,
  follow: () => undefined,
  onOpen: () => undefined,
};

// No share sheet in a tab: callers offer no Share.
const shareSheet: ShareSheet = {
  available: false,
  shareFile: () => refuse(),
  shareText: () => refuse(),
  onReceived: inertUnsubscribe,
};

// The version is the one the bundle was built from: the server embeds the
// bundle of its own release, so it is also the server's.
const appMetadata: AppMetadata = {
  getVersion: () => {
    const version = import.meta.env.OWNCORD_APP_VERSION;
    return version === undefined || version === "" ? refuse() : Promise.resolve(version);
  },
};

const appProcess: AppProcess = {
  // A page relaunches by reloading itself.
  relaunch: async () => {
    window.location.reload();
  },
  reportReady: async () => undefined,
};

const autostart: Autostart = {
  available: false,
  isEnabled: async () => false,
  enable: () => refuse(),
  disable: async () => undefined,
};

const inertCredentials: CredentialStore = {
  save: async () => false,
  load: async () => null,
  resume: async () => null,
  delete: async () => false,
  loginWithSavedPassword: async () => null,
};

const devTools: DevTools = {
  available: false,
  open: async () => undefined,
};

const globalShortcuts: GlobalShortcuts = {
  start: async () => undefined,
  supported: async () => false,
  setKeys: async () => undefined,
  status: async () => ({
    backend: "none",
    portalVersion: 0,
    triggers: { ptt: null, mute: null, deafen: null },
    canConfigure: false,
    triggersUnnamed: false,
    sessionRefused: false,
  }),
  bindPortal: () => Promise.reject(new UnsupportedKeysError()),
  configurePortal: () => Promise.reject(new UnsupportedKeysError()),
  onStatusChange: inertUnsubscribe,
  onShortcut: inertUnsubscribe,
};

const inertExternalContent: ExternalContentBroker = {
  preview: async () => ({ ok: false, failure: "unavailable" }),
  image: async () => ({ ok: false, failure: "unavailable" }),
  serverList: async () => ({ ok: false, failure: "unavailable" }),
};

const inertHttp: HttpClient = {
  fetch: () => refuse(),
  onUploadProgress: inertUnsubscribe,
};

const inertIdentity: IdentityStore = {
  saveKey: async () => false,
  loadKey: async () => null,
  deleteKey: async () => false,
  storePin: async () => "no-store",
  getPin: async () => ({ status: "unavailable" }),
};

const inertNativeProxies: NativeProxies = {
  ensureHttpProxy: () => refuse(),
  setLiveKitServerHost: () => undefined,
  resolveLiveKitUrl: (_proxyPath, directUrl) =>
    directUrl === undefined ? refuse() : Promise.resolve(directUrl),
  stopLiveKitProxy: () => undefined,
};

const inertNotifier: Notifier = {
  readsOsPermission: false,
  canFlash: false,
  permissionGranted: async () => false,
  requestPermission: async () => false,
  show: async () => undefined,
  showMessage: async () => undefined,
  showCall: async () => undefined,
  clearCall: async () => undefined,
  clearMessages: async () => undefined,
  onMessageActivated: inertUnsubscribe,
  flashTaskbar: async () => undefined,
  requestAttention: async () => undefined,
  setUnreadBadge: async () => undefined,
};

const inertPendingMessages: PendingMessageStore = {
  load: async () => null,
  save: async () => undefined,
  delete: async () => undefined,
};

const pushToTalk: PushToTalk = {
  init: async () => undefined,
  stop: async () => undefined,
  updateKey: async () => undefined,
  captureKeyPress: () => refuse(),
  supported: async () => false,
};

// The web build is only ever served by one server's portal, so the page
// is bound to its own host. `location.host` is already canonical (lower case,
// no default port), the form every credential and profile key takes.
const serverScope: ServerScope = { fixedHost: globalThis.location.host };

const inertSettings: SettingsStore = {
  load: async () => null,
  save: async () => undefined,
};

function createConnection(): SocketConnection {
  return {
    connect: () => refuse(),
    disconnect: async () => undefined,
    send: () => refuse(),
    acceptCertificate: async () => undefined,
    onStateChange: inertUnsubscribe,
    onMessage: inertUnsubscribe,
    onCertFirstUse: inertUnsubscribe,
    onCertMismatch: inertUnsubscribe,
    startCertListener: async () => undefined,
  };
}

const inertSocket: SocketTransport = { create: createConnection };

/** The members that run only in a secure context. */
interface SecureMembers {
  readonly credentials: CredentialStore;
  readonly externalContent: ExternalContentBroker;
  readonly http: HttpClient;
  readonly identity: IdentityStore;
  readonly notifier: Notifier;
  readonly nativeProxies: NativeProxies;
  readonly pendingMessages: PendingMessageStore;
  readonly settings: SettingsStore;
  readonly socket: SocketTransport;
}

/** True only on a page the browser counts as a secure context (https, or a
 *  loopback host). Read once: a page cannot change it. */
function isSecurePage(): boolean {
  return globalThis.isSecureContext === true;
}

const secureMembers: SecureMembers = isSecurePage()
  ? {
      credentials: browserCredentials,
      externalContent: browserExternalContent,
      http: browserHttp,
      identity: browserIdentity,
      notifier: browserNotifier,
      nativeProxies: browserNativeProxies,
      pendingMessages: browserPendingMessages,
      settings: browserSettings,
      socket: browserSocket,
    }
  : {
      credentials: inertCredentials,
      externalContent: inertExternalContent,
      http: inertHttp,
      identity: inertIdentity,
      notifier: inertNotifier,
      nativeProxies: inertNativeProxies,
      pendingMessages: inertPendingMessages,
      settings: inertSettings,
      socket: inertSocket,
    };

const gameDetector: GameDetector = {
  available: false,
  detect: async () => null,
  listRunningPrograms: async () => [],
  streamingAppRunning: async () => false,
};

const mediaDetector: MediaDetector = {
  available: false,
  detect: async () => ({ state: "none" }),
};

const nativeFiles: NativeFiles = {
  available: false,
  onDrag: inertUnsubscribe,
  clipboardFiles: async () => [],
};

const systemIdle: SystemIdle = {
  idleMs: async () => null,
  follow: () => {},
};

// navigator.language is all a page can know.
const systemRegion: SystemRegion = {
  localeTag: async () => null,
};

const trayStatus: TrayStatus = {
  onStatusChange: inertUnsubscribe,
};

const updater: AppUpdater = {
  available: false,
  checkForUpdate: async () => ({
    available: false,
    version: null,
    body: null,
    manual_upgrade: false,
  }),
  downloadAndInstallUpdate: () => refuse(),
  subscribeToInstall: inertUnsubscribe,
};

const windowControl: WindowControl = {
  available: false,
  isMaximized: async () => false,
  availableMonitors: async () => [],
  outerPosition: async () => ({ x: 0, y: 0 }),
  outerSize: async () => ({ width: 0, height: 0 }),
  center: async () => undefined,
  setFullscreen: async () => undefined,
  setZoom: async () => false,
};

const windowFrame: WindowFrame = {
  info: async () => ({ frameless: false, tiling: false }),
  minimize: async () => undefined,
  toggleMaximize: async () => undefined,
  close: async () => undefined,
  state: async () => ({ maximized: false, fullscreen: false }),
  watch: () => undefined,
  setSnapTarget: async () => undefined,
  onSnapPointer: () => undefined,
};

const windowPrefs: WindowPrefs = {
  load: async () => null,
  set: async () => false,
};

const gpuAdapter: GpuAdapter = {
  available: false,
  list: async () => null,
  set: async () => false,
};

export const browser: Platform = {
  ...secureMembers,
  appAudio,
  hostCapture,
  appMetadata,
  appProcess,
  autostart,
  callService,
  meteredNetwork: {
    isMetered: () => false,
    start: async () => undefined,
  },
  mobileAudio,
  musicAudio,
  pushRegistration,
  deepLinks,
  devTools,
  fileSaver,
  gameDetector,
  nativeFiles,
  mediaDetector,
  logFiles,
  nativeVoice,
  pushToTalk,
  globalShortcuts,
  serverScope,
  shareSheet,
  systemIdle,
  systemRegion,
  trayStatus,
  updater,
  urlOpener,
  window: windowControl,
  windowPrefs,
  windowFrame,
  gpuAdapter,
};

/** The name every caller imports the registry by; the web build swaps modules,
 *  not identifiers. */
export { browser as desktop };
