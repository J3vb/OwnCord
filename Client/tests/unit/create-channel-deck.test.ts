// Create channel in Command Deck on a desktop (createChannelPreview.ts): what
// each layout creates at open, the type grid, and the tree preview that
// follows the pickers and the channels store.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createCreateChannelModal } from "../../src/features/channels/CreateChannelModal";
import {
  channelsStore,
  noteChannelMessage,
  resetChannelsStore,
  setChannels,
  type CategoryRef,
} from "@stores/channels.store";
import { applyReadyCapabilities, resetServerCapabilities } from "@lib/net/serverCapabilities";
import { useClassic, useDeckDesktop } from "../helpers/layoutMatrix";
import { usePhone } from "../helpers/phoneMedia";
import { sheetRules } from "../helpers/deckSheet";
import { CHANNEL_VERDICTS, readyChannel } from "../helpers/channelVerdicts";

const READY = [
  {
    id: 1,
    name: "rules",
    type: "text",
    category: "Info",
    category_id: 2,
    position: 0,
    can_send: true,
    can_delete_others: false,
    can_pin: false,
  },
  {
    id: 2,
    name: "game-night",
    type: "text",
    category: "Hangout",
    category_id: 5,
    position: 1,
    can_send: true,
    can_delete_others: false,
    can_pin: false,
  },
  {
    id: 3,
    name: "Gaming",
    type: "voice",
    category: "Hangout",
    category_id: 5,
    position: 2,
    can_send: true,
    can_delete_others: false,
    can_pin: false,
  },
  {
    id: 4,
    name: "Lounge",
    type: "voice",
    category: null,
    position: 3,
    ...CHANNEL_VERDICTS,
  },
] as const;
const HANGOUT: CategoryRef = { id: 5, name: "Hangout" };

let container: HTMLDivElement;
let destroy: (() => void) | undefined;

function open(category: CategoryRef = HANGOUT): HTMLElement {
  const modal = createCreateChannelModal({
    category,
    onCreate: vi.fn(async () => {}),
    onClose: vi.fn(),
  });
  modal.mount(container);
  destroy = () => modal.destroy?.();
  return container.querySelector<HTMLElement>(".modal")!;
}

const q = <T extends HTMLElement = HTMLElement>(sel: string): T => container.querySelector<T>(sel)!;
const nameInput = (): HTMLInputElement => q("[data-testid='channel-name-input']");

function typeName(text: string): void {
  nameInput().value = text;
  nameInput().dispatchEvent(new Event("input"));
}

/** The preview as lines: "# group" for a header, the channel name, "+ name" for the new one. */
function tree(): string[] {
  return Array.from(container.querySelectorAll(".ccd-tree > *")).map((el) => {
    if (el.classList.contains("ccd-group")) return `# ${el.textContent}`;
    const name = el.querySelector(".ccd-name")?.textContent ?? "";
    return el.classList.contains("ccd-new") ? `+ ${name}` : name;
  });
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  setChannels(READY);
});

afterEach(() => {
  destroy?.();
  destroy = undefined;
  container.remove();
  resetChannelsStore();
  resetServerCapabilities();
  useClassic();
  vi.unstubAllGlobals();
});

function expectNothingNew(dialog: HTMLElement): void {
  expect(dialog.classList.contains("deck-create-channel")).toBe(false);
  expect(container.querySelector("[data-testid='create-channel-preview']")).toBeNull();
  expect(container.querySelector(".modal-header .kbd, .modal-header .deck-eyebrow")).toBeNull();
  expect(container.querySelector(".ccd-form")).toBeNull();
}

describe("Create channel in Command Deck", () => {
  it("Classic creates nothing new", () => {
    useClassic();
    expectNothingNew(open());
  });

  it("Deck phone shows nothing new", () => {
    useDeckDesktop();
    usePhone(true);
    expectNothingNew(open());
  });

  it("draws the title bar with the group the channel lands in", () => {
    useDeckDesktop();
    open();
    expect(q(".modal-header .deck-eyebrow").textContent).toBe("New channel");
    expect(q(".ccd-where").textContent).toBe("in Hangout");
    expect(q(".modal-header .kbd").textContent).toBe("Esc");
    expect(q(".ccd-slow").textContent).toContain("Edit channel");
    // The form keeps its fields and order; focus starts in the name, as in Classic.
    expect(document.activeElement).toBe(nameInput());
    expect(q(".ccd-form").contains(nameInput())).toBe(true);
  });

  it("4 types in a grid, 3 in a row with forums off", () => {
    useDeckDesktop();
    applyReadyCapabilities({ forums: true });
    open();
    expect(q(".radio-cards").children).toHaveLength(4);
    expect(q(".radio-cards").classList.contains("ccd-types-row")).toBe(false);
    destroy?.();
    container.replaceChildren();

    resetServerCapabilities();
    open();
    expect(q(".radio-cards").children).toHaveLength(3);
    expect(q(".radio-cards").classList.contains("ccd-types-row")).toBe(true);
  });

  it("preview follows the pickers", () => {
    useDeckDesktop();
    open();
    // The tree's own order: the uncategorised Voice group comes before the categories.
    expect(tree()).toEqual([
      "# Voice",
      "Lounge",
      "# Info",
      "rules",
      "# Hangout",
      "game-night",
      "+ new-channel",
      "Gaming",
    ]);

    typeName("lan-party");
    expect(tree()).toContain("+ lan-party");

    // Voice goes after the group's voice channels.
    q("[data-testid='channel-type-select-voice']").click();
    expect(tree().slice(4, 8)).toEqual(["# Hangout", "game-night", "Gaming", "+ lan-party"]);

    const select = q<HTMLSelectElement>("[data-testid='channel-category-select']");
    select.value = "id:2";
    select.dispatchEvent(new Event("change"));
    expect(tree().slice(2, 5)).toEqual(["# Info", "rules", "+ lan-party"]);
    expect(q(".ccd-where").textContent).toBe("in Info");
  });

  it("uncategorised voice goes in its own group", () => {
    useDeckDesktop();
    open({ id: 0, name: "" });
    q("[data-testid='channel-type-select-voice']").click();
    typeName("chill");
    expect(tree().slice(0, 3)).toEqual(["# Voice", "Lounge", "+ chill"]);
    expect(q(".ccd-where").textContent).toBe("in Voice");

    // Uncategorised text has no header and is named as no category.
    q("[data-testid='channel-type-select-text']").click();
    expect(tree()[0]).toBe("+ chill");
    expect(q(".ccd-where").textContent).toBe("in No category");
  });

  it("store change updates the preview", () => {
    useDeckDesktop();
    open();
    setChannels([
      ...READY,
      {
        can_send: true,
        can_delete_others: false,
        can_pin: false,
        id: 9,
        name: "screenshots",
        type: "text",
        category: "Hangout",
        category_id: 5,
        position: 4,
      },
    ]);
    channelsStore.flush();
    expect(tree().slice(4, 8)).toEqual(["# Hangout", "game-night", "screenshots", "+ new-channel"]);
  });

  it("an unread-only store update neither rebuilds the tree nor moves its scroll", () => {
    useDeckDesktop();
    open();
    const preview = q(".ccd-tree");
    const first = preview.firstElementChild;
    preview.scrollTop = 40;
    noteChannelMessage(4, 1, false, true);
    channelsStore.flush();
    expect(channelsStore.getState().channels.get(4)?.unreadCount).toBe(1);
    expect(preview.firstElementChild).toBe(first);
    expect(preview.scrollTop).toBe(40);
  });

  it("stops following the store when the dialog closes", () => {
    useDeckDesktop();
    open();
    const preview = q(".ccd-tree");
    const before = preview.innerHTML;
    destroy?.();
    destroy = undefined;
    setChannels([readyChannel(7, "later")]);
    channelsStore.flush();
    expect(preview.innerHTML).toBe(before);
  });

  it("a phone flip keeps the typed name", () => {
    useDeckDesktop();
    const dialog = open();
    typeName("lan-party");
    usePhone(true);
    window.dispatchEvent(new Event("resize"));
    expect(nameInput().value).toBe("lan-party");
    expect(dialog.classList.contains("deck-create-channel")).toBe(true);
    expect(tree()).toContain("+ lan-party");
  });
});

describe("deck-dialogs.css", () => {
  it("draws a row of 3 types and has no phone rule, so a flip keeps the look", () => {
    const rules = sheetRules("app/deck-dialogs.css");
    const row = rules.find((r) => r.selectors.some((s) => s.endsWith(".ccd-types-row")));
    expect(row?.declarations.map((d) => d.property)).toContain("grid-template-columns");
    expect(rules.filter((r) => (r.media ?? "").includes("pointer"))).toEqual([]);
  });
});
