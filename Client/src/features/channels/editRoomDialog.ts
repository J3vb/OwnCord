/**
 * The owner's dialog for a temporary voice room: its name and user limit,
 * the two things the server lets a room's owner change (PATCH
 * /channels/{id}/room). Anything else about the room follows the
 * "Join to create" channel it was opened from.
 */

import { Disposable } from "@lib/disposable";
import { appendChildren, createElement, setText } from "@lib/dom";
import { createIcon } from "@lib/icons";
import { errorText } from "@lib/api";
import { closeOnBackdropClick, createModal, type ModalInstance } from "@lib/ui/modalFactory";
import type { MountableComponent } from "@lib/text/safeRender";
import { shellText } from "../../i18n/shell";
import { MAX_CHANNEL_NAME_LENGTH } from "./channelTypes";
import { buildVoiceLimitField } from "./editChannelFields";
import { clampVoiceLimit } from "./editChannelLimits";

/** The fields a save sends: only the ones the owner changed. */
export interface EditRoomData {
  name?: string;
  voice_max_users?: number;
}

export interface EditRoomModalOptions {
  readonly roomName: string;
  readonly roomMaxUsers: number;
  /** Sends the change; a rejection keeps the dialog open with the reason. */
  readonly onSave: (data: EditRoomData) => Promise<void>;
  readonly onClose: () => void;
}

/** What the form holds that differs from the room as it was opened. */
export function roomChanges(
  opened: { readonly name: string; readonly maxUsers: number },
  name: string,
  maxUsersText: string,
): EditRoomData {
  const data: EditRoomData = {};
  const trimmed = name.trim();
  if (trimmed !== opened.name) data.name = trimmed;
  const max = clampVoiceLimit(Number.parseInt(maxUsersText, 10));
  if (max !== clampVoiceLimit(opened.maxUsers)) data.voice_max_users = max;
  return data;
}

export function createEditRoomModal(options: EditRoomModalOptions): MountableComponent {
  const { roomName, roomMaxUsers, onSave, onClose } = options;
  const disposable = new Disposable();
  let instance: ModalInstance | null = null;

  function mount(container: Element): void {
    const header = createElement("div", { class: "modal-header" });
    const title = createElement(
      "h3",
      { id: "edit-room-title" },
      shellText("channel.editRoomTitle"),
    );
    const closeBtn = createElement("button", {
      class: "modal-close",
      type: "button",
      "aria-label": shellText("common.close"),
    });
    closeBtn.appendChild(createIcon("x", 14));
    closeBtn.addEventListener("click", onClose, { signal: disposable.signal });
    appendChildren(header, title, closeBtn);

    const body = createElement("div", { class: "modal-body" });
    const nameGroup = createElement("div", { class: "form-group" });
    const nameLabel = createElement(
      "label",
      { class: "form-label", for: "edit-room-name" },
      shellText("channelForm.name"),
    );
    const nameInput = createElement("input", {
      id: "edit-room-name",
      class: "form-input",
      type: "text",
      maxlength: String(MAX_CHANNEL_NAME_LENGTH),
      "data-testid": "edit-room-name-input",
    });
    nameInput.value = roomName;
    appendChildren(nameGroup, nameLabel, nameInput);
    const users = buildVoiceLimitField(
      shellText("channelForm.userLimit"),
      shellText("channelForm.userLimitHint"),
      "edit-room-max-users-input",
      roomMaxUsers,
    );
    const errorEl = createElement("div", {
      class: "form-group",
      style: "color: var(--text-danger); font-size: 13px;",
      "data-testid": "edit-room-error",
    });
    errorEl.hidden = true;
    appendChildren(body, nameGroup, users.group, errorEl);

    const footer = createElement("div", { class: "modal-footer" });
    const cancelBtn = createElement(
      "button",
      { class: "btn-modal-cancel", type: "button" },
      shellText("common.cancel"),
    );
    cancelBtn.addEventListener("click", onClose, { signal: disposable.signal });
    const saveBtn = createElement(
      "button",
      { class: "btn-modal-save", type: "button", "data-testid": "edit-room-submit" },
      shellText("channelForm.save"),
    );
    appendChildren(footer, cancelBtn, saveBtn);

    const showError = (text: string): void => {
      setText(errorEl, text);
      errorEl.hidden = false;
    };

    saveBtn.addEventListener(
      "click",
      () => {
        if (nameInput.value.trim() === "") {
          showError(shellText("channelForm.nameRequired"));
          return;
        }
        const data = roomChanges(
          { name: roomName, maxUsers: roomMaxUsers },
          nameInput.value,
          users.input.value,
        );
        if (Object.keys(data).length === 0) {
          onClose();
          return;
        }
        errorEl.hidden = true;
        saveBtn.disabled = true;
        setText(saveBtn, shellText("channelForm.saving"));
        onSave(data).then(
          () => {},
          (err: unknown) => {
            showError(errorText(err, shellText("channel.roomUpdateFailed")));
            saveBtn.disabled = false;
            setText(saveBtn, shellText("channelForm.save"));
          },
        );
      },
      { signal: disposable.signal },
    );

    instance = createModal(
      {
        content: header,
        closeOnBackdrop: false,
        onEscape: onClose,
        overlayAttrs: { "data-testid": "edit-room-modal" },
        ariaLabelledBy: "edit-room-title",
      },
      container,
    );
    appendChildren(instance.modal, body, footer);
    closeOnBackdropClick(instance.overlay, onClose, disposable.signal);
    nameInput.focus();
    nameInput.select();
  }

  function destroy(): void {
    disposable.destroy();
    instance?.destroy();
    instance = null;
  }

  return { mount, destroy };
}
