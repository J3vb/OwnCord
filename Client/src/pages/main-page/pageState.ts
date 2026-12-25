/** The mutable state one main page instance keeps, shared by its modules. */
import type { MountableComponent } from "@lib/text/safeRender";
import type { UserStatus } from "@lib/types";
import type { VideoGridComponent } from "../../features/voice/videoGrid/VideoGrid";
import type { ServerBannerControl } from "../../features/server-rail/ServerBanner";
import type { ServerSwitcherDeps } from "../../features/server-rail/switcherOptions";
import type { ToastContainer } from "@lib/ui/toastContainer";
import type { AutoIdleController } from "@lib/presence/autoIdle";
import type { GameActivityLoop } from "@lib/presence/gameActivity";
import type { MusicActivityLoop } from "@lib/presence/musicActivity";
import type { StatusTimerWatcher } from "../../features/presence/statusTimer";
import type { CallChat } from "../../features/voice/callChat";
import type { MessageController } from "../../features/messaging/MessageController";
import type { ReactionController } from "../../features/messaging/ReactionController";
import type { VideoModeController, VideoPanelHost } from "../../features/voice/VideoModeController";
import type { ChannelController } from "./ChannelController";
import type { DmProfileSidebarComponent } from "../../features/direct-messages/DmProfileSidebar";
import type { GroupMemberPanelController } from "../../features/direct-messages/GroupMemberPanelController";
import type { IncomingCallBannerComponent } from "../../features/direct-messages/IncomingCallBanner";
import type { RingController, OutgoingCall } from "@lib/voice/callRing";
import type { DmCallPanelComponent } from "../../features/direct-messages/DmCallPanel";
import type { PopupCallKit } from "../../features/direct-messages/callPanelWiring";
import type { SidebarDrawer } from "./SidebarDrawer";
import type { MemberColumn } from "../../features/members/memberColumn";
import type { ContentNavigator } from "../../features/navigation/contentView";
import type { MainPageOptions } from "../MainPage";

import type { Disposable } from "@lib/disposable";
import type { VoiceState } from "@stores/voice.store";
import type { SidebarAreaResult } from "./SidebarArea";
import type { ChatAreaResult } from "./ChatArea";
import type { QuickSwitcherManager } from "./OverlayManagers";
import type { VoiceWidgetCallbacks } from "./VoiceCallbacks";
import type { Channel } from "../../stores/channels.store";
import type { VoiceModMenuOptions } from "../../features/channels/sidebar/volumeMenu";
export interface PageState {
  readonly options: MainPageOptions;
  readonly ws: MainPageOptions["ws"];
  readonly api: MainPageOptions["api"];
  readonly apiConfig: Readonly<import("@lib/api").ApiClientConfig>;
  readonly cacheScope: string | null;
  readonly unsubCacheScope: () => void;
  readonly limiters: import("@lib/net/rateLimiter").RateLimiterSet;
  readonly presenceSender: import("../../features/presence/presence").PresenceSender;
  container: Element | null;
  root: HTMLDivElement | null;
  /** Set by destroy(), so a lazily-loaded controller that resolves after the
   *  page is gone never mounts its listeners onto a dead tree. */
  tornDown: boolean;
  // Child components tracked for cleanup
  children: MountableComponent[];
  unsubscribers: Array<() => void>;
  // Refs we need to update reactively
  banner: ServerBannerControl | null;
  // Video grid (owned by ChatArea, referenced for remote video wiring)
  videoGrid: VideoGridComponent | null;
  // Extracted controllers (created in mount)
  msgCtrl: MessageController | null;
  reactionCtrl: ReactionController | null;
  videoModeCtrl: VideoModeController | null;
  callChat: CallChat | null;
  channelCtrl: ChannelController | null;
  /** Inactivity watcher that flips the status to idle after ten quiet
   *  minutes. Started once the socket is up, torn down with the page. */
  autoIdle: AutoIdleController | null;
  /** Reports the game running on this machine. Desktop only, and
   *  loaded on first use so the web build and the startup path never carry it. */
  gameActivity: GameActivityLoop | null;
  musicActivity: MusicActivityLoop | null;
  speakingActivityTimer: ReturnType<typeof setInterval> | null;
  statusTimerWatcher: StatusTimerWatcher | null;
  // Toast container for user-facing error feedback
  toast: ToastContainer | null;
  // DM profile sidebar (right panel, toggled via DM header click)
  dmProfileSidebar: DmProfileSidebarComponent | null;
  dmProfileSlot: HTMLDivElement | null;
  /** The header's "Show User Profile" toggle; its aria-pressed follows the panel. */
  dmProfileBtn: HTMLButtonElement | null;
  /** The DM the open panel shows; moves with a DM-to-DM switch. */
  dmProfileChannelId: number;
  /** Tears down the store subscriptions that keep an open profile panel's
   *  status/name live (see toggleDmProfile) -- null while the panel is
   *  closed. Always cleared alongside dmProfileSidebar itself. */
  dmProfileUnsub: (() => void) | null;
  /** The in-flight load of the lazily-imported panel -- non-null from an open
   *  click until the panel mounts. The panel opens rarely (a DM header click),
   *  so its code stays out of the eager bundle. A pending load counts as open,
   *  and closeDmProfile clears it, so the import mounts only if it is still
   *  the current load when it resolves. */
  dmProfileLoad: object | null;
  // Group DM member panel: mounted in the same slot as the 1:1
  // profile panel, only one of the two showing at a time.
  // The controller's code loads the first time a group DM is on screen, so a
  // session that never opens one never pays for it.
  groupPanelCtrl: GroupMemberPanelController | null;
  groupPanelLoad: Promise<void> | null;
  /** The header's "Show Member List" toggle; its aria-pressed follows the panel. */
  dmMembersBtn: HTMLButtonElement | null;
  // The content view (Message Requests, Moderation) shown in place of
  // the chat column. Created in mount, once the chat column exists.
  contentNav: ContentNavigator | null;
  // DM calls: the banner draws a ring, the controller owns its lifetime.
  callBanner: IncomingCallBannerComponent | null;
  ringCtrl: RingController | null;
  // The caller's side of a ring, and the in-DM panel that draws both sides.
  outgoingCall: OutgoingCall | null;
  callPanel: DmCallPanelComponent | null;
  /** The Deck popup chat's call strip and the kit it is made from; both null until the panel's chunk loads. */
  popupCallPanel: DmCallPanelComponent | null;
  popupCallKit: Promise<PopupCallKit | null>;
  /** The loaded panel as the video controller's host: one object per panel,
   *  since the controller tells hosts apart by identity. */
  callPanelHost: VideoPanelHost | null;
  /** The popup strip as a host; unset until a strip attaches (MainPage's line cap leaves no room to initialise it). */
  popupCallHost?: VideoPanelHost | null;
  /** "Join with video": turn the camera on once this call is connected. */
  cameraOnJoin: number | null;
  // The narrow-width sidebar drawer (WCAG 1.4.10). Null above 800px in
  // practice, but always created so the breakpoint is decided by CSS, not JS.
  sidebarDrawer: SidebarDrawer | null;
  // The right-hand member column's controller (3C-6b). Loaded on demand; the
  // <aside> itself always exists so the header toggle's aria-controls resolves.
  memberColumn: MemberColumn | null;
  /** The call view is up in this window (callChat's capable state). */
  callViewUp: boolean;
  lastRingAt: number;
  /** Envelope id of the newest call_ring, so a refusal answering an earlier
   *  ring cannot clear a newer outgoing call. */
  lastRingId: string | null;
  ringTimer: ReturnType<typeof setTimeout> | null;
  ringJoinWatch: (() => void) | null;
}

/** Every function the main page's modules share, filled in once by createMainPage. */
export interface PageApi {
  withGroupPanel(act: (ctrl: GroupMemberPanelController) => void, force?: boolean): void;
  toggleDmProfile(): void;
  closeDmProfileByUser(): void;
  syncDmProfileButton(): void;
  syncDmProfileToActive(): void;
  bindDmProfileLive(channelId: number, recipientId: number): void;
  dmProfileBlockName(fallback: string): string;
  openDmProfileFor(channelId: number, focus: boolean): boolean;
  closeDmProfile(): void;
  joinDmCall(channelId: number): void;
  startCall(withVideo?: boolean): void;
  startCallIn(channelId: number, withVideo?: boolean): void;
  cancelPendingRing(): void;
  ringAfterJoin(channelId: number): void;
  ringCallees(channelId: number, inCall?: boolean): void;
  sendRing(channelId: number): void;
  syncRingSurfaces(): void;
  acceptRing(withVideo: boolean): void;
  restoreSavedPresence(): void;
  applyPresence(status: UserStatus): void;
}

/** The values main page's mount() builds, shared by its mount steps. */
export interface MountScope {
  target: Element;
  // A sign-in not yet reviewed: listed on connect and on window focus.
  sessionNotice: Disposable;
  pollSessions: () => void;
  // --- Main .app row ---
  app: HTMLDivElement;
  // --- Sidebar (server strip + channel sidebar + voice widget + user bar) ---
  sidebar: SidebarAreaResult;
  // --- Chat area ---
  chatAreaResult: ChatAreaResult;
  // Opening the call view selects the voice channel; its chat sits beside the grid.
  callChatBtn: HTMLButtonElement;
  // The composer of the channel on screen, else the header's menu button
  // (shown only at narrow width, where the closed sidebar is inert), else
  // the sidebar's first control that is not hidden (a hidden header action
  // — Invite or Audit Log without the permission, Mark All as Read with
  // nothing unread — would swallow the focus call and leave it on <body>):
  // the first of them that takes focus.
  focusReachable: () => HTMLElement | null;
  // The member column: always present, hidden until MemberColumn shows it.
  memberColumnEl: HTMLElement;
  memberColumnBody: HTMLDivElement;
  // The server switcher's inputs (null in the web portal) and Classic's rail slot.
  switcher: ServerSwitcherDeps | null;
  railSlot: HTMLDivElement | null;
  layoutOwner: Disposable;
  // --- Moderation notices: persistent, above the app row ---
  notices: Disposable;
  // Settings overlay (built by features/settings on its first open)
  settingsOverlay: MountableComponent;
  // Quick switcher (Ctrl+K)
  // Don't fire while the settings panel is on top of it — same guard as
  // attachGlobalKeybinds below, reading the same source of truth.
  qsManager: QuickSwitcherManager;
  // The rest of the shortcuts listed on the settings Keybinds tab.
  voiceKeybindActions: VoiceWidgetCallbacks;
  shortcutsOverlay: typeof import("../../features/navigation/ShortcutsOverlay") | null;
  shortcutsClosed: boolean;
  // The label shown on a video tile: memberDisplayName when known —
  // the same identity a rename shows everywhere else (ChannelSidebar's
  // voice roster, message rows, the member list) — falling back to the
  // voice roster's (possibly frozen) username, then a placeholder. Single
  // writer so tile creation (setOnRemoteVideo below) and tile relabeling
  // on a mid-call rename (the voiceStore subscriber below) cannot disagree.
  //
  // Self-aware, because the relabel loop walks the whole voice roster and the
  // roster includes you: VideoModeController registers the local tiles as
  // "<name> (You)" / "Your Screen", and a bare remote label written over them
  // leaves your own tile indistinguishable from a participant's.
  // These two branches must keep matching VideoModeController's addStream
  // labels — that is what the test pins.
  tileMenu: {
    readonly onProfile?: (userId: number, x: number, y: number) => void;
    readonly onMessage?: (userId: number) => void;
    readonly moderation?: (userId: number) => VoiceModMenuOptions | string | undefined;
  } & { readonly destroy: () => void };
  prevVideoSignature: string;
  prevSpeaking: string;
  prevAudioState: string;
  prevViewers: string;
  prevMusic: string;
  prevCallState: string;
  /** Your call state for the grid's call controls, from the voice store and
   *  the chat socket (camera and share freeze while it is down). */
  syncCallState: (state: VoiceState) => void;
  prevTileLabels: Map<number, string>;
  // A page rebuilt while already in voice (reconnect) loads the grid now.
  gridLoadChannel: number | null;
  // Only the channel that owns the current call keeps the grid up: the joined
  // voice channel (its chat sits beside the grid) or the DM whose
  // call panel shows the video above the chat (its own update re-seats the
  // grid through onVideoHostChange). Every other channel mounts a chat
  // surface and must dismiss it, another voice channel's chat opened from
  // its menu included.
  showChatFor: (active: { id: number; type: string }) => void;
  // --- Subscribe to channel changes ---
  unsubChannels: () => void;
  active: Channel | null;
}
