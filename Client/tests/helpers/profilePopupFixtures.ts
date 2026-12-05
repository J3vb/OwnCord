import { vi } from "vitest";
import { ApiClientError } from "@lib/api";
import { authStore } from "@stores/auth.store";
import {
  setNotesContextSource,
  type NotesApi,
  type NotesContext,
} from "../../src/features/profiles/userNotes";

/** Makes the signed-in user id 1. */
export function signInUserOne(): void {
  authStore.setState((p) => ({ ...p, user: { ...(p.user as object), id: 1 } as never }));
}

/** A notes context with a stub api that holds no notes, host "h" and a live session. */
export function useNotesContext(): void {
  const api = {
    getUserNote: vi.fn(async () => ({ note: "" })),
    putUserNote: vi.fn(async () => ({ note: "" })),
  } as unknown as NotesApi;
  setNotesContextSource(() => ({
    api,
    host: "h",
    sessionSignal: new AbortController().signal,
  }));
}

/**
 * A notes context whose server holds none for anyone: the GET answers 401, so
 * the note shown is the one an older client kept on this device. Returns the
 * context and its `putUserNote` spy.
 */
export function deviceNotesContext(host = "h"): {
  notes: NotesContext;
  put: ReturnType<typeof vi.fn>;
} {
  const put = vi.fn(async () => ({ note: "" }));
  const api = {
    getUserNote: vi.fn(async () => {
      throw new ApiClientError(401, "UNAUTHORIZED", "expired");
    }),
    putUserNote: put,
  } as unknown as NotesApi;
  return { notes: { api, host, sessionSignal: new AbortController().signal }, put };
}
