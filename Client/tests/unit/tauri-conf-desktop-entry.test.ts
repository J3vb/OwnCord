// The .deb's launcher entry (and the AppImage's, built from the same data)
// registers OwnCord for owncord:// links before the app first runs. Its Exec
// line must take the link: without a %u field code the desktop starts the app
// with no argument and the first link is lost. The template is the bundler's
// own with only that change.

import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// Asserts src-tauri/tauri.conf.json and its template, which are inside the
// Client component — not a cross-component contract test.
import tauriConf from "../../src-tauri/tauri.conf.json";

const srcTauri = path.resolve(__dirname, "../../src-tauri");

function template(): string {
  const { desktopTemplate } = tauriConf.bundle.linux.deb as { desktopTemplate?: string };
  expect(desktopTemplate).toBeTypeOf("string");
  return readFileSync(path.join(srcTauri, desktopTemplate ?? ""), "utf8");
}

describe("tauri.conf.json — Linux desktop entry", () => {
  it("passes the opened link to the app", () => {
    const exec = template()
      .split("\n")
      .filter((line) => line.startsWith("Exec="));
    expect(exec).toEqual(["Exec={{exec}} %u"]);
  });

  it("keeps the rest of the bundler's entry, including the link handler type", () => {
    expect(template().split("\n")).toEqual([
      "[Desktop Entry]",
      "Categories={{categories}}",
      "{{#if comment}}",
      "Comment={{comment}}",
      "{{/if}}",
      "Exec={{exec}} %u",
      "StartupWMClass={{exec}}",
      "Icon={{icon}}",
      "Name={{name}}",
      "Terminal=false",
      "Type=Application",
      "{{#if mime_type}}",
      "MimeType={{mime_type}}",
      "{{/if}}",
      "",
    ]);
  });
});
