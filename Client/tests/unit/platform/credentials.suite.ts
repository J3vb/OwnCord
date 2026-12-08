// Behaviour suite for the `CredentialStore` contract
// (`src/platform/contracts/credentials.ts`). Run now against the legacy
// binding (`credentials.legacy.test.ts`, today's `features/connection/credentials.ts`
// exports) and again in B7-4 against `platform/desktop` — a green run
// before and after that move is the evidence the move changed nothing.
//
// Asserts only what the CALLER receives: no command name, no invoke
// argument shape. That wiring already has its own coverage in
// `tests/unit/credentials*.test.ts`.
import { beforeEach, describe, expect, test } from "vitest";
import type { CredentialStore } from "../../../src/platform/contracts/credentials";

/** A small control handle the legacy/desktop binding supplies so the suite
 *  never has to know how "the native call resolves/rejects/is unavailable"
 *  is actually wired for that binding. */
export interface NativeControl {
  succeedWith(value: unknown): void;
  failWith(error: unknown): void;
  unavailable(): void;
}

export interface CredentialStoreSubject {
  readonly subject: CredentialStore;
  readonly native: NativeControl;
}

export function describeCredentialStoreSuite(
  makeSubject: () => Promise<CredentialStoreSubject>,
  options?: {
    expectEveryTestToFail?: boolean;
    /** False for a store that keeps the token only (the browser): it never
     *  reports a saved password and has no saved-password login. The
     *  saved-password cases are then skipped, and cases pinning the token-only
     *  answers run instead. Default true. */
    savedPasswords?: boolean;
  },
): void {
  const check = options?.expectEveryTestToFail ? test.fails : test;
  const savedPasswords = options?.savedPasswords ?? true;
  const checkPassword = savedPasswords ? check : test.skip;
  const checkTokenOnly = savedPasswords ? test.skip : check;
  describe("CredentialStore", () => {
    let ctx: CredentialStoreSubject;
    beforeEach(async () => {
      ctx = await makeSubject();
    });

    describe("save", () => {
      check("resolves true when the native store accepts the credential", async () => {
        ctx.native.succeedWith(undefined);
        await expect(ctx.subject.save("host", "alice", "tok")).resolves.toBe(true);
      });

      // Pinned as-is (B7-3): a failed native write resolves false rather
      // than rejecting — the caller has no way to see the underlying error.
      check("resolves false, not a rejection, when the native store errors", async () => {
        ctx.native.failWith(new Error("keychain locked"));
        await expect(ctx.subject.save("host", "alice", "tok")).resolves.toBe(false);
      });

      check("resolves false when the native host is unavailable", async () => {
        ctx.native.unavailable();
        await expect(ctx.subject.save("host", "alice", "tok")).resolves.toBe(false);
      });
    });

    describe("load", () => {
      // The store's own record carries the token; the prefill answer never does.
      checkPassword(
        "resolves the stored username, mapping has_password to hasPassword, without the token",
        async () => {
          ctx.native.succeedWith({ username: "alice", token: "tok", has_password: true });
          await expect(ctx.subject.load("host")).resolves.toEqual({
            username: "alice",
            hasPassword: true,
          });
        },
      );

      checkTokenOnly(
        "resolves the stored username, never with a saved password or the token",
        async () => {
          ctx.native.succeedWith({ username: "alice", token: "tok", has_password: true });
          await expect(ctx.subject.load("host")).resolves.toEqual({
            username: "alice",
            hasPassword: false,
          });
        },
      );

      check("resolves null when nothing is stored (a malformed/empty result)", async () => {
        ctx.native.succeedWith(null);
        await expect(ctx.subject.load("host")).resolves.toBeNull();
      });

      // Pinned as-is (B7-3): a store-read failure is a real, unreadable
      // store — rethrown, not collapsed into "nothing stored".
      check("rejects when the native store errors", async () => {
        ctx.native.failWith(new Error("keychain locked"));
        await expect(ctx.subject.load("host")).rejects.toThrow();
      });

      check("resolves null when the native host is unavailable", async () => {
        ctx.native.unavailable();
        await expect(ctx.subject.load("host")).resolves.toBeNull();
      });
    });

    describe("resume", () => {
      checkPassword("resolves the token the native side hands over", async () => {
        ctx.native.succeedWith({ outcome: "resumed", username: "alice", token: "tok" });
        await expect(ctx.subject.resume("host")).resolves.toEqual({
          outcome: "resumed",
          username: "alice",
          token: "tok",
        });
      });

      checkPassword("resolves the native side's refusals without a token", async () => {
        ctx.native.succeedWith({ outcome: "sign_in_needed", token: "must-not-pass" });
        await expect(ctx.subject.resume("host")).resolves.toEqual({ outcome: "sign_in_needed" });
        ctx.native.succeedWith({ outcome: "sign_in_unreadable", token: "must-not-pass" });
        await expect(ctx.subject.resume("host")).resolves.toEqual({
          outcome: "sign_in_unreadable",
        });
        ctx.native.succeedWith({ outcome: "certificate_unverified", token: "must-not-pass" });
        await expect(ctx.subject.resume("host")).resolves.toEqual({
          outcome: "certificate_unverified",
        });
        ctx.native.succeedWith({ outcome: "refused", token: "must-not-pass" });
        await expect(ctx.subject.resume("host")).resolves.toEqual({ outcome: "refused" });
      });

      checkPassword("resolves null for an answer that is not one of the outcomes", async () => {
        ctx.native.succeedWith({ outcome: "resumed", username: "alice" });
        await expect(ctx.subject.resume("host")).resolves.toBeNull();
        ctx.native.succeedWith({ outcome: "resumed", username: "alice", token: 5 });
        await expect(ctx.subject.resume("host")).resolves.toBeNull();
        ctx.native.succeedWith({ outcome: "something_else" });
        await expect(ctx.subject.resume("host")).resolves.toBeNull();
        ctx.native.succeedWith({ username: "alice", token: "tok" });
        await expect(ctx.subject.resume("host")).resolves.toBeNull();
      });

      checkTokenOnly("resolves the stored token", async () => {
        ctx.native.succeedWith({ username: "alice", token: "tok" });
        await expect(ctx.subject.resume("host")).resolves.toEqual({
          outcome: "resumed",
          username: "alice",
          token: "tok",
        });
      });

      check("resolves null when nothing is stored", async () => {
        ctx.native.succeedWith(null);
        await expect(ctx.subject.resume("host")).resolves.toBeNull();
      });

      check("rejects when the native store errors", async () => {
        ctx.native.failWith(new Error("keychain locked"));
        await expect(ctx.subject.resume("host")).rejects.toThrow();
      });

      check("resolves null when the native host is unavailable", async () => {
        ctx.native.unavailable();
        await expect(ctx.subject.resume("host")).resolves.toBeNull();
      });
    });

    describe("delete", () => {
      check("resolves true when the native store accepts the deletion", async () => {
        ctx.native.succeedWith(undefined);
        await expect(ctx.subject.delete("host")).resolves.toBe(true);
      });

      check("resolves false, not a rejection, when the native store errors", async () => {
        ctx.native.failWith(new Error("keychain locked"));
        await expect(ctx.subject.delete("host")).resolves.toBe(false);
      });

      check("resolves false when the native host is unavailable", async () => {
        ctx.native.unavailable();
        await expect(ctx.subject.delete("host")).resolves.toBe(false);
      });
    });

    describe("loginWithSavedPassword", () => {
      checkPassword("resolves the relayed status and body on success", async () => {
        ctx.native.succeedWith({ status: 200, body: '{"token":"tok"}' });
        await expect(ctx.subject.loginWithSavedPassword("host", "alice")).resolves.toEqual({
          status: 200,
          body: '{"token":"tok"}',
        });
      });

      checkPassword("resolves null when the result has an unexpected shape", async () => {
        ctx.native.succeedWith({ nonsense: true });
        await expect(ctx.subject.loginWithSavedPassword("host", "alice")).resolves.toBeNull();
      });

      checkPassword("rejects when the native command errors", async () => {
        ctx.native.failWith(new Error("no saved password"));
        await expect(ctx.subject.loginWithSavedPassword("host", "alice")).rejects.toThrow();
      });

      check("resolves null when the native host is unavailable", async () => {
        ctx.native.unavailable();
        await expect(ctx.subject.loginWithSavedPassword("host", "alice")).resolves.toBeNull();
      });

      checkTokenOnly("resolves null even when the store holds a credential", async () => {
        ctx.native.succeedWith({ username: "alice", token: "tok", has_password: true });
        await expect(ctx.subject.loginWithSavedPassword("host", "alice")).resolves.toBeNull();
      });

      checkTokenOnly("resolves null, not a rejection, when the store errors", async () => {
        ctx.native.failWith(new Error("storage blocked"));
        await expect(ctx.subject.loginWithSavedPassword("host", "alice")).resolves.toBeNull();
      });
    });
  });
}
