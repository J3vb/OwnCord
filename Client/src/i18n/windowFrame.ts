import { defineCatalog } from "./format";

/** The app's own title bar: its window buttons. Shown from the first screen on. */
export const windowFrameText = defineCatalog("windowFrame", {
  "controls.label": "Window",
  minimize: "Minimize",
  maximize: "Maximize",
  restore: "Restore",
  close: "Close",
  appName: "OwnCord",
});
