import { beforeEach, describe, expect, it } from "vitest";
import { storedForumLayout } from "../../src/features/forums/forumBoardRow";
import { FORUM_LAYOUTS, FORUM_LAYOUT_PREF } from "../../src/features/forums/forumModel";
import { savePref } from "../../src/lib/prefs/preferences";

describe("storedForumLayout", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("keeps each known layout", () => {
    for (const layout of FORUM_LAYOUTS) {
      savePref(FORUM_LAYOUT_PREF, layout);
      expect(storedForumLayout()).toBe(layout);
    }
  });

  it("reads anything else as no pick", () => {
    expect(storedForumLayout()).toBeNull();
    for (const value of [undefined, null, "", "table", 3, { layout: "list" }]) {
      savePref(FORUM_LAYOUT_PREF, value);
      expect(storedForumLayout()).toBeNull();
    }
  });
});
