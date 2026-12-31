import { describe, it, expect, vi } from "vitest";
import { noteListedCert } from "@lib/net/listedCert";
import { createCertFirstUseModal } from "../../src/features/connection/CertMismatchModal";

describe("createCertFirstUseModal (F4/F8)", () => {
  it("renders the host + fingerprint and wires accept/reject", () => {
    const onAccept = vi.fn();
    const onReject = vi.fn();
    const modal = createCertFirstUseModal({
      host: "example.com:8443",
      fingerprint: "aa:bb:cc:dd:ee:ff",
      onAccept,
      onReject,
    });

    const container = document.createElement("div");
    modal.mount(container);

    const text = container.textContent ?? "";
    expect(text).toContain("example.com:8443");
    expect(text).toContain("aa:bb:cc:dd:ee:ff");

    const buttons = Array.from(container.querySelectorAll("button"));
    const trustBtn = buttons.find((b) => b.textContent === "Trust This Certificate");
    const cancelBtn = buttons.find((b) => b.textContent === "Cancel");
    expect(trustBtn).toBeTruthy();
    expect(cancelBtn).toBeTruthy();

    trustBtn!.click();
    expect(onAccept).toHaveBeenCalledTimes(1);

    cancelBtn!.click();
    expect(onReject).toHaveBeenCalledTimes(1);

    modal.destroy?.();
    expect(container.querySelector(".modal-overlay")).toBeNull();
  });

  it.each([
    ["aa:bb", "This matches the fingerprint in the OwnCord server list."],
    ["cc:dd", "This is not the fingerprint in the OwnCord server list."],
    ["", null],
  ])("says how the certificate compares with the server list (%s)", (listed, expected) => {
    noteListedCert("example.com:8443", listed);
    const container = document.createElement("div");
    const modal = createCertFirstUseModal({
      host: "example.com:8443",
      fingerprint: "AA:BB",
      onAccept: vi.fn(),
      onReject: vi.fn(),
    });
    modal.mount(container);
    const line = container.querySelector(".cert-listed, .cert-not-listed");
    if (expected === null) expect(line).toBeNull();
    else expect(line?.textContent).toContain(expected);
    modal.destroy?.();
    noteListedCert("example.com:8443", "");
  });

  it("does not reject when a drag-select ends on the backdrop, and a backdrop click rejects", () => {
    const onReject = vi.fn();
    const modal = createCertFirstUseModal({
      host: "example.com:8443",
      fingerprint: "aa:bb:cc:dd:ee:ff",
      onAccept: vi.fn(),
      onReject,
    });
    const container = document.createElement("div");
    modal.mount(container);
    const overlay = container.querySelector<HTMLElement>(".modal-overlay")!;
    overlay.querySelector(".modal")!.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    overlay.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(onReject).not.toHaveBeenCalled();
    overlay.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    overlay.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(onReject).toHaveBeenCalledTimes(1);
    modal.destroy?.();
  });

  it("carries dialog semantics labelled by the h3 title", () => {
    const modal = createCertFirstUseModal({
      host: "example.com:8443",
      fingerprint: "aa:bb:cc:dd:ee:ff",
      onAccept: vi.fn(),
      onReject: vi.fn(),
    });

    const container = document.createElement("div");
    modal.mount(container);

    const dialog = container.querySelector(".modal");
    expect(dialog?.getAttribute("role")).toBe("dialog");
    expect(dialog?.getAttribute("aria-modal")).toBe("true");
    expect(dialog?.getAttribute("aria-labelledby")).toBe("cert-first-use-title");
    expect(container.querySelector("#cert-first-use-title")?.textContent).toBe(
      "New Server Certificate",
    );
    expect(container.querySelector(".modal-close")?.getAttribute("aria-label")).toBe("Close");

    modal.destroy?.();
  });

  it("rejects on Escape while mounted, but not after destroy", () => {
    const onReject = vi.fn();
    const modal = createCertFirstUseModal({
      host: "example.com:8443",
      fingerprint: "aa:bb:cc:dd:ee:ff",
      onAccept: vi.fn(),
      onReject,
    });

    // Escape listens on document and guards on overlay.isConnected, so the
    // container has to actually be in the document here.
    const container = document.createElement("div");
    document.body.appendChild(container);
    modal.mount(container);

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(onReject).toHaveBeenCalledTimes(1);

    modal.destroy?.();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(onReject).toHaveBeenCalledTimes(1);
    container.remove();
  });

  it("moves focus inside the modal on mount and restores it on destroy", () => {
    const outside = document.createElement("button");
    document.body.appendChild(outside);
    outside.focus();

    const modal = createCertFirstUseModal({
      host: "example.com:8443",
      fingerprint: "aa:bb:cc:dd:ee:ff",
      onAccept: vi.fn(),
      onReject: vi.fn(),
    });

    const container = document.createElement("div");
    document.body.appendChild(container);
    modal.mount(container);

    expect(document.activeElement).toBe(container.querySelector(".modal-footer .btn-ghost"));

    modal.destroy?.();
    expect(document.activeElement).toBe(outside);
    container.remove();
    outside.remove();
  });
});
