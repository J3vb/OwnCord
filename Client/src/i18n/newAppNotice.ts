import { defineCatalog } from "./format";

/** The one-time notice that points a desktop user to the new OwnCord app. */
export const newAppNoticeText = defineCatalog("newAppNotice", {
  "dialog.eyebrow": "OwnCord",
  "dialog.title": "There is a new OwnCord app",
  "dialog.same": "It looks and works like this one.",
  "dialog.noScreenReader": "It does not work with a screen reader.",
  "dialog.comesAlong": "Your servers and settings can come along.",
  "dialog.signIn": "You only sign in again.",
  "dialog.keepsWorking": "This app keeps working, but it only gets security fixes from now on.",
  "dialog.later": "Later",
  "dialog.download": "Download the new app",
  "dialog.closeLabel": "Close",
});
