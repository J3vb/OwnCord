/** Account tab: the profile card, avatar and banner uploaders, and the profile fields. */

import { createElement, appendChildren, setText, focusIsOurs } from "@lib/dom";
import { errorText, ApiClientError, isUploadRouteMissing } from "@lib/api";
import { authStore } from "@stores/auth.store";
import { avatarInitial } from "@lib/ui/avatar";
import { setAvatarSource, isRenderableAvatar } from "../profiles/avatar";
import { recoverEvictedImage, resolveServerUrl } from "../messaging/content/attachments";
import { avatarFetchUrl, fetchAvatarObjectUrl } from "../profiles/avatarSource";
import type { SettingsOverlayOptions } from "./SettingsOverlay";
import { outcomeEl, showOutcome } from "./helpers";
import { ACCEPTED_AVATAR_TYPES } from "./accountImageTypes";
import type { BannerEditor } from "./AccountBanner";

export { buildBannerEditor, type BannerEditor } from "./AccountBanner";
import { createRevealToggle } from "./status";
import { accountText as t } from "../../i18n/account";
import { connectText } from "../../i18n/connect";
import {
  attachLimitHint,
  MAX_DISPLAY_NAME_LEN,
  lineHintText,
  collapseSpaces,
  runeCount,
} from "@lib/text/nameLimits";

/** Mirrors the server's cap so the form can bound itself instead of learning
 *  about the limit from a rejected request (the name limits are in nameLimits). */
const MAX_ABOUT_LEN = 300;
/** Mirrors maxAvatarFileBytes / maxAvatarDimension on the server. */
const MAX_AVATAR_BYTES = 2 * 1024 * 1024;
const MAX_AVATAR_DIMENSION = 1024;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface ProfileCardResult {
  readonly card: HTMLDivElement;
  /** The coloured strip behind the avatar; `paintBanner` fills it. */
  readonly banner: HTMLDivElement;
  readonly headerName: HTMLDivElement;
  readonly headerHandle: HTMLDivElement;
  readonly usernameValue: HTMLDivElement;
  readonly editUsernameBtn: HTMLButtonElement;
  /** The big avatar; the uploader swaps its contents on success. */
  readonly avatarLarge: HTMLDivElement;
  /** Opened by Edit profile: avatar, display name, about and username. */
  readonly editor: HTMLDivElement;
}

// ---------------------------------------------------------------------------
// Profile card builder
// ---------------------------------------------------------------------------

/**
 * Open the profile editor of an Account tab built in `root` and put the caret
 * in its display name field. Returns false when no Account tab is there.
 */
export function openProfileEditor(root: ParentNode): boolean {
  const toggle = root.querySelector<HTMLButtonElement>("[data-testid='profile-edit-toggle']");
  if (toggle === null) return false;
  if (toggle.getAttribute("aria-expanded") !== "true") toggle.click();
  root.querySelector<HTMLInputElement>("[data-testid='display-name-input']")?.focus();
  return true;
}

export function buildProfileCard(
  displayName: string,
  username: string,
  signal: AbortSignal,
): ProfileCardResult {
  const card = createElement("div", { class: "account-card" });
  const banner = createElement("div", { class: "account-banner" });

  // Avatar overlapping the banner
  const avatarWrap = createElement("div", { class: "account-avatar-wrap" });
  const avatarLarge = createElement(
    "div",
    { class: "account-avatar-large", "data-testid": "account-avatar" },
    avatarInitial({ username, displayName }),
  );
  const statusDot = createElement("div", { class: "account-status-dot" });
  appendChildren(avatarWrap, avatarLarge, statusDot);

  // Header row
  const accountHeader = createElement("div", { class: "account-header" });
  const headerName = createElement("div", { class: "account-header-name" }, displayName);
  const headerHandle = createElement(
    "div",
    { class: "account-header-handle" },
    t("profile.handle", { username }),
  );
  const headerIdentity = createElement("div", { class: "account-header-identity" });
  appendChildren(headerIdentity, headerName, headerHandle);
  const editor = createElement("div", { class: "account-editor" });
  const editProfileBtn = createRevealToggle(
    t("profile.editProfile"),
    editor,
    signal,
    "profile-edit-toggle",
  );
  // The card's one accent action while closed; once open, Save Profile has it.
  editProfileBtn.classList.remove("secondary");
  editProfileBtn.addEventListener(
    "click",
    () => editProfileBtn.classList.toggle("secondary", !editor.hidden),
    { signal },
  );
  appendChildren(accountHeader, headerIdentity, editProfileBtn);

  // Username field row
  const fieldsContainer = createElement("div", { class: "account-fields" });
  const usernameField = createElement("div", { class: "account-field" });
  const usernameLeft = createElement("div", {});
  const usernameLabel = createElement(
    "div",
    { class: "account-field-label" },
    t("profile.username"),
  );
  const usernameValue = createElement("div", { class: "account-field-value" }, username);
  appendChildren(usernameLeft, usernameLabel, usernameValue);
  const editUsernameBtn = createElement(
    "button",
    { class: "account-field-edit" },
    t("profile.edit"),
  );
  appendChildren(usernameField, usernameLeft, editUsernameBtn);
  fieldsContainer.appendChild(usernameField);
  editor.appendChild(fieldsContainer);

  appendChildren(card, banner, avatarWrap, accountHeader, editor);

  return {
    card,
    banner,
    headerName,
    headerHandle,
    usernameValue,
    editUsernameBtn,
    avatarLarge,
    editor,
  };
}

// ---------------------------------------------------------------------------
// Avatar preview + uploader
// ---------------------------------------------------------------------------

/**
 * Draw `url` into the big avatar, replacing the letter. Falls back to the
 * letter when there is nothing to draw or the fetch fails, because the file
 * route is authenticated and `<img src>` cannot carry the session token.
 */
export function paintAvatar(
  target: HTMLDivElement,
  url: string | null,
  alt: string,
  initial: string,
): void {
  const showInitial = (): void => {
    target.replaceChildren(document.createTextNode(initial));
    target.style.background = "";
  };
  if (url === null) {
    delete target.dataset["avatarSrc"];
    showInitial();
    return;
  }
  // A later paint (a new upload, a user_update) wins over this one.
  target.dataset["avatarSrc"] = url;
  void fetchAvatarObjectUrl(url, 256).then(async (objectUrl) => {
    const current = (): boolean => target.isConnected && target.dataset["avatarSrc"] === url;
    if (objectUrl === null || !current()) return;
    const img = createElement("img", { class: "avatar-img", alt });
    recoverEvictedImage(img, { url: avatarFetchUrl(url, 256) });
    if (!(await setAvatarSource(img, objectUrl, () => "always", current, undefined, url))) return;
    target.replaceChildren(img);
    target.style.background = "transparent";
  });
}

/**
 * Read a File into an object URL and measure it, so an image the server would
 * refuse is caught before a megabyte goes over the wire — and so the preview
 * shows what was actually picked rather than a spinner that ends in a 400.
 */
function measureImage(file: File): Promise<{ width: number; height: number } | null> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.addEventListener(
      "load",
      () => {
        URL.revokeObjectURL(url);
        resolve({ width: img.naturalWidth, height: img.naturalHeight });
      },
      { once: true },
    );
    img.addEventListener(
      "error",
      () => {
        URL.revokeObjectURL(url);
        resolve(null);
      },
      { once: true },
    );
    img.src = url;
  });
}

/** Local validation mirroring the server's rules. Returns an error message. */
export function validateAvatarFile(
  file: { size: number; type: string },
  dimensions: { width: number; height: number } | null,
): string | null {
  if (!ACCEPTED_AVATAR_TYPES.split(",").includes(file.type)) {
    return t("avatar.notImageOrGif");
  }
  if (file.size > MAX_AVATAR_BYTES) {
    return t("avatar.tooLarge", { kb: String(MAX_AVATAR_BYTES / 1024) });
  }
  if (dimensions === null) {
    return t("avatar.unreadable");
  }
  if (dimensions.width > MAX_AVATAR_DIMENSION || dimensions.height > MAX_AVATAR_DIMENSION) {
    return t("avatar.tooWide", {
      width: String(MAX_AVATAR_DIMENSION),
      height: String(MAX_AVATAR_DIMENSION),
    });
  }
  return null;
}

export function buildAvatarUploader(
  options: SettingsOverlayOptions,
  avatarLarge: HTMLDivElement,
  signal: AbortSignal,
): HTMLDivElement {
  const wrapper = createElement("div", { class: "account-avatar-upload" });
  const input = createElement("input", {
    type: "file",
    accept: ACCEPTED_AVATAR_TYPES,
    style: "display:none",
    "data-testid": "avatar-file-input",
  });
  const uploadBtn = createElement(
    "button",
    { class: "ac-btn secondary", "data-testid": "avatar-upload-btn" },
    t("profile.changeAvatar"),
  );
  const removeBtn = createElement(
    "button",
    { class: "ac-btn secondary", "data-testid": "avatar-remove-btn" },
    t("profile.removeAvatar"),
  );
  const errorEl = outcomeEl("error", "avatar-error");

  // Shown only while there is an avatar to remove; follows the auth store so
  // an upload (or a user_update from another device) toggles it.
  const syncRemoveBtn = (): void => {
    removeBtn.hidden = !isRenderableAvatar(authStore.getState().user?.avatar);
  };
  syncRemoveBtn();
  const unsubAvatar = authStore.subscribeSelector((st) => st.user?.avatar, syncRemoveBtn);
  signal.addEventListener("abort", () => unsubAvatar?.(), { once: true });

  uploadBtn.addEventListener("click", () => input.click(), { signal });
  removeBtn.addEventListener(
    "click",
    () => {
      setText(errorEl, "");
      removeBtn.disabled = true;
      void (async () => {
        try {
          await options.onRemoveAvatar();
          const user = authStore.getState().user;
          paintAvatar(
            avatarLarge,
            null,
            user?.username ?? "avatar",
            avatarInitial({
              username: user?.username ?? "?",
              displayName: user?.display_name ?? null,
            }),
          );
        } catch (err) {
          // The old avatar stays; the handler has already toasted.
          setText(errorEl, errorText(err, t("toast.avatarRemoveFailed")));
        } finally {
          removeBtn.disabled = false;
        }
      })();
    },
    { signal },
  );

  input.addEventListener(
    "change",
    () => {
      const file = input.files?.[0];
      if (file === undefined) return;
      setText(errorEl, "");
      void (async () => {
        const dimensions = await measureImage(file);
        const problem = validateAvatarFile(file, dimensions);
        if (problem !== null) {
          setText(errorEl, problem);
          input.value = "";
          return;
        }
        uploadBtn.disabled = true;
        setText(uploadBtn, t("profile.uploading"));
        try {
          const url = await options.onUploadAvatar(file);
          const user = authStore.getState().user;
          paintAvatar(
            avatarLarge,
            resolveServerUrl(url),
            user?.username ?? "avatar",
            avatarInitial({
              username: user?.username ?? "?",
              displayName: user?.display_name ?? null,
            }),
          );
        } catch (err) {
          setText(
            errorEl,
            isUploadRouteMissing(err)
              ? t("profile.avatarStorageOff")
              : errorText(err, t("profile.uploadFailed")),
          );
        } finally {
          input.value = "";
          uploadBtn.disabled = false;
          setText(uploadBtn, t("profile.changeAvatar"));
        }
      })();
    },
    { signal },
  );

  appendChildren(wrapper, input, uploadBtn, removeBtn, errorEl);
  return wrapper;
}

// ---------------------------------------------------------------------------
// Display name + about
// ---------------------------------------------------------------------------

export interface ProfileFields {
  readonly el: HTMLDivElement;
  /** True while the display name, about text or banner colour differ from what the server has. */
  readonly isDirty: () => boolean;
}

export function buildProfileFields(
  options: SettingsOverlayOptions,
  onSaved: (displayName: string) => void,
  signal: AbortSignal,
  bannerEditor: BannerEditor | null = null,
): ProfileFields {
  const wrapper = createElement("div", {});
  const separator = createElement("div", { class: "settings-separator" });
  const header = createElement(
    "div",
    { class: "settings-section-title" },
    t("profile.sectionTitle"),
  );

  const user = authStore.getState().user;

  const nameLabel = createElement(
    "div",
    { class: "account-field-label" },
    t("profile.displayName"),
  );
  const nameInput = createElement("input", {
    class: "form-input",
    type: "text",
    placeholder: t("profile.displayNamePlaceholder"),
    "data-testid": "display-name-input",
  });
  nameInput.value = user?.display_name ?? "";
  const nameHint = attachLimitHint(nameInput, {
    max: MAX_DISPLAY_NAME_LEN,
    hint: lineHintText(MAX_DISPLAY_NAME_LEN),
    countCharacters: true,
    id: "display-name-hint",
    signal,
  });
  nameHint.el.style.marginBottom = "12px";

  const aboutLabel = createElement("div", { class: "account-field-label" }, t("profile.about"));
  const aboutInput = createElement("textarea", {
    class: "form-input",
    rows: "3",
    placeholder: t("profile.aboutPlaceholder"),
    maxlength: String(MAX_ABOUT_LEN),
    style: "margin-bottom:8px;resize:vertical",
    "data-testid": "about-input",
  });
  aboutInput.value = user?.about ?? "";

  const statusEl = outcomeEl("error", "profile-error");
  statusEl.style.marginBottom = "8px";
  const saveBtn = createElement(
    "button",
    { class: "ac-btn", "data-testid": "profile-save-btn" },
    t("profile.save"),
  );

  saveBtn.addEventListener(
    "click",
    () => {
      // Collapsed like the server stores it: what is checked is what is sent.
      const displayName = collapseSpaces(nameInput.value);
      const about = aboutInput.value.trim();
      // A pasted or scripted value can exceed maxlength; never send one the
      // server would refuse. The typed text stays in the field.
      if (runeCount(displayName) > MAX_DISPLAY_NAME_LEN) {
        const message = connectText("limits.displayNameTooLong", { max: MAX_DISPLAY_NAME_LEN });
        nameHint.showError(message);
        showOutcome(statusEl, "error", connectText("limits.checkField"));
        return;
      }
      // Both are sent unconditionally, empty string included: "" is how the
      // API says "clear it", and omitting a field means "leave it alone".
      showOutcome(statusEl, "error", "");
      saveBtn.disabled = true;
      setText(saveBtn, t("profile.saving"));
      // Sent only when the colour was edited, so an unrelated save never
      // writes it (and an older server never sees the key).
      const bannerColor = bannerEditor?.pending();
      void options
        .onUpdateProfile({
          display_name: displayName,
          about,
          ...(bannerColor === undefined ? {} : { banner_color: bannerColor }),
        })
        .then(() => {
          bannerEditor?.commit();
          // Show what the server stored: it may have cleaned the text, and the
          // unsaved-changes check compares the fields with the stored profile.
          // A field the user kept typing in while the save ran keeps its text.
          const stored = authStore.getState().user;
          if (collapseSpaces(nameInput.value) === displayName) {
            nameInput.value = stored?.display_name ?? "";
          }
          if (aboutInput.value.trim() === about) aboutInput.value = stored?.about ?? "";
          showOutcome(statusEl, "success", t("profile.saved"));
          const storedName = stored?.display_name ?? "";
          const sentName = displayName.length > 0 ? displayName : (stored?.username ?? "");
          onSaved(storedName.length > 0 ? storedName : sentName);
        })
        .catch((err: unknown) => {
          const message = errorText(err, t("profile.saveFailed"));
          // The server's refusal (a character it does not allow) goes under
          // the field too, and what was typed stays put.
          if (err instanceof ApiClientError && /^display_name\b/i.test(err.message)) {
            nameHint.showError(message);
            showOutcome(statusEl, "error", connectText("limits.checkField"));
            return;
          }
          showOutcome(statusEl, "error", message);
        })
        .finally(() => {
          saveBtn.disabled = false;
          setText(saveBtn, t("profile.save"));
          if (focusIsOurs(saveBtn)) saveBtn.focus();
        });
    },
    { signal },
  );

  appendChildren(
    wrapper,
    separator,
    header,
    nameLabel,
    nameInput,
    nameHint.el,
    aboutLabel,
    aboutInput,
    statusEl,
    saveBtn,
  );
  const isDirty = (): boolean => {
    const stored = authStore.getState().user;
    return (
      collapseSpaces(nameInput.value) !== (stored?.display_name ?? "") ||
      aboutInput.value.trim() !== (stored?.about ?? "").trim() ||
      bannerEditor?.pending() !== undefined
    );
  };
  return { el: wrapper, isDirty };
}
