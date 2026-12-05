// The forum board: the List layout in Command Deck on a desktop
// (features/forums/forumBoardRow.ts), mounted through the real forum view.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderForumView } from "../../src/features/forums/ForumView";
import type { ForumViewContext } from "../../src/features/navigation/destinations";
import {
  applyFollowUpdate,
  applyFollowedReadState,
  resetThreadsStore,
  threadsStore,
  upsertThread,
} from "@stores/threads.store";
import { resetChannelsStore } from "@stores/channels.store";
import { setMembers } from "@stores/members.store";
import type { ApiClient } from "@lib/api";
import type { ThreadInfo } from "@lib/types";
import { createMockWsClient } from "../helpers/mock-ws";
import { makePost, seedForum } from "../helpers/forum-fixtures";
import { useClassic, useDeckDesktop } from "../helpers/layoutMatrix";
import { usePhone } from "../helpers/phoneMedia";

const LAYOUT_KEY = "owncord:settings:forumLayout";
const HOUR = 3_600_000;

let ac: AbortController;
let root: HTMLElement;

/** Mount the view on one page of open posts; resolves once the rows are drawn. */
async function mountWith(posts: readonly ThreadInfo[]): Promise<void> {
  const listThreads = vi.fn(async (_id: number, query: string) => ({
    threads: query.includes("archived=0") ? [...posts] : [],
    has_more: false,
    next_before: "",
  }));
  root = document.createElement("div");
  document.body.appendChild(root);
  renderForumView(root, {
    channelId: 9,
    signal: ac.signal,
    api: { listThreads } as unknown as ApiClient,
    ws: createMockWsClient() as never,
    openPost: vi.fn(),
  } satisfies ForumViewContext);
  await vi.waitFor(() => expect(root.querySelectorAll(".forum-post")).toHaveLength(posts.length));
}

const row = (id: number): HTMLElement =>
  root.querySelector<HTMLElement>(`[data-testid="forum-post-${id}"]`) as HTMLElement;
const boardRows = (): number => root.querySelectorAll(".forum-board-row").length;
const recent = (hoursAgo: number): string => new Date(Date.now() - hoursAgo * HOUR).toISOString();

/** Follow `id` with `unread` unread messages, as ready or read_state would. */
function follow(post: ThreadInfo, unread: number): void {
  applyFollowUpdate(post.id, true, post);
  applyFollowedReadState(post.id, { lastReadId: 1, unread, mentions: 0 });
  threadsStore.flush();
}

beforeEach(() => {
  localStorage.clear();
  ac = new AbortController();
  resetThreadsStore();
  resetChannelsStore();
  seedForum();
  setMembers([
    {
      role_ids: [],
      id: 10,
      username: "sam",
      avatar: null,
      role: "member",
      status: "online",
      display_name: "",
    },
  ]);
  useDeckDesktop();
});
afterEach(() => {
  ac.abort();
  document.body.replaceChildren();
  document.documentElement.classList.remove("layout-deck");
  resetThreadsStore();
  vi.unstubAllGlobals();
});

describe("forum layout default", () => {
  it("Classic default is Grid", async () => {
    useClassic();
    await mountWith([makePost(1)]);
    expect(root.classList.contains("forum-view--grid")).toBe(true);
  });

  it("Deck desktop default is List, and nothing is written", async () => {
    await mountWith([makePost(1)]);
    expect(root.classList.contains("forum-view--list")).toBe(true);
    expect(localStorage.getItem(LAYOUT_KEY)).toBeNull();
  });

  it("with none stored, a Deck phone widened to desktop moves from Cards to List", async () => {
    usePhone();
    await mountWith([makePost(1)]);
    expect(root.classList.contains("forum-view--grid")).toBe(true);
    usePhone(false);
    window.dispatchEvent(new Event("resize"));
    expect(root.classList.contains("forum-view--list")).toBe(true);
    expect(boardRows()).toBe(1);
    const listBtn = root.querySelector('[data-testid="forum-layout-list"]');
    expect(listBtn?.getAttribute("aria-pressed")).toBe("true");
    // Picking the layout already shown writes nothing either.
    listBtn?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(localStorage.getItem(LAYOUT_KEY)).toBeNull();
  });

  it("an unknown stored value falls back to the default for the layout now", async () => {
    localStorage.setItem(LAYOUT_KEY, '"tiles"');
    await mountWith([makePost(1)]);
    expect(root.classList.contains("forum-view--list")).toBe(true);
  });

  it("a stored layout is kept", async () => {
    localStorage.setItem(LAYOUT_KEY, '"feed"');
    await mountWith([makePost(1)]);
    expect(root.classList.contains("forum-view--feed")).toBe(true);
    expect(boardRows()).toBe(0);
  });
});

describe("which layouts draw the board", () => {
  it("Classic creates nothing new", async () => {
    useClassic();
    localStorage.setItem(LAYOUT_KEY, '"list"');
    await mountWith([makePost(1)]);
    expect(boardRows()).toBe(0);
    expect(root.querySelector(".forum-board-head")).toBeNull();
    expect(root.className).not.toMatch(/forum-board|deck-forum/);
  });

  it("Deck phone shows nothing new", async () => {
    usePhone();
    await mountWith([makePost(1)]);
    expect(boardRows()).toBe(0);
    expect(root.querySelector(".forum-board-head")).toBeNull();
    expect(root.className).not.toMatch(/forum-board|deck-forum/);
  });

  it("a phone flip draws today's rows, and back the board", async () => {
    await mountWith([makePost(1)]);
    expect(boardRows()).toBe(1);
    usePhone();
    window.dispatchEvent(new Event("resize"));
    expect(boardRows()).toBe(0);
    expect(row(1).querySelector(".forum-post-meta")).not.toBeNull();
    usePhone(false);
    window.dispatchEvent(new Event("resize"));
    expect(boardRows()).toBe(1);
  });
});

describe("board rows", () => {
  it("fills the cells from the post, under labels that are not read aloud", async () => {
    await mountWith([makePost(1, { tags: [1], message_count: 9, last_message_at: recent(2) })]);
    const head = root.querySelector(".forum-board-head");
    expect(head?.getAttribute("aria-hidden")).toBe("true");
    expect(head?.textContent).toBe("PostStarted byRepliesLast activity");
    const r = row(1);
    expect(r.tagName).toBe("BUTTON");
    expect(r.closest("li")?.className).toBe("forum-post-item");
    expect(r.querySelector(".forum-post-title")?.textContent).toBe("Post 1");
    expect(r.querySelector(".forum-tag")?.textContent).toBe("🐛 Bug");
    expect(r.querySelector(".forum-post-preview")?.textContent).toBe("opening message of 1");
    expect(r.querySelector(".forum-board-name")?.textContent).toBe("sam");
    expect(r.querySelector(".forum-board-count")?.textContent).toBe("8");
    expect(r.querySelector(".forum-board-replies .sr-only")?.textContent).toBe("8 replies");
    expect(r.querySelector(".forum-board-last")?.textContent).toBe("2 h ago");
  });

  it("keeps today's deleted-opening text and the no-replies text", async () => {
    await mountWith([
      makePost(1, { message_count: 1, post: { tag_ids: [], first_message: null } }),
    ]);
    expect(row(1).textContent).toContain("The opening message was deleted");
    expect(row(1).textContent).toContain("No replies yet");
  });

  it("no dot or +N on a post not followed", async () => {
    await mountWith([makePost(1)]);
    expect(row(1).querySelector(".forum-board-dot")?.className).toBe("forum-board-dot");
    expect(row(1).querySelector(".forum-board-new")).toBeNull();
  });

  it("a followed post shows its unread dot and +N new, and a ring once read", async () => {
    const post = makePost(1);
    await mountWith([post]);
    follow(post, 4);
    expect(row(1).querySelector(".forum-board-dot.unread")).not.toBeNull();
    expect(row(1).querySelector(".forum-board-new")?.textContent).toBe("+4 new");
    follow(post, 0);
    expect(row(1).querySelector(".forum-board-dot.read")).not.toBeNull();
    expect(row(1).querySelector(".forum-board-new")).toBeNull();
  });
});

describe("edge cases", () => {
  it("off the board, a follow-map update does not repaint the list", async () => {
    useClassic();
    const post = makePost(1);
    await mountWith([post]);
    // A row taken out by hand comes back only when the list is painted again.
    row(1).closest("li")?.remove();
    follow(post, 3);
    expect(row(1)).toBeNull();
    upsertThread(makePost(1, { message_count: 3 }));
    threadsStore.flush();
    expect(row(1)).not.toBeNull();
  });

  it("reorder keeps the focused row node", async () => {
    const first = makePost(1, { last_message_at: recent(1) });
    await mountWith([first, makePost(2, { last_message_at: recent(5) })]);
    const node = row(1);
    node.focus();
    // A reply lands on the other post, which moves above the focused one.
    upsertThread(makePost(2, { last_message_at: recent(0), message_count: 4 }));
    threadsStore.flush();
    const ids = [...root.querySelectorAll<HTMLElement>(".forum-board-row")].map(
      (el) => el.dataset["postId"],
    );
    expect(ids).toEqual(["2", "1"]);
    expect(row(1)).toBe(node);
    expect(document.activeElement).toBe(node);
  });

  it("signature changes on layout and unread", async () => {
    const post = makePost(1);
    localStorage.setItem(LAYOUT_KEY, '"grid"');
    await mountWith([post]);
    const card = row(1);
    expect(boardRows()).toBe(0);
    root.querySelector<HTMLButtonElement>('[data-testid="forum-layout-list"]')?.click();
    const boardRow = row(1);
    expect(boardRow).not.toBe(card);
    expect(boardRow.classList.contains("forum-board-row")).toBe(true);
    follow(post, 2);
    expect(row(1)).not.toBe(boardRow);
    expect(row(1).querySelector(".forum-board-new")?.textContent).toBe("+2 new");
  });
});
