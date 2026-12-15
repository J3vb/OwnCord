import { afterEach, describe, expect, it } from "vitest";
import { Disposable } from "@lib/disposable";
import { runSessionResets } from "../../src/lib/net/sessionRegistry";
import {
  clearDraftStash,
  stashDraft,
  stashUnsentFiles,
  takeDraft,
} from "../../src/features/messaging/draftStash";
import type { ComposerDraft, DraftUpload } from "../../src/features/messaging/MessageInput";

function upload(): DraftUpload {
  return {
    filename: "a.png",
    file: new File(["x"], "a.png"),
    owner: new Disposable(),
    result: new Promise(() => {}),
    settledAt: undefined,
    fraction: null,
    onProgress: null,
    refreshing: null,
  };
}

const text = (content: string): ComposerDraft => ({ content, replyTo: null, attachments: [] });

describe("draftStash", () => {
  afterEach(() => clearDraftStash());

  it("hands a stashed draft back once, then holds nothing", () => {
    const draft = text("half a thought");
    stashDraft(3, draft);
    expect(takeDraft(3)).toBe(draft);
    expect(takeDraft(3)).toBeUndefined();
  });

  it("keeps drafts per channel", () => {
    stashDraft(3, text("three"));
    stashDraft(4, text("four"));
    expect(takeDraft(4)?.content).toBe("four");
    expect(takeDraft(3)?.content).toBe("three");
  });

  it("an empty draft drops the channel's entry", () => {
    stashDraft(3, text("old"));
    stashDraft(3, text(""));
    expect(takeDraft(3)).toBeUndefined();
  });

  it("puts unsent files into the stashed draft, keeping its own reply", () => {
    stashDraft(3, { ...text("hi"), replyTo: { messageId: 9, username: "ana" } });
    stashUnsentFiles(3, [{ id: "u1", filename: "a.png" }], { messageId: 2, username: "bo" });
    const draft = takeDraft(3);
    expect(draft?.content).toBe("hi");
    expect(draft?.replyTo?.messageId).toBe(9);
    expect(draft?.attachments).toEqual([
      { id: "u1", filename: "a.png", uploadedAt: 0, unsent: true },
    ]);
  });

  it("a session reset drops every draft and cancels the uploads they carry", () => {
    const running = upload();
    stashDraft(3, { ...text(""), uploads: [running] });
    runSessionResets("user");
    expect(running.owner.signal.aborted).toBe(true);
    expect(takeDraft(3)).toBeUndefined();
  });
});
