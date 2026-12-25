// The mocked Playwright suite signs in with a hand-written auth_ok frame and
// probes a hand-written health reply. The client's shape check accepts both
// with fields missing (an older server omits them), so this test ties their
// field names to what the server sends: the recorded fresh-connect transcript
// for auth_ok, and the Go struct behind GET /api/v1/health.

import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { s2cFrame } from "../helpers/protocolFixtures";
import { repoRoot } from "../helpers/repoRoot";
import { MOCK_AUTH_OK, healthReply } from "../e2e/support/handshakeMocks";

/** Every field path in `value`, nested objects included; an array is read by its first element. */
function fieldPaths(value: unknown, prefix = ""): string[] {
  if (Array.isArray(value)) return value.length > 0 ? fieldPaths(value[0], `${prefix}[]`) : [];
  if (value === null || typeof value !== "object") return [];
  return Object.entries(value)
    .flatMap(([key, child]) => {
      const at = prefix === "" ? key : `${prefix}.${key}`;
      return [at, ...fieldPaths(child, at)];
    })
    .toSorted();
}

/** The json names of a Go struct's fields, split by whether `omitempty` may drop them. */
function goJsonFields(file: string, struct: string): { always: string[]; optional: string[] } {
  const source = readFileSync(path.join(repoRoot, file), "utf8");
  const body = new RegExp(`type ${struct} struct \\{([\\s\\S]*?)\\n\\}`).exec(source)?.[1];
  if (body === undefined) throw new Error(`${file}: no struct ${struct}`);
  const always: string[] = [];
  const optional: string[] = [];
  for (const [, name, omit] of body.matchAll(/json:"(\w+)(,omitempty)?"/g)) {
    (omit === undefined ? always : optional).push(name!);
  }
  return { always: always.toSorted(), optional: optional.toSorted() };
}

describe("mocked e2e handshake matches the server", () => {
  it("auth_ok carries exactly the fields of the recorded fresh-connect auth_ok", () => {
    const recorded = fieldPaths(s2cFrame("fresh-connect", "auth_ok").payload);
    expect(recorded.length).toBeGreaterThan(0);
    expect(fieldPaths(MOCK_AUTH_OK.payload)).toEqual(recorded);
  });

  describe("health reply", () => {
    const fields = goJsonFields("Server/api/router_health.go", "healthResponse");

    it("reads the server's only optional field as reason", () => {
      expect(fields.optional).toEqual(["reason"]);
    });

    it("a healthy reply carries every field the server always sends", () => {
      expect(Object.keys(healthReply()).toSorted()).toEqual(fields.always);
    });

    it("a degraded reply adds the reason", () => {
      const degraded = healthReply({ status: "degraded", reason: "database" });
      expect(Object.keys(degraded).toSorted()).toEqual(
        [...fields.always, ...fields.optional].toSorted(),
      );
    });
  });
});
