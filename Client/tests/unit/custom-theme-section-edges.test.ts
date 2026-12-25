import { vi, it, expect, describe, beforeEach, afterEach } from "vitest";

const load = vi.hoisted(() => import("../helpers/customThemeSectionMocks"));

vi.mock("@lib/ui/toast", async () => (await load).toastModule());
const spies = (await load).mocks;
const showToast = spies.showToast;
const pickSaveLocation = spies.pickSaveLocation;
const prepareBackground = spies.prepareBackground;
vi.mock("../../src/features/custom-themes/themeBackground", async (original) =>
  (await load).backgroundModule(await original()),
);
vi.mock("../../src/platform/desktop", async () => (await load).desktopModule());

import type { PreparedBackground } from "../../src/features/custom-themes/themeBackground";
import { expectConsole } from "../helpers/console";
import {
  startSectionTest,
  settle,
  savedPreviewHidden,
  q,
  endSectionTest,
  clickSave,
  chooseBackground,
  buttonByText,
} from "../helpers/customThemeSectionHarness";
import { buildCustomThemeSection } from "../../src/features/custom-themes/customThemeSection";
import {
  MAX_CUSTOM_THEMES,
  beginCustomThemeTrial,
  customThemeTrialFallback,
  getActiveCustomThemeId,
  loadCustomThemes,
  loadThemeBackground,
  saveCustomThemes,
  saveThemeBackground,
  setActiveCustomTheme,
} from "../../src/features/custom-themes/customTheme";

const IMAGE = "data:image/webp;base64,UklGRg==";
const OTHER = "data:image/jpeg;base64,/9j/4A==";
const LIST_KEY = "owncord:theme:custom:list";

const PAIR = [
  { id: "a1", name: "One", css: ".a{}" },
  { id: "b1", name: "Two", css: ".b{}" },
];

function rowOf(root: ParentNode, name: string): HTMLElement {
  const row = [...root.querySelectorAll<HTMLElement>("[data-testid='custom-theme-row']")].find(
    (r) => r.querySelector(".custom-theme-name")?.textContent === name,
  );
  if (row === undefined) throw new Error(`no row ${name}`);
  return row;
}

function rowButton(root: ParentNode, name: string, text: string): HTMLButtonElement {
  return buttonByText(rowOf(root, name), text);
}

function themes(count: number): { id: string; name: string; css: string }[] {
  return Array.from({ length: count }, (_, i) => ({ id: `t${i}`, name: `T${i}`, css: "" }));
}

/** Make writes to storage keys that contain `part` throw, as a full disk does. */
function failWrites(part: string): void {
  const realSet = Storage.prototype.setItem;
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
    this: Storage,
    key: string,
    value: string,
  ) {
    if (key.includes(part)) throw new DOMException("full", "QuotaExceededError");
    realSet.call(this, key, value);
  });
}

describe("custom theme section edges", () => {
  let owner: AbortController;
  let section: HTMLElement;
  let dirty: () => boolean;

  function mount(): void {
    section = buildCustomThemeSection(owner.signal, (check) => {
      dirty = check;
    });
    document.body.appendChild(section);
  }

  function nameInput(): HTMLInputElement {
    return q<HTMLInputElement>(section, "[data-testid='custom-theme-name']");
  }

  function cssInput(): HTMLTextAreaElement {
    return q<HTMLTextAreaElement>(section, "[data-testid='custom-theme-css']");
  }

  function errorText(): string | null {
    return q(section, "[data-testid='custom-theme-error']").textContent;
  }

  function save(): void {
    clickSave(section);
  }

  function editorHidden(): boolean {
    return q<HTMLElement>(section, ".custom-theme-editor").hidden === true;
  }

  function rows(): number {
    return section.querySelectorAll("[data-testid='custom-theme-row']").length;
  }

  function choose(result: PreparedBackground | Promise<PreparedBackground>): void {
    chooseBackground(section, prepareBackground, result);
  }

  function previewHidden(): boolean {
    return savedPreviewHidden(section);
  }

  async function exportedName(themeName: string): Promise<string | undefined> {
    saveCustomThemes([{ id: "a1", name: themeName, css: ".a{}" }]);
    pickSaveLocation.mockResolvedValue(null);
    mount();
    buttonByText(section, "Export").click();
    await vi.waitFor(() => expect(pickSaveLocation).toHaveBeenCalled());
    return pickSaveLocation.mock.calls[0]?.[0];
  }

  async function importFile(file: File): Promise<void> {
    const input = q<HTMLInputElement>(section, "[data-testid='custom-theme-file']");
    Object.defineProperty(input, "files", { value: [file], configurable: true });
    input.dispatchEvent(new Event("change"));
    await settle();
  }

  beforeEach(() => {
    owner = startSectionTest();
  });

  afterEach(() => {
    endSectionTest(owner, section);
    document
      .querySelectorAll("[data-testid='custom-theme-delete-dialog']")
      .forEach((d) => d.remove());
    document.getElementById("owncord-custom-theme")?.remove();
  });

  describe("markup", () => {
    it("builds the controls with their classes, types and labels", () => {
      saveCustomThemes([{ id: "a1", name: "One", css: "" }]);
      mount();
      const newBtn = buttonByText(section, "New theme");
      const importBtn = buttonByText(section, "Import .css");
      for (const btn of [newBtn, importBtn]) {
        expect(btn.className).toBe("ac-btn secondary");
        expect(btn.getAttribute("type")).toBe("button");
      }
      expect(newBtn.parentElement?.className).toBe("custom-theme-actions");
      const file = q<HTMLInputElement>(section, "[data-testid='custom-theme-file']");
      expect(file.getAttribute("type")).toBe("file");
      expect(file.getAttribute("accept")).toBe(".css,text/css");
      expect(file.hidden).toBe(true);

      const edit = rowButton(section, "One", "Edit");
      expect(edit.className).toBe("ac-btn secondary");
      expect(edit.getAttribute("type")).toBe("button");
      expect(edit.getAttribute("aria-label")).toBe("Edit One");
      expect(rowButton(section, "One", "Use").getAttribute("aria-label")).toBe("Use One");
    });

    it("builds the editor fields with their classes and attributes", () => {
      mount();
      const editor = q<HTMLElement>(section, ".custom-theme-editor");
      expect(editor.hidden).toBe(true);
      const labels = [...editor.querySelectorAll(":scope > label")];
      expect(labels.map((l) => l.className)).toEqual(["custom-theme-label", "custom-theme-label"]);
      expect(nameInput().className).toBe("form-input");
      expect(nameInput().getAttribute("type")).toBe("text");
      expect(cssInput().className).toBe("form-input custom-theme-css");
      expect(cssInput().getAttribute("rows")).toBe("12");
      expect(cssInput().getAttribute("spellcheck")).toBe("false");
      const error = q(section, "[data-testid='custom-theme-error']");
      expect(error.className).toBe("custom-theme-error");
      expect(error.getAttribute("role")).toBe("alert");
      const saveBtn = q<HTMLButtonElement>(section, "[data-testid='custom-theme-save']");
      expect(saveBtn.className).toBe("ac-btn");
      expect(saveBtn.getAttribute("type")).toBe("button");
      expect(saveBtn.parentElement?.className).toBe("custom-theme-actions");
      const cancel = buttonByText(editor, "Cancel");
      expect(cancel.className).toBe("ac-btn secondary");
      expect(cancel.getAttribute("type")).toBe("button");
    });

    it("styles the empty line, the rows, the badge and the pressed state of Use", () => {
      mount();
      expect(q(section, "li").className).toBe("custom-theme-empty");
      saveCustomThemes([
        { id: "a1", name: "One", css: "" },
        { id: "b1", name: "Two", css: "" },
      ]);
      setActiveCustomTheme("a1");
      expect(rowOf(section, "One").className).toBe("custom-theme-row active");
      expect(rowOf(section, "Two").className).toBe("custom-theme-row");
      expect(rowOf(section, "One").querySelector(".custom-theme-badge")?.textContent).toBe(
        "In use",
      );
      expect(rowOf(section, "Two").querySelector(".custom-theme-badge")).toBeNull();
      expect(rowButton(section, "One", "Turn off").getAttribute("aria-pressed")).toBe("true");
      expect(rowButton(section, "Two", "Use").getAttribute("aria-pressed")).toBe("false");
    });

    it("puts nothing between the description and the list outside Command Deck", () => {
      mount();
      const list = q(section, ".custom-theme-list");
      expect(list.previousSibling).toBe(q(section, ".setting-desc"));
    });

    it("does nothing from its controls once the owner has aborted", () => {
      saveCustomThemes([{ id: "a1", name: "One", css: ".x { color: red; }" }]);
      mount();
      const fileClicks = vi.fn();
      q(section, "[data-testid='custom-theme-file']").addEventListener("click", fileClicks);
      buttonByText(section, "New theme").click();
      expect(editorHidden()).toBe(false);
      owner.abort();
      buttonByText(section, "Import .css").click();
      expect(fileClicks).not.toHaveBeenCalled();
      rowButton(section, "One", "Use").click();
      expect(getActiveCustomThemeId()).toBeNull();
      nameInput().value = "Nope";
      save();
      expect(loadCustomThemes()).toHaveLength(1);
      buttonByText(section, "Cancel").click();
      expect(editorHidden()).toBe(false);
    });

    it("does not open the editor from New once the owner has aborted", () => {
      mount();
      owner.abort();
      buttonByText(section, "New theme").click();
      expect(editorHidden()).toBe(true);
    });
  });

  describe("file names", () => {
    it("names an imported file without its last .css only", async () => {
      mount();
      await importFile(new File([".a{}"], "a.css-b.css"));
      expect(loadCustomThemes().map((th) => th.name)).toEqual(["a.css-b"]);
    });

    it("calls an imported file with no usable name Untitled theme", async () => {
      mount();
      await importFile(new File([".a{}"], ".css"));
      expect(loadCustomThemes().map((th) => th.name)).toEqual(["Untitled theme"]);
      expect(showToast).toHaveBeenCalledWith("Imported Untitled theme", "success");
    });

    it("keeps a run of other characters as one dash in the saved file name", async () => {
      expect(await exportedName("Night   Owl !! 2")).toBe("night-owl-2.css");
    });

    it("trims dashes at both ends of the saved file name", async () => {
      expect(await exportedName("!!Night Owl!!")).toBe("night-owl.css");
    });

    it("logs which way the export failed", async () => {
      pickSaveLocation.mockRejectedValue(new Error("denied"));
      saveCustomThemes([{ id: "x9", name: "Broken", css: ".a{}" }]);
      mount();
      rowButton(section, "Broken", "Export").click();
      await vi.waitFor(() => expect(showToast).toHaveBeenCalled());
      expectConsole(
        "error",
        /custom-theme.*Export custom theme failed.*"share":false,"error":"Error: denied"/,
      );
    });
  });

  describe("Use", () => {
    it("does not switch to a theme when its fallback cannot be stored", () => {
      saveCustomThemes([{ id: "a1", name: "One", css: ".x { color: red; }" }]);
      mount();
      failWrites("owncord:theme:custom:trial");
      rowButton(section, "One", "Use").click();
      expect(getActiveCustomThemeId()).toBeNull();
      expect(document.getElementById("owncord-custom-theme")).toBeNull();
      expect(showToast).toHaveBeenCalledTimes(1);
      expect(showToast).toHaveBeenCalledWith("This theme could not be applied.", "error");
    });

    it("ends the trial it started when the theme is refused", () => {
      saveCustomThemes([
        { id: "bad", name: "Refused", css: "a { background: url(https://x.example/i.png); }" },
      ]);
      mount();
      rowButton(section, "Refused", "Use").click();
      expect(getActiveCustomThemeId()).toBeNull();
      expect(customThemeTrialFallback()).toBeUndefined();
      expect(showToast).toHaveBeenCalledWith("This theme could not be applied.", "error");
    });

    it("keeps an earlier trial's fallback when a second theme is refused", () => {
      saveCustomThemes([
        { id: "bad", name: "Refused", css: "a { background: url(https://x.example/i.png); }" },
      ]);
      mount();
      expect(beginCustomThemeTrial(null)).toBe("started");
      rowButton(section, "Refused", "Use").click();
      expect(customThemeTrialFallback()).toBeNull();
    });
  });

  describe("editor", () => {
    it("clears an old error and focuses the name when the editor opens", () => {
      mount();
      buttonByText(section, "New theme").click();
      save();
      expect(errorText()).toBe("Give the theme a name.");
      buttonByText(section, "Cancel").click();
      buttonByText(section, "New theme").click();
      expect(errorText()).toBe("");
      expect(document.activeElement).toBe(nameInput());
    });

    it("gives focus back to New when the editor closes", () => {
      mount();
      buttonByText(section, "New theme").click();
      buttonByText(section, "Cancel").click();
      expect(document.activeElement).toBe(buttonByText(section, "New theme"));
    });

    it("drops a slow picture pick when the editor is cancelled", async () => {
      saveCustomThemes([{ id: "a1", name: "One", css: "" }]);
      mount();
      rowButton(section, "One", "Edit").click();
      let finish: (r: PreparedBackground) => void = () => {};
      choose(new Promise<PreparedBackground>((resolve) => (finish = resolve)));
      buttonByText(section, "Cancel").click();
      finish({ ok: true, image: IMAGE });
      await settle();
      expect(previewHidden()).toBe(true);
    });

    it("adds a new theme beside the existing ones", () => {
      saveCustomThemes([{ id: "a1", name: "One", css: ".a{}" }]);
      mount();
      buttonByText(section, "New theme").click();
      nameInput().value = "Two";
      save();
      expect(loadCustomThemes().map((th) => th.name)).toEqual(["One", "Two"]);
      expect(rows()).toBe(2);
    });

    it("saves an edit over the theme that was opened, not the first one", () => {
      saveCustomThemes(PAIR);
      mount();
      rowButton(section, "Two", "Edit").click();
      nameInput().value = "Second";
      save();
      expect(loadCustomThemes().map((th) => th.name)).toEqual(["One", "Second"]);
    });

    it("still saves an edit when the list is full", () => {
      saveCustomThemes(themes(MAX_CUSTOM_THEMES));
      mount();
      rowButton(section, "T3", "Edit").click();
      nameInput().value = "Renamed";
      save();
      expect(errorText()).toBe("");
      expect(loadCustomThemes()[3]?.name).toBe("Renamed");
      expect(loadCustomThemes()).toHaveLength(MAX_CUSTOM_THEMES);
    });

    it("refuses a new theme once the list is full", () => {
      mount();
      buttonByText(section, "New theme").click();
      nameInput().value = "One too many";
      saveCustomThemes(themes(MAX_CUSTOM_THEMES));
      save();
      expect(errorText()).toBe("You can keep up to 20 custom themes. Delete one first.");
      expect(loadCustomThemes().map((th) => th.name)).not.toContain("One too many");
      expect(editorHidden()).toBe(false);
    });

    it("accepts a new theme when one place is left", () => {
      saveCustomThemes(themes(MAX_CUSTOM_THEMES - 1));
      mount();
      buttonByText(section, "New theme").click();
      nameInput().value = "Last";
      save();
      expect(loadCustomThemes()).toHaveLength(MAX_CUSTOM_THEMES);
      expect(errorText()).toBe("");
    });

    it("waits for a picture that is still being prepared", () => {
      mount();
      buttonByText(section, "New theme").click();
      nameInput().value = "Pic";
      choose(new Promise<PreparedBackground>(() => {}));
      save();
      expect(errorText()).toBe("Preparing the picture…");
      expect(loadCustomThemes()).toEqual([]);
      expect(editorHidden()).toBe(false);
    });

    it("says so and keeps the list when the picture cannot be stored", async () => {
      saveCustomThemes([{ id: "a1", name: "One", css: "" }]);
      mount();
      rowButton(section, "One", "Edit").click();
      nameInput().value = "Renamed";
      choose({ ok: true, image: IMAGE });
      await settle();
      failWrites("owncord:theme:custom:bg:");
      save();
      expect(errorText()).toBe("Could not save the theme: this device's storage is full.");
      expect(loadCustomThemes()[0]?.name).toBe("One");
      expect(editorHidden()).toBe(false);
    });

    it("leaves the active theme alone when another theme is saved", () => {
      saveCustomThemes([
        { id: "a1", name: "One", css: ".x { color: red; }" },
        { id: "b1", name: "Two", css: ".y { color: blue; }" },
      ]);
      setActiveCustomTheme("a1");
      mount();
      rowButton(section, "Two", "Edit").click();
      nameInput().value = "Second";
      save();
      expect(getActiveCustomThemeId()).toBe("a1");
      expect(document.getElementById("owncord-custom-theme")?.textContent).toContain("red");
    });

    it("does not turn a theme on by saving it", () => {
      mount();
      buttonByText(section, "New theme").click();
      nameInput().value = "Plain";
      cssInput().value = ".x { color: red; }";
      save();
      expect(getActiveCustomThemeId()).toBeNull();
      expect(document.getElementById("owncord-custom-theme")).toBeNull();
    });
  });

  describe("unsaved changes", () => {
    it("is clean while the editor is closed, whatever it last held", () => {
      mount();
      expect(dirty()).toBe(false);
      buttonByText(section, "New theme").click();
      nameInput().value = "Half written";
      expect(dirty()).toBe(true);
      buttonByText(section, "Cancel").click();
      expect(dirty()).toBe(false);
    });

    it("is clean for an untouched new theme and dirty once the CSS changes", () => {
      mount();
      buttonByText(section, "New theme").click();
      expect(dirty()).toBe(false);
      cssInput().value = ".x{}";
      expect(dirty()).toBe(true);
    });

    it("compares an edit with the theme that was opened", () => {
      saveCustomThemes(PAIR);
      mount();
      rowButton(section, "Two", "Edit").click();
      expect(dirty()).toBe(false);
      nameInput().value = "Second";
      expect(dirty()).toBe(true);
      nameInput().value = "Two";
      expect(dirty()).toBe(false);
      cssInput().value = ".c{}";
      expect(dirty()).toBe(true);
    });

    it("is dirty when the stored theme is gone", () => {
      saveCustomThemes([{ id: "a1", name: "One", css: ".a{}" }]);
      mount();
      rowButton(section, "One", "Edit").click();
      saveCustomThemes([]);
      expect(dirty()).toBe(true);
    });

    it("notices a changed dim or blur on a stored picture", () => {
      saveCustomThemes([{ id: "a1", name: "One", css: "" }]);
      saveThemeBackground("a1", { image: OTHER, dim: 60, blur: 4 });
      mount();
      rowButton(section, "One", "Edit").click();
      expect(dirty()).toBe(false);
      const [dim, blur] = section.querySelectorAll<HTMLInputElement>(
        ".custom-theme-bg input[type='range']",
      );
      dim!.value = "30";
      expect(dirty()).toBe(true);
      dim!.value = "60";
      expect(dirty()).toBe(false);
      blur!.value = "9";
      expect(dirty()).toBe(true);
    });

    it("notices a picture picked for a theme that had none", async () => {
      saveCustomThemes([{ id: "a1", name: "One", css: "" }]);
      mount();
      rowButton(section, "One", "Edit").click();
      choose({ ok: true, image: IMAGE });
      await settle();
      expect(dirty()).toBe(true);
    });

    it("notices a different picture, and a removed one", async () => {
      saveCustomThemes([{ id: "a1", name: "One", css: "" }]);
      saveThemeBackground("a1", { image: OTHER, dim: 60, blur: 0 });
      mount();
      rowButton(section, "One", "Edit").click();
      choose({ ok: true, image: IMAGE });
      await settle();
      expect(dirty()).toBe(true);
      rowButton(section, "One", "Edit").click();
      expect(dirty()).toBe(false);
      q<HTMLButtonElement>(section, "[data-testid='custom-theme-bg-remove']").click();
      expect(dirty()).toBe(true);
    });

    it("is dirty while a picture is still being prepared", () => {
      saveCustomThemes([{ id: "a1", name: "One", css: "" }]);
      mount();
      rowButton(section, "One", "Edit").click();
      choose(new Promise<PreparedBackground>(() => {}));
      expect(dirty()).toBe(true);
    });
  });

  describe("delete", () => {
    function confirmDelete(): void {
      q<HTMLButtonElement>(document, "[data-testid='custom-theme-delete-confirm']").click();
    }

    it("removes only the chosen theme and its row", () => {
      saveCustomThemes([
        { id: "a1", name: "One", css: "" },
        { id: "b1", name: "Two", css: "" },
      ]);
      mount();
      rowButton(section, "One", "Delete").click();
      confirmDelete();
      expect(loadCustomThemes().map((th) => th.name)).toEqual(["Two"]);
      expect(rows()).toBe(1);
      expect(section.querySelector(".custom-theme-name")?.textContent).toBe("Two");
    });

    it("keeps the theme and its picture and says so when the list cannot be saved", () => {
      saveCustomThemes([{ id: "a1", name: "One", css: "" }]);
      saveThemeBackground("a1", { image: OTHER, dim: 60, blur: 0 });
      mount();
      rowButton(section, "One", "Delete").click();
      failWrites(LIST_KEY);
      confirmDelete();
      expect(showToast).toHaveBeenCalledWith(
        "Could not save the theme: this device's storage is full.",
        "error",
      );
      expect(loadCustomThemes()).toHaveLength(1);
      expect(loadThemeBackground("a1")?.image).toBe(OTHER);
      expect(rows()).toBe(1);
    });

    it("leaves the active theme on when another theme is deleted", () => {
      saveCustomThemes([
        { id: "a1", name: "One", css: ".x { color: red; }" },
        { id: "b1", name: "Two", css: "" },
      ]);
      setActiveCustomTheme("a1");
      mount();
      rowButton(section, "Two", "Delete").click();
      confirmDelete();
      expect(getActiveCustomThemeId()).toBe("a1");
      expect(document.getElementById("owncord-custom-theme")).not.toBeNull();
    });

    it("ends a running trial when the theme on trial is deleted", () => {
      saveCustomThemes([{ id: "a1", name: "One", css: ".x { color: red; }" }]);
      mount();
      rowButton(section, "One", "Use").click();
      expect(customThemeTrialFallback()).toBeNull();
      rowButton(section, "One", "Delete").click();
      confirmDelete();
      expect(getActiveCustomThemeId()).toBeNull();
      expect(customThemeTrialFallback()).toBeUndefined();
    });

    it("closes the editor when the theme being edited is deleted", () => {
      saveCustomThemes([{ id: "a1", name: "One", css: "" }]);
      mount();
      rowButton(section, "One", "Edit").click();
      rowButton(section, "One", "Delete").click();
      confirmDelete();
      expect(editorHidden()).toBe(true);
    });

    it("keeps the editor open when another theme is deleted", () => {
      saveCustomThemes([
        { id: "a1", name: "One", css: "" },
        { id: "b1", name: "Two", css: "" },
      ]);
      mount();
      rowButton(section, "One", "Edit").click();
      rowButton(section, "Two", "Delete").click();
      confirmDelete();
      expect(editorHidden()).toBe(false);
    });

    it("keeps the editor of a new theme open when a theme is deleted", () => {
      saveCustomThemes([{ id: "a1", name: "One", css: "" }]);
      mount();
      buttonByText(section, "New theme").click();
      rowButton(section, "One", "Delete").click();
      confirmDelete();
      expect(editorHidden()).toBe(false);
    });

    it("shows the empty line after the last theme is deleted", () => {
      saveCustomThemes([{ id: "a1", name: "One", css: "" }]);
      mount();
      rowButton(section, "One", "Delete").click();
      confirmDelete();
      expect(section.textContent).toContain("No custom themes yet.");
    });
  });

  describe("copy", () => {
    it("copies the CSS and says it was copied", async () => {
      const writeText = vi.fn().mockResolvedValue(undefined);
      Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
      saveCustomThemes([{ id: "a1", name: "One", css: ".a { color: red; }" }]);
      mount();
      rowButton(section, "One", "Copy").click();
      await vi.waitFor(() => expect(showToast).toHaveBeenCalled());
      expect(writeText).toHaveBeenCalledWith(".a { color: red; }");
      expect(showToast).toHaveBeenCalledWith("Theme CSS copied", "success");
    });

    it("says so when the clipboard refuses", async () => {
      const writeText = vi.fn().mockRejectedValue(new Error("denied"));
      Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
      saveCustomThemes([{ id: "a1", name: "One", css: ".a{}" }]);
      mount();
      rowButton(section, "One", "Copy").click();
      await vi.waitFor(() => expect(showToast).toHaveBeenCalled());
      expect(showToast).toHaveBeenCalledWith("Could not copy the theme", "error");
    });
  });

  describe("import", () => {
    it("opens the file picker from Import and from nothing else", () => {
      mount();
      const clicks = vi.fn();
      q(section, "[data-testid='custom-theme-file']").addEventListener("click", clicks);
      buttonByText(section, "Import .css").click();
      expect(clicks).toHaveBeenCalledTimes(1);
      buttonByText(section, "New theme").click();
      expect(clicks).toHaveBeenCalledTimes(1);
    });

    it("refuses a file over four times the CSS limit without reading it", async () => {
      mount();
      const file = new File(["x".repeat(400_001)], "huge.css");
      const read = vi.spyOn(file, "text");
      await importFile(file);
      expect(read).not.toHaveBeenCalled();
      expect(showToast).toHaveBeenCalledWith(
        "The theme is too big. The limit is 100,000 characters.",
        "error",
      );
      expect(loadCustomThemes()).toEqual([]);
    });

    it("reads a file of exactly four times the CSS limit", async () => {
      mount();
      const file = new File(["x".repeat(400_000)], "edge.css");
      const read = vi.spyOn(file, "text");
      await importFile(file);
      expect(read).toHaveBeenCalledTimes(1);
      expect(loadCustomThemes()).toEqual([]);
    });

    it("imports a file bigger than a quarter of the limit that still fits", async () => {
      mount();
      const css = `.a{}${" ".repeat(60_000)}`;
      await importFile(new File([css], "wide.css"));
      expect(loadCustomThemes().map((th) => th.css.length)).toEqual([css.length]);
      expect(showToast).toHaveBeenCalledWith("Imported wide", "success");
    });

    it("strips a byte order mark that is left at the start, and no other", async () => {
      mount();
      await importFile(new File(["\ufeff\ufeff.a{}\ufeff.b{}"], "bom.css"));
      expect(loadCustomThemes()[0]?.css).toBe(".a{}\ufeff.b{}");
    });

    it("keeps a byte order mark that is not at the start", async () => {
      mount();
      await importFile(new File([".a{}\ufeff.b{}"], "mid.css"));
      expect(loadCustomThemes()[0]?.css).toBe(".a{}\ufeff.b{}");
    });

    it("says so when the file cannot be read", async () => {
      mount();
      const file = new File([".a{}"], "gone.css");
      vi.spyOn(file, "text").mockRejectedValue(new Error("gone"));
      await importFile(file);
      expect(showToast).toHaveBeenCalledWith("Could not read that file.", "error");
      expect(loadCustomThemes()).toEqual([]);
    });

    it("refuses an import when the list is full", async () => {
      saveCustomThemes(themes(MAX_CUSTOM_THEMES));
      mount();
      await importFile(new File([".a{}"], "more.css"));
      expect(showToast).toHaveBeenCalledWith(
        "You can keep up to 20 custom themes. Delete one first.",
        "error",
      );
      expect(showToast).not.toHaveBeenCalledWith(expect.stringContaining("Imported"), "success");
      expect(loadCustomThemes().map((th) => th.name)).not.toContain("more");
    });

    it("imports into the last free place", async () => {
      saveCustomThemes(themes(MAX_CUSTOM_THEMES - 1));
      mount();
      await importFile(new File([".a{}"], "last.css"));
      expect(loadCustomThemes()).toHaveLength(MAX_CUSTOM_THEMES);
      expect(loadCustomThemes()[MAX_CUSTOM_THEMES - 1]?.name).toBe("last");
    });

    it("says so when the imported theme cannot be saved", async () => {
      mount();
      failWrites(LIST_KEY);
      await importFile(new File([".a{}"], "fresh.css"));
      expect(showToast).toHaveBeenCalledWith(
        "Could not save the theme: this device's storage is full.",
        "error",
      );
      expect(showToast).not.toHaveBeenCalledWith(expect.stringContaining("Imported"), "success");
      expect(rows()).toBe(0);
    });

    it("lists the imported theme at once", async () => {
      mount();
      await importFile(new File([".a{}"], "fresh.css"));
      expect(rows()).toBe(1);
      expect(rowOf(section, "fresh")).toBeDefined();
      expect(section.textContent).not.toContain("No custom themes yet.");
    });

    it("ignores a chosen file once the owner has aborted", async () => {
      mount();
      owner.abort();
      await importFile(new File([".a{}"], "late.css"));
      expect(loadCustomThemes()).toEqual([]);
    });
  });
});
