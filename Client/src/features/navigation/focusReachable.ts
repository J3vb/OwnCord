/**
 * Where the focus lands when the control that had it is gone: the main
 * page's fallback for overlays and views that close with no opener to return
 * to.
 */
import { isPhoneLayout } from "@lib/ui/bottomSheet";
import { focusFirst } from "@lib/ui/focusFirst";

// The composer of the channel on screen, else the header's menu button
// (shown only at narrow width, where the closed sidebar is inert), else
// the sidebar's first control that is not hidden (a hidden header action
// — Invite or Audit Log without the permission, Mark All as Read with
// nothing unread — would swallow the focus call and leave it on <body>):
// the first of them that takes focus. On a phone the composer is skipped:
// focusing it raises the keyboard over the chat.
export function createFocusReachable(
  inputSlot: HTMLElement,
  sidebarToggle: HTMLElement,
  sidebarWrapper: HTMLElement,
): () => HTMLElement | null {
  return (): HTMLElement | null => {
    return focusFirst([
      isPhoneLayout() ? null : inputSlot.querySelector<HTMLElement>("textarea:enabled"),
      sidebarToggle,
      ...Array.from(sidebarWrapper.querySelectorAll<HTMLElement>("button")).filter(
        (b) => b.style.display !== "none" && b.style.visibility !== "hidden",
      ),
    ]);
  };
}
