/** The mutable state one video grid instance keeps, shared by its modules. */
import type { Disposable } from "@lib/disposable";
import type { IconName } from "@lib/icons";
import type { StreamInfo } from "./streamInfo";
import type { TileSize } from "./packLayout";
import type { VideoView } from "../remoteTracks";
import type { PopoutWindow } from "../popout";
import type { ViewToggle, CellEntry } from "./gridShared";
import type { TileConfig, VideoGridCallbacks, GridPerson, GridMusic, CallState } from "./VideoGrid";

export interface GridState {
  root: HTMLDivElement | null;
  readonly cells: Map<number, CellEntry>;
  /** The focused tile: pinned, with the others Small (see tileFocus.ts). */
  focusedTileId: number | null;
  /** The sizes and pins the tiles had before focus, put back when it ends. */
  focusSaved: { sizes: Map<number, TileSize>; pinned: Set<number> } | null;
  /** The size the viewer chose for a tile, over its default. */
  readonly tileSizes: Map<number, TileSize>;
  /** Tiles the viewer pinned: shown large and placed first. */
  readonly pinned: Set<number>;
  people: readonly GridPerson[];
  readonly personCells: Map<number, HTMLDivElement>;
  /** The remote members sharing music, as the host last gave them, and
   *  their cards (see gridMusicTile.ts). */
  music: readonly GridMusic[];
  readonly musicCells: Map<number, HTMLDivElement>;
  resizeObserver: ResizeObserver | null;
  /** Owns the grid window's pixel-ratio change listener (observeGrid). */
  pixelRatioWatch: Disposable | null;
  resizeRafId: number;
  /** The window `resizeRafId` was requested on. */
  rafWindow: Window;
  callbacks: VideoGridCallbacks;
  speaking: ReadonlySet<number>;
  userAudioState: ReadonlyMap<number, { muted: boolean; deafened: boolean }>;
  streamViewers: ReadonlyMap<number, readonly string[]>;
  /** The tile in HTML full screen, or in the theatre fallback. */
  fullscreenTile: number | null;
  theatreTile: number | null;
  /** Back and the landscape request held for a full-screen tile on a phone. */
  phoneFullscreen: { end(): void } | null;
  callState: CallState;
  /** Whether the flip button may show: asked once per camera-on. */
  flipCheck: "idle" | "checking" | "yes" | "no";
  flipCheckGen: number;
  flipping: boolean;
  /** The call view (setExitVisible): View button, control bar, filters. */
  callView: boolean;
  viewBar: HTMLElement | null;
  callBar: HTMLElement | null;
  readonly viewOn: Record<ViewToggle, boolean>;
  /** The last layout seated the participant strip with someone in it (even
   *  while the View toggle hides it): the People button shows only then. */
  stripInUse: boolean;
  statsTimer: ReturnType<typeof setInterval> | null;
  statsTile: number | null;
  viewResizeTimer: ReturnType<typeof setTimeout> | null;
  /** Streams the voice roster asked to watch before their tile was offered. */
  readonly pendingWatch: Set<number>;
  /** Owns the grid's document listeners (full-screen changes, theatre keys). */
  readonly gridListeners: Disposable;
  /** The whole call in a window of its own (the call view's Pop out), and
   *  where the grid goes back to. */
  callPop: PopoutWindow | null;
  callHome: Element | null;
  /** The call view's View button, where focus comes back after Bring back. */
  viewBtn: HTMLButtonElement | null;
  /** The pop-out closes for Bring back (true) or because the call view ended. */
  popRestore: boolean;
  readonly lastInfo: Map<number, StreamInfo>;
  /** The readout module, once a poll has loaded it (the chip shows only
   *  after one has). */
  infoModule: typeof import("./streamInfo") | null;
  /** Bumped by every show and hide, so a mini-player still loading opens
   *  only if nothing has changed the request since. */
  miniRequest: number;
  /** A live picture is drawn, as last reported (`videoOnScreen.ts`). */
  onScreen: boolean;
  /** Owns the call view's Command Deck chrome; null while it is not up. */
  deckChrome: Disposable | null;
}

/** Every function the grid's modules share, filled in once by createVideoGrid. */
export interface GridApi {
  doc(): Document;
  applyGridSizes(): void;
  /** Forget the participant strip (the grid is torn down). */
  resetPeopleStrip(): void;
  /** Pack again when the tile's picture changes shape. */
  watchTileShape(entry: CellEntry): void;
  /** Choose a tile's size (a pinned tile is unpinned by it). */
  setTileSize(tileId: number, size: TileSize): void;
  /** Pin the tile, or unpin it. */
  toggleTilePin(tileId: number): void;
  /** Forget a tile's size and pin (its stream ended for good). */
  forgetTileSize(tileId: number): void;
  /** Forget every tile's size and pin (the call's streams are cleared). */
  forgetTileSizes(): void;
  /** The tile's size and pin as the menu and the controls show them. */
  tileArrangement(tileId: number): { size: TileSize; pinned: boolean };
  /** Show or hide each tile's size controls for the layout in use. */
  syncTileArrange(): void;
  /** The tile's size and pin controls. */
  buildTileArrange(tileId: number): HTMLElement;
  syncPeople(): void;
  /** Bring the music cards in line with the sharers. */
  syncMusic(): void;
  setMusic(music: readonly GridMusic[]): void;
  resetMusic(): void;
  /** A Music volume changed: move the slider of that sharer's card. */
  onMusicVolume(e: Event): void;
  /** The music cards in layout order. */
  musicTiles(): HTMLDivElement[];
  hiddenByView(el: HTMLDivElement, config: TileConfig | undefined): boolean;
  applyViewFilters(): void;
  shownTiles(): HTMLDivElement[];
  allTiles(): HTMLDivElement[];
  relayout(): void;
  scheduleResize(): void;
  captureFocusedControl(): { userId: number; control: string } | null;
  restoreFocusedControl(saved: { userId: number; control: string } | null): void;
  syncTileNav(): void;
  appendChrome(): void;
  isChrome(node: Node): boolean;
  beforeChrome(el: HTMLElement): void;
  setFocusedTile(tileId: number | null): void;
  isFullscreen(tileId: number): boolean;
  toggleFullscreen(tileId: number): void;
  leaveFullscreen(): void;
  enterTheatre(tileId: number): void;
  leaveTheatre(): void;
  onTheatreKey(e: KeyboardEvent): void;
  onFullscreenChange(): void;
  syncFullscreenUi(): void;
  observeGrid(): void;
  unobserveGrid(): void;
  windowFullscreen(on: boolean): void;
  dropFullscreen(): void;
  buildCallControls(
    cc: NonNullable<VideoGridCallbacks["callControls"]>,
    inCallView?: boolean,
  ): HTMLElement;
  drawCallState(bar: Element): void;
  redrawCallBars(): void;
  syncFlipCheck(): void;
  mediaLockReason(): string | null;
  drawMediaButton(btn: HTMLButtonElement, on: boolean, icon: IconName): void;
  buildViewBar(): HTMLElement;
  /** The View menu above `anchor`, or below it at its `bottom` edge;
   *  `withChat` adds Show chat. */
  openViewMenu(anchor: HTMLButtonElement, withChat: boolean, edge?: "top" | "bottom"): void;
  popOutCall(): void;
  closeCallPopout(restore: boolean): void;
  bringCallBack(byUser: boolean): void;
  setView(key: ViewToggle, on: boolean): void;
  loadViewPrefs(): void;
  setCallView(on: boolean): void;
  /** Take down the call view's View bar and control bar, keeping the pop-out. */
  dropCallChrome(): void;
  /** Rebuild the call chrome when the Deck switch no longer matches it. */
  recheckDeckGate(): void;
  rebuildCallChrome(): void;
  redrawDeckChrome(): void;
  syncStatsPolling(): void;
  pollStats(tileId: number): Promise<void>;
  toggleStats(tileId: number, chip: HTMLButtonElement): void;
  viewOf(id: number, entry: CellEntry): VideoView;
  syncViews(): void;
  /** Report whether a live picture is drawn, when that changed. */
  syncOnScreen(): void;
  scheduleViewSync(): void;
  togglePopout(tileId: number): void;
  bringBack(entry: CellEntry, byUser: boolean): void;
  watchedTile(): number | null;
  showMiniPlayer(): void;
  hideMiniPlayer(): void;
  getFocusedTileIdFn(): number | null;
  forgetWatch(tileId: number): void;
  setWatching(tileId: number, on: boolean): void;
  setStopped(tileId: number, stopped: boolean, moveFocus?: boolean): void;
  watch(tileId: number): void;
  attachTrackLifecycle(userId: number, stream: MediaStream): void;
  buildSelfCover(
    tileId: number,
    stream: MediaStream,
    hasAudio: boolean,
    signal: AbortSignal,
  ): HTMLDivElement;
  addStream(
    userId: number,
    username: string,
    stream: MediaStream | null,
    config?: TileConfig,
  ): void;
  tileMenuOptions(
    x: number,
    y: number,
    tileId: number,
    entry: CellEntry,
    config: TileConfig,
    opener?: HTMLElement,
  ): void;
  selfMenuOptions(
    x: number,
    y: number,
    tileId: number,
    entry: CellEntry,
    opener?: HTMLElement,
  ): void;
  applyVolume(audioUserId: number, isScreenshare: boolean, volume: number, muted: boolean): void;
  onUserLocalMute(e: Event): void;
  setLabel(userId: number, username: string, name?: string): void;
  removeStream(userId: number): void;
  holdForRepublish(userId: number, entry: CellEntry, owner: number, screenshare: boolean): void;
  endStream(userId: number): void;
  dropTile(userId: number, keepWatch?: boolean): void;
  clearStreams(): void;
  hasStreams(): boolean;
  stateTiles(): [HTMLDivElement, number | null][];
  applySpeaking(): void;
  applyUserAudioState(): void;
  applyStreamViewers(): void;
}
