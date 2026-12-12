import { describe, it, expect } from "vitest";
import {
  createWebhookAvatar,
  createWebhookName,
  createWebhookTag,
  webhookDisplayName,
} from "../../../../../src/features/messaging/message-list/webhookAuthor";

describe("webhook author DOM", () => {
  it("draws the name as plain text, never as markup", () => {
    const el = createWebhookName({ name: "<img src=x onerror=alert(1)>" }, "msg-author");
    expect(el.querySelector("img")).toBeNull();
    expect(el.textContent).toBe("<img src=x onerror=alert(1)>");
    expect(el.classList.contains("msg-author")).toBe(true);
  });

  it("uses a stand-in when the name is blank", () => {
    expect(webhookDisplayName({ name: "\u0000" })).not.toBe("");
  });

  it("labels the author with a BOT tag that is not a control", () => {
    const tag = createWebhookTag();
    expect(tag.textContent).toBe("BOT");
    expect(tag.tagName).toBe("SPAN");
    expect(tag.getAttribute("role")).toBeNull();
    expect(tag.getAttribute("tabindex")).toBeNull();
  });

  it("draws a letter avatar with no profile hook", () => {
    const letter = createWebhookAvatar({ name: "Monitor" }, "msg-avatar");
    expect(letter.textContent).toContain("M");
    expect(letter.classList.contains("msg-avatar")).toBe(true);
    expect(letter.hasAttribute("data-user-id")).toBe(false);
    expect(letter.getAttribute("tabindex")).toBeNull();
  });
});
