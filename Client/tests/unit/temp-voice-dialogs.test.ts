import { describe, it, expect, vi } from "vitest";
import { useMountContainer } from "../helpers/mountContainer";
import { createEditChannelModal } from "../../src/features/channels/editChannelDialog";
import { createEditRoomModal, roomChanges } from "../../src/features/channels/editRoomDialog";
import { openEditChannelModal } from "../../src/features/channels/editChannelModal";
import { openEditRoomModal } from "../../src/features/channels/editRoomModal";
import { setChannels, type Channel } from "@stores/channels.store";
import type { MountableComponent } from "@lib/text/safeRender";
import type { SidebarScope } from "../../src/pages/main-page/sidebar-area/sidebarScope";
import { readyChannel } from "../helpers/channelVerdicts";

let container: HTMLDivElement;
const live: MountableComponent[] = [];
const keep = <T extends MountableComponent>(m: T): T => {
  live.push(m);
  return m;
};
useMountContainer(
  (c) => {
    container = c;
  },
  () => {
    for (const m of live.splice(0)) m.destroy?.();
    document
      .querySelectorAll("[data-testid='edit-channel-modal'], [data-testid='edit-room-modal']")
      .forEach((el) => el.remove());
  },
);

const q = <T extends Element>(root: ParentNode, id: string): T =>
  root.querySelector(`[data-testid='${id}']`) as T;

function fakeScope(api: Record<string, unknown>): SidebarScope {
  return { activeModal: null, api, getToast: () => null } as unknown as SidebarScope;
}

describe("the Join to create switch in Edit Channel", () => {
  const mount = (joinToCreate: boolean | undefined, onSave = vi.fn(async () => {})) => {
    keep(
      createEditChannelModal({
        channelId: 1,
        channelName: "lounge",
        channelType: "voice",
        channelJoinToCreate: joinToCreate,
        onSave,
        onClose: vi.fn(),
      }),
    ).mount(container);
    return onSave;
  };

  it("is offered on a voice channel that may be a hub, and not otherwise", () => {
    mount(false);
    expect(q(container, "edit-channel-join-to-create-checkbox")).not.toBeNull();
    for (const m of live.splice(0)) m.destroy?.();
    mount(undefined);
    expect(q(container, "edit-channel-join-to-create-checkbox")).toBeNull();
  });

  it("sends the flag only when it moved", async () => {
    const onSave = mount(true);
    q<HTMLInputElement>(container, "edit-channel-name-input").value = "hub";
    q<HTMLButtonElement>(container, "edit-channel-submit").click();
    expect(onSave).toHaveBeenLastCalledWith({ name: "hub" });

    for (const m of live.splice(0)) m.destroy?.();
    const again = mount(true);
    q<HTMLInputElement>(container, "edit-channel-join-to-create-checkbox").checked = false;
    q<HTMLButtonElement>(container, "edit-channel-submit").click();
    expect(again).toHaveBeenLastCalledWith({ join_to_create: false });
  });

  it("goes out as its own call, after a PATCH only when something else changed", async () => {
    setChannels([{ ...readyChannel(4, "lounge", 0, "voice"), join_to_create: false }]);
    const calls: string[] = [];
    const api = {
      adminUpdateChannel: vi.fn(async () => calls.push("patch")),
      adminSetJoinToCreate: vi.fn(async () => calls.push("flag")),
    };
    const sc = fakeScope(api);
    openEditChannelModal(sc, { id: 4, name: "lounge", type: "voice" } as Channel);
    await vi.dynamicImportSettled();
    q<HTMLInputElement>(document, "edit-channel-join-to-create-checkbox").checked = true;
    q<HTMLButtonElement>(document, "edit-channel-submit").click();
    await vi.waitFor(() => expect(api.adminSetJoinToCreate).toHaveBeenCalledWith(4, true));
    expect(api.adminUpdateChannel).not.toHaveBeenCalled();
    expect(sc.activeModal).toBeNull();
  });

  it("is not offered on a temporary room", async () => {
    setChannels([{ ...readyChannel(5, "Ann's room", 0, "voice"), temp_room: true }]);
    const sc = fakeScope({});
    openEditChannelModal(sc, { id: 5, name: "Ann's room", type: "voice" } as Channel);
    await vi.dynamicImportSettled();
    expect(q(document, "edit-channel-modal")).not.toBeNull();
    expect(q(document, "edit-channel-join-to-create-checkbox")).toBeNull();
    keep(sc.activeModal!);
  });
});

describe("Edit Room", () => {
  it("collects only what the owner changed", () => {
    const opened = { name: "Ann's room", maxUsers: 0 };
    expect(roomChanges(opened, " Ann's room ", "0")).toEqual({});
    expect(roomChanges(opened, "den", "")).toEqual({ name: "den" });
    expect(roomChanges(opened, "Ann's room", "5000")).toEqual({ voice_max_users: 1000 });
  });

  it("refuses an empty name and shows a refused save without closing", async () => {
    const onSave = vi.fn(async () => {
      throw new Error("taken");
    });
    const onClose = vi.fn();
    keep(createEditRoomModal({ roomName: "Ann's room", roomMaxUsers: 0, onSave, onClose })).mount(
      container,
    );
    const name = q<HTMLInputElement>(container, "edit-room-name-input");
    const error = q<HTMLElement>(container, "edit-room-error");
    name.value = " ";
    q<HTMLButtonElement>(container, "edit-room-submit").click();
    expect(onSave).not.toHaveBeenCalled();
    expect(error.hidden).toBe(false);

    name.value = "den";
    q<HTMLButtonElement>(container, "edit-room-submit").click();
    expect(onSave).toHaveBeenCalledWith({ name: "den" });
    await vi.waitFor(() => expect(error.textContent).toBe("taken"));
    expect(q<HTMLButtonElement>(container, "edit-room-submit").disabled).toBe(false);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("opens on the room's current values and saves through the room call", async () => {
    setChannels([
      {
        ...readyChannel(6, "Ann's room", 0, "voice"),
        temp_room: true,
        temp_owner_id: 2,
        voice_max_users: 3,
      },
    ]);
    const api = { editTempRoom: vi.fn(async () => ({})) };
    const sc = fakeScope(api);
    openEditRoomModal(sc, { id: 6, name: "old", type: "voice" } as Channel);
    await vi.dynamicImportSettled();
    expect(q<HTMLInputElement>(document, "edit-room-name-input").value).toBe("Ann's room");
    q<HTMLInputElement>(document, "edit-room-max-users-input").value = "5";
    q<HTMLButtonElement>(document, "edit-room-submit").click();
    await vi.waitFor(() => expect(sc.activeModal).toBeNull());
    expect(api.editTempRoom).toHaveBeenCalledWith(6, { voice_max_users: 5 });
    expect(q(document, "edit-room-modal")).toBeNull();
  });
});
