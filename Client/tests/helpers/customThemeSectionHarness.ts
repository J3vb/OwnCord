// Shared harness for the custom theme section tests: the DOM helpers both test
// files drive the section with. The spies behind the mocked modules are made
// in customThemeSectionMocks.ts, which must load before any mocked module does.
import { vi } from "vitest";
import type { PreparedBackground } from "../../src/features/custom-themes/themeBackground";
import { setActiveCustomTheme } from "../../src/features/custom-themes/customTheme";

export function q<T extends Element>(root: ParentNode, selector: string): T {
  const el = root.querySelector<T>(selector);
  if (el === null) throw new Error(`missing ${selector}`);
  return el;
}

export function buttonByText(root: ParentNode, text: string): HTMLButtonElement {
  const btn = [...root.querySelectorAll("button")].find((b) => b.textContent === text);
  if (btn === undefined) throw new Error(`no button ${text}`);
  return btn;
}

/** Empty storage and spies, and a fresh owner for the section to be built with. */
export function startSectionTest(): AbortController {
  localStorage.clear();
  vi.clearAllMocks();
  return new AbortController();
}

/** Switch the theme off, end the owner and take the section out of the page. */
export function endSectionTest(owner: AbortController, section: HTMLElement): void {
  setActiveCustomTheme(null);
  owner.abort();
  section.remove();
  vi.restoreAllMocks();
}

/** Start picking a background picture in the open editor; `result` is what preparing it gives. */
export function chooseBackground(
  section: HTMLElement,
  prepare: { mockReturnValueOnce(v: Promise<PreparedBackground>): unknown },
  result: PreparedBackground | Promise<PreparedBackground>,
): void {
  prepare.mockReturnValueOnce(Promise.resolve(result));
  const input = q<HTMLInputElement>(section, "[data-testid='custom-theme-bg-file']");
  Object.defineProperty(input, "files", {
    configurable: true,
    value: [new File(["x"], "pic.png", { type: "image/png" })],
  });
  input.dispatchEvent(new Event("change"));
}

export async function settle(): Promise<void> {
  for (let i = 0; i < 4; i++) await Promise.resolve();
}

export function savedPreviewHidden(section: HTMLElement): boolean {
  return q<HTMLElement>(section, "[data-testid='custom-theme-bg-preview']").hasAttribute("hidden");
}

export function clickSave(section: HTMLElement): void {
  q<HTMLButtonElement>(section, "[data-testid='custom-theme-save']").click();
}
