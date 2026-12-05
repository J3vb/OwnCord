/**
 * What the server's upload policy and its answers mean for a voice clip: the refusals known before
 * the request goes out, and the words for one that failed after it did.
 */
import { ApiClientError, errorText } from "@lib/api";
import { authStore } from "@stores/auth.store";
import { voiceMessagesText } from "../../i18n/voiceMessages";
import { refusedExtension } from "../messaging/composer/inputShared";

/** Why the policy refuses this clip before any upload (too big, or a format it blocks), or null.
 *  A retry would fail the same way, so the caller keeps the clip but disables Send. */
export function clipRefusal(file: File): string | null {
  const max = authStore.getState().uploadPolicy?.max_upload_bytes;
  if (max !== undefined && max > 0 && file.size > max) return voiceMessagesText("error.tooLarge");
  const ext = refusedExtension(file.name);
  return ext === null ? null : voiceMessagesText("error.typeRefused", { ext });
}

/** The server's own words for a refusal it made; the connection hint only for a lost request. */
export function uploadFailureText(err: unknown): string {
  const generic = voiceMessagesText("error.uploadFailed");
  return err instanceof ApiClientError ? errorText(err, generic) : generic;
}
