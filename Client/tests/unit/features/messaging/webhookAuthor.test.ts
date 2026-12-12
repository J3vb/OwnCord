import { describe, it, expect } from "vitest";
import {
  WEBHOOK_NAME_MAX,
  webhookAuthorKey,
  webhookAvatarUrl,
  webhookName,
  webhookSubject,
} from "../../../../src/features/messaging/webhookAuthor";
import {
  chatPayloadToMessage,
  messageResponseToMessage,
} from "../../../../src/features/messaging/messageModel";
import { shouldGroup } from "../../../../src/features/messaging/formatting";
import type { ChatMessagePayload, MessageResponse, WebhookAuthor } from "../../../../src/lib/types";

const account = { id: 1, username: "[webhook]", avatar: null };

function hookPayload(id: number, author: WebhookAuthor, timestamp: string): ChatMessagePayload {
  return {
    id,
    channel_id: 3,
    user: account,
    content: `m${id}`,
    reply_to: null,
    attachments: [],
    timestamp,
    webhook_author: author,
  };
}

describe("webhook author text", () => {
  it("drops control and bidi-override characters and trims", () => {
    expect(webhookName({ name: "  Mon\u0000i‮tor " })).toBe("Monitor");
  });

  it("cuts a long name with an ellipsis", () => {
    const out = webhookName({ name: "n".repeat(WEBHOOK_NAME_MAX + 20) });
    expect(Array.from(out)).toHaveLength(WEBHOOK_NAME_MAX);
    expect(out.endsWith("…")).toBe(true);
  });

  it("builds the picture url from the attachment id, or null", () => {
    expect(webhookAvatarUrl({ name: "a", avatar_id: "x/y" })).toBe("/api/v1/files/x%2Fy");
    expect(webhookAvatarUrl({ name: "a" })).toBeNull();
  });

  it("falls back to the stand-in name for the letter avatar", () => {
    expect(webhookSubject({ name: "\u0001" }, "Webhook")).toStrictEqual({
      username: "Webhook",
      avatar: null,
    });
  });

  it("keys differ by webhook, name and picture", () => {
    const a = webhookAuthorKey({ webhook_id: 1, name: "A" });
    expect(webhookAuthorKey({ webhook_id: 2, name: "A" })).not.toBe(a);
    expect(webhookAuthorKey({ webhook_id: 1, name: "B" })).not.toBe(a);
    expect(webhookAuthorKey({ webhook_id: 1, name: "A", avatar_id: "p" })).not.toBe(a);
  });
});

describe("webhook author on messages", () => {
  it("is mapped from a live payload and from a history row", () => {
    const author: WebhookAuthor = { webhook_id: 4, name: "Monitor", avatar_id: "p1" };
    expect(
      chatPayloadToMessage(hookPayload(1, author, "2026-12-06T10:00:00Z")).webhookAuthor,
    ).toStrictEqual(author);
    const row = {
      ...hookPayload(2, author, "2026-12-06T10:00:00Z"),
      reactions: [],
      pinned: false,
    } as unknown as MessageResponse;
    expect(messageResponseToMessage(row).webhookAuthor).toStrictEqual(author);
  });

  it("is absent on an ordinary message", () => {
    const { webhook_author: _drop, ...plain } = hookPayload(
      3,
      { name: "x" },
      "2026-12-06T10:00:00Z",
    );
    expect("webhookAuthor" in chatPayloadToMessage(plain)).toBe(false);
  });

  it("groups one webhook's consecutive posts but not different names or webhooks", () => {
    const t1 = "2026-12-06T10:00:00Z";
    const t2 = "2026-12-06T10:00:30Z";
    const a1 = chatPayloadToMessage(hookPayload(1, { webhook_id: 4, name: "A" }, t1));
    const a2 = chatPayloadToMessage(hookPayload(2, { webhook_id: 4, name: "A" }, t2));
    const b = chatPayloadToMessage(hookPayload(3, { webhook_id: 4, name: "B" }, t2));
    const other = chatPayloadToMessage(hookPayload(4, { webhook_id: 5, name: "A" }, t2));
    expect(shouldGroup(a1, a2)).toBe(true);
    expect(shouldGroup(a1, b)).toBe(false);
    expect(shouldGroup(a1, other)).toBe(false);
  });
});
