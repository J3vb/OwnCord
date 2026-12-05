import { vi } from "vitest";
import { createMessageController } from "../../src/features/messaging/MessageController";

type ControllerApi = Parameters<typeof createMessageController>[0]["api"];

/** A message controller whose only server call is the given `getMessages` mock. */
export function controllerWith(getMessages: ReturnType<typeof vi.fn>) {
  const api = { getMessages } as unknown as ControllerApi;
  return createMessageController({ api, showError: vi.fn() });
}
