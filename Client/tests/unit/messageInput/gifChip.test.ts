import { describe, it, expect, vi, afterEach } from "vitest";
import * as mocks from "../../helpers/messageInputMocks";
import { lastGifPickerOptions } from "../../helpers/messageInputMocks";
import {
  mountMessageInput,
  useMessageInputContainer,
  selectFiles,
} from "../../helpers/messageInputHarness";

vi.mock("../../../src/features/messaging/EmojiPicker", () => mocks.emojiPickerMock());
vi.mock("../../../src/features/messaging/GifPicker", () => mocks.gifPickerMock());

const GIF = "https://media.klipy.com/full/a.gif";
const PREVIEW = "https://media.klipy.com/preview/a.gif";
const GIF2 = "https://media.klipy.com/full/b.gif";

describe("a GIF waiting in the composer", () => {
  let container: HTMLDivElement;
  useMessageInputContainer((el) => {
    container = el;
  });
  afterEach(() => localStorage.clear());

  async function pick(url = GIF, preview = PREVIEW): Promise<void> {
    if (container.querySelector(".gif-picker") === null) {
      (container.querySelector(".gif-btn") as HTMLElement).click();
      await vi.dynamicImportSettled();
    }
    lastGifPickerOptions!.onSelect(url, preview);
  }
  const textarea = (): HTMLTextAreaElement =>
    container.querySelector(".msg-textarea") as HTMLTextAreaElement;
  const bar = (): HTMLElement => container.querySelector(".attachment-preview-bar") as HTMLElement;
  const chips = (): NodeListOf<Element> => container.querySelectorAll(".gif-chip");
  const send = (): void => (container.querySelector(".send-btn") as HTMLElement).click();

  it("a pick becomes a chip, closes the picker and returns focus to the textarea", async () => {
    const { opts, comp } = mountMessageInput(container);
    await pick();
    expect(opts.onSend).not.toHaveBeenCalled();
    expect(chips().length).toBe(1);
    expect(bar().classList.contains("visible")).toBe(true);
    expect(container.querySelector(".gif-picker")).toBeNull();
    expect(document.activeElement).toBe(textarea());
    expect(container.querySelector(".gif-chip-tag")?.textContent).toBe("GIF");
    expect(comp.isIdle()).toBe(false);
    comp.destroy?.();
  });

  it("picking another GIF replaces the chip", async () => {
    const { comp } = mountMessageInput(container);
    await pick();
    await pick(GIF2, PREVIEW);
    expect(chips().length).toBe(1);
    expect(comp.peekDraft().gif?.url).toBe(GIF2);
    comp.destroy?.();
  });

  it("clicking the picture reopens the picker", async () => {
    const { comp } = mountMessageInput(container);
    await pick();
    (container.querySelector(".gif-chip-open") as HTMLElement).click();
    await vi.dynamicImportSettled();
    expect(container.querySelector(".gif-picker")).not.toBeNull();
    comp.destroy?.();
  });

  it("the remove button takes the GIF out, hides the bar and focuses the textarea", async () => {
    const { comp } = mountMessageInput(container);
    await pick();
    (container.querySelector(".gif-chip-remove") as HTMLElement).click();
    expect(chips().length).toBe(0);
    expect(bar().classList.contains("visible")).toBe(false);
    expect(document.activeElement).toBe(textarea());
    expect(comp.peekDraft().gif).toBeUndefined();
    comp.destroy?.();
  });

  it.each(["Enter", "Delete", "Backspace"])(
    "%s on the focused remove button removes it",
    async (key) => {
      const { comp } = mountMessageInput(container);
      await pick();
      const remove = container.querySelector(".gif-chip-remove") as HTMLElement;
      remove.focus();
      remove.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
      expect(chips().length).toBe(0);
      expect(document.activeElement).toBe(textarea());
      comp.destroy?.();
    },
  );

  it("Escape in the textarea keeps the GIF but still cancels a reply", async () => {
    const { comp } = mountMessageInput(container);
    comp.setReplyTo(5, "bob");
    await pick();
    textarea().dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(chips().length).toBe(1);
    expect(comp.peekDraft().replyTo).toBeNull();
    comp.destroy?.();
  });

  it("sends text then the GIF address as one message, and clears the chip", async () => {
    const { opts, comp } = mountMessageInput(container);
    textarea().value = "look";
    await pick();
    send();
    expect(opts.onSend).toHaveBeenCalledTimes(1);
    expect(vi.mocked(opts.onSend).mock.calls[0]![0]).toBe(`look\n${GIF}`);
    expect(chips().length).toBe(0);
    expect(textarea().value).toBe("");
    comp.destroy?.();
  });

  it("a GIF alone sends just its address", async () => {
    const { opts, comp } = mountMessageInput(container);
    await pick();
    send();
    expect(vi.mocked(opts.onSend).mock.calls[0]![0]).toBe(GIF);
    comp.destroy?.();
  });

  it("goes with files in one message and is outside the attachment limit", async () => {
    const onUploadFile = vi.fn(async (f: File) => ({
      id: `id-${f.name}`,
      url: "u",
      filename: f.name,
    }));
    const { opts, comp } = mountMessageInput(container, { onUploadFile });
    selectFiles(container, [new File(["a"], "a.txt", { type: "text/plain" })]);
    await vi.dynamicImportSettled();
    await Promise.resolve();
    await pick();
    send();
    const call = vi.mocked(opts.onSend).mock.calls[0]!;
    expect(call[0]).toBe(GIF);
    expect(call[3].length + (call[5]?.length ?? 0)).toBe(1);
    comp.destroy?.();
  });

  it("a refused send keeps the GIF", async () => {
    const { opts, comp } = mountMessageInput(container);
    await pick();
    comp.setSendGate("Slow mode");
    send();
    expect(opts.onSend).not.toHaveBeenCalled();
    expect(chips().length).toBe(1);
    comp.setSendGate(null);
    comp.destroy?.();
  });

  it("counts the GIF address toward the length limit and keeps the GIF when refused", async () => {
    const { opts, comp } = mountMessageInput(container);
    textarea().value = "x".repeat(3990);
    await pick();
    send();
    expect(opts.onSend).not.toHaveBeenCalled();
    expect(chips().length).toBe(1);
    comp.destroy?.();
  });

  it("the character counter counts the picked GIF and drops it again on remove", async () => {
    const { comp } = mountMessageInput(container);
    textarea().value = "x".repeat(3990);
    textarea().dispatchEvent(new Event("input"));
    const counter = container.querySelector(".char-counter") as HTMLElement;
    expect(counter.textContent).toBe("10");
    await pick();
    expect(counter.textContent).toBe(String(10 - 1 - GIF.length));
    expect(counter.classList.contains("over")).toBe(true);
    (container.querySelector("[data-testid='gif-chip-remove']") as HTMLElement).click();
    expect(counter.textContent).toBe("10");
    comp.destroy?.();
  });

  it("the GIF rides the draft through getDraft and restoreDraft", async () => {
    const first = mountMessageInput(container);
    await pick();
    const draft = first.comp.getDraft();
    expect(draft.gif).toEqual({ url: GIF, previewUrl: PREVIEW });
    first.comp.destroy?.();

    const second = mountMessageInput(container);
    second.comp.restoreDraft(draft);
    expect(chips().length).toBe(1);
    expect(second.comp.peekDraft().gif?.url).toBe(GIF);
    second.comp.destroy?.();
  });
});
