/**
 * The scene the Command Deck Direct folder specs share: the tree scene's
 * channels, plus ten DMs (a group, unread ones, every presence), one pending
 * message request and the voice scene's Lounge.
 */
import type { Locator, Page } from "@playwright/test";
import { expect } from "../fixtures";
import {
  BASE_SESSION_ROUTES,
  buildTauriMockScript,
  dmChannel,
  groupDmChannel,
  joinVoiceChannelByName,
  emitWsMessage,
  navigateToMainPageReady,
  voiceWsHandlers,
} from "../helpers";
import { DECK_VIEWPORT, SCENE_CHANNELS } from "./deckTreeScene";

const DEV_KEY = "owncord:settings:developerMode";
const LAYOUT_KEY = "owncord:settings:screenLayout";

export const MIRA = 200;
export const CREW = 201;
export const TESS = 202;

const person = (id: number, username: string, status: string) => ({
  id,
  username,
  avatar: "",
  status,
});

const DMS = [
  dmChannel(MIRA, person(11, "Mira", "online"), { last_message_id: 600 }),
  groupDmChannel(CREW, {
    name: "Weekend crew",
    recipient: person(12, "Kit", "online"),
    recipients: [person(12, "Kit", "online"), person(13, "Lou", "idle"), person(14, "Ned", "dnd")],
    unread_count: 3,
    last_message_id: 599,
  }),
  dmChannel(TESS, person(15, "Tess", "online"), { unread_count: 2, last_message_id: 598 }),
  dmChannel(203, person(16, "Juno", "idle"), { last_message_id: 597 }),
  dmChannel(204, person(17, "Sora", "offline"), { last_message_id: 596 }),
  dmChannel(205, person(18, "Pim", "idle"), { last_message_id: 595 }),
  dmChannel(206, person(19, "Odo", "offline"), { last_message_id: 594 }),
  dmChannel(207, person(20, "Lena", "online"), { last_message_id: 593 }),
  dmChannel(208, person(21, "Bex", "offline"), { last_message_id: 592 }),
  dmChannel(209, person(22, "Rin", "online"), { last_message_id: 591 }),
];

const PENDING_REQUEST = {
  id: 2,
  channel_id: 300,
  sender: { id: 40, username: "stranger", display_name: "A Stranger", avatar: "" },
  preview: { message_id: 902, content: "hello", timestamp: "2026-09-05T12:00:00Z" },
  created_at: "2026-09-05T12:00:00Z",
};

export interface DirectSceneOptions {
  readonly theme?: string;
  /** Classic for the comparison shots; Command Deck by default. */
  readonly layout?: "classic" | "deck";
  readonly viewport?: { readonly width: number; readonly height: number };
  /** Message requests waiting; one by default. */
  readonly pending?: number;
  /** Developer mode; on by default. The tabs and popup chat show either way. */
  readonly developerMode?: boolean;
  /** The mock server's WebSocket handlers; the voice ones without a token by default. */
  readonly wsHandlers?: Array<{ type: string; handler: string }>;
  /** Runs once the page has loaded and before the main page mounts: for a hook on a module the mount uses. */
  readonly afterLoad?: (page: Page) => Promise<void>;
  /** Extra HTTP mocks, ahead of the scene's own. */
  readonly routes?: readonly {
    readonly pattern: string;
    readonly status: number;
    readonly body: unknown;
    readonly method?: string;
  }[];
}

/** Boots the signed-in app under Command Deck with the tree scene and the DMs. */
export async function startDirectScene(
  page: Page,
  options: DirectSceneOptions = {},
): Promise<void> {
  await page.addInitScript(
    ([dev, layout, theme, mode, devMode]) => {
      localStorage.setItem(dev, JSON.stringify(devMode));
      localStorage.setItem(layout, JSON.stringify(mode));
      if (theme !== undefined) localStorage.setItem("owncord:theme:active", theme);
    },
    [
      DEV_KEY,
      LAYOUT_KEY,
      options.theme,
      options.layout ?? "deck",
      options.developerMode ?? true,
    ] as const,
  );
  const requests = Array.from({ length: options.pending ?? 1 }, (_, i) => ({
    ...PENDING_REQUEST,
    id: 2 + i,
    channel_id: 300 + i,
  }));
  await page.addInitScript(
    buildTauriMockScript({
      httpRoutes: [
        ...(options.routes ?? []),
        ...BASE_SESSION_ROUTES,
        { pattern: "/api/v1/dm-requests", status: 200, body: { requests } },
      ],
      simulateWsFlow: true,
      wsHandlers: options.wsHandlers ?? voiceWsHandlers(),
      readyOverrides: {
        channels: SCENE_CHANNELS,
        dm_channels: DMS,
        members: [
          { id: 1, username: "testuser", avatar: "", status: "online", role: "admin" },
          { id: 2, username: "Rin", avatar: "", status: "online", role: "member" },
          { id: 3, username: "Marco", avatar: "", status: "online", role: "member" },
        ],
      },
    }),
  );
  await page.setViewportSize(options.viewport ?? DECK_VIEWPORT);
  await page.goto("/");
  await options.afterLoad?.(page);
  await navigateToMainPageReady(page);
  if (options.layout === "classic") return;
  await expect(page.locator("html")).toHaveClass(/layout-deck/);
  await expect(
    page
      .locator(".server-tree-direct-head, [data-testid=deck-direct-dock]")
      .filter({ visible: true }),
  ).toHaveCount(1);
}

/** Opens Lounge's call view, joined, with avatar tiles only, at the scene's
 *  own size, then sets `viewport`: below 900 px wide the channel list is a
 *  drawer that would be closed. */
export async function openDeckCallView(
  page: Page,
  viewport: { readonly width: number; readonly height: number },
): Promise<Locator> {
  await startDirectScene(page);
  await joinVoiceChannelByName(page, "Lounge");
  await page.evaluate(() =>
    (
      window as unknown as { __owncord: { setVoiceStatus(s: string): void } }
    ).__owncord.setVoiceStatus("connected"),
  );
  await page.locator(".channel-item.voice", { hasText: "Lounge" }).click();
  const grid = page.getByTestId("video-grid");
  await expect(grid.locator(".video-grid__strip")).toBeVisible();
  await page.setViewportSize(viewport);
  await expect(grid.locator(".video-grid__strip")).toBeVisible();
  return grid;
}

/** The popup chat, shown or minimised. */
export const dmPopup = (page: Page): Locator => page.getByTestId("deck-dm-popup");

/** The popup chat's message box. */
export const popupTextarea = (page: Page): Locator => dmPopup(page).getByTestId("msg-textarea");

/** The main chat's message box, not the popup's. */
export const mainTextarea = (page: Page): Locator =>
  page.locator("[data-testid=msg-textarea]:not([data-testid=deck-dm-popup] *)");

/** Picks `channelId` in the Direct panel, which gives it a tab and opens its popup chat. */
export async function openPopupFromPanel(page: Page, channelId: number): Promise<void> {
  await page.getByTestId("deck-direct-dock").click();
  await page.locator(`[data-testid=dm-entry][data-channel-id="${channelId}"]`).click();
  await expect(dmPopup(page)).toBeVisible();
  await expect(dmPopup(page)).toHaveAttribute("data-channel-id", String(channelId));
}

/** Picks `channelId` in the Direct panel and moves it from the popup chat to the main chat. */
export async function openInMainChat(page: Page, channelId: number): Promise<void> {
  await openPopupFromPanel(page, channelId);
  await page.getByTestId("deck-dm-popup-main").click();
  await expect(dmPopup(page)).toBeHidden();
}

/** A live message from Mira arrives in her DM. */
export async function arriveFromMira(page: Page, id: number, content: string): Promise<void> {
  await emitWsMessage(page, {
    type: "chat_message",
    payload: {
      id,
      channel_id: MIRA,
      user: { id: 11, username: "Mira", avatar: "" },
      content,
      timestamp: new Date().toISOString(),
      attachments: [],
      reply_to: null,
    },
  });
}

/** Puts a 128 px picture in each avatar circle matching `selector`, as the avatar swap does,
 *  so a test can check the circle keeps its size. */
export async function putPicturesInAvatars(page: Page, selector: string): Promise<void> {
  await page.evaluate((sel) => {
    for (const circle of document.querySelectorAll<HTMLElement>(sel)) {
      const img = document.createElement("img");
      img.width = 128;
      img.height = 128;
      img.style.width = "100%";
      img.style.height = "100%";
      circle.prepend(img);
    }
  }, selector);
}
