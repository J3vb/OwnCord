/**
 * Create channel in the Command Deck on a desktop: the dialog gets a title bar
 * (NEW CHANNEL / Create channel, "in <group>", Esc), the type cards as a 2 x 2
 * grid or a row of 3, the form beside a preview of the channel tree with the
 * new channel in place, marked NEW. The preview follows the type, name and
 * category pickers and the channels store. The caller decides at open whether
 * to call this; nothing here listens for a phone flip, so the dialog keeps the
 * look it opened with and the typed name.
 *
 * The tree is drawn only (aria-hidden): the category picker and the line under
 * the tree say where the channel goes.
 */
import { appendChildren, createElement, setText } from "@lib/dom";
import { createIcon, type IconName } from "@lib/icons";
import { keyChip } from "@lib/ui/keyChip";
import type { ChannelType } from "@lib/types";
import { categoryGroups, channelsStore, groupLabel, type Channel } from "@stores/channels.store";
import type { CategoryGroup } from "@stores/channelGroups";
import { visibleCategories } from "@stores/permissions";
import { shellText } from "../../i18n/shell";
import { categoryFields } from "./channelCategorySelect";

/** The dialog's class while the Deck look is on. */
export const DECK_CREATE_CHANNEL_CLASS = "deck-create-channel";

/** The id the new channel takes in the preview; no real channel has it. */
export const DRAFT_ID = -1;

/** What the new channel is, as the pickers say now. */
export interface ChannelDraft {
  readonly name: string;
  readonly type: ChannelType;
  /** A category <select> value: `id:<n>`, `name:<text>` or "" for none. */
  readonly categoryValue: string;
  /** The chosen option's text, the group name when the store has no channel there yet. */
  readonly categoryName: string;
}

/** The new channel as the store would hold it, last in its group. */
function draftChannel(draft: ChannelDraft): Channel {
  const fields = categoryFields(draft.categoryValue);
  const categoryId = "category_id" in fields ? fields.category_id : 0;
  const named = categoryId > 0 || draft.categoryValue.startsWith("name:");
  return {
    id: DRAFT_ID,
    name: draft.name,
    type: draft.type,
    category: named ? draft.categoryName : null,
    categoryId,
    topic: "",
    position: Number.MAX_SAFE_INTEGER,
    unreadCount: 0,
    mentionCount: 0,
    lastMessageId: null,
    canSend: true,
    slowMode: 0,
    nsfw: false,
    isPrivate: false,
    voiceMaxUsers: 0,
    voiceMaxVideo: 0,
  };
}

/** The tree's groups with the new channel in place: `categoryGroups` over the store plus it. */
export function previewGroups(
  channels: ReadonlyMap<number, Channel>,
  categories: Parameters<typeof categoryGroups>[1],
  draft: ChannelDraft,
): CategoryGroup[] {
  const withDraft = new Map(channels);
  withDraft.set(DRAFT_ID, draftChannel(draft));
  return categoryGroups(withDraft, categories);
}

/** The group the new channel lands in, as the title bar names it. */
export function draftGroupLabel(groups: readonly CategoryGroup[]): string {
  const group = groups.find((g) => g.channels.some((c) => c.id === DRAFT_ID));
  return group === undefined || group.name === null
    ? shellText("channelForm.noCategory")
    : groupLabel(group);
}

/** The parts of the open dialog the Deck look draws on. */
export interface CreateChannelDeckParts {
  readonly modal: HTMLElement;
  readonly header: HTMLElement;
  readonly closeBtn: HTMLElement;
  readonly body: HTMLElement;
  /** The type radiogroup and its checked value. */
  readonly typeGroup: HTMLElement;
  readonly typeValue: () => ChannelType;
  readonly nameInput: HTMLInputElement;
  readonly categorySelect: HTMLSelectElement;
  readonly icons: Readonly<Record<ChannelType, IconName>>;
  readonly signal: AbortSignal;
}

function treeRow(channel: Channel, icon: IconName): HTMLElement {
  const isNew = channel.id === DRAFT_ID;
  const row = createElement("div", { class: isNew ? "ccd-row ccd-new" : "ccd-row" });
  const name = createElement("span", { class: "ccd-name" });
  setText(name, channel.name === "" ? shellText("channelForm.previewUnnamed") : channel.name);
  appendChildren(row, createIcon(icon, 14), name);
  if (isNew)
    row.appendChild(
      createElement("span", { class: "ccd-tag" }, shellText("channelForm.previewNew")),
    );
  return row;
}

/**
 * What the tree draws, one line per row, and the new row's place in it. A store
 * update that changes neither (an unread count, a mention) needs no repaint.
 */
export function treeShape(groups: readonly CategoryGroup[]): { lines: string; draftAt: number } {
  const lines: string[] = [];
  let draftAt = -1;
  for (const group of groups) {
    if (group.name !== null) lines.push(`g ${groupLabel(group)}`);
    for (const channel of group.channels) {
      if (channel.id === DRAFT_ID) draftAt = lines.length;
      lines.push(`${channel.id} ${channel.type} ${channel.name}`);
    }
  }
  return { lines: lines.join("\n"), draftAt };
}

function paintTree(
  tree: HTMLElement,
  groups: readonly CategoryGroup[],
  icons: CreateChannelDeckParts["icons"],
  draftMoved: boolean,
): void {
  const rows: HTMLElement[] = [];
  for (const group of groups) {
    if (group.name !== null) {
      const head = createElement("div", { class: "ccd-group" });
      appendChildren(head, createIcon("chevron-down", 11), groupLabel(group));
      rows.push(head);
    }
    for (const channel of group.channels) rows.push(treeRow(channel, icons[channel.type]));
  }
  const kept = tree.scrollTop;
  tree.replaceChildren(...rows);
  const row = tree.querySelector<HTMLElement>(".ccd-new");
  // Bring the new row into view only when it moved; otherwise keep the user's scroll.
  tree.scrollTop =
    draftMoved && row !== null ? Math.max(0, row.offsetTop - tree.clientHeight / 2) : kept;
}

function buildTitleBar(parts: CreateChannelDeckParts): HTMLElement {
  const eyebrow = createElement(
    "span",
    { class: "deck-eyebrow", "aria-hidden": "true" },
    shellText("channelForm.deckEyebrow"),
  );
  const sep = createElement("span", { class: "ccd-sep", "aria-hidden": "true" }, "/");
  const where = createElement("span", { class: "ccd-where", "aria-hidden": "true" });
  parts.header.prepend(eyebrow, sep);
  parts.closeBtn.before(where, keyChip(shellText("channelForm.deckEsc")));
  return where;
}

function buildSide(): { side: HTMLElement; tree: HTMLElement } {
  const side = createElement("div", { class: "ccd-side", "data-testid": "create-channel-preview" });
  const tree = createElement("div", { class: "ccd-tree", "aria-hidden": "true" });
  appendChildren(
    side,
    createElement("span", { class: "deck-eyebrow" }, shellText("channelForm.previewTitle")),
    tree,
    createElement("p", { class: "ccd-hint" }, shellText("channelForm.previewLands")),
    createElement("p", { class: "ccd-hint ccd-slow" }, shellText("channelForm.slowModeLater")),
  );
  return { side, tree };
}

/** Draws the open dialog in the Deck look and keeps its preview current until `signal` ends. */
export function decorateCreateChannelDeck(parts: CreateChannelDeckParts): void {
  const { body, typeGroup, nameInput, categorySelect, signal } = parts;
  parts.modal.classList.add(DECK_CREATE_CHANNEL_CLASS);
  // Forums off leaves three types: one row of three, not a grid with a hole.
  typeGroup.classList.toggle("ccd-types-row", typeGroup.children.length === 3);

  const where = buildTitleBar(parts);
  // The form keeps its order (and so its Tab order); the preview sits beside it.
  const form = createElement("div", { class: "ccd-form" });
  form.append(...body.children);
  const { side, tree } = buildSide();
  appendChildren(body, form, side);

  let lastLines: string | null = null;
  let lastDraftAt = -1;
  const paint = (): void => {
    const state = channelsStore.getState();
    const groups = previewGroups(state.channels, visibleCategories(), {
      name: nameInput.value.trim(),
      type: parts.typeValue(),
      categoryValue: categorySelect.value,
      categoryName: categorySelect.selectedOptions[0]?.textContent ?? "",
    });
    const shape = treeShape(groups);
    if (shape.lines === lastLines) return;
    setText(where, shellText("channelForm.deckIn", { group: draftGroupLabel(groups) }));
    paintTree(tree, groups, parts.icons, shape.draftAt !== lastDraftAt);
    lastLines = shape.lines;
    lastDraftAt = shape.draftAt;
  };

  const listen = { signal };
  nameInput.addEventListener("input", paint, listen);
  categorySelect.addEventListener("change", paint, listen);
  // The cards' own handlers run first, so the group's value is already the new one.
  typeGroup.addEventListener("click", paint, listen);
  typeGroup.addEventListener("keydown", paint, listen);
  const unsubscribe = channelsStore.subscribe(paint);
  signal.addEventListener("abort", unsubscribe, { once: true });
  paint();
}
