/**
 * Tests for src/features/connection/credentials.ts.
 *
 * This module was excluded from coverage in vitest.config.ts and only ever
 * `vi.mock`ed by other suites, so none of it had ever been executed under test.
 * It is the JS half of the OS keychain integration ("stay signed in"), and every
 * function is written to fail soft — returning false/null rather than throwing —
 * which is precisely why silent breakage here goes unnoticed.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { authStore } from "@stores/auth.store";
import { connectText } from "../../src/i18n/connect";

const invoke = vi.fn();

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invoke(...args) as unknown,
}));

// Captures the module's logger calls directly (message + data), the same way
// identity.test.ts does for its sibling keyring module — this is what pins
// the log strings/payloads instead of leaving them free to mutate unnoticed.
// vi.hoisted (not a plain const) because vi.mock factories are hoisted above
// the static `authStore` import, whose own module graph pulls in logger.ts
// before a plain top-level const would have run.
const { logMock, createLoggerMock } = vi.hoisted(() => {
  const logMock = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  return { logMock, createLoggerMock: vi.fn(() => logMock) };
});

vi.mock("@lib/logger", () => ({ createLogger: createLoggerMock }));

const {
  saveCredential,
  loadCredential,
  resumeSavedSession,
  deleteCredential,
  createUserUpdateCredentialSaver,
  parseRelayedLogin,
  readRelayedLogin,
  loginWithSavedPassword,
} = await import("../../src/features/connection/credentials");
const { ApiClientError, TransportError } = await import("@lib/api");
const { REPLY_SHAPE_CODE } = await import("@lib/apiShared");

// Logger names are taken when the module loads, before the per-test mock clear.
const loggerCallsAtLoad = [...createLoggerMock.mock.calls];

// saveCredential (called from createUserUpdateCredentialSaver's listener) is
// fire-and-forget: `void saveCredential(...)`. Its own body has no `await`
// until the internal dynamic import settles, so a synchronous assertion right
// after invoking the listener can't tell "the guard returned early" apart
// from "the call is merely still in flight". Flushing to a macrotask boundary
// drains every pending microtask first, so by the time this resolves any
// invoke() call that was going to happen already has.
const flushMicrotasks = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  invoke.mockReset().mockResolvedValue(undefined);
  logMock.debug.mockReset();
  logMock.info.mockReset();
  logMock.warn.mockReset();
  logMock.error.mockReset();
});

// ── saveCredential ─────────────────────────────────────────────────────────

describe("saveCredential", () => {
  it("forwards host, username and token to the Rust command", async () => {
    await expect(saveCredential("h.example", "alice", "tok")).resolves.toBe(true);

    expect(invoke).toHaveBeenCalledWith("save_credential", {
      host: "h.example",
      username: "alice",
      token: "tok",
      password: null,
      clearPassword: false,
      renamed: false,
    });
  });

  it("passes an explicit password through", async () => {
    await saveCredential("h.example", "alice", "tok", "s3cret");

    expect(invoke).toHaveBeenCalledWith("save_credential", {
      host: "h.example",
      username: "alice",
      token: "tok",
      password: "s3cret",
      clearPassword: false,
      renamed: false,
    });
  });

  it("normalises a missing password to null rather than undefined", async () => {
    await saveCredential("h.example", "alice", "tok");

    // undefined would be dropped from the IPC payload and the Rust side would
    // see a missing argument instead of an explicit "no password".
    const args = invoke.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(args.password).toBeNull();
    expect("password" in args).toBe(true);
  });

  it("only asks to clear the stored password when told to", async () => {
    // A null password means "leave the stored one alone"; erasing it is a
    // separate, explicit intent. Conflating the two used to force the
    // plaintext back through IPC on every re-save.
    await saveCredential("h.example", "alice", "tok");
    const preserved = invoke.mock.calls[0]?.[1] as Record<string, unknown> | undefined;
    expect(preserved?.clearPassword).toBe(false);

    invoke.mockClear();
    await saveCredential("h.example", "alice", "tok", undefined, true);
    const cleared = invoke.mock.calls[0]?.[1] as Record<string, unknown> | undefined;
    expect(cleared?.clearPassword).toBe(true);
  });

  it("returns false when the command rejects", async () => {
    invoke.mockRejectedValue(new Error("keychain locked"));

    await expect(saveCredential("h.example", "alice", "tok")).resolves.toBe(false);
    // The false return is the only signal the caller sees — the host and
    // underlying error have to survive somewhere, and this is it.
    expect(logMock.error).toHaveBeenCalledWith("Failed to save credential", {
      host: "h.example",
      error: "Error: keychain locked",
    });
  });

  it("names its logger 'credentials' so these messages are filterable", () => {
    expect(loggerCallsAtLoad).toContainEqual(["credentials"]);
  });
});

// ── createUserUpdateCredentialSaver ──────────────────────────────────────────

describe("createUserUpdateCredentialSaver", () => {
  beforeEach(() => {
    authStore.setState(() => ({
      token: "sess-token",
      user: { role_ids: [], id: 1, username: "alice", avatar: null, role: "member" },
      serverName: null,
      motd: null,
      isAuthenticated: true,
    }));
  });

  it("does not save when the session declined to remember the password", async () => {
    const listener = createUserUpdateCredentialSaver("h.example", false);

    listener({ user_id: 1, username: "alice2" });
    await flushMicrotasks();

    expect(invoke).not.toHaveBeenCalled();
  });

  it("saves the refreshed username without resending the password when opted in", async () => {
    const listener = createUserUpdateCredentialSaver("h.example", true);

    listener({ user_id: 1, username: "alice2" });

    // saveCredential is fire-and-forget and itself awaits a dynamic import
    // before calling invoke — wait for it rather than guessing a microtask
    // count.
    await vi.waitFor(() => {
      // No plaintext password: the Rust side preserves the stored one when
      // none is supplied, so it never has to cross IPC to survive a re-save.
      expect(invoke).toHaveBeenCalledWith("save_credential", {
        host: "h.example",
        username: "alice2",
        token: "sess-token",
        password: null,
        clearPassword: false,
        renamed: true,
      });
    });
  });

  it("ignores a user_update for someone else", async () => {
    const listener = createUserUpdateCredentialSaver("h.example", true);

    listener({ user_id: 999, username: "bob" });
    await flushMicrotasks();

    expect(invoke).not.toHaveBeenCalled();
  });

  it("is a no-op when there is no current session token", () => {
    authStore.setState((prev) => ({ ...prev, token: null }));
    const listener = createUserUpdateCredentialSaver("h.example", true);

    listener({ user_id: 1, username: "alice2" });

    expect(invoke).not.toHaveBeenCalled();
  });
});

// ── loadCredential ─────────────────────────────────────────────────────────

describe("loadCredential", () => {
  it("returns the stored username, and never a token", async () => {
    // The backend does not serialize the token on this read. Even if one
    // somehow arrived, it must not survive reconstruction into the JS heap:
    // the token reaches the page through resumeSavedSession only.
    invoke.mockResolvedValue({ username: "alice", token: "tok" });

    const got = await loadCredential("h.example");

    expect(got).toEqual({ username: "alice", hasPassword: false });
    expect(got).not.toHaveProperty("token");
    expect(JSON.stringify(got)).not.toContain("tok");
    expect(invoke).toHaveBeenCalledWith("load_credential", { host: "h.example" });
  });

  it("reports that a password exists without ever exposing it", async () => {
    // The Rust side marks the field #[serde(skip)], so a plaintext password
    // cannot reach here at all. Even if one somehow did, it must not survive
    // reconstruction into the JS heap.
    invoke.mockResolvedValue({ username: "alice", has_password: true });

    const got = await loadCredential("h.example");

    expect(got).toEqual({ username: "alice", hasPassword: true });
    expect(got).not.toHaveProperty("password");
  });

  it("does not carry a password through even if the backend sends one", async () => {
    invoke.mockResolvedValue({
      username: "alice",
      has_password: true,
      password: "pass123",
    });

    const got = await loadCredential("h.example");

    expect(got).not.toHaveProperty("password");
    expect(JSON.stringify(got)).not.toContain("pass123");
  });

  it("drops any extra fields the backend returns", async () => {
    // Only the known fields should survive reconstruction — an unrecognised
    // field must not make it into the JS heap.
    invoke.mockResolvedValue({ username: "alice", bogus: "x" });

    const got = await loadCredential("h.example");

    expect(got).toEqual({ username: "alice", hasPassword: false });
    expect(got).not.toHaveProperty("bogus");
  });

  it("returns null when nothing is stored, without logging it as an error", async () => {
    invoke.mockResolvedValue(null);

    await expect(loadCredential("h.example")).resolves.toBeNull();
    // "No credential stored" is the ordinary first-run/logged-out case, not a
    // failure: it must be filtered out by `result && typeof result ===
    // "object"` before anything tries to read a field off it, not fall
    // through into the try/catch's error path.
    expect(logMock.error).not.toHaveBeenCalled();
  });

  it.each([
    ["a string", "not-an-object"],
    ["a number", 42],
    ["an object with no username", { has_password: true }],
    ["a non-string username", { username: 1, has_password: true }],
  ])("returns null for a malformed result (%s)", async (_label, result) => {
    invoke.mockResolvedValue(result);

    await expect(loadCredential("h.example")).resolves.toBeNull();
  });

  it("propagates a command rejection instead of swallowing it to null", async () => {
    // The Rust side distinguishes "nothing stored" from "couldn't read the
    // store" (a locked keychain, an unparseable blob, ...); collapsing the
    // latter into null here would let a caller like the remember-password
    // opt-out silently skip a delete it should have surfaced as a failure.
    invoke.mockRejectedValue(new Error("keychain locked"));

    await expect(loadCredential("h.example")).rejects.toThrow("keychain locked");
    expect(logMock.error).toHaveBeenCalledWith("Failed to load credential", {
      host: "h.example",
      error: "Error: keychain locked",
    });
  });

  it("wraps a non-Error rejection in an Error carrying the original reason", async () => {
    invoke.mockRejectedValue("plain string reason");

    await expect(loadCredential("h.example")).rejects.toThrow("plain string reason");
  });
});

// ── resumeSavedSession ─────────────────────────────────────────────────────

describe("resumeSavedSession", () => {
  it("returns the token the backend hands over", async () => {
    invoke.mockResolvedValue({ outcome: "resumed", username: "alice", token: "tok" });

    await expect(resumeSavedSession("h.example")).resolves.toEqual({
      outcome: "resumed",
      username: "alice",
      token: "tok",
    });
    expect(invoke).toHaveBeenCalledWith("resume_saved_session", { host: "h.example" });
  });

  it.each(["sign_in_needed", "sign_in_unreadable", "certificate_unverified", "refused"] as const)(
    "returns a %s answer with nothing else on it",
    async (outcome) => {
      invoke.mockResolvedValue({ outcome, username: "alice", token: "must-not-pass" });

      const got = await resumeSavedSession("h.example");

      expect(got).toEqual({ outcome });
      expect(JSON.stringify(got)).not.toContain("must-not-pass");
    },
  );

  it("drops any extra fields the backend returns", async () => {
    invoke.mockResolvedValue({
      outcome: "resumed",
      username: "alice",
      token: "tok",
      password: "pass123",
    });

    const got = await resumeSavedSession("h.example");

    expect(got).toEqual({ outcome: "resumed", username: "alice", token: "tok" });
    expect(JSON.stringify(got)).not.toContain("pass123");
  });

  it("returns null when nothing is stored, without logging it as an error", async () => {
    invoke.mockResolvedValue(null);

    await expect(resumeSavedSession("h.example")).resolves.toBeNull();
    expect(logMock.error).not.toHaveBeenCalled();
  });

  it.each([
    ["a string", "resumed"],
    ["an unknown outcome", { outcome: "later" }],
    ["no outcome", { username: "alice", token: "tok" }],
    ["a resume with no token", { outcome: "resumed", username: "alice" }],
    ["a resume with no username", { outcome: "resumed", token: "tok" }],
    ["a non-string token", { outcome: "resumed", username: "alice", token: 1 }],
  ])("returns null for a malformed result (%s)", async (_label, result) => {
    invoke.mockResolvedValue(result);

    await expect(resumeSavedSession("h.example")).resolves.toBeNull();
  });

  it.each([
    "saved sign-in check: connect failed: connection refused",
    "saved sign-in check timed out",
    "saved sign-in check: the server answered 503",
  ])("rejects with a TransportError when the server could not be asked (%s)", async (reason) => {
    invoke.mockRejectedValue(reason);

    const failure = await resumeSavedSession("h.example").catch((err: unknown) => err);

    expect(failure).toBeInstanceOf(TransportError);
    expect((failure as Error).message).toBe(reason);
    expect(logMock.error).toHaveBeenCalledWith("Failed to resume the saved session", {
      host: "h.example",
      error: reason,
    });
  });

  it("rejects with the backend's own reason when the store cannot be read", async () => {
    invoke.mockRejectedValue(new Error("keychain locked"));

    const failure = await resumeSavedSession("h.example").catch((err: unknown) => err);

    expect(failure).not.toBeInstanceOf(TransportError);
    expect((failure as Error).message).toBe("keychain locked");
  });
});

// ── deleteCredential ───────────────────────────────────────────────────────

describe("deleteCredential", () => {
  it("forwards the host and reports success", async () => {
    await expect(deleteCredential("h.example")).resolves.toBe(true);

    expect(invoke).toHaveBeenCalledWith("delete_credential", { host: "h.example" });
  });

  it("returns false when the command rejects", async () => {
    invoke.mockRejectedValue(new Error("no such entry"));

    await expect(deleteCredential("h.example")).resolves.toBe(false);
    expect(logMock.error).toHaveBeenCalledWith("Failed to delete credential", {
      host: "h.example",
      error: "Error: no such entry",
    });
  });
});

// ── loginWithSavedPassword ─────────────────────────────────────────────────

describe("loginWithSavedPassword", () => {
  it("returns the relayed status and body as-is", async () => {
    invoke.mockResolvedValue({ status: 200, body: '{"token":"tok"}' });

    await expect(loginWithSavedPassword("h.example", "alice")).resolves.toEqual({
      status: 200,
      body: '{"token":"tok"}',
    });
    expect(invoke).toHaveBeenCalledWith("login_with_saved_password", {
      host: "h.example",
      username: "alice",
    });
  });

  it("rejects a backend transport failure as a TransportError carrying the original reason", async () => {
    // Tauri commands reject with a plain string, not an Error — the raw
    // reason has to survive for the log while the form shows friendly copy.
    invoke.mockRejectedValue("saved-password login timed out");

    const err = await loginWithSavedPassword("h.example", "alice").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(TransportError);
    expect((err as Error).message).toBe("saved-password login timed out");
    // The original rejection stays reachable for diagnostics.
    expect((err as Error).cause).toBeInstanceOf(Error);
    expect(((err as Error).cause as Error).message).toBe("saved-password login timed out");
    expect(logMock.error).toHaveBeenCalledWith("Saved-password login failed", {
      host: "h.example",
      error: "saved-password login timed out",
    });
  });

  it("maps the backend's empty-response failure to a TransportError", async () => {
    // A dropped loopback socket reads as EOF, which the backend reports as a
    // malformed response.
    invoke.mockRejectedValue("saved-password login: malformed response (no header terminator)");

    await expect(loginWithSavedPassword("h.example", "alice")).rejects.toBeInstanceOf(
      TransportError,
    );
  });

  it("rejects a missing saved password unchanged, not as a TransportError", async () => {
    invoke.mockRejectedValue("no saved password for this host");

    const err = await loginWithSavedPassword("h.example", "alice").catch((e: unknown) => e);
    expect(err).not.toBeInstanceOf(TransportError);
    expect((err as Error).message).toBe("no saved password for this host");
  });

  it("returns null for a resolved value of the wrong shape", async () => {
    invoke.mockResolvedValue({ status: "200", body: "{}" });

    await expect(loginWithSavedPassword("h.example", "alice")).resolves.toBeNull();
    expect(logMock.error).toHaveBeenCalledWith(
      "login_with_saved_password returned an unexpected shape",
      { host: "h.example" },
    );
  });
});

// ── non-Tauri fallback ─────────────────────────────────────────────────────

describe("outside Tauri", () => {
  /**
   * Re-imports credentials.ts with the Tauri core module supplying no `invoke`
   * export, so getInvoke() resolves to a falsy value and every function takes
   * its "Tauri not available" early return. That is the same branch a genuine
   * import failure lands on (a plain browser, or a test that never stubs the
   * module), reached deterministically.
   *
   * The branch matters because the connect screen calls loadCredential
   * unconditionally on mount: it must return null, not reject.
   */
  async function importWithoutInvoke(): Promise<
    typeof import("../../src/features/connection/credentials")
  > {
    vi.resetModules();
    vi.doMock("@tauri-apps/api/core", () => ({}));
    return import("../../src/features/connection/credentials");
  }

  afterEach(() => {
    // credentials.ts imports the Tauri core module lazily, inside getInvoke —
    // so the mock has to stay in place until after the call under test, not
    // just until the module import.
    vi.doUnmock("@tauri-apps/api/core");
    vi.resetModules();
  });

  it("saveCredential reports failure instead of throwing", async () => {
    const { saveCredential: save } = await importWithoutInvoke();

    await expect(save("h.example", "alice", "tok")).resolves.toBe(false);
    expect(invoke).not.toHaveBeenCalled();
    expect(logMock.warn).toHaveBeenCalledWith("Tauri not available — credential not saved");
  });

  it("loadCredential returns null instead of throwing", async () => {
    const { loadCredential: load } = await importWithoutInvoke();

    await expect(load("h.example")).resolves.toBeNull();
    expect(invoke).not.toHaveBeenCalled();
  });

  it("resumeSavedSession returns null instead of throwing", async () => {
    const { resumeSavedSession: resume } = await importWithoutInvoke();

    await expect(resume("h.example")).resolves.toBeNull();
    expect(invoke).not.toHaveBeenCalled();
  });

  it("deleteCredential reports failure instead of throwing", async () => {
    const { deleteCredential: del } = await importWithoutInvoke();

    await expect(del("h.example")).resolves.toBe(false);
    expect(invoke).not.toHaveBeenCalled();
  });

  it("loginWithSavedPassword returns null instead of throwing", async () => {
    const { loginWithSavedPassword: login } = await importWithoutInvoke();

    await expect(login("h.example", "alice")).resolves.toBeNull();
    expect(invoke).not.toHaveBeenCalled();
  });
});

// ── parseRelayedLogin ──────────────────────────────────────────────────────
//
// The saved-password login gets the server's raw status and body from Rust, so
// this is the single place that path reads the login contract. It has to behave
// like api.ts's own error handling or the two login paths silently diverge.

describe("parseRelayedLogin", () => {
  it("returns the token from a successful login", () => {
    const res = parseRelayedLogin({ status: 200, body: '{"token":"t","requires_2fa":false}' });
    expect(res.token).toBe("t");
    expect(res.requires_2fa).toBe(false);
  });

  it("relays a 2FA challenge instead of treating it as a failure", () => {
    const res = parseRelayedLogin({
      status: 200,
      body: '{"requires_2fa":true,"partial_token":"pt"}',
    });
    expect(res.requires_2fa).toBe(true);
    expect(res.partial_token).toBe("pt");
  });

  it("throws ApiClientError carrying the server's status and code", () => {
    // A plain Error would drop .status/.code, so a caller could not narrow a
    // saved-password failure the way it can a typed-password one.
    try {
      parseRelayedLogin({
        status: 401,
        body: '{"error":"INVALID_CREDENTIALS","message":"Wrong password"}',
      });
      throw new Error("should have thrown");
    } catch (err) {
      expect(err).toBeInstanceOf(ApiClientError);
      expect((err as InstanceType<typeof ApiClientError>).status).toBe(401);
      expect((err as InstanceType<typeof ApiClientError>).code).toBe("INVALID_CREDENTIALS");
      expect((err as Error).message).toBe("Wrong password");
    }
  });

  it("falls back to a usable message when the error body is not JSON", () => {
    try {
      parseRelayedLogin({ status: 503, body: "<html>unavailable</html>" });
      throw new Error("should have thrown");
    } catch (err) {
      expect(err).toBeInstanceOf(ApiClientError);
      expect((err as InstanceType<typeof ApiClientError>).status).toBe(503);
      expect((err as InstanceType<typeof ApiClientError>).code).toBe("UNKNOWN");
      expect((err as Error).message).toContain("503");
    }
  });

  it("treats the tunnel's empty-body 502 as a TransportError", () => {
    expect(() => parseRelayedLogin({ status: 502, body: "" })).toThrow(TransportError);
  });

  it("keeps the tunnel's distinct TLS certificate code on a relayed 502", () => {
    // The proxy now answers a refused certificate with a JSON body, so the
    // saved-password path narrows on the same code as the typed one.
    try {
      parseRelayedLogin({
        status: 502,
        body: '{"error":"TLS_CERT_UNVERIFIED","message":"the server\\u0027s certificate could not be verified"}',
      });
      throw new Error("should have thrown");
    } catch (err) {
      expect(err).toBeInstanceOf(ApiClientError);
      expect((err as InstanceType<typeof ApiClientError>).code).toBe("TLS_CERT_UNVERIFIED");
    }
  });

  it("throws rather than silently succeeding on an unreadable 2xx body", () => {
    // Returning {} would enter neither the token nor the 2FA branch, stranding
    // the login form in its loading state with nothing shown to the user.
    expect(() => parseRelayedLogin({ status: 200, body: "not json" })).toThrow();
    expect(() => parseRelayedLogin({ status: 200, body: "" })).toThrow();
    expect(() => parseRelayedLogin({ status: 204, body: "" })).toThrow();
  });

  it.each([
    ["a JSON string", '"token"'],
    ["a JSON number", "42"],
    ["a JSON boolean", "true"],
    ["a JSON null", "null"],
  ])("throws for a 2xx whose body is %s rather than an object", (_label, body) => {
    expect(() => parseRelayedLogin({ status: 200, body })).toThrow(Error);
    expect(() => parseRelayedLogin({ status: 200, body })).not.toThrow(ApiClientError);
  });

  it.each([100, 199, 300, 301, 399])(
    "treats a relayed status %i outside 2xx as a failure even with a login-shaped body",
    (status) => {
      try {
        parseRelayedLogin({ status, body: '{"token":"t"}' });
        throw new Error("should have thrown");
      } catch (err) {
        expect(err).toBeInstanceOf(ApiClientError);
        expect((err as InstanceType<typeof ApiClientError>).status).toBe(status);
      }
    },
  );

  it.each([200, 201, 299])("accepts a relayed status %i as a successful login", (status) => {
    expect(parseRelayedLogin({ status, body: '{"token":"t"}' }).token).toBe("t");
  });

  it("uses the server's error code and message from a non-2xx JSON body", () => {
    try {
      parseRelayedLogin({ status: 429, body: '{"error":"RATE_LIMITED","message":"Slow down"}' });
      throw new Error("should have thrown");
    } catch (err) {
      expect((err as InstanceType<typeof ApiClientError>).code).toBe("RATE_LIMITED");
      expect((err as Error).message).toBe("Slow down");
    }
  });

  it("falls back to UNKNOWN and a status message when a non-2xx JSON body is not an object", () => {
    for (const body of ['"oops"', "7", "null"]) {
      try {
        parseRelayedLogin({ status: 500, body });
        throw new Error("should have thrown");
      } catch (err) {
        expect((err as InstanceType<typeof ApiClientError>).code).toBe("UNKNOWN");
        expect((err as Error).message).toContain("500");
      }
    }
  });
});

describe("readRelayedLogin", () => {
  it("returns a login reply that has the AuthResponse shape", async () => {
    await expect(
      readRelayedLogin({ status: 200, body: '{"token":"t","requires_2fa":false}' }),
    ).resolves.toEqual({ token: "t", requires_2fa: false });
  });

  it("refuses a 2xx login reply of the wrong shape, as api.login does", async () => {
    await expect(
      readRelayedLogin({ status: 200, body: '{"token":7,"requires_2fa":"no"}' }),
    ).rejects.toMatchObject({
      status: 200,
      code: REPLY_SHAPE_CODE,
      message: connectText("session.unreadableReply"),
    });
  });

  it("still rejects a refused login with the server's own error", async () => {
    await expect(
      readRelayedLogin({ status: 401, body: '{"error":"INVALID_CREDENTIALS","message":"No"}' }),
    ).rejects.toMatchObject({ status: 401, code: "INVALID_CREDENTIALS" });
  });
});
