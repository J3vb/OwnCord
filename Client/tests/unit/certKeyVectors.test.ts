// The TypeScript half of the shared cert-key vectors: the Rust crate's
// `cert_store_key` asserts the same file (owncord-parse/tests/cert_key_vectors.rs),
// so the two implementations cannot drift apart unnoticed.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { normalizeHostForCertCompare } from "../../src/lib/net/hostNormalize";

// Reads src-tauri/, which is inside the Client component.
const vectors = JSON.parse(
  readFileSync(
    resolve(__dirname, "../../src-tauri/crates/owncord-parse/tests/cert_key_vectors.json"),
    "utf8",
  ),
) as { input: string; key: string }[];

describe("normalizeHostForCertCompare shared vectors", () => {
  it("has the vectors", () => {
    expect(vectors.length).toBeGreaterThanOrEqual(9);
  });

  for (const { input, key } of vectors) {
    it(`${input} -> ${key}`, () => {
      expect(normalizeHostForCertCompare(input)).toBe(key);
    });
  }

  it("keeps the last hextet of a bare IPv6 literal", () => {
    expect(normalizeHostForCertCompare("fd00::443")).toBe("fd00::443");
  });
});
