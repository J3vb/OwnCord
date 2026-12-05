/**
 * The screens that open on first use (O-6a) stay out of the main-page chunk:
 * no always-loaded module imports them statically. A value import of one of
 * these files drags it back into MainPage; a type import and a dynamic
 * `import()` do not.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const SRC = resolve(__dirname, "../../src");

const LAZY = [
  "QuickSwitcher",
  "InviteManager",
  "PinnedMessages",
  "SearchOverlay",
  "CreateChannelModal",
  "EmojiPicker",
  "GifPicker",
  "VoiceWidget",
  "volumeMenu",
  "VideoGrid",
  "mountSettings",
] as const;

// Modules in the main-page chunk that used to import them.
const EAGER_SITES = [
  "pages/main-page/OverlayManagers.ts",
  "pages/main-page/SidebarArea.ts",
  "pages/main-page/sidebar-area/sidebarChannels.ts",
  "pages/main-page/sidebar-area/sidebarContent.ts",
  "features/direct-messages/sidebarDms.ts",
  "pages/main-page/sidebar-area/sidebarHeader.ts",
  "pages/main-page/sidebar-area/sidebarShared.ts",
  "pages/main-page/sidebar-area/sidebarVoiceSwitch.ts",
  "features/messaging/ReactionController.ts",
  "features/messaging/MessageInput.ts",
  "features/messaging/composer/inputAttachments.ts",
  "features/messaging/composer/inputAutocomplete.ts",
  "features/messaging/composer/inputComposer.ts",
  "features/messaging/composer/inputDraft.ts",
  "features/messaging/composer/inputSend.ts",
  "features/messaging/composer/inputShared.ts",
  "features/profiles/SelfProfileCard.ts",
  "features/channels/editChannelDialog.ts",
  "features/messaging/message-list/quickReactions.ts",
  "pages/MainPage.ts",
  "pages/main-page/pageMountCalls.ts",
  "pages/main-page/pageMountSettings.ts",
  "features/settings/lazySettings.ts",
  "pages/main-page/pageMountShell.ts",
  "features/deck/mountDeckFrame.ts",
  "features/deck/deckStatusBar.ts",
  "features/deck/deckTopBar.ts",
  "pages/main-page/pagePresence.ts",
  "pages/main-page/pageShared.ts",
  "features/direct-messages/DmCallPanel.ts",
  "features/direct-messages/DmCallViewModel.ts",
  "features/direct-messages/dmCalls.ts",
  "features/direct-messages/dmProfilePanel.ts",
  "features/direct-messages/dm-call/dmCallRender.ts",
  "features/direct-messages/dm-call/dmCallVerify.ts",
  "features/channels/ChannelSidebar.ts",
  "features/channels/voiceSidebarRows.ts",
  "features/channels/voiceChannelClick.ts",
  "pages/main-page/ChatArea.ts",
] as const;

describe("lazy screens stay out of the main-page chunk", () => {
  for (const site of EAGER_SITES) {
    it(`${site} has no static value import of a lazy screen`, () => {
      const source = readFileSync(resolve(SRC, site), "utf8");
      const staticImports = [...source.matchAll(/^import\s+(?!type\b)[^;]*?from\s+"([^"]+)";/gms)];
      const offenders = staticImports
        .map((m) => m[1]!)
        .filter((spec) => LAZY.some((name) => spec.endsWith(`/${name}`) || spec === name))
        .concat(
          staticImports.map((m) => m[1]!).filter((spec) => spec.endsWith("/MemberPickerModal")),
        );
      expect(offenders).toEqual([]);
    });
  }
});
