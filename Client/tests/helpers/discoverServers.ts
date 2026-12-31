/** Rows of the public server list, for the tests of Discover. */
import type { DiscoverServer } from "../../src/features/discovery/serverList";

export const HOST_A = "a.example:8443";
export const HOST_B = "b.example:8443";
export const FINGERPRINT = Array.from({ length: 32 }, () => "ab").join(":");

export const listedServer = (
  host: string,
  name: string,
  over: Partial<DiscoverServer> = {},
): DiscoverServer => ({
  host,
  name,
  description: "About it.",
  tags: ["gaming"],
  languages: ["en"],
  region: "EU",
  needsApproval: false,
  certSha256: FINGERPRINT,
  protocolEpoch: 2,
  ...over,
});

/** The downloaded list the mocked module below answers with; null when it could not be read. */
type Listed = readonly DiscoverServer[] | null;
export const directory: { servers: Listed | Promise<Listed> } = { servers: [] };

type ServerListModule = typeof import("../../src/features/discovery/serverList");
export const serverListMock = async (original: () => Promise<unknown>) => ({
  ...((await original()) as ServerListModule),
  loadServerList: () => Promise.resolve(directory.servers),
});
