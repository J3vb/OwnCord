/**
 * Appearance > Custom Themes: the saved list of the user's own CSS themes,
 * with an editor, import and export. The rules and the painting are in
 * customTheme.ts; this file only keeps the list on screen in step.
 */

import { createElement, appendChildren, setText } from "../../lib/dom";
import { buildSettingsSection } from "../settings/settingsSection";
import { copyThenToast } from "../../lib/ui/clipboard";
import { createLogger } from "../../lib/logger";
import { showToast } from "../../lib/ui/toast";
import {
  MAX_CUSTOM_THEMES,
  MAX_THEME_CSS_CHARS,
  MAX_THEME_NAME_CHARS,
  beginCustomThemeTrial,
  checkThemeCss,
  cleanThemeName,
  endCustomThemeTrial,
  getActiveCustomThemeId,
  loadCustomThemes,
  loadThemeBackground,
  newCustomThemeId,
  onCustomThemeChange,
  saveCustomThemes,
  saveThemeBackground,
  setActiveCustomTheme,
  type CustomTheme,
  type ThemeBackground,
  type ThemeCssProblem,
} from "./customTheme";
import { createConfirmModal } from "../dialogs/confirmModal";
import { desktop } from "../../platform/desktop";
import { settingsText as t } from "../../i18n/settings";
import { isAndroidApp } from "@lib/hostOs";
import { runningScreenLayout } from "../../lib/prefs/screenLayout";
import { buildBackgroundEditor } from "./themeBackgroundEditor";
import { showCustomThemeKeepPrompt } from "./customThemeKeepPrompt";

const log = createLogger("custom-theme");

export function problemText(problem: ThemeCssProblem): string {
  if (problem.kind === "tooBig") {
    return t("appearance.customThemes.tooBig", { limit: MAX_THEME_CSS_CHARS.toLocaleString() });
  }
  return problem.line === null
    ? t("appearance.customThemes.outsideLinkNoLine", { found: problem.found })
    : t("appearance.customThemes.outsideLink", { found: problem.found, line: problem.line });
}

function sameBackground(a: ThemeBackground | null, b: ThemeBackground | null): boolean {
  if (a === null || b === null) return a === b;
  return a.image === b.image && a.dim === b.dim && a.blur === b.blur;
}

/** A file name for `name`: letters, digits and dashes, never empty. */
export function themeFileName(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  // i18n-exempt: a filename, not UI text
  return `${slug === "" ? "theme" : slug}.css`;
}

/** The theme name an imported file suggests: its name without the extension. */
function nameFromFile(fileName: string): string {
  const clean = cleanThemeName(fileName.replace(/\.css$/i, ""));
  return clean === "" ? t("appearance.customThemes.untitled") : clean;
}

function button(
  label: string,
  aria: string,
  onClick: () => void,
  signal: AbortSignal,
): HTMLButtonElement {
  const btn = createElement(
    "button",
    { class: "ac-btn secondary", type: "button", "aria-label": aria },
    label,
  );
  btn.addEventListener("click", onClick, { signal });
  return btn;
}

function toggleUse(theme: CustomTheme, active: boolean): void {
  if (active) {
    endCustomThemeTrial();
    setActiveCustomTheme(null);
  } else {
    const before = getActiveCustomThemeId();
    // The previous theme is stored first, so a restart before Keep goes back to it.
    const began = beginCustomThemeTrial(before);
    if (began === "failed") {
      showToast(t("appearance.customThemes.applyFailed"), "error");
      return;
    }
    if (setActiveCustomTheme(theme.id)) {
      showCustomThemeKeepPrompt(() =>
        document.querySelector<HTMLElement>(`[data-custom-theme-use="${theme.id}"]`),
      );
    } else {
      // A trial already running belongs to an earlier Use and stays.
      if (began === "started") endCustomThemeTrial();
      else if (before !== null && setActiveCustomTheme(before)) showCustomThemeKeepPrompt();
      showToast(t("appearance.customThemes.applyFailed"), "error");
    }
  }
}

/** Save the theme as a .css file, or in the Android app hand it to the share
 *  sheet (mail, Drive, a chat), which is how a phone passes a file on. */
async function exportTheme(theme: CustomTheme): Promise<void> {
  const share = desktop.shareSheet.available;
  try {
    const name = themeFileName(theme.name);
    const bytes = new TextEncoder().encode(theme.css);
    if (share) {
      await desktop.shareSheet.shareFile(name, bytes);
      return;
    }
    const path = await desktop.fileSaver.pickSaveLocation(name);
    if (path === null) return;
    await desktop.fileSaver.writeFile(path, bytes);
  } catch (err) {
    log.error("Export custom theme failed", { share, error: String(err) });
    showToast(
      t(share ? "appearance.customThemes.shareFailed" : "appearance.customThemes.exportFailed"),
      "error",
    );
  }
}

export function buildCustomThemeSection(
  signal: AbortSignal,
  onDirtyCheck?: (isDirty: () => boolean) => void,
): HTMLElement {
  const { el: section, card } = buildSettingsSection({
    label: t("appearance.customThemes"),
    attrs: { class: "custom-themes" },
  });
  const desc = createElement(
    "p",
    { class: "setting-desc" },
    t(isAndroidApp() ? "appearance.customThemes.desc.android" : "appearance.customThemes.desc"),
  );
  const deckNote =
    runningScreenLayout() === "deck"
      ? [createElement("p", { class: "setting-note" }, t("appearance.customThemes.deckNote"))]
      : [];
  const list = createElement("ul", { class: "custom-theme-list" });
  const actions = createElement("div", { class: "custom-theme-actions" });
  const newBtn = createElement(
    "button",
    { class: "ac-btn secondary", type: "button" },
    t("appearance.customThemes.new"),
  );
  const importBtn = createElement(
    "button",
    { class: "ac-btn secondary", type: "button" },
    t("appearance.customThemes.import"),
  );
  const fileInput = createElement("input", {
    type: "file",
    accept: ".css,text/css",
    hidden: "",
    "data-testid": "custom-theme-file",
  });
  appendChildren(actions, newBtn, importBtn, fileInput);

  // The editor: one form for both a new theme and an edit.
  const editor = createElement("div", { class: "custom-theme-editor", hidden: "" });
  const nameLabel = createElement(
    "label",
    { class: "custom-theme-label" },
    t("appearance.customThemes.name"),
  );
  const nameInput = createElement("input", {
    class: "form-input",
    type: "text",
    maxlength: String(MAX_THEME_NAME_CHARS),
    "data-testid": "custom-theme-name",
  });
  nameLabel.appendChild(nameInput);
  const cssLabel = createElement(
    "label",
    { class: "custom-theme-label" },
    t("appearance.customThemes.css"),
  );
  const cssInput = createElement("textarea", {
    class: "form-input custom-theme-css",
    rows: "12",
    spellcheck: "false",
    maxlength: String(MAX_THEME_CSS_CHARS),
    "data-testid": "custom-theme-css",
  });
  cssLabel.appendChild(cssInput);
  const error = createElement("p", {
    class: "custom-theme-error",
    role: "alert",
    "data-testid": "custom-theme-error",
  });
  const editorButtons = createElement("div", { class: "custom-theme-actions" });
  const saveBtn = createElement(
    "button",
    { class: "ac-btn", type: "button", "data-testid": "custom-theme-save" },
    t("appearance.customThemes.save"),
  );
  const cancelBtn = createElement(
    "button",
    { class: "ac-btn secondary", type: "button" },
    t("appearance.customThemes.cancel"),
  );
  appendChildren(editorButtons, saveBtn, cancelBtn);
  const background = buildBackgroundEditor(signal);
  appendChildren(editor, nameLabel, cssLabel, background.el, error, editorButtons);

  /** The id being edited; null for a new theme. */
  let editing: string | null = null;

  function openEditor(theme: CustomTheme | null): void {
    editing = theme?.id ?? null;
    nameInput.value = theme?.name ?? "";
    cssInput.value = theme?.css ?? "";
    background.reset(theme === null ? null : loadThemeBackground(theme.id));
    setText(error, "");
    editor.hidden = false;
    nameInput.focus();
  }

  // Settings asks before a close or tab switch throws away a half-written theme.
  onDirtyCheck?.(() => {
    if (editor.hidden) return false;
    const stored = editing === null ? null : loadCustomThemes().find((th) => th.id === editing);
    const storedBackground = editing === null ? null : loadThemeBackground(editing);
    return (
      nameInput.value !== (stored?.name ?? "") ||
      cssInput.value !== (stored?.css ?? "") ||
      background.busy() ||
      !sameBackground(background.value(), storedBackground)
    );
  });

  function closeEditor(): void {
    editing = null;
    background.reset(null);
    editor.hidden = true;
    newBtn.focus();
  }

  function save(): void {
    const name = cleanThemeName(nameInput.value);
    if (name === "") {
      setText(error, t("appearance.customThemes.nameMissing"));
      return;
    }
    if (background.busy()) {
      setText(error, t("appearance.customThemes.background.working"));
      return;
    }
    const css = cssInput.value;
    const problem = checkThemeCss(css);
    if (problem !== null) {
      setText(error, problemText(problem));
      return;
    }
    const themes = loadCustomThemes();
    const id = editing ?? newCustomThemeId();
    const at = themes.findIndex((theme) => theme.id === id);
    if (editing !== null && at === -1) {
      setText(error, t("appearance.customThemes.gone"));
      return;
    }
    if (at === -1 && themes.length >= MAX_CUSTOM_THEMES) {
      setText(error, t("appearance.customThemes.full", { limit: MAX_CUSTOM_THEMES }));
      return;
    }
    const next = at === -1 ? [...themes, { id, name, css }] : themes.with(at, { id, name, css });
    // The picture first: a theme row never points at a half-saved picture,
    // and a failed list save puts the old picture back.
    const previous = at === -1 ? null : loadThemeBackground(id);
    if (!saveThemeBackground(id, background.value())) {
      setText(error, t("appearance.customThemes.saveFailed"));
      return;
    }
    if (!saveCustomThemes(next)) {
      saveThemeBackground(id, previous);
      setText(error, t("appearance.customThemes.saveFailed"));
      return;
    }
    if (getActiveCustomThemeId() === id) setActiveCustomTheme(id);
    closeEditor();
    render();
  }

  function remove(theme: CustomTheme, opener: HTMLElement): void {
    // Mounted in the settings overlay: the body would stack beneath it.
    const container = opener.closest("[data-testid='settings-overlay']") ?? document.body;
    createConfirmModal(
      {
        title: t("appearance.customThemes.deleteTitle", { name: theme.name }),
        body: t("appearance.customThemes.deleteBody"),
        confirmLabel: t("appearance.customThemes.delete"),
        cancelLabel: t("appearance.customThemes.cancel"),
        testId: "custom-theme-delete-dialog",
        confirmTestId: "custom-theme-delete-confirm",
        signal,
        fallbackFocus: () => (opener.isConnected ? opener : newBtn),
        onConfirm: () => {
          if (!saveCustomThemes(loadCustomThemes().filter((other) => other.id !== theme.id))) {
            showToast(t("appearance.customThemes.saveFailed"), "error");
            return;
          }
          saveThemeBackground(theme.id, null);
          if (getActiveCustomThemeId() === theme.id) {
            endCustomThemeTrial();
            setActiveCustomTheme(null);
          }
          if (editing === theme.id) closeEditor();
          render();
        },
      },
      container,
    );
  }

  function render(): void {
    const themes = loadCustomThemes();
    const activeId = getActiveCustomThemeId();
    list.replaceChildren();
    if (themes.length === 0) {
      list.appendChild(
        createElement("li", { class: "custom-theme-empty" }, t("appearance.customThemes.empty")),
      );
    }
    for (const theme of themes) {
      const active = theme.id === activeId;
      const row = createElement("li", {
        class: `custom-theme-row${active ? " active" : ""}`,
        "data-testid": "custom-theme-row",
      });
      const name = createElement("span", { class: "custom-theme-name" }, theme.name);
      row.appendChild(name);
      if (active) {
        row.appendChild(
          createElement(
            "span",
            { class: "custom-theme-badge" },
            t("appearance.customThemes.inUse"),
          ),
        );
      }
      const use = button(
        active ? t("appearance.customThemes.turnOff") : t("appearance.customThemes.use"),
        active
          ? t("appearance.customThemes.turnOff")
          : t("appearance.customThemes.useAria", { name: theme.name }),
        () => toggleUse(theme, active),
        signal,
      );
      use.setAttribute("aria-pressed", active ? "true" : "false");
      use.setAttribute("data-custom-theme-use", theme.id);
      const deleteBtn: HTMLButtonElement = button(
        t("appearance.customThemes.delete"),
        t("appearance.customThemes.deleteAria", { name: theme.name }),
        () => remove(theme, deleteBtn),
        signal,
      );
      appendChildren(
        row,
        use,
        button(
          t("appearance.customThemes.edit"),
          t("appearance.customThemes.editAria", { name: theme.name }),
          () => openEditor(theme),
          signal,
        ),
        button(
          t("appearance.customThemes.copy"),
          t("appearance.customThemes.copyAria", { name: theme.name }),
          () =>
            copyThenToast(
              theme.css,
              t("appearance.customThemes.copied"),
              t("appearance.customThemes.copyFailed"),
            ),
          signal,
        ),
        button(
          t(
            desktop.shareSheet.available
              ? "appearance.customThemes.share"
              : "appearance.customThemes.export",
          ),
          t(
            desktop.shareSheet.available
              ? "appearance.customThemes.shareAria"
              : "appearance.customThemes.exportAria",
            { name: theme.name },
          ),
          () => void exportTheme(theme),
          signal,
        ),
        deleteBtn,
      );
      list.appendChild(row);
    }
    const full = themes.length >= MAX_CUSTOM_THEMES;
    newBtn.disabled = full;
    importBtn.disabled = full;
  }

  async function importFile(file: File): Promise<void> {
    if (file.size > MAX_THEME_CSS_CHARS * 4) {
      showToast(
        t("appearance.customThemes.tooBig", { limit: MAX_THEME_CSS_CHARS.toLocaleString() }),
        "error",
      );
      return;
    }
    let css: string;
    try {
      css = (await file.text()).replace(/^\ufeff/, "");
    } catch {
      showToast(t("appearance.customThemes.importFailed"), "error");
      return;
    }
    const problem = checkThemeCss(css);
    if (problem !== null) {
      showToast(problemText(problem), "error");
      return;
    }
    const themes = loadCustomThemes();
    if (themes.length >= MAX_CUSTOM_THEMES) {
      showToast(t("appearance.customThemes.full", { limit: MAX_CUSTOM_THEMES }), "error");
      return;
    }
    const name = nameFromFile(file.name);
    if (!saveCustomThemes([...themes, { id: newCustomThemeId(), name, css }])) {
      showToast(t("appearance.customThemes.saveFailed"), "error");
      return;
    }
    showToast(t("appearance.customThemes.imported", { name }), "success");
    render();
  }

  newBtn.addEventListener("click", () => openEditor(null), { signal });
  importBtn.addEventListener("click", () => fileInput.click(), { signal });
  fileInput.addEventListener(
    "change",
    () => {
      const file = fileInput.files?.[0];
      fileInput.value = "";
      if (file !== undefined) void importFile(file);
    },
    { signal },
  );
  saveBtn.addEventListener("click", save, { signal });
  cancelBtn.addEventListener("click", closeEditor, { signal });
  // Ctrl+Shift+Backspace, or another settings window, can change the active theme.
  onCustomThemeChange(render, signal);

  render();
  appendChildren(card, desc, ...deckNote, list, actions, editor);
  return section;
}
