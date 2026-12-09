/** The thread header's settings dialog: idle period and forum tags. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createThreadHeader } from "../../src/features/threads/threadHeader";
import { threadEditChanges } from "../../src/features/threads/threadCommands";
import { resetThreadsStore, upsertThread } from "@stores/threads.store";
import { createMockWsClient } from "../helpers/mock-ws";
import {
  ME,
  OTHER,
  resetGateStores,
  setChannel,
  signInAs,
} from "../helpers/message-actions-fixtures";
import { makeThread } from "../helpers/thread-fixtures";

const PARENT = 1;
const THREAD = 91;
const FORUM = {
  tags: [
    { id: 5, name: "Bug", position: 0 },
    { id: 6, name: "Idea", position: 1 },
  ],
  require_tag: true,
  default_auto_archive_minutes: 1440 as const,
};

let ws: ReturnType<typeof createMockWsClient>;
let abort: AbortController;
const toast = vi.fn();
const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0));
const sent = () => ws.getSentMessages() as unknown as { type: string; payload: unknown }[];
const byId = <T extends HTMLElement>(id: string): T | null =>
  document.querySelector<T>(`[data-testid="${id}"]`);

function mountHeader(): void {
  const header = createThreadHeader({
    ws,
    threadId: THREAD,
    signal: abort.signal,
    showToast: toast,
    onClose: vi.fn(),
    setRootLabel: vi.fn(),
    onTogglePins: vi.fn(),
  });
  document.body.appendChild(header.element);
  header.paint();
}

beforeEach(() => {
  resetGateStores();
  resetThreadsStore();
  signInAs("member");
  ws = createMockWsClient();
  ws.simulateStateChange("connected");
  abort = new AbortController();
  document.body.replaceChildren();
  toast.mockClear();
});
afterEach(() => abort.abort());

describe("thread settings", () => {
  it("are offered to the owner and to a moderator, and not to another member", () => {
    setChannel({ id: PARENT });
    upsertThread(makeThread({ id: THREAD, owner_id: OTHER }));
    mountHeader();
    expect(byId("thread-edit")?.hidden).toBe(true);
    document.body.replaceChildren();
    signInAs("moderator");
    mountHeader();
    expect(byId("thread-edit")?.hidden).toBe(false);
    document.body.replaceChildren();
    signInAs("member");
    upsertThread(makeThread({ id: THREAD, owner_id: ME }));
    mountHeader();
    expect(byId("thread-edit")?.hidden).toBe(false);
  });

  it("send only the idle period that changed", async () => {
    setChannel({ id: PARENT });
    upsertThread(makeThread({ id: THREAD, owner_id: ME }));
    mountHeader();
    byId("thread-edit")!.click();
    await vi.waitFor(() => expect(byId("thread-edit-dialog")).not.toBeNull());
    expect(byId("forum-post-tags")).toBeNull();
    const period = byId<HTMLSelectElement>("thread-edit-period")!;
    period.value = "10080";
    byId<HTMLButtonElement>("thread-edit-save")!.click();
    await flush();
    expect(sent().find((m) => m.type === "thread_update")?.payload).toEqual({
      thread_id: THREAD,
      auto_archive_minutes: 10080,
    });
    const id = ws.getSentMessages().find((m) => m.type === "thread_update")?.id;
    ws.simulate("thread_update_ok", { thread_id: THREAD }, id);
    expect(byId("thread-edit-dialog")).toBeNull();
    expect(toast).toHaveBeenCalledWith("Thread settings saved", "success");
  });

  it.each([
    ["THREAD_LOCKED", "This thread is locked, so its settings can't be changed"],
    ["NOT_FOUND", "This thread no longer exists"],
  ])("stay open and say why when the server refuses with %s", async (code, text) => {
    setChannel({ id: PARENT });
    upsertThread(makeThread({ id: THREAD, owner_id: ME }));
    mountHeader();
    byId("thread-edit")!.click();
    await vi.waitFor(() => expect(byId("thread-edit-dialog")).not.toBeNull());
    byId<HTMLSelectElement>("thread-edit-period")!.value = "60";
    byId<HTMLButtonElement>("thread-edit-save")!.click();
    await flush();
    const id = ws.getSentMessages().find((m) => m.type === "thread_update")?.id;
    ws.simulate("error", { code, message: "no" }, id);
    expect(byId("thread-edit-error")?.hidden).toBe(false);
    expect(byId("thread-edit-error")?.textContent).toBe(text);
    expect(byId("thread-edit-dialog")).not.toBeNull();
    expect(byId<HTMLButtonElement>("thread-edit-save")!.disabled).toBe(false);
    expect(toast).not.toHaveBeenCalled();
  });

  it("change a forum post's tags, and keep Save off while a required tag is cleared", async () => {
    setChannel({ id: PARENT, type: "forum", forum: FORUM });
    upsertThread(
      makeThread({ id: THREAD, owner_id: ME, post: { tag_ids: [5], first_message: null } }),
    );
    mountHeader();
    byId("thread-edit")!.click();
    await vi.waitFor(() => expect(byId("forum-post-tags")).not.toBeNull());
    const save = byId<HTMLButtonElement>("thread-edit-save")!;
    byId("forum-post-tag-5")!.click();
    expect(save.disabled).toBe(true);
    byId("forum-post-tag-6")!.click();
    expect(save.disabled).toBe(false);
    save.click();
    await flush();
    expect(sent().find((m) => m.type === "thread_update")?.payload).toEqual({
      thread_id: THREAD,
      tag_ids: [6],
    });
  });

  it("leave out a tag the forum no longer has, so a tag change is not refused", async () => {
    setChannel({ id: PARENT, type: "forum", forum: FORUM });
    upsertThread(
      makeThread({ id: THREAD, owner_id: ME, post: { tag_ids: [5, 99], first_message: null } }),
    );
    mountHeader();
    byId("thread-edit")!.click();
    await vi.waitFor(() => expect(byId("forum-post-tags")).not.toBeNull());
    byId("forum-post-tag-6")!.click();
    byId<HTMLButtonElement>("thread-edit-save")!.click();
    await flush();
    expect(sent().find((m) => m.type === "thread_update")?.payload).toEqual({
      thread_id: THREAD,
      tag_ids: [5, 6],
    });
  });

  it("change only the idle period of a post whose only tag the forum removed", async () => {
    setChannel({ id: PARENT, type: "forum", forum: FORUM });
    upsertThread(
      makeThread({ id: THREAD, owner_id: ME, post: { tag_ids: [99], first_message: null } }),
    );
    mountHeader();
    byId("thread-edit")!.click();
    await vi.waitFor(() => expect(byId("forum-post-tags")).not.toBeNull());
    byId<HTMLSelectElement>("thread-edit-period")!.value = "60";
    const save = byId<HTMLButtonElement>("thread-edit-save")!;
    expect(save.disabled).toBe(false);
    save.click();
    await flush();
    expect(sent().find((m) => m.type === "thread_update")?.payload).toEqual({
      thread_id: THREAD,
      auto_archive_minutes: 60,
    });
  });

  it("stay open with a message when the socket is down", async () => {
    setChannel({ id: PARENT });
    upsertThread(makeThread({ id: THREAD, owner_id: ME }));
    mountHeader();
    byId("thread-edit")!.click();
    await vi.waitFor(() => expect(byId("thread-edit-dialog")).not.toBeNull());
    byId<HTMLSelectElement>("thread-edit-period")!.value = "60";
    const { setConnectionStatus } = await import("@stores/ui.store");
    setConnectionStatus("reconnecting");
    byId<HTMLButtonElement>("thread-edit-save")!.click();
    await flush();
    expect(sent().some((m) => m.type === "thread_update")).toBe(false);
    expect(byId("thread-edit-error")?.hidden).toBe(false);
    expect(byId("thread-edit-dialog")).not.toBeNull();
  });
});

describe("threadEditChanges", () => {
  const post = makeThread({ post: { tag_ids: [5, 6], first_message: null } });
  it("is null when nothing differs, tags compared as a set", () => {
    expect(threadEditChanges(post, { minutes: 1440, tagIds: [6, 5] })).toBeNull();
    expect(threadEditChanges(makeThread(), { minutes: 1440, tagIds: null })).toBeNull();
  });
  it("names only the changed fields", () => {
    expect(threadEditChanges(post, { minutes: 60, tagIds: [5, 6] })).toEqual({
      auto_archive_minutes: 60,
    });
    expect(threadEditChanges(post, { minutes: 1440, tagIds: [6] })).toEqual({ tag_ids: [6] });
  });
});
