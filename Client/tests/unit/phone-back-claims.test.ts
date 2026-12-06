// On a phone the Android Back button pops the app's one history entry
// (lib/ui/backHistory.ts). A reply being written and an inline edit each claim
// it, so Back cancels them instead of opening the drawer over them; on a
// desktop layout neither pushes an entry.
import { afterEach, describe, expect, it, vi } from "vitest";

import * as mocks from "../helpers/messageInputMocks";
vi.mock("../../src/features/messaging/EmojiPicker", () => mocks.emojiPickerMock());
vi.mock("../../src/features/messaging/GifPicker", () => mocks.gifPickerMock());

import { mountMessageInput, useMessageInputContainer } from "../helpers/messageInputHarness";
import { createInlineEdit } from "../../src/features/messaging/inlineEdit";
import { guarded, pressBack, settle } from "../helpers/backNav";
import { usePhone } from "../helpers/phoneMedia";

afterEach(async () => {
  await settle();
  vi.unstubAllGlobals();
});

describe("Back while replying", () => {
  let container: HTMLDivElement;
  useMessageInputContainer((el) => {
    container = el;
  });
  const replyShown = (): boolean =>
    container.querySelector(".reply-bar")?.classList.contains("visible") === true;

  it("on a phone, drops the reply and gives the entry back", async () => {
    usePhone();
    const { comp } = mountMessageInput(container);
    comp.setReplyTo(9, "Alice");
    // A second target replaces the first under the same claim.
    comp.setReplyTo(10, "Bo");
    expect(guarded()).toBe(true);
    await pressBack();
    expect(replyShown()).toBe(false);
    expect(guarded()).toBe(false);
    comp.destroy?.();
  });

  it("releases the claim when the reply is closed another way, or the composer goes", async () => {
    usePhone();
    const { comp } = mountMessageInput(container);
    comp.setReplyTo(9, "Alice");
    comp.clearReply();
    await settle();
    expect(guarded()).toBe(false);
    comp.setReplyTo(9, "Alice");
    expect(guarded()).toBe(true);
    comp.destroy?.();
    await settle();
    expect(guarded()).toBe(false);
  });

  it("pushes nothing on a desktop layout", () => {
    usePhone(false);
    const { comp } = mountMessageInput(container);
    comp.setReplyTo(9, "Alice");
    expect(guarded()).toBe(false);
    comp.destroy?.();
  });
});

describe("Back during an inline edit", () => {
  function edit(onCancel: () => void): ReturnType<typeof createInlineEdit> {
    return createInlineEdit({
      messageId: 5,
      text: "hello",
      onSave: vi.fn(),
      onCancel,
      onEmpty: vi.fn(),
    });
  }

  it("on a phone, cancels the edit as Escape does", async () => {
    usePhone();
    let session: ReturnType<typeof createInlineEdit> | null = null;
    const onCancel = vi.fn(() => session?.destroy());
    session = edit(onCancel);
    expect(guarded()).toBe(true);
    await pressBack();
    expect(onCancel).toHaveBeenCalledOnce();
    expect(guarded()).toBe(false);
  });

  it("gives the entry back when the edit ends another way", async () => {
    usePhone();
    const session = edit(vi.fn());
    session.destroy();
    await settle();
    expect(guarded()).toBe(false);
  });

  it("pushes nothing on a desktop layout", () => {
    usePhone(false);
    const session = edit(vi.fn());
    expect(guarded()).toBe(false);
    session.destroy();
  });
});
