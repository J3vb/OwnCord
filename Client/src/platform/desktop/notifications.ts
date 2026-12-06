// The native notifier: the notification plugin and the window's attention
// request. Lifted verbatim from `features/notifications/notifications.ts`, where the Web
// Notification fallback stays — it is the caller's, not the seam's.
//
// The plugins stay dynamic `import()`s: neither is part of the startup chunk
// today, and this registry is statically reachable from the entry. The event
// API is a static import — `platform/desktop/trayStatus.ts` already brings it
// into the startup closure, so the subscription below costs no new chunk.
import { listen } from "@tauri-apps/api/event";
import { createLogger } from "@lib/logger";
import { invokeOrThrow, tryInvoke } from "./nativeInvoke";
import type { Notifier, NotifierShowOptions, NotificationTarget } from "../contracts/notifications";

const log = createLogger("notifications");

// The host command runs off the UI thread, so two calls in flight could land
// out of order and leave an old count on the taskbar. Send one at a time, and
// always the newest count asked for.
let badgeQueued: number | null = null;
let badgeDrain: Promise<void> | null = null;

async function drainBadge(): Promise<void> {
  for (;;) {
    const count = badgeQueued;
    if (count === null) {
      // Cleared in the same tick as the empty check, so a call arriving now
      // starts a new drain instead of waiting on this finished one.
      badgeDrain = null;
      return;
    }
    badgeQueued = null;
    // oxlint-disable-next-line no-await-in-loop -- one call at a time keeps the counts in order
    const result = await tryInvoke("set_unread_badge", { count });
    if (!result.ok) log.debug("unread badge not shown", result.error);
  }
}

// Whether the window's attention request reaches the desktop. True until the
// host answers (`loadCapabilities`, a startup step): GTK drops the request on
// a Wayland session, where the host says false. A host too old to answer keeps
// the switch, as before.
let attentionSupported = true;

export const notifier: Notifier = {
  // tauri-plugin-notification's desktop backend hard-codes both the
  // permission state and the request answer to "granted".
  readsOsPermission: false,
  get canFlash(): boolean {
    return attentionSupported;
  },
  async loadCapabilities(): Promise<void> {
    const result = await tryInvoke<boolean>("window_attention_supported");
    if (result.ok) attentionSupported = result.value;
    else log.debug("window attention support unknown; keeping the flash switch", result.error);
  },
  async permissionGranted(): Promise<boolean> {
    const { isPermissionGranted } = await import("@tauri-apps/plugin-notification");
    return isPermissionGranted();
  },
  async requestPermission(): Promise<boolean> {
    const { requestPermission } = await import("@tauri-apps/plugin-notification");
    const result = await requestPermission();
    return result === "granted";
  },
  async show(title: string, body: string, options?: NotifierShowOptions): Promise<void> {
    const { sendNotification } = await import("@tauri-apps/plugin-notification");
    sendNotification(
      options?.icon === undefined ? { title, body } : { title, body, icon: options.icon },
    );
  },
  // The plugin's desktop backend drops the click callback, so a message
  // notification goes through the host's own command (see
  // src-tauri/src/message_notification.rs). On macOS and Linux it hears the
  // activation and emits `notification-click`; on Windows it shows a
  // protocol-activation toast whose click comes back as an `owncord://message`
  // deep link instead, so this event never fires there.
  // A refusal still rejects: `features/notifications/notifications.ts` falls back to a Web
  // Notification on it.
  async showMessage(title: string, body: string, target: NotificationTarget): Promise<void> {
    await invokeOrThrow("notify_message", {
      title,
      body,
      host: target.host,
      channelId: target.channelId,
      messageId: target.messageId,
    });
  },
  // A call is the same command with no message id: the host then opens the
  // DM (`owncord://channel/…` on Windows) instead of a message. A ringing
  // call's toast is tagged by its channel so `clearCall` can withdraw it.
  async showCall(title: string, body: string, target, ringing = false): Promise<void> {
    await invokeOrThrow("notify_message", {
      title,
      body,
      host: target.host,
      channelId: target.channelId,
      ring: ringing,
    });
  },
  async clearCall(channelId: number): Promise<void> {
    await invokeOrThrow("clear_call_notification", { channelId });
  },
  async clearMessages(): Promise<void> {},
  onMessageActivated(handler: (target: NotificationTarget) => void): () => void {
    let active = true;
    let unlisten: (() => void) | null = null;
    void listen<NotificationTarget>("notification-click", (e) => {
      if (active) handler(e.payload);
    })
      .then((stop) => {
        if (active) unlisten = stop;
        else stop();
      })
      .catch((err: unknown) => log.warn("notification-click listen failed", err));
    return () => {
      active = false;
      unlisten?.();
    };
  },
  async flashTaskbar(): Promise<void> {
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    const win = getCurrentWindow();
    await win.requestUserAttention(2); // Informational attention
  },
  async requestAttention(): Promise<void> {
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    await getCurrentWindow().requestUserAttention(1); // Critical: until focused
  },
  // One host command draws the overlay (Windows) or launcher count (Linux,
  // macOS) and sets the tray tooltip (src-tauri/src/unread_badge.rs).
  // A host with no badge (an older build) leaves the count unshown; nothing
  // for the caller to do about it.
  setUnreadBadge(count: number): Promise<void> {
    badgeQueued = count;
    badgeDrain ??= drainBadge();
    return badgeDrain;
  },
};
