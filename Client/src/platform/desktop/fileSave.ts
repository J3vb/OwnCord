/**
 * Desktop file save: the native surface behind the `FileSaver` contract — the
 * OS save dialog and the write that follows it.
 *
 * Lifted verbatim from `features/messaging/content/attachments.ts`: the dialog still
 * receives `{ defaultPath }` and the file still receives the caller's bytes.
 * The destination is the user's choice in the dialog; the name it opens with
 * is cleaned first (`cleanFileName`): one name, no folders, no control or
 * format characters, so the dialog starts where it would for any file.
 *
 * The Android app has no save dialog: the suggested name stands in for the
 * location, and the host puts the file in shared storage (`androidFiles.ts`).
 */
import { save } from "@tauri-apps/plugin-dialog";
import { writeFile } from "@tauri-apps/plugin-fs";
import { isAndroidHost } from "@lib/hostPlatform";
import { cleanFileName } from "@lib/text/fileName";
import type { FileSaver } from "../contracts/fileSave";

function toError(err: unknown): Error {
  return err instanceof Error ? err : new Error(String(err));
}

export const fileSaver: FileSaver = {
  async pickSaveLocation(suggestedName) {
    const name = cleanFileName(suggestedName);
    if (isAndroidHost()) return name;
    try {
      return await save({ defaultPath: name });
    } catch (err) {
      throw toError(err);
    }
  },
  async writeFile(path, data) {
    if (isAndroidHost()) return (await import("./androidFiles")).saveToPhone(path, data);
    try {
      await writeFile(path, data);
      return null;
    } catch (err) {
      throw toError(err);
    }
  },
};
