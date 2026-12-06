import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ThreadInfo } from "@lib/types";
import * as dialog from "../../src/features/forums/NewPostDialog";
import { postErrorText } from "../../src/features/forums/newPostParts";
import { expectConsole } from "../helpers/console";
import { createMockWsClient } from "../helpers/mock-ws";
import { initToast, teardownToast } from "@lib/ui/toast";
import type { ToastContainer } from "@lib/ui/toastContainer";
import type { ApiClient } from "@lib/api";
import { isClaimedRequest } from "../../src/lib/net/requestClaims";
import { setConnectionStatus } from "@stores/ui.store";
import { resetThreadsStore } from "@stores/threads.store";
import { resetChannelsStore } from "@stores/channels.store";
import { FORUM, makePost, seedForum } from "../helpers/forum-fixtures";

type Upload = { id: string; url: string; filename: string };
let ac: AbortController;
let ws: ReturnType<typeof createMockWsClient>;
let uploadFile: ReturnType<typeof vi.fn>;
let discardUpload: ReturnType<typeof vi.fn>;
let onCreated: ReturnType<typeof vi.fn<(post: ThreadInfo) => void>>;
let onClosed: ReturnType<typeof vi.fn<() => void>>;

const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0));
type Frame = { type: string; id: string; payload: Record<string, unknown> };
const sent = (): Frame[] =>
  (ws.getSentMessages() as readonly unknown[] as Frame[]).filter(
    (f) => f.type === "forum_post_create",
  );
const qs = <T extends HTMLElement>(selector: string): T => document.querySelector<T>(selector) as T;
const byId = <T extends HTMLElement>(testId: string): T => qs<T>(`[data-testid="${testId}"]`);
const chips = (): HTMLElement[] => Array.from(document.querySelectorAll(".forum-attachment"));
const error = (): string => byId("forum-post-error").textContent ?? "";
const upload = (id: string): Upload => ({ id, url: `/f/${id}`, filename: `${id}.png` });

function open(over: Partial<dialog.NewPostDialogOptions> = {}): void {
  dialog.openNewPostDialog({
    channelId: FORUM,
    onCreated,
    onClosed,
    api: { getConfig: () => ({ host: "h" }), uploadFile, discardUpload } as unknown as ApiClient,
    ws,
    signal: ac.signal,
    ...over,
  });
}
function fill(title: string, message: string): void {
  byId<HTMLInputElement>("forum-post-title").value = title;
  byId<HTMLTextAreaElement>("forum-post-message").value = message;
}
function submit(): Event {
  const ev = new Event("submit", { cancelable: true, bubbles: true });
  byId<HTMLFormElement>("forum-post-title").form!.dispatchEvent(ev);
  return ev;
}
function pickFiles(...names: string[]): Promise<void> {
  const input = byId<HTMLInputElement>("forum-post-file");
  const files = names.map((n) => new File(["x"], n));
  Object.defineProperty(input, "files", { value: files, configurable: true });
  input.dispatchEvent(new Event("change"));
  return vi.isFakeTimers() ? vi.advanceTimersByTimeAsync(0).then(() => {}) : flush();
}
function paste(items: unknown[] | undefined): Event {
  const ev = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(ev, "clipboardData", { value: items === undefined ? null : { items } });
  byId("forum-post-message").dispatchEvent(ev);
  return ev;
}
function ack(extra: Record<string, unknown>, replyId?: string): void {
  ws.simulate("forum_post_create_ok", { thread: makePost(70), message_id: 1, ...extra }, replyId);
}
const cmid = (n = 0): string => sent()[n]!.payload["client_message_id"] as string;
const aria = (el: HTMLElement) => [
  el.getAttribute("aria-invalid"),
  el.getAttribute("aria-describedby"),
];

beforeEach(() => {
  ac = new AbortController();
  ws = createMockWsClient();
  uploadFile = vi.fn();
  discardUpload = vi.fn(async () => {});
  onCreated = vi.fn();
  onClosed = vi.fn();
  resetChannelsStore();
  resetThreadsStore();
  setConnectionStatus("connected");
  seedForum({ topic: "  Be kind.  " });
});
afterEach(() => {
  ac.abort();
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("New Post dialog markup", () => {
  const rows: [string, Record<string, string>, string | null][] = [
    [".modal-header h3", { id: "forum-post-title-9" }, "New Post"],
    ["form.modal-body.forum-post-form", { id: "forum-post-form-9" }, null],
    [".forum-dialog-guidelines[data-testid='forum-dialog-guidelines'] strong", {}, "Guidelines"],
    [".forum-dialog-guidelines p", {}, "Be kind."],
    [
      "input.form-input[type='text']",
      {
        id: "forum-post-name-9",
        maxlength: "100",
        autocomplete: "off",
        required: "",
        placeholder: "A short, descriptive title",
      },
      null,
    ],
    ["span.forum-title-count", {}, "0/100"],
    [".forum-field-head label.form-label", { for: "forum-post-name-9" }, "Title"],
    ["label.form-label[for='forum-post-message-9']", {}, "Message"],
    [
      "textarea.form-input",
      { id: "forum-post-message-9", rows: "6", placeholder: "Write the opening message" },
      null,
    ],
    ["ul.forum-attachments[data-testid='forum-post-attachments']", {}, null],
    ["input[type='file'][data-testid='forum-post-file']", { multiple: "", hidden: "" }, null],
    [
      ".forum-attach.btn-modal-cancel[type='button'][data-testid='forum-post-attach']",
      {},
      "Attach files",
    ],
    ["p.forum-post-error[role='alert']", { id: "forum-post-error-9" }, ""],
    [
      ".modal-footer .btn-modal-cancel[type='button'][data-testid='forum-post-cancel']",
      {},
      "Cancel",
    ],
    [".modal-footer .btn-modal-save[type='submit']", { form: "forum-post-form-9" }, "Post"],
  ];

  it.each(rows)("renders %s", (selector, attrs, text) => {
    open();
    const el = qs(selector);
    expect(el).not.toBeNull();
    for (const [k, v] of Object.entries(attrs)) expect(el.getAttribute(k)).toBe(v);
    if (text !== null) expect(el.textContent).toBe(text);
  });

  it("starts focused on the title, with the error hidden, and attach opens the file picker", () => {
    open();
    expect(document.activeElement).toBe(byId("forum-post-title"));
    expect(byId("forum-post-error").hidden).toBe(true);
    expect(byId<HTMLButtonElement>("forum-post-attach").hidden).toBe(false);
    const click = vi.spyOn(byId<HTMLInputElement>("forum-post-file"), "click");
    byId("forum-post-attach").click();
    expect(click).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["an unknown forum", () => {}, 404],
    ["a required tag but no tags", () => seedForum({}, { require_tag: true, tags: [] }), FORUM],
    ["a blank topic and no settings", () => seedForum({ topic: " ", forum: undefined }), FORUM],
  ])("has no tag picker and needs no tag for %s", (name, arrange, channelId) => {
    arrange();
    open({ channelId });
    expect(document.querySelector(".forum-dialog-guidelines") === null).toBe(
      channelId !== FORUM || name.startsWith("a blank"),
    );
    expect(document.querySelector('[data-testid^="forum-post-tags-hint"]')).toBeNull();
    fill("Title", "hello");
    submit();
    expect(sent()[0]!.payload).toMatchObject({ channel_id: channelId, tag_ids: [] });
  });

  it("counts the title by characters, not UTF-16 units", () => {
    open();
    const title = byId<HTMLInputElement>("forum-post-title");
    title.value = "😀😀a";
    title.dispatchEvent(new Event("input"));
    expect(byId("forum-post-count").textContent).toBe("3/100");
  });

  it("lists tags by position then id and sends the picked ids in that order", () => {
    const tag = (id: number, position: number) => ({ id, name: `t${id}`, position });
    seedForum({}, { tags: [tag(5, 1), tag(2, 1), tag(9, 0)] });
    open();
    const order = Array.from(document.querySelectorAll('button[data-testid^="forum-post-tag-"]'));
    expect(order.map((b) => b.getAttribute("data-testid"))).toEqual(
      [9, 2, 5].map((id) => `forum-post-tag-${id}`),
    );
    for (const id of [5, 2, 9]) byId<HTMLButtonElement>(`forum-post-tag-${id}`).click();
    fill("Title", "hello");
    submit();
    expect(sent()[0]!.payload["tag_ids"]).toEqual([9, 2, 5]);
  });

  it("returns focus to the fallback when the opener is gone", () => {
    const opener = document.body.appendChild(document.createElement("button"));
    opener.focus();
    const target = document.body.appendChild(document.createElement("button"));
    open({ fallbackFocus: () => target });
    opener.remove();
    byId("forum-post-cancel").click();
    expect(document.activeElement).toBe(target);
    expect(onClosed).toHaveBeenCalledTimes(1);
  });
});

describe("New Post validation", () => {
  it("focuses and marks the field a refusal names, and moves the mark with the next refusal", () => {
    seedForum({}, { require_tag: true });
    open();
    const title = byId<HTMLInputElement>("forum-post-title");
    const message = byId<HTMLTextAreaElement>("forum-post-message");
    message.focus();
    fill("", "hello");
    submit();
    expect(document.activeElement).toBe(title);
    expect([aria(title), aria(message)]).toEqual([
      ["true", "forum-post-error-9"],
      [null, null],
    ]);
    fill("Title", "hello");
    submit();
    expect(error()).toBe("Pick at least one tag");
    expect([aria(title), aria(message)]).toEqual([
      [null, null],
      [null, null],
    ]);
    byId<HTMLButtonElement>("forum-post-tag-1").click();
    title.focus();
    fill("Title", "   ");
    submit();
    expect(document.activeElement).toBe(message);
    expect([aria(title), aria(message)]).toEqual([
      [null, null],
      ["true", "forum-post-error-9"],
    ]);
    message.dispatchEvent(new Event("input"));
    expect(byId("forum-post-error").hidden).toBe(true);
    expect(aria(message)).toEqual([null, null]);
  });

  it("waits for uploads without marking a field, and a failed upload is no file", async () => {
    let finish: (u: Upload) => void = () => {};
    uploadFile.mockImplementationOnce(() => new Promise((r) => (finish = r)));
    uploadFile.mockRejectedValueOnce(new Error("nope"));
    open();
    fill("Title", "");
    await pickFiles("a.png");
    submit();
    expect(error()).toBe("Wait for the uploads to finish");
    expect([aria(byId("forum-post-title")), aria(byId("forum-post-message"))]).toEqual([
      [null, null],
      [null, null],
    ]);
    finish(upload("up-1"));
    await pickFiles("b.png");
    expect(chips().map((c) => c.classList.contains("failed"))).toEqual([false, true]);
    submit();
    expect(sent()[0]!.payload["attachments"]).toEqual(["up-1"]);
    ws.simulateMessage("error", { code: "FORBIDDEN", message: "x" }, sent()[0]!.id);
    chips()[0]!.querySelector<HTMLButtonElement>("button")!.click();
    submit();
    expect(error()).toBe("Write a message or attach a file");
    expect(sent()).toHaveLength(1);
    expectConsole("warn", "Forum attachment upload failed");
  });
});

describe("New Post attachments", () => {
  it("paints a chip per state with its name, label and remove button", async () => {
    let finish: (u: Upload) => void = () => {};
    uploadFile.mockImplementation(() => new Promise((r) => (finish = r)));
    open();
    await pickFiles("a.png");
    const chip = chips()[0]!;
    const state = (): string | null =>
      chip.querySelector(".forum-attachment-state")?.textContent ?? null;
    expect(chip.querySelector(".forum-attachment-name")?.textContent).toBe("a.png");
    expect(state()).toBe("Uploading…");
    const remove = chip.querySelector("button.forum-attachment-remove[type='button']")!;
    expect(remove.getAttribute("aria-label")).toBe("Remove a.png");
    expect(remove.getAttribute("data-testid")).toBe("forum-post-remove-file");
    const icon = remove.querySelector("svg")!;
    expect([icon.getAttribute("data-icon"), icon.getAttribute("width")]).toEqual(["x", "12"]);
    expect(chip.classList.contains("failed")).toBe(false);
    finish(upload("up-1"));
    await flush();
    expect(state()).toBeNull();
    expect(chip.classList.contains("failed")).toBe(false);
    expect(chip.querySelectorAll("button")).toHaveLength(1);
  });

  it.each([
    ["an error", new Error("nope"), "nope"],
    ["a plain value", "nope", ""],
  ])("marks a chip failed and logs when the upload rejects with %s", async (_n, reason, logged) => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    uploadFile.mockRejectedValue(reason);
    open();
    await pickFiles("a.png");
    const chip = chips()[0]!;
    expect(chip.querySelector(".forum-attachment-state")?.textContent).toBe("Upload failed");
    expect(chip.classList.contains("failed")).toBe(true);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("[forum-new-post]"),
      "Forum attachment upload failed",
      {
        error: logged,
      },
    );
  });

  it.each([
    ["resolves", "late"],
    ["rejects", null],
  ])("a removed upload that %s is stopped and its copy released", async (_n, landed) => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    let settle: (v: unknown) => void = () => {};
    let signal: AbortSignal | undefined;
    uploadFile.mockImplementation((_f: File, s: AbortSignal) => {
      signal = s;
      return new Promise((res, rej) => (settle = landed === null ? rej : res));
    });
    open();
    await pickFiles("a.png");
    const chip = chips()[0]!;
    chip.querySelector<HTMLButtonElement>("button")!.click();
    expect([signal!.aborted, chips().length, discardUpload.mock.calls.length]).toEqual([
      true,
      0,
      0,
    ]);
    settle(landed === null ? new Error("aborted") : upload(landed));
    await flush();
    expect(discardUpload.mock.calls).toEqual(landed === null ? [] : [[landed]]);
    expect(chip.textContent).toContain("Uploading…");
    expect(chip.classList.contains("failed")).toBe(false);
    expect(warn).not.toHaveBeenCalled();
  });

  it("keeps a removed upload out of the post and out of the list", async () => {
    uploadFile.mockResolvedValueOnce(upload("up-1")).mockResolvedValueOnce(upload("up-2"));
    open();
    await pickFiles("a.png", "b.png");
    chips()[0]!.querySelector<HTMLButtonElement>("button")!.click();
    expect(chips()).toHaveLength(1);
    fill("Title", "hello");
    submit();
    expect(sent()[0]!.payload["attachments"]).toEqual(["up-2"]);
  });

  it.each([
    ["twelve at once", [12]],
    ["a pick on top of a full list", [10, 1]],
  ])("holds at most ten files: %s", async (_n, picks) => {
    uploadFile.mockImplementation(async (f: File) => upload(f.name));
    open();
    let n = 0;
    for (const count of picks) await pickFiles(...Array.from({ length: count }, () => `f${n++}`));
    expect(chips()).toHaveLength(10);
    expect(uploadFile).toHaveBeenCalledTimes(10);
  });

  it("does nothing when the file input has no list", async () => {
    open();
    const input = byId<HTMLInputElement>("forum-post-file");
    Object.defineProperty(input, "files", { configurable: true, value: null });
    input.dispatchEvent(new Event("change"));
    await flush();
    expect(uploadFile).not.toHaveBeenCalled();
  });

  const png = (): File => new File(["x"], "p.png");
  it.each([
    ["no clipboard data", undefined, false],
    ["a string item that would yield a file", [{ kind: "string", getAsFile: png }], false],
    ["a file item with no file", [{ kind: "file", getAsFile: () => null }], false],
    [
      "a string and a file",
      [
        { kind: "string", getAsFile: () => null },
        { kind: "file", getAsFile: png },
      ],
      true,
    ],
  ])("paste with %s", async (_n, items, attaches) => {
    uploadFile.mockResolvedValue(upload("up-1"));
    open();
    expect(paste(items).defaultPrevented).toBe(attaches);
    await flush();
    expect(uploadFile).toHaveBeenCalledTimes(attaches ? 1 : 0);
  });

  it("leaves a pasted file alone when uploads are off", async () => {
    const { authStore } = await import("@stores/auth.store");
    authStore.setState((s) => ({ ...s, uploadPolicy: { max_upload_bytes: 0 } }));
    open();
    const ev = paste([{ kind: "file", getAsFile: png }]);
    authStore.setState((s) => ({ ...s, uploadPolicy: null }));
    expect(ev.defaultPrevented).toBe(false);
    expect(uploadFile).not.toHaveBeenCalled();
  });

  it("logs a failed release of an unsent upload", async () => {
    uploadFile.mockResolvedValue(upload("up-1"));
    discardUpload.mockRejectedValue(new Error("boom"));
    open();
    await pickFiles("a.png");
    byId("forum-post-cancel").click();
    await flush();
    expectConsole("warn", 'Discarding an unsent upload failed {"error":"Error: boom"}');
  });
});

describe("New Post sending", () => {
  it("cancels the browser's own submit, sends once and shows the sending state", () => {
    open();
    fill("", "hello");
    submit();
    fill("Title", "hello");
    byId<HTMLInputElement>("forum-post-title").dispatchEvent(new Event("input"));
    const ev = submit();
    submit();
    expect([ev.defaultPrevented, sent().length]).toEqual([true, 1]);
    expect(byId("forum-post-error").hidden).toBe(true);
    expect(byId("forum-post-submit").textContent).toBe("Posting…");
  });

  it("ignores errors for other requests, settles on its own and then stops listening", () => {
    vi.useFakeTimers();
    open();
    fill("Title", "hello");
    submit();
    ws.simulateMessage("error", { code: "FORBIDDEN", message: "x" }, "other");
    expect(byId("forum-post-error").hidden).toBe(true);
    expect(byId<HTMLButtonElement>("forum-post-submit").disabled).toBe(true);
    ws.simulateMessage("error", { code: "FORBIDDEN", message: "x" }, sent()[0]!.id);
    expect(byId("forum-post-submit").textContent).toBe("Post");
    expect(byId<HTMLButtonElement>("forum-post-submit").disabled).toBe(false);
    ws.simulateMessage("error", { code: "RATE_LIMITED", message: "x" }, sent()[0]!.id);
    vi.advanceTimersByTime(20_000);
    expect(error()).toBe("You can't post in this forum");
    submit();
    ws.simulateSendFailure("other", "x");
    expect(byId<HTMLButtonElement>("forum-post-submit").disabled).toBe(true);
    ws.simulateSendFailure(sent()[1]!.id, "x");
    expect(error()).toBe(postErrorText("OFFLINE"));
  });

  it("releases the request claim when the reply settles and when the dialog closes mid-flight", async () => {
    open();
    fill("Title", "hello");
    submit();
    const first = sent()[0]!.id;
    expect(isClaimedRequest(first)).toBe(true);
    ws.simulateMessage("error", { code: "FORBIDDEN", message: "x" }, first);
    await flush();
    expect(isClaimedRequest(first)).toBe(false);
    submit();
    expect(isClaimedRequest(sent()[1]!.id)).toBe(true);
    // Cancel is held while a request is out; leaving the forum is the way out.
    ac.abort();
    await flush();
    expect(isClaimedRequest(sent()[1]!.id)).toBe(false);
  });

  it("stops listening and waiting when the dialog is cancelled mid-flight", () => {
    vi.useFakeTimers();
    open();
    fill("Title", "hello");
    submit();
    // Cancel is held while a request is out; leaving the forum closes the dialog.
    ac.abort();
    ack({ client_message_id: cmid() }, sent()[0]!.id);
    vi.advanceTimersByTime(20_000);
    expect(onCreated).not.toHaveBeenCalled();
    expect(onClosed).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["silence keeps the uploads", (id: string) => vi.advanceTimersByTime(20_000) && id, 0],
    [
      "a refusal releases them",
      (id: string) => ws.simulateMessage("error", { code: "FORBIDDEN", message: "x" }, id),
      1,
    ],
  ])("cancelling after %s", async (_n, answer, released) => {
    vi.useFakeTimers();
    uploadFile.mockResolvedValue(upload("up-1"));
    open();
    fill("Title", "");
    await pickFiles("a.png");
    submit();
    answer(sent()[0]!.id);
    byId("forum-post-cancel").click();
    expect(discardUpload).toHaveBeenCalledTimes(released);
  });
});

describe("New Post acknowledgements", () => {
  const sendOne = (): string => {
    fill("Title", "hello");
    submit();
    return sent()[0]!.id;
  };

  it.each([
    ["another post id", { client_message_id: "1:other" }],
    ["no post id", {}],
  ])("ignores an ack for another request with %s", (_n, extra) => {
    open();
    sendOne();
    ack(extra, "other");
    expect(onCreated).not.toHaveBeenCalled();
    expect(byId("forum-post-dialog")).not.toBeNull();
  });

  it("finishes on the envelope id alone, and settles the form first", () => {
    open();
    const id = sendOne();
    const btn = byId<HTMLButtonElement>("forum-post-submit");
    ack({}, id);
    expect([onCreated.mock.calls.length, btn.disabled, btn.textContent]).toEqual([
      1,
      false,
      "Post",
    ]);
    expect(onClosed).toHaveBeenCalledTimes(1);
  });

  it("finishes on the post id alone, and ignores an ack before anything was sent", () => {
    open();
    ack({ client_message_id: "1:other" }, "other");
    ack({}, undefined);
    sendOne();
    ack({ client_message_id: cmid() }, "elsewhere");
    expect(onCreated).toHaveBeenCalledTimes(1);
  });

  it("closes without opening anything when the ack carries no post", () => {
    open();
    const id = sendOne();
    ws.simulate("forum_post_create_ok", { message_id: 1 }, id);
    expect(onCreated).not.toHaveBeenCalled();
    expect(byId("forum-post-dialog")).toBeNull();
  });

  it.each([
    ["none skipped", [], 0],
    ["no list", undefined, 0],
    ["one skipped", ["a"], 1],
  ])("toasts for skipped attachments: %s", (_n, skipped, shown) => {
    const show = vi.fn();
    initToast({ show } as unknown as ToastContainer);
    open();
    ack({ skipped_attachment_ids: skipped }, sendOne());
    expect(show).toHaveBeenCalledTimes(shown);
    teardownToast();
  });

  it("does not let a closed dialog keep reacting to its form", async () => {
    uploadFile.mockResolvedValue(upload("up-1"));
    open();
    const title = byId<HTMLInputElement>("forum-post-title");
    const message = byId<HTMLTextAreaElement>("forum-post-message");
    const [errorEl, counter, attach] = ["error", "count", "attach"].map((n) =>
      byId(`forum-post-${n}`),
    );
    const input = byId<HTMLInputElement>("forum-post-file");
    const fileClick = vi.spyOn(input, "click");
    await pickFiles("a.png");
    const remove = chips()[0]!.querySelector<HTMLButtonElement>("button")!;
    fill("", "hello");
    submit();
    byId("forum-post-cancel").click();
    title.value = "abc";
    title.dispatchEvent(new Event("input"));
    attach!.click();
    remove.click();
    title.form!.dispatchEvent(new Event("submit", { cancelable: true }));
    const ev = new Event("paste", { cancelable: true });
    Object.defineProperty(ev, "clipboardData", {
      value: { items: [{ kind: "file", getAsFile: () => new File([], "p") }] },
    });
    message.dispatchEvent(ev);
    input.dispatchEvent(new Event("change"));
    expect([counter!.textContent, errorEl!.hidden, ev.defaultPrevented]).toEqual([
      "0/100",
      false,
      false,
    ]);
    expect([fileClick.mock.calls.length, sent().length, uploadFile.mock.calls.length]).toEqual([
      0, 0, 1,
    ]);
    expect(discardUpload).toHaveBeenCalledTimes(1);
  });
});
