/**
 * Desktop external-content broker: the native surface behind the
 * `ExternalContentBroker` contract — `external_preview` answers with the typed
 * minimum, `external_image` with raw IPC bytes (never base64; an `ArrayBuffer`, or a
 * number array on the postMessage fallback), which become a same-origin `Blob`
 * here so the GIF-freeze canvas path stays untainted.
 *
 * The native side reports a refusal as its failure class and nothing more;
 * anything else — including no native host at all — reads as "unavailable",
 * so a caller never has to tell a thrown error from a refusal.
 */
import type {
  ExternalContentBroker,
  ExternalContentFailure,
  ExternalContentResult,
  ExternalPreview,
  ListedServer,
} from "../contracts/externalContent";
import { createLogger } from "@lib/logger";
import { ipcBytes } from "./ipcBytes";
import { tryInvoke, type NativeResult } from "./nativeInvoke";

const log = createLogger("externalContent");
let warnedPostMessageIpc = false;

const FAILURES: readonly string[] = [
  "blocked-destination",
  "too-many-redirects",
  "oversized",
  "wrong-type",
  "expired-handle",
  "unavailable",
] satisfies readonly ExternalContentFailure[];

// Each command is named literally at its call site below, so the
// platform-contracts count (a grep for the literal command name) sees them.
function settle<T>(result: NativeResult<T>): ExternalContentResult<T> {
  if (result.ok) return result;
  const { reason } = result.error;
  const failure = typeof reason === "string" && FAILURES.includes(reason) ? reason : "unavailable";
  return { ok: false, failure: failure as ExternalContentFailure };
}

/** The raster type of `bytes` by signature — the same allowlist the native
 *  broker already enforced — so the Blob a caller gets says what it holds. */
function sniffImageType(bytes: Uint8Array): string {
  const starts = (sig: readonly number[], at = 0): boolean =>
    sig.every((b, i) => bytes[at + i] === b);
  if (starts([0x47, 0x49, 0x46, 0x38])) return "image/gif";
  if (starts([0x89, 0x50, 0x4e, 0x47])) return "image/png";
  if (starts([0xff, 0xd8, 0xff])) return "image/jpeg";
  if (starts([0x57, 0x45, 0x42, 0x50], 8)) return "image/webp";
  if (starts([0x66, 0x74, 0x79, 0x70], 4)) return "image/avif";
  if (starts([0x42, 0x4d])) return "image/bmp";
  return "";
}

export const externalContent: ExternalContentBroker = {
  preview: async (partition, url) =>
    settle(await tryInvoke<ExternalPreview>("external_preview", { partition, url })),

  serverList: async (url) =>
    settle(await tryInvoke<readonly ListedServer[]>("external_server_list", { url })),

  async image(partition, source) {
    const args = "handle" in source ? { handle: source.handle } : { url: source.url };
    const result = settle(
      await tryInvoke<ArrayBuffer | number[]>("external_image", { partition, ...args }),
    );
    if (!result.ok) return result;
    if (Array.isArray(result.value) && !warnedPostMessageIpc) {
      warnedPostMessageIpc = true;
      // i18n-exempt: log line, never displayed
      log.warn(
        "native host is on the postMessage IPC fallback; raw bytes arrive as a number array",
      );
    }
    const bytes = ipcBytes(result.value);
    return { ok: true, value: new Blob([bytes], { type: sniffImageType(bytes) }) };
  },
};
