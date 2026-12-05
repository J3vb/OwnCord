import { describe, it, expect, vi, beforeEach } from "vitest";

const { android, metered } = vi.hoisted(() => ({ android: { on: false }, metered: { on: false } }));

vi.mock("@lib/hostPlatform", async (importOriginal) => {
  const real = await importOriginal<typeof import("@lib/hostPlatform")>();
  return { ...real, isAndroidHost: () => android.on };
});
vi.mock("../../platform/desktop", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../platform/desktop")>();
  return {
    desktop: {
      ...real.desktop,
      meteredNetwork: { ...real.desktop.meteredNetwork, isMetered: () => metered.on },
    },
  };
});

import {
  installInProgressText,
  installStateText,
  canRetry,
  isActionableFailure,
  meteredUpdateNote,
  offerText,
} from "./installText";

describe("installText", () => {
  beforeEach(() => {
    android.on = false;
    metered.on = false;
  });

  it("offers an Android update as available, since nothing is downloaded yet", () => {
    expect(offerText("2.2.0")).toBe("OwnCord 2.2.0 is ready to install");
    android.on = true;
    expect(offerText("2.2.0")).toBe("OwnCord 2.2.0 is available");
  });

  it("warns before the download only on a metered connection", () => {
    expect(meteredUpdateNote()).toBeNull();
    metered.on = true;
    expect(meteredUpdateNote()).toBe("You're on mobile data: the update downloads over it.");
  });

  it("says Android is opening its installer, not asking for a password", () => {
    expect(installStateText({ status: "installing" })).toContain("Enter your password");
    android.on = true;
    expect(installStateText({ status: "installing" })).toBe(
      "Update downloaded. Opening the Android installer…",
    );
    expect(installInProgressText({ status: "installing" })).toBe(
      "Update downloaded. Opening the Android installer…",
    );
  });

  it("offers Retry except after an install or for an AppImage that cannot be replaced", () => {
    expect(canRetry({ status: "failed", restartRequired: false })).toBe(true);
    expect(canRetry({ status: "failed", restartRequired: false, reason: "not-authorized" })).toBe(
      true,
    );
    expect(canRetry({ status: "failed", restartRequired: true })).toBe(false);
    expect(
      canRetry({ status: "failed", restartRequired: false, reason: "location-readonly" }),
    ).toBe(false);
  });

  it("treats only a retryable failure as one to act on", () => {
    expect(isActionableFailure({ status: "failed", restartRequired: false })).toBe(true);
    expect(
      isActionableFailure({ status: "failed", restartRequired: false, reason: "android-confirm" }),
    ).toBe(false);
    expect(isActionableFailure({ status: "failed", restartRequired: true })).toBe(false);
    expect(isActionableFailure({ status: "downloading", progress: null })).toBe(false);
  });
});
