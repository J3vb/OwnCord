/** Opening the owner's edit-room dialog from the channel list. */

import type { MountableComponent } from "@lib/text/safeRender";
import { errorText } from "@lib/api";
import { channelsStore, type Channel } from "@stores/channels.store";
import { shellText } from "../../i18n/shell";
import type { SidebarScope } from "../../pages/main-page/sidebar-area/sidebarScope";

/** The dialog loads on demand; it pre-fills from the store, which channel_update keeps current. */
export function openEditRoomModal(sc: SidebarScope, channel: Channel): void {
  if (sc.activeModal !== null) return;
  const pending: MountableComponent = { mount: () => {} };
  sc.activeModal = pending;
  void import("./editRoomDialog").then(
    ({ createEditRoomModal }) => {
      if (sc.activeModal !== pending) return;
      const stored = channelsStore.getState().channels.get(channel.id) ?? channel;
      const close = (): void => {
        modal.destroy?.();
        if (sc.activeModal === modal) sc.activeModal = null;
      };
      const modal = createEditRoomModal({
        roomName: stored.name,
        roomMaxUsers: stored.voiceMaxUsers,
        onSave: async (data) => {
          try {
            await sc.api.editTempRoom(channel.id, data);
            close();
          } catch (err) {
            sc.getToast()?.show(errorText(err, shellText("channel.roomUpdateFailed")), "error");
            throw err;
          }
        },
        onClose: close,
      });
      sc.activeModal = modal;
      modal.mount(document.body);
    },
    () => {
      if (sc.activeModal === pending) sc.activeModal = null;
    },
  );
}
