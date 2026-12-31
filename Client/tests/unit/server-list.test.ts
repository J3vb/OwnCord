/** The public server list: what a row must be to be shown, the kept copy, and the filters. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ListedServer } from "../../src/platform/contracts/externalContent";

const serverList = vi.hoisted(() => vi.fn());
vi.mock("../../src/platform/desktop", () => ({ desktop: { externalContent: { serverList } } }));

import { filterServers, loadServerList, readRow } from "../../src/features/discovery/serverList";
import { matchesListedCert, noteListedCert } from "../../src/lib/net/listedCert";
import { runSessionResets } from "../../src/lib/net/sessionRegistry";

const FP = Array.from({ length: 32 }, () => "ab").join(":");
const row = (over: Partial<ListedServer> = {}): ListedServer => ({
  host: "games.example:8443",
  name: "Game Night",
  description: "Weekly co-op nights.",
  tags: ["gaming"],
  languages: ["en"],
  region: "EU",
  registration: "open",
  icon_hash: "",
  cert_sha256: FP,
  protocol_epoch: 2,
  status: "online",
  ...over,
});
const answer = (...rows: ListedServer[]) =>
  serverList.mockResolvedValueOnce({ ok: true, value: rows });
const NONE = { text: "", tag: "", language: "", region: "" };

beforeEach(() => {
  vi.useFakeTimers();
  serverList.mockReset();
  runSessionResets("user");
});
afterEach(() => vi.useRealTimers());

describe("a row of the list", () => {
  it("is shown when every value keeps the rules", () => {
    expect(readRow(row({ host: "Games.example:8443", registration: "approval" }))).toEqual({
      host: "games.example:8443",
      name: "Game Night",
      description: "Weekly co-op nights.",
      tags: ["gaming"],
      languages: ["en"],
      region: "EU",
      needsApproval: true,
      certSha256: FP,
      protocolEpoch: 2,
    });
  });

  it("keeps its other tags when one is not known here yet", () => {
    expect(readRow(row({ tags: ["gaming", "knitting"] }))?.tags).toEqual(["gaming"]);
  });

  it("may have no region and no fingerprint, an emoji and accents", () => {
    const text = "Café 👩‍💻 ❤️";
    expect(readRow(row({ region: "", cert_sha256: "", name: text }))?.name).toBe(text);
  });

  it.each<[string, Partial<ListedServer>]>([
    ["not online", { status: "offline" }],
    ["a host that is an URL", { host: "https://games.example" }],
    ["a host with a path", { host: "games.example/admin" }],
    ["no name", { name: "  " }],
    ["a name with nothing to see", { name: "\u200d\ufe0f" }],
    ["a name over the limit", { name: "x".repeat(101) }],
    ["a description over the limit", { description: "x".repeat(301) }],
    ["a line break", { name: "Game\nNight" }],
    ["text that turns around", { name: "Game \u202eNight" }],
    ["stacked accents", { name: "Ga\u0300\u0301\u0302\u0303me" }],
    ["invite only", { registration: "invite" }],
    ["an unknown region", { region: "XX" }],
    ["six tags", { tags: Array(6).fill("gaming") }],
    ["four languages", { languages: ["en", "nl", "de", "fr"] }],
    ["a language that is no code", { languages: ["English"] }],
    ["a fingerprint that is not one", { cert_sha256: "ab:cd" }],
  ])("is left out with %s", (_why, over) => {
    expect(readRow(row(over))).toBeNull();
  });
});

describe("the kept copy", () => {
  it("is used for six hours, also when two callers ask at once", async () => {
    answer(row());
    const [a, b] = await Promise.all([loadServerList(), loadServerList()]);
    expect(a).toHaveLength(1);
    expect(b).toBe(a);
    vi.advanceTimersByTime(6 * 60 * 60 * 1000 - 1);
    await loadServerList();
    expect(serverList).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    answer(row(), row({ host: "b.example:8443" }));
    noteListedCert(row().host, "ab:cd");
    expect(await loadServerList()).toHaveLength(2);
    // A certificate noted from the older copy follows the new one.
    expect(matchesListedCert(row().host, FP)).toBe(true);
  });

  it("stays when a later download fails", async () => {
    answer(row());
    const first = await loadServerList();
    vi.advanceTimersByTime(24 * 60 * 60 * 1000);
    serverList.mockResolvedValueOnce({ ok: false, failure: "unavailable" });
    expect(await loadServerList()).toBe(first);
  });

  it("is missing after a first failure, and the next call tries again", async () => {
    serverList.mockResolvedValueOnce({ ok: false, failure: "unavailable" });
    expect(await loadServerList()).toBeNull();
    answer(row());
    expect(await loadServerList()).toHaveLength(1);
  });

  it("has one row for one server", async () => {
    answer(row(), row({ host: "GAMES.example:8443", name: "Copy" }), row({ name: "" }));
    expect((await loadServerList())?.map((s) => s.name)).toEqual(["Game Night"]);
  });
});

describe("the filters", () => {
  const a = readRow(row())!;
  const b = readRow(
    row({ host: "b.example", name: "Studio", tags: ["music"], languages: ["nl"], region: "NA" }),
  )!;

  it.each([
    [{ text: " CO-OP " }, [a, b]],
    [{ text: "studio" }, [b]],
    [{ tag: "gaming" }, [a]],
    [{ language: "nl" }, [b]],
    [{ region: "NA" }, [b]],
    [{ tag: "gaming", region: "NA" }, []],
  ])("%o", (chosen, expected) => {
    expect(filterServers([a, b], { ...NONE, ...chosen })).toEqual(expected);
  });
});
