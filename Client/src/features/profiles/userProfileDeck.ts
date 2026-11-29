/**
 * The Command Deck profile card (Deck on a desktop only): a header with the
 * avatar, name, handle and a status pill; the custom status, with when it
 * clears on your own card; labelled Role, Joined, Voice and Playing rows; the
 * note; and a squared row of actions. It opens beside the row or name it came
 * from, with an arrow, and closes when the window turns into the phone layout.
 *
 * It rearranges the parts the popup already built (the same role area, note
 * and action buttons with their handlers); only the rows, the pill and the
 * Mention button are its own. Rows follow the members and voice stores while
 * the card is open.
 */
import { appendChildren, createElement, setText } from "@lib/dom";
import type { Disposable } from "@lib/disposable";
import { createIcon } from "@lib/icons";
import { onPhoneLayoutChange } from "@lib/ui/bottomSheet";
import { isDeckDesktop } from "@lib/ui/deckMode";
import { applyStatusIndicator } from "@lib/ui/statusIndicator";
import { authStore } from "@stores/auth.store";
import { channelsStore } from "@stores/channels.store";
import { membersStore, type Member } from "@stores/members.store";
import { voiceStore } from "@stores/voice.store";
import type { VoiceState } from "@stores/voiceModel";
import { formatDate } from "../../i18n/format";
import { requestsText as t } from "../../i18n/requests";
import { shellText } from "../../i18n/shell";
import { playingForLine } from "../members/gameActivityLine";
import { canMention, mentionInComposer } from "../messaging/activeComposer";
import { customStatusClearsLine, parseExpiry } from "../presence/statusDefs";
import { placeBeside, placeNearPoint } from "./profilePlacement";
import type { CardParts } from "./userProfileActions";
import type { UserProfileData, UserProfilePopupOptions } from "./userProfileTypes";

/** The Deck card's width, as the mock draws it. */
export const DECK_PROFILE_WIDTH = 320;

/** What the card shows that can change while it is open. */
type LiveFields = Pick<UserProfileData, "status" | "mobile" | "customStatus" | "activity">;

/** "1 y 8 m": whole months from `at` to `now`; "under a month" below one. */
export function joinedAge(at: Date, now: Date): string {
  let months = (now.getFullYear() - at.getFullYear()) * 12 + now.getMonth() - at.getMonth();
  if (now.getDate() < at.getDate()) months -= 1;
  if (months < 1) return t("profile.deck.ageNew");
  const years = Math.floor(months / 12);
  const rest = months % 12;
  if (years === 0) return t("profile.deck.ageMonths", { months: rest });
  return rest === 0
    ? t("profile.deck.ageYears", { years })
    : t("profile.deck.age", { years, months: rest });
}

/** The voice room `userId` sits in, among the server's voice channels; null when none. */
export function voiceRoomOf(
  userId: number,
  voiceUsers: VoiceState["voiceUsers"] = voiceStore.getState().voiceUsers,
): string | null {
  const { channels } = channelsStore.getState();
  for (const [channelId, users] of voiceUsers) {
    const channel = channels.get(channelId);
    if (channel?.type === "voice" && users.has(userId)) return channel.name;
  }
  return null;
}

/** Your own status's expiry: the roster entry's when it knows one, else auth_ok's. */
function ownExpiry(member: Member | undefined): string | null {
  if (member?.customStatusExpiresAt !== undefined) return member.customStatusExpiresAt;
  return authStore.getState().user?.custom_status_expires_at ?? null;
}

/** "Clears at 5:00 PM" for your own running custom status; null on anyone else's card. */
export function clearsText(userId: number, now: number = Date.now()): string | null {
  if (userId !== authStore.getState().user?.id) return null;
  const iso = ownExpiry(membersStore.getState().members.get(userId));
  const at = parseExpiry(iso);
  return iso !== null && at !== null && at > now ? customStatusClearsLine(iso, now) : null;
}

function row(label: string, value: HTMLElement): HTMLElement[] {
  return [createElement("dt", { class: "deck-eyebrow" }, label), value];
}

interface Painted {
  readonly pill: HTMLElement;
  readonly pillDot: HTMLElement;
  readonly pillText: HTMLElement;
  readonly status: HTMLElement;
  readonly statusText: HTMLElement;
  readonly clears: HTMLElement;
  readonly voice: HTMLElement;
  readonly playing: HTMLElement;
}

/** Write the parts that follow the stores. */
function paint(p: Painted, userId: number, live: LiveFields): void {
  const label = applyStatusIndicator(p.pillDot, live.status, live.mobile === true);
  setText(p.pillText, label);
  p.pill.dataset["status"] = live.status;
  const custom = live.customStatus ?? "";
  p.status.hidden = custom === "";
  setText(p.statusText, custom);
  const clears = custom === "" ? null : clearsText(userId);
  setText(p.clears, clears ?? "");
  const room = voiceRoomOf(userId);
  setText(p.voice, room ?? t("profile.deck.noVoice"));
  p.voice.classList.toggle("upp-deck-muted", room === null);
  const game = live.activity ?? null;
  setText(p.playing, game === null ? t("profile.deck.noGame") : playingForLine(game, Date.now()));
  p.playing.classList.toggle("upp-deck-muted", game === null);
}

/** The Joined value: "14 Mar 2025 · 1 y 8 m", or null with no usable date. */
function joinedValue(joinedAt: string | undefined): HTMLElement | null {
  if (joinedAt === undefined) return null;
  const at = new Date(joinedAt);
  if (Number.isNaN(at.getTime())) return null;
  const dd = createElement(
    "dd",
    {},
    formatDate(at, { day: "numeric", month: "short", year: "numeric" }),
  );
  dd.appendChild(
    createElement("span", { class: "upp-deck-muted" }, `· ${joinedAge(at, new Date())}`),
  );
  return dd;
}

/** Report and Block become squared icon buttons; their words stay as the name. */
function iconOnly(btn: Element | null): void {
  if (!(btn instanceof HTMLElement)) return;
  btn.classList.add("upp-deck-icon");
  for (const node of Array.from(btn.childNodes)) {
    if (node.nodeType !== Node.TEXT_NODE) continue;
    const words = (node.textContent ?? "").trim();
    btn.title = words;
    btn.replaceChild(createElement("span", { class: "sr-only" }, words), node);
  }
}

/** Mention: puts @name in the open composer, like the member menu's item. */
function mentionButton(user: UserProfileData, close: () => void, signal: AbortSignal): HTMLElement {
  const label = shellText("member.mention");
  const btn = createElement("button", {
    class: "upp-action-btn upp-action-btn--quiet upp-deck-icon",
    "data-testid": "upp-mention-btn",
    "aria-label": label,
    title: canMention() ? label : shellText("member.mentionUnavailable"),
  });
  if (!canMention()) btn.setAttribute("aria-disabled", "true");
  btn.appendChild(createIcon("at-sign", 16));
  btn.addEventListener(
    "click",
    () => {
      if (mentionInComposer(user.username, user.id)) close();
    },
    { signal },
  );
  return btn;
}

export interface DeckProfileDeps {
  readonly disposable: Disposable;
  readonly close: () => void;
  /** The card's height changed: place it again. */
  readonly relayout: () => void;
}

export interface DeckProfile {
  /** Rebuild the card's body in the Deck layout from the parts already built. */
  decorate(card: HTMLElement, parts: CardParts, avatar: HTMLElement): void;
  /** Beside the opener's rect with an arrow, or at the point with none. */
  place(el: HTMLElement, anchorX: number, anchorY: number): void;
}

/** Place `el` beside `rect` with its arrow at the rect's middle, or at the
 *  point with no arrow when the opener gave no rect. */
function placeCard(el: HTMLElement, rect: DOMRect | undefined, x: number, y: number): void {
  const size = { width: DECK_PROFILE_WIDTH, height: el.offsetHeight };
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  if (rect === undefined) {
    const at = placeNearPoint(x, y, size, viewport);
    el.style.left = `${at.left}px`;
    el.style.top = `${at.top}px`;
    return;
  }
  const p = placeBeside(rect, size, viewport);
  el.style.left = `${p.left}px`;
  el.style.top = `${p.top}px`;
  el.style.maxHeight = `${p.maxHeight}px`;
  el.style.setProperty("--deck-profile-arrow", `${p.arrow}px`);
  el.dataset["arrow"] = p.side;
}

/** The action row: Message, Call, Mention, Report, Block, each only when wired. */
function actionRow(parts: CardParts, user: UserProfileData, deps: DeckProfileDeps): HTMLElement {
  const acts = createElement("div", { class: "upp-deck-acts" });
  const pick = (id: string): Element | null => parts.body.querySelector(`[data-testid="${id}"]`);
  const report = pick("upp-report-btn");
  const block = pick("upp-block-btn");
  iconOnly(report);
  iconOnly(block);
  const own = user.id === authStore.getState().user?.id;
  const mention =
    own || user.isDeleted === true ? null : mentionButton(user, deps.close, deps.disposable.signal);
  for (const btn of [pick("upp-message-btn"), pick("upp-call-btn"), mention, report, block]) {
    if (btn !== null) acts.appendChild(btn);
  }
  return acts;
}

/** The header: avatar, name, @handle and the status pill. */
function header(parts: CardParts, avatar: HTMLElement, user: UserProfileData, p: Painted) {
  const handle = createElement("div", { class: "upp-username-handle" }, `@${user.username}`);
  const id = createElement("div", { class: "upp-deck-id" });
  appendChildren(id, parts.nameEl, handle, p.pill);
  const head = createElement("div", { class: "upp-deck-head" });
  appendChildren(head, avatar, id);
  return head;
}

function painted(): Painted {
  const pillDot = createElement("span", { class: "upp-deck-pill-dot" });
  const pillText = createElement("span");
  const pill = createElement("span", { class: "upp-deck-pill", "data-testid": "upp-deck-pill" });
  appendChildren(pill, pillDot, pillText);
  const statusText = createElement("span", { class: "upp-deck-cs-text" });
  const clears = createElement("small", { class: "upp-deck-clears", "data-testid": "upp-clears" });
  const status = createElement("div", { class: "upp-deck-cs" });
  appendChildren(status, statusText, clears);
  return {
    pill,
    pillDot,
    pillText,
    status,
    statusText,
    clears,
    voice: createElement("dd", { "data-testid": "upp-deck-voice" }),
    playing: createElement("dd", { "data-testid": "upp-deck-playing" }),
  };
}

/** The Deck card for this open, or null outside Deck on a desktop and for the phone sheet. */
export function deckProfileFor(
  options: UserProfilePopupOptions,
  deps: DeckProfileDeps,
): DeckProfile | null {
  if (options.sheet === true || !isDeckDesktop()) return null;
  const { disposable } = deps;
  const user = options.user;
  onPhoneLayoutChange(() => deps.close(), disposable.signal);

  function decorate(card: HTMLElement, parts: CardParts, avatar: HTMLElement): void {
    card.classList.add("deck-profile");
    card.style.width = `${DECK_PROFILE_WIDTH}px`;
    parts.banner.remove();
    const p = painted();
    const rows = createElement("dl", { class: "upp-deck-rows" });
    appendChildren(rows, ...row(t("profile.deck.role"), createElement("dd")));
    rows.lastElementChild?.appendChild(parts.roleHolder);
    const joined = joinedValue(user.joinedAt);
    if (joined !== null) appendChildren(rows, ...row(t("profile.deck.joined"), joined));
    appendChildren(rows, ...row(t("profile.deck.voice"), p.voice));
    appendChildren(rows, ...row(t("profile.deck.playing"), p.playing));
    const noteTitle = parts.noteSection.querySelector(".upp-section-title");
    if (noteTitle !== null) {
      noteTitle.classList.add("deck-eyebrow");
      setText(noteTitle, t("profile.deck.note"));
    }
    const acts = actionRow(parts, user, deps);
    parts.body.replaceChildren(header(parts, avatar, user, p), p.status, rows);
    appendChildren(parts.body, parts.listeningEl, parts.aboutSection, parts.noteSection);
    if (acts.childElementCount > 0) parts.body.appendChild(acts);

    const repaint = (): void => {
      paint(p, user.id, membersStore.getState().members.get(user.id) ?? user);
      deps.relayout();
    };
    paint(p, user.id, membersStore.getState().members.get(user.id) ?? user);
    disposable.addCleanup(membersStore.subscribeSelector((s) => s.members.get(user.id), repaint));
    // Only this member's room: other people's voice moves leave the card alone.
    disposable.addCleanup(
      voiceStore.subscribeSelector((s) => voiceRoomOf(user.id, s.voiceUsers), repaint),
    );
  }

  const place = (el: HTMLElement, x: number, y: number): void =>
    placeCard(el, options.anchorRect, x, y);
  return { decorate, place };
}
