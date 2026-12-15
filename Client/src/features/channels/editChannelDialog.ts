/**
 * EditChannelModal — modal for editing an existing channel's name, topic,
 * category, slow mode, NSFW flag and (for voice channels) its capacity limits.
 * Mounted only for actors holding MANAGE_CHANNELS; the server enforces the same
 * bit on the PATCH behind it.
 *
 * Category is a <select> of the known categories and "No category":
 * moving a channel between groups is an edit, not a recreate, and no category
 * is special (a voice channel groups under whatever it carries).
 *
 * Slow mode is a preset <select> rather than a number box. The server accepts
 * any value in 0…21600, but the useful values are a short list, and a free
 * number field mostly produces typos ("300" meant as minutes) that only surface
 * when a member cannot post for five hours. A stored value outside the presets
 * — set through the admin panel, which does offer a free number — is kept and
 * shown as its own option rather than being silently rounded to a neighbour.
 */

import { Disposable } from "@lib/disposable";
import { attachLimitHint, lineHintText } from "@lib/text/nameLimits";
import { createElement, setText, appendChildren } from "@lib/dom";
import { createIcon } from "@lib/icons";
import { closeOnBackdropClick, createModal, type ModalInstance } from "@lib/ui/modalFactory";
import { errorText } from "@lib/api";
import { canManageChannels } from "@stores/permissions";
import { forumsEnabled } from "@lib/net/serverCapabilities";
import type { MountableComponent } from "@lib/text/safeRender";
import { channelsStore, type Channel, type ChannelsState } from "@stores/channels.store";
import { shellText } from "../../i18n/shell";
import type { ForumSettingsSection } from "../forums/ForumSettingsSection";
import { forumsText } from "../../i18n/forums";
import type { ForumSettingsBody } from "@lib/types";
import {
  channelTypeLabel,
  MAX_CHANNEL_NAME_LENGTH,
  MAX_CHANNEL_TOPIC_LENGTH,
} from "./channelTypes";
import { MAX_VOICE_VIDEO } from "./editChannelLimits";
import { buildCategorySelect, categoryOptionValue } from "./channelCategorySelect";
import {
  buildSlowModeField,
  buildTrackedFields,
  buildJoinToCreateField,
  buildTextChatField,
  buildVoiceLimitField,
  collectChanges,
  followChannel,
  type EditChannelData,
} from "./editChannelFields";
import { createChannelPasswordSection } from "./editChannelPassword";

export type { EditChannelData } from "./editChannelFields";

export interface EditChannelModalOptions {
  /** Current channel ID. */
  readonly channelId: number;
  /** Current channel name. */
  readonly channelName: string;
  /** Current channel type (displayed, not editable). */
  readonly channelType: string;
  /** Current channel topic ("" = none). */
  readonly channelTopic?: string;
  /** Current channel category name ("" = uncategorized). */
  readonly channelCategory?: string;
  /** Current channel category id (0 or absent = none, or a server that sends no ids). */
  readonly channelCategoryId?: number;
  /** Current cooldown in seconds (0 = off). */
  readonly channelSlowMode?: number;
  /** Whether the channel is currently flagged age-restricted. */
  readonly channelNsfw?: boolean;
  /** Current voice capacity limits (0 = unlimited). Voice channels only. */
  readonly channelVoiceMaxUsers?: number;
  readonly channelVoiceMaxVideo?: number;
  /** Whether the voice channel currently has a password. The password itself is never known here. */
  readonly channelPasswordProtected?: boolean;
  /**
   * The voice channel's "Join to create" flag; absent hides the checkbox (a
   * temporary room or the AFK channel, which cannot be one).
   */
  readonly channelJoinToCreate?: boolean | undefined;
  /**
   * Writes a forum's tags and settings (PUT .../forum). Its presence, a forum
   * channel, the forums capability and MANAGE_CHANNELS together show the
   * "Forum settings" section, which saves on its own button.
   */
  readonly onSaveForum?: (body: ForumSettingsBody) => Promise<void>;
  /** Called when the user saves changes. */
  readonly onSave: (data: EditChannelData) => Promise<void>;
  /** Called when the modal is closed. */
  readonly onClose: () => void;
}

export function createEditChannelModal(options: EditChannelModalOptions): MountableComponent {
  const {
    channelName,
    channelType,
    channelTopic,
    channelCategory,
    channelCategoryId,
    channelSlowMode,
    channelNsfw,
    channelVoiceMaxUsers,
    channelVoiceMaxVideo,
    channelPasswordProtected,
    channelJoinToCreate,
    onSave,
    onSaveForum,
    onClose,
  } = options;
  const isVoice = channelType === "voice";
  const disposable = new Disposable();
  let instance: ModalInstance | null = null;
  let forumSection: ForumSettingsSection | null = null;
  let destroyed = false;
  /** Set once the dialog has warned about unsaved forum settings; the next close goes through. */
  let warnedForum = false;

  function mount(container: Element): void {
    // Header
    const header = createElement("div", { class: "modal-header" });
    const title = createElement("h3", { id: "edit-channel-title" }, shellText("channel.edit"));
    // Icon-only button: without a label a screen reader announces just "button".
    const closeBtn = createElement("button", {
      class: "modal-close",
      type: "button",
      "aria-label": shellText("common.close"),
    });
    closeBtn.textContent = "";
    closeBtn.appendChild(createIcon("x", 14));
    closeBtn.addEventListener("click", requestClose, { signal: disposable.signal });
    appendChildren(header, title, closeBtn);

    // Body
    const body = createElement("div", { class: "modal-body" });

    // Channel type (read-only)
    const typeGroup = createElement("div", { class: "form-group" });
    const typeLabel = createElement(
      "label",
      { class: "form-label" },
      shellText("channelForm.type"),
    );
    const typeDisplay = createElement("div", {
      class: "form-input",
      style: "opacity: 0.7; cursor: default;",
    });
    setText(typeDisplay, channelTypeLabel(channelType));
    appendChildren(typeGroup, typeLabel, typeDisplay);

    // Channel name
    const nameGroup = createElement("div", { class: "form-group" });
    const nameLabel = createElement(
      "label",
      { class: "form-label", for: "edit-channel-name" },
      shellText("channelForm.name"),
    );
    const nameInput = createElement("input", {
      id: "edit-channel-name",
      class: "form-input",
      type: "text",
      value: channelName,
      "data-testid": "edit-channel-name-input",
    });
    nameInput.value = channelName;
    const nameHint = attachLimitHint(nameInput, {
      max: MAX_CHANNEL_NAME_LENGTH,
      countCharacters: true,
      hint: lineHintText(MAX_CHANNEL_NAME_LENGTH),
      id: "edit-channel-name-hint",
      signal: disposable.signal,
    });
    appendChildren(nameGroup, nameLabel, nameInput, nameHint.el);

    // Channel topic (optional, shown in the chat header)
    const topicGroup = createElement("div", { class: "form-group" });
    const topicLabel = createElement(
      "label",
      { class: "form-label", for: "edit-channel-topic" },
      shellText("channelForm.topic"),
    );
    const topicInput = createElement("input", {
      id: "edit-channel-topic",
      class: "form-input",
      type: "text",
      placeholder: shellText("channelForm.topicPlaceholder"),
      maxlength: String(MAX_CHANNEL_TOPIC_LENGTH),
      "data-testid": "edit-channel-topic-input",
    });
    topicInput.value = channelTopic ?? "";
    appendChildren(topicGroup, topicLabel, topicInput);

    // Channel category: a select of the known categories, "No category" first.
    const categoryGroup = createElement("div", { class: "form-group" });
    const categoryLabel = createElement(
      "label",
      { class: "form-label", for: "edit-channel-category" },
      shellText("channelForm.category"),
    );
    const categorySelect = buildCategorySelect(
      "edit-channel-category",
      "edit-channel-category-select",
      categoryOptionValue(channelCategoryId ?? 0, channelCategory ?? ""),
    );
    appendChildren(categoryGroup, categoryLabel, categorySelect);

    const { group: slowGroup, select: slowSelect } = buildSlowModeField(channelSlowMode);

    // NSFW flag. The hint says what the label does: the server
    // withholds the channel's content from each member until they agree.
    const nsfwGroup = createElement("div", { class: "form-group" });
    const nsfwLabelRow = createElement("label", { class: "form-check" });
    const nsfwInput = createElement("input", {
      type: "checkbox",
      "data-testid": "edit-channel-nsfw-checkbox",
    });
    nsfwInput.checked = channelNsfw === true;
    const nsfwText = createElement("span", {}, shellText("channelForm.nsfw"));
    appendChildren(nsfwLabelRow, nsfwInput, nsfwText);
    const nsfwHint = createElement(
      "div",
      { class: "form-hint" },
      shellText("channelForm.nsfwHint"),
    );
    appendChildren(nsfwGroup, nsfwLabelRow, nsfwHint);

    appendChildren(body, typeGroup, nameGroup, topicGroup, categoryGroup, slowGroup, nsfwGroup);

    // Password (voice channels only): the section holds the mode and the input.
    const password = createChannelPasswordSection({
      isSet: channelPasswordProtected === true,
      isVoice,
      signal: disposable.signal,
    });

    // Voice-only section. Rendered for a voice channel alone: the columns exist
    // on every row, but on a text channel they are values nothing reads, and
    // offering them would imply an enforcement that does not happen.
    let maxUsersInput: HTMLInputElement | null = null;
    let maxVideoInput: HTMLInputElement | null = null;
    let joinToCreateInput: HTMLInputElement | null = null;
    let textChatSelect: HTMLSelectElement | null = null;
    if (isVoice) {
      const voiceSection = createElement("div", {
        class: "form-section",
        "data-testid": "edit-channel-voice-section",
      });
      const voiceHeading = createElement(
        "div",
        { class: "form-section-title" },
        shellText("channelForm.voiceLimits"),
      );
      const users = buildVoiceLimitField(
        shellText("channelForm.userLimit"),
        shellText("channelForm.userLimitHint"),
        "edit-channel-max-users-input",
        channelVoiceMaxUsers ?? 0,
      );
      const video = buildVoiceLimitField(
        shellText("channelForm.videoLimit"),
        shellText("channelForm.videoLimitHint"),
        "edit-channel-max-video-input",
        channelVoiceMaxVideo ?? 0,
        MAX_VOICE_VIDEO,
      );
      maxUsersInput = users.input;
      maxVideoInput = video.input;
      const chat = buildTextChatField(channelsStore.getState().channels.get(options.channelId));
      textChatSelect = chat.select;
      appendChildren(
        voiceSection,
        voiceHeading,
        users.group,
        video.group,
        chat.group,
        password.group,
      );
      if (channelJoinToCreate !== undefined) {
        const hub = buildJoinToCreateField(channelJoinToCreate);
        joinToCreateInput = hub.input;
        voiceSection.appendChild(hub.group);
      }
      body.appendChild(voiceSection);
      password.render();
    }

    const fields = buildTrackedFields({
      nameInput,
      topicInput,
      categorySelect,
      slowSelect,
      nsfwInput,
      maxUsersInput,
      maxVideoInput,
      joinToCreateInput,
      textChatSelect,
    });
    disposable.onStoreChange<ChannelsState, Channel | undefined>(
      channelsStore,
      (state) => state.channels.get(options.channelId),
      (ch) => {
        if (ch === undefined) return;
        // Another admin set or removed the password while this is open: follow
        // it, and drop a pending removal that no longer means anything.
        if (isVoice) password.follow(ch.passwordProtected === true);
        followChannel(fields, ch);
      },
    );

    // Error display
    const errorEl = createElement("div", {
      class: "form-group",
      style: "color: var(--text-danger); font-size: 13px; display: none;",
      "data-testid": "edit-channel-error",
    });
    body.appendChild(errorEl);

    // Forum settings: a lazy chunk, only for a forum an admin may configure.
    if (
      channelType === "forum" &&
      onSaveForum !== undefined &&
      forumsEnabled() &&
      canManageChannels()
    ) {
      void import("../forums/ForumSettingsSection").then(
        ({ createForumSettingsSection }) => {
          if (destroyed) return;
          const section = createForumSettingsSection({
            channelId: options.channelId,
            save: onSaveForum,
          });
          if (section === null) return;
          forumSection = section;
          body.insertBefore(section.element, errorEl);
          section.element.addEventListener("input", rearm, { signal: disposable.signal });
          section.element.addEventListener("click", rearm, { signal: disposable.signal });
        },
        () => {
          // The chunk failed to load: the rest of the dialog still works.
        },
      );
    }

    // Footer
    const footer = createElement("div", { class: "modal-footer" });
    const cancelBtn = createElement(
      "button",
      { class: "btn-modal-cancel", type: "button" },
      shellText("common.cancel"),
    );
    cancelBtn.addEventListener("click", requestClose, { signal: disposable.signal });

    const saveBtn = createElement(
      "button",
      {
        class: "btn-modal-save",
        type: "button",
        "data-testid": "edit-channel-submit",
      },
      shellText("channelForm.save"),
    );

    saveBtn.addEventListener(
      "click",
      async () => {
        const name = nameInput.value.trim();
        if (name === "") {
          errorEl.style.display = "block";
          setText(errorEl, shellText("channelForm.nameRequired"));
          nameInput.classList.add("error");
          return;
        }

        if (warnUnsavedForum()) return;
        const data = collectChanges(fields);
        const passwordValue = password.change();
        if (passwordValue !== undefined) data.password = passwordValue;
        // Nothing changed: there is nothing to PATCH.
        if (Object.keys(data).length === 0) {
          requestClose();
          return;
        }

        errorEl.style.display = "none";
        nameInput.classList.remove("error");
        saveBtn.setAttribute("disabled", "true");
        setText(saveBtn, shellText("channelForm.saving"));

        try {
          await onSave(data);
        } catch (err) {
          errorEl.style.display = "block";
          setText(errorEl, errorText(err, shellText("channel.updateFailed")));
          saveBtn.removeAttribute("disabled");
          setText(saveBtn, shellText("channelForm.save"));
        }
      },
      { signal: disposable.signal },
    );

    appendChildren(footer, cancelBtn, saveBtn);

    // Overlay/modal shell, dialog semantics, focus trap, focus save/restore and
    // the IME-safe Escape listener come from the shared factory; only the
    // backdrop wiring stays here, since this component's onClose is decoupled
    // from destroy() (see the caller's onClose, which calls destroy()).
    instance = createModal(
      {
        content: header,
        closeOnBackdrop: false,
        // Escape cancels — never saves; unsaved forum edits warn first.
        onEscape: () => requestClose(),
        overlayAttrs: { "data-testid": "edit-channel-modal" },
        ariaLabelledBy: "edit-channel-title",
      },
      container,
    );
    appendChildren(instance.modal, body, footer);

    // Close on backdrop click
    closeOnBackdropClick(instance.overlay, () => requestClose(), disposable.signal);

    nameInput.focus();
    nameInput.select();
  }

  const rearm = (): void => {
    warnedForum = false;
  };
  /**
   * Unsaved forum settings are never dropped silently: the first Save or close
   * with edits pending keeps the dialog open and says so; asking again discards
   * them (editing the section again re-arms the warning). No browser confirm.
   */
  function warnUnsavedForum(): boolean {
    if (forumSection?.isDirty() !== true || warnedForum) return false;
    warnedForum = true;
    const el = document.querySelector<HTMLElement>("[data-testid='edit-channel-error']");
    if (el !== null) {
      el.style.display = "block";
      setText(el, forumsText("settings.unsaved"));
    }
    return true;
  }
  function requestClose(): void {
    if (!warnUnsavedForum()) onClose();
  }

  function destroy(): void {
    destroyed = true;
    forumSection?.destroy();
    forumSection = null;
    disposable.destroy();
    instance?.destroy();
    instance = null;
  }

  return { mount, destroy };
}
