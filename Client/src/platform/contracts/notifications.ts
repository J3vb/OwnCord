/**
 * Desktop notifications and the taskbar flash. Which notification fires, and
 * the Web Notification fallback when this seam rejects, are the caller's
 * (`features/notifications/notifications.ts`). The platform seam lifted the native calls out of its private
 * helpers in place, pinned them with `notifier.suite.ts`, then moved them to
 * `platform/desktop/notifications.ts`.
 */
export interface NotifierShowOptions {
  readonly icon?: string;
}

/**
 * Where a clicked notification should take the reader: the message it was
 * raised for, on the server (`host`) it came from — channel and message ids are
 * only unique per server. The native host reports the target back when the
 * user activates the notification, and the app opens it. A call notification
 * names no message: it opens the DM itself.
 */
export interface NotificationTarget {
  readonly host: string;
  readonly channelId: number;
  readonly messageId?: number;
}

/** What a host that rings by itself (`ringsCalls`) may hear of a ring. */
export interface CallRingTiming {
  /** When the ring's answer window ends, in ms since the epoch: the host's
   *  notification goes by itself a little after it. */
  readonly answerBy?: number;
  /** A ring the app hands over as the user leaves it: the host shows it only
   *  while the screen is on, and refuses it otherwise. */
  readonly screenOnOnly?: boolean;
}

export interface Notifier {
  /**
   * Whether `permissionGranted()` observes the OS setting. The Tauri desktop
   * plugin answers "granted" without asking the OS, so its reading proves
   * nothing and a settings surface must not present it as the system's state.
   */
  readonly readsOsPermission: boolean;
  /**
   * Set where the host's own notification of a ringing call rings by itself
   * (the Android app: the phone's ringtone, for as long as it is up). The
   * app's chime then stays quiet for a ring `showCall` took, and rings after
   * all for one it rejected.
   */
  readonly ringsCalls?: boolean;
  /**
   * Whether `flashTaskbar` can do anything here: false where there is no app
   * window to flash (a browser tab, the Android app), or where the desktop
   * ignores the window's attention request (a Linux Wayland session, known
   * once `loadCapabilities` has resolved), so a settings surface leaves its
   * switch out.
   */
  readonly canFlash: boolean;
  /**
   * Asks the host what it supports here, once at startup; `canFlash` follows
   * the answer. Never rejects: an unanswered question keeps the defaults.
   */
  loadCapabilities?(): Promise<void>;
  permissionGranted(): Promise<boolean>;
  requestPermission(): Promise<boolean>;
  show(title: string, body: string, options?: NotifierShowOptions): Promise<void>;
  /**
   * Show a notification that opens `target` when the user activates it. The
   * desktop notifier cannot deliver activation through the Tauri plugin (its
   * desktop backend drops clicks), so this routes through the native host's
   * own command; `onMessageActivated` receives the click.
   */
  showMessage(title: string, body: string, target: NotificationTarget): Promise<void>;
  /**
   * Show an incoming- or missed-call notification that opens the DM `target`
   * names when activated. Same delivery as `showMessage`, so the click reaches
   * `onMessageActivated`, with no `messageId`. `ringing` marks the incoming
   * ring's notification, which `clearCall` withdraws when the ring ends.
   * Showing it again for a call that still rings (it was rung again) starts
   * its time over. `quiet` asks a host that rings by itself (`ringsCalls`) to
   * show this ring without its sound; on such a host the ringing call's
   * notification has buttons, and those and its tap come back through
   * `CallService.onAction`, not `onMessageActivated`. `ring` says more of a
   * ringing call to such a host (`CallRingTiming`).
   */
  showCall(
    title: string,
    body: string,
    target: { host: string; channelId: number },
    ringing?: boolean,
    quiet?: boolean,
    ring?: CallRingTiming,
  ): Promise<void>;
  /**
   * Withdraw the ringing call notification for `channelId` from the
   * notification centre. Windows and Android; elsewhere a no-op. `answered`
   * says the user answered the ring in the app.
   */
  clearCall(channelId: number, answered?: boolean): Promise<void>;
  /**
   * Withdraw the message notifications shown for `channelId` (every one when
   * no id is given) once the reader has seen that channel. Android only: a
   * desktop toast leaves the screen on its own, so elsewhere a no-op.
   */
  clearMessages(channelId?: number): Promise<void>;
  /**
   * Subscribe to activations of message notifications. `handler` gets the
   * target the user clicked; the return value unsubscribes. Delivered once per
   * click, and never for a dismissal.
   */
  onMessageActivated(handler: (target: NotificationTarget) => void): () => void;
  /** Draw attention to the app window (taskbar flash / dock bounce). */
  flashTaskbar(): Promise<void>;
  /**
   * The urgent kind of `flashTaskbar`, for a ringing call: the taskbar keeps
   * flashing (the dock keeps bouncing) until the window is focused.
   */
  requestAttention(): Promise<void>;
  /**
   * Show `count` unread mentions on the taskbar button and the tray tooltip;
   * 0 clears both. The caller pushes when the count changes, and again when
   * the window is shown or focused (Windows drops the overlay when the taskbar
   * button is recreated); never per message while the count is unchanged.
   */
  setUnreadBadge(count: number): Promise<void>;
}
