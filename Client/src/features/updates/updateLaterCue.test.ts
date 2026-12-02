import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startUpdateLaterCue } from "./updateLaterCue";
import { setAvailableUpdate, setAvailableUpdateDismissed } from "./availableUpdate";

const OFFER = { version: "2.12.1", body: "", serverUrl: "https://s.example" };

describe("startUpdateLaterCue", () => {
  let root: HTMLElement;
  let header: HTMLElement;
  let openAbout: ReturnType<typeof vi.fn<() => void>>;
  let stop: () => void;

  beforeEach(() => {
    root = document.createElement("div");
    const sidebar = document.createElement("div");
    header = document.createElement("div");
    header.className = "unified-sidebar-header";
    sidebar.append(header, document.createElement("ul"));
    root.appendChild(sidebar);
    document.body.appendChild(root);
    openAbout = vi.fn<() => void>();
    stop = startUpdateLaterCue({ root, drawerTop: header, openAbout });
  });

  afterEach(() => {
    stop();
    setAvailableUpdate(null);
    root.remove();
  });

  const row = (): HTMLButtonElement | null =>
    root.querySelector<HTMLButtonElement>("[data-testid='update-drawer-row']");

  it("puts a hidden row right under the drawer's header and no dot while nothing is put off", () => {
    expect(header.nextElementSibling).toBe(row());
    expect(row()!.hidden).toBe(true);
    setAvailableUpdate(OFFER);
    expect(row()!.hidden).toBe(true);
    expect(root.classList.contains("update-later")).toBe(false);
  });

  it("shows the row and the dot once the offer is put off, and opens About from the row", () => {
    setAvailableUpdate(OFFER);
    setAvailableUpdateDismissed(true);
    expect(row()!.hidden).toBe(false);
    expect(row()!.textContent).toBe("Update to 2.12.1");
    expect(root.classList.contains("update-later")).toBe(true);
    row()!.click();
    expect(openAbout).toHaveBeenCalledOnce();
  });

  it("hides both again when the card returns or a newer version arrives", () => {
    setAvailableUpdate(OFFER);
    setAvailableUpdateDismissed(true);
    setAvailableUpdateDismissed(false);
    expect(row()!.hidden).toBe(true);
    setAvailableUpdateDismissed(true);
    setAvailableUpdate({ ...OFFER, version: "2.13.0" });
    expect(row()!.hidden).toBe(true);
    expect(root.classList.contains("update-later")).toBe(false);
  });

  it("removes the row and the dot, and stops listening, when stopped", () => {
    setAvailableUpdate(OFFER);
    setAvailableUpdateDismissed(true);
    const shown = row()!;
    stop();
    expect(row()).toBeNull();
    expect(root.classList.contains("update-later")).toBe(false);
    setAvailableUpdate({ ...OFFER, version: "3.0.0" });
    setAvailableUpdateDismissed(true);
    expect(root.classList.contains("update-later")).toBe(false);
    shown.click();
    expect(openAbout).not.toHaveBeenCalled();
    stop = () => {};
  });

  it("makes no row without a drawer header, and still draws the dot", () => {
    stop();
    stop = startUpdateLaterCue({ root, drawerTop: null, openAbout });
    expect(row()).toBeNull();
    setAvailableUpdate(OFFER);
    setAvailableUpdateDismissed(true);
    expect(root.classList.contains("update-later")).toBe(true);
  });
});
