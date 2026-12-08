import { describe, it, expect, vi } from "vitest";
import * as mocks from "../../helpers/channelSidebarMocks";
import { createChannelSidebar } from "../../../src/features/channels/ChannelSidebar";
import { setChannels } from "../../../src/stores/channels.store";
import { rightClick, useWiredSidebarFixture } from "../../helpers/channelSidebarHarness";
import { signInAs } from "../../helpers/storeSeeds";
import { readyChannel } from "../../helpers/channelVerdicts";

vi.mock("../../../src/features/voice/livekitSession", () => mocks.voiceLivekitSessionMock());
vi.mock("@lib/ui/toast", () => mocks.uiToastMock());
vi.mock("@lib/net/e2eeCrypto", (importOriginal) => mocks.netE2eeCryptoMock(importOriginal));
vi.mock("../../../src/features/messaging/content/attachments", (importOriginal) =>
  mocks.listAttachmentsMock(importOriginal),
);
vi.mock("../../../src/features/profiles/openUserProfilePopup", () =>
  mocks.profilesOpenUserProfilePopupMock(),
);

describe("Edit Room in a temporary room's menu", () => {
  const fx = useWiredSidebarFixture();

  const mountAs = (userId: number, onEditRoom = vi.fn()): typeof onEditRoom => {
    fx.sidebar.destroy?.();
    signInAs({ role_ids: [], id: userId, username: "M", avatar: null, role: "member" });
    fx.sidebar = createChannelSidebar({
      onVoiceJoin: fx.onVoiceJoin,
      onOpenCall: fx.onOpenCall,
      onEditRoom,
    });
    setChannels([
      {
        ...readyChannel(6, "Ann's room", 0, "voice"),
        category: "Voice",
        temp_room: true,
        temp_owner_id: 2,
      },
      { ...readyChannel(7, "Join to talk", 1, "voice"), category: "Voice", join_to_create: true },
    ]);
    fx.sidebar.mount(fx.container);
    return onEditRoom;
  };

  const openMenu = (id: number): Element | null => {
    rightClick(fx.container.querySelector(`[data-channel-id="${id}"]`) as HTMLElement);
    return document.querySelector('[data-testid="channel-context-menu"]');
  };

  it("offers the room's owner Edit Room, which passes the room", () => {
    const onEditRoom = mountAs(2);
    const item = openMenu(6)?.querySelector<HTMLElement>('[data-testid="ctx-edit-room"]');
    expect(item?.textContent).toBe("Edit Room");
    item!.click();
    expect(onEditRoom).toHaveBeenCalledTimes(1);
    expect(onEditRoom.mock.calls[0]![0].id).toBe(6);
  });

  it("offers it to nobody else, and never on a channel that is not a room", () => {
    mountAs(3);
    expect(openMenu(6)?.querySelector('[data-testid="ctx-edit-room"]') ?? null).toBeNull();
    document.body.click();
    mountAs(2);
    expect(openMenu(7)?.querySelector('[data-testid="ctx-edit-room"]') ?? null).toBeNull();
  });
});
