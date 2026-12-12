// The mocked Playwright fixture's console filter: which browser lines fail a
// case, and the per-route opt-out for a reply a case mis-shapes on purpose.
import { describe, expect, it } from "vitest";
import { runtimeError } from "../e2e/support/runtimeErrors";

// The client's warnings as Playwright's ConsoleMessage.text() renders them.
const REPLY =
  "[2026-12-12T11:29:31.889Z] [WARN] [api] Response is not the expected shape {method: PUT, path: /moderation/channels/categories/order, status: 200, field: , expected: array}";
const FRAME =
  '[2026-12-12T11:29:31.889Z] [WARN] [ws] Invalid WS frame, dropping {type: chat_message, path: content, expected: "string"}';

describe("runtimeError", () => {
  it("fails a mis-shaped reply and names its route", () => {
    expect(runtimeError("warning", REPLY)).toMatch(
      /^Mocked reply to PUT \/moderation\/channels\/categories\/order is not the shape/,
    );
  });

  it("lets an opted-out route through", () => {
    expect(runtimeError("warning", REPLY, ["PUT /moderation/channels/categories/order"])).toBe(
      null,
    );
  });

  it("keeps failing every route the opt-out does not name exactly", () => {
    for (const other of [
      "GET /moderation/channels/categories/order",
      "PUT /moderation/channels/categories",
      "PUT /moderation/channels/categories/order/",
    ]) {
      expect(runtimeError("warning", REPLY, [other])).not.toBe(null);
    }
  });

  it("fails a dropped frame whatever the opt-out says", () => {
    expect(runtimeError("warning", FRAME, ["PUT /moderation/channels/categories/order"])).toBe(
      FRAME,
    );
    expect(runtimeError("warning", "[ws] Invalid WS message: missing type or payload")).not.toBe(
      null,
    );
  });

  it("fails a mock error and ignores other console lines", () => {
    expect(runtimeError("error", "[tauri-mock] Unexpected IPC command: x")).toBe(
      "[tauri-mock] Unexpected IPC command: x",
    );
    expect(runtimeError("error", "[ERROR] [identity] Failed to publish identity key")).toBe(null);
    expect(runtimeError("warning", "[WARN] [api] API error {method: GET, status: 404}")).toBe(null);
    expect(runtimeError("info", REPLY)).toBe(null);
  });
});
