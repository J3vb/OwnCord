import { defineCatalog } from "./format";

/** The one-time notice that closed-app push needs a push app
 *  (features/push/pushSetupNotice.ts). Its own catalog so the copy loads with
 *  that lazy module, not at startup. */
export const pushNoticeText = defineCatalog("pushNotice", {
  setupNotice:
    "OwnCord can't notify you while it is closed until a push app such as ntfy is set up.",
  setupAction: "Set up",
});
