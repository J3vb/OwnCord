/**
 * The synthetic Pinned group: `withPinnedGroup` (order, removal from the
 * category, missing ids, no empty group, DMs excluded) and the choke point
 * `channelGroups` / `categoryGroupModel` / `channelRowModel` that draw it.
 */
import { describe, expect, it } from "vitest";
import {
  PINNED_GROUP_KEY,
  categoryGroups,
  groupLabel,
  withPinnedGroup,
} from "../../src/stores/channelGroups";
import {
  categoryGroupModel,
  channelGroups,
  channelRowModel,
  type ChannelListContext,
  type ChannelListInputs,
} from "../../src/features/channels/channelRowModel";
import { dropRefused, planDrop } from "../../src/features/channels/sidebar/dragPlan";
import type { ChannelDrag } from "../../src/features/channels/sidebar/dragHitTest";
import { Permission } from "../../src/lib/types";
import type { Channel } from "../../src/stores/channels.store";
import { makeChannel } from "../helpers/channelFactory";

const ch = (id: number, over: Partial<Channel> = {}): Channel =>
  makeChannel({ id, name: `ch-${id}`, position: id, ...over });

const channelMap = (list: readonly Channel[]): Map<number, Channel> =>
  new Map(list.map((c) => [c.id, c]));

const inputs = (list: readonly Channel[], pinned: readonly number[]): ChannelListInputs => ({
  channels: channelMap(list),
  activeChannelId: null,
  selfRole: "owner",
  roles: [{ id: 1, name: "Owner", color: null, permissions: Permission.ADMINISTRATOR }],
  categories: [],
  collapsed: new Set(),
  hideMuted: false,
  mute: {},
  threads: new Map(),
  focusedThreadId: null,
  pinned,
});

const ctx: ChannelListContext = {
  isMuted: () => false,
  canCreate: true,
  canReorder: true,
  canReorderCategories: true,
};

const list = [
  ch(1, { categoryId: 10, category: "Dev", categoryPosition: 1 }),
  ch(2, { categoryId: 10, category: "Dev", categoryPosition: 1 }),
  ch(3),
  ch(4, { type: "voice" }),
  ch(5, { type: "dm" }),
];

describe("withPinnedGroup", () => {
  const groups = categoryGroups(channelMap(list));

  it("leads with the pinned channels in pin order and removes them from their own groups", () => {
    const out = withPinnedGroup(groups, [2, 3]);
    expect(out[0]).toMatchObject({ key: PINNED_GROUP_KEY, categoryId: 0 });
    expect(out[0]!.channels.map((c) => c.id)).toEqual([2, 3]);
    const rest = out.slice(1).flatMap((g) => g.channels.map((c) => c.id));
    expect(rest).not.toContain(2);
    expect(rest).not.toContain(3);
    expect(rest).toContain(1);
    // The category keeps its header even when emptied.
    expect(out.some((g) => g.key === "cat:10")).toBe(true);
  });

  it("a pinned id that is not in the channel map draws no Pinned group", () => {
    const out = withPinnedGroup(groups, [404]);
    expect(out.some((g) => g.key === PINNED_GROUP_KEY)).toBe(false);
    expect(out.map((g) => g.key)).toEqual(groups.map((g) => g.key));
    expect(withPinnedGroup(groups, []).some((g) => g.key === PINNED_GROUP_KEY)).toBe(false);
  });

  it("never pulls a DM channel into the group", () => {
    const out = withPinnedGroup(groups, [5]);
    expect(out.some((g) => g.key === PINNED_GROUP_KEY)).toBe(false);
  });

  it("skips unknown ids among known ones and a repeated id", () => {
    const out = withPinnedGroup(groups, [404, 3, 3]);
    expect(out[0]!.channels.map((c) => c.id)).toEqual([3]);
  });

  it("labels the group through the catalog", () => {
    expect(groupLabel({ key: PINNED_GROUP_KEY, name: PINNED_GROUP_KEY })).toBe("Pinned");
  });
});

describe("the channel list's Pinned group", () => {
  it("channelGroups puts it first with an orderIds string of the pinned ids", () => {
    const groups = channelGroups(inputs(list, [3, 1]));
    expect(groups[0]).toMatchObject({ key: PINNED_GROUP_KEY, orderIds: "3,1" });
  });

  it("its header has no create button and is not draggable; its rows are not draggable", () => {
    const l = inputs(list, [1, 4]);
    const [pinned, ...others] = channelGroups(l);
    expect(categoryGroupModel(pinned!, l, ctx)).toMatchObject({
      key: PINNED_GROUP_KEY,
      label: "Pinned",
      showCreate: false,
      draggable: false,
      collapsed: false,
    });
    expect(channelRowModel(pinned!.channels[0]!, pinned!, l, ctx)).toMatchObject({
      draggable: false,
    });
    const dev = others.find((g) => g.key === "cat:10")!;
    expect(categoryGroupModel(dev, l, ctx)).toMatchObject({ showCreate: true, draggable: true });
    expect(channelRowModel(dev.channels[0]!, dev, l, ctx)).toMatchObject({ draggable: true });
  });

  it("collapses through the existing collapsed set", () => {
    const l = { ...inputs(list, [1]), collapsed: new Set([PINNED_GROUP_KEY]) };
    const [pinned] = channelGroups(l);
    expect(categoryGroupModel(pinned!, l, ctx).collapsed).toBe(true);
  });

  it("a drop on the Pinned group is refused and plans nothing", () => {
    const moved = ch(3);
    const drag: ChannelDrag = {
      kind: "channel",
      channelId: 3,
      sourceEl: document.createElement("div"),
      containerEl: document.createElement("div"),
      channels: [moved],
      onReorder: () => undefined,
      owner: new AbortController().signal,
    };
    const target = {
      kind: "header",
      el: document.createElement("div"),
      group: { key: PINNED_GROUP_KEY, name: PINNED_GROUP_KEY, categoryId: 0 },
    } as const;
    expect(dropRefused(drag, target)).toBe(true);
    expect(planDrop(drag, target)).toEqual([]);
  });

  it("a row-to-row drop inside the Pinned list is refused and plans nothing", () => {
    const group = document.createElement("div");
    const header = document.createElement("div");
    header.className = "category";
    header.dataset.categoryKey = PINNED_GROUP_KEY;
    const container = document.createElement("div");
    group.append(header, container);
    const drag: ChannelDrag = {
      kind: "channel",
      channelId: 3,
      sourceEl: document.createElement("div"),
      containerEl: container,
      channels: [ch(3), ch(1)],
      onReorder: () => undefined,
      owner: new AbortController().signal,
    };
    const target = {
      kind: "row",
      el: document.createElement("div"),
      channelId: 1,
      before: true,
      container,
    } as const;
    expect(dropRefused(drag, target)).toBe(true);
    expect(planDrop(drag, target)).toEqual([]);
  });
});
