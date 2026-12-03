import { defineCatalog } from "./format";

/** Save and share notices: where the Android app put a saved file, and a
 *  share that failed. Its own catalog so the copy loads with the attachment
 *  and lightbox code, not at startup. */
export const fileTransferText = defineCatalog("fileTransfer", {
  savedToPictures: "Saved to Pictures/OwnCord",
  savedToDownloads: "Saved {filename} to Downloads",
  shareFailed: "Couldn't share {filename}",
  downloading: "Downloading {filename}…",
  preparingShare: "Getting {filename} ready to share…",
  alreadyDownloading: "{filename} is already downloading",
  alreadySharing: "{filename} is already getting ready to share",
});
