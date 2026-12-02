// The client batches a read only when its path is on the server's allow-list,
// and the server answers any other path inside a batch with a 400. Compare the
// client's mirror with `batchAllowed` in the server source so one cannot gain
// or lose a route without the other.
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { BATCH_ALLOWED_PATTERNS, BATCH_MAX_ENTRIES } from "../../src/lib/net/requestBatcher";
import { repoRoot } from "../helpers/repoRoot";

const SERVER_FILE = "Server/api/batch_handler.go";

function serverSource(): string {
  return readFileSync(path.join(repoRoot, SERVER_FILE), "utf8");
}

/** The server's patterns, relative to `/api/v1`. */
function serverPatterns(): string[] {
  const source = serverSource();
  const open = source.indexOf("var batchAllowed = []batchAllowedRoute{");
  const close = source.indexOf("\n}", open);
  if (open === -1 || close === -1) throw new Error("batchAllowed not found");
  return [...source.slice(open, close).matchAll(/batchAllow\(`([^`]+)`/g)].map((m) =>
    m[1]!.replace("^/api/v1/", "^/"),
  );
}

describe("batch allow-list", () => {
  it("lists the same routes on the client and the server", () => {
    expect(serverPatterns().length).toBeGreaterThan(10);
    expect([...BATCH_ALLOWED_PATTERNS].toSorted()).toEqual(serverPatterns().toSorted());
  });

  it("caps a batch at the server's entry limit", () => {
    const limit = /batchMaxEntries\s*=\s*(\d+)/.exec(serverSource())?.[1];
    expect(Number(limit)).toBe(BATCH_MAX_ENTRIES);
  });
});
