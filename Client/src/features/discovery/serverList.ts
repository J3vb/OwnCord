/**
 * The public server list: one file in J3vb/OwnCord-Directory, read as a whole and filtered here, so
 * no listed server and no search text leaves the device. The list is other people's text: every
 * value is checked again and a row that breaks a rule is left out.
 */

import { isValidHost } from "@lib/net/hostValidation";
import { normalizeHostForCertCompare } from "@lib/net/hostNormalize";
import { renewListedCerts } from "@lib/net/listedCert";
import { registerSessionReset } from "@lib/net/sessionRegistry";
import { desktop } from "../../platform/desktop";
import type { ListedServer } from "../../platform/contracts/externalContent";

export const DIRECTORY_URL = "https://github.com/J3vb/OwnCord-Directory";
const LIST_URL = "https://raw.githubusercontent.com/J3vb/OwnCord-Directory/main/servers.json";
const FRESH_MS = 6 * 60 * 60 * 1000;

export const TAGS = [
  "gaming",
  "community",
  "friends",
  "roleplay",
  "esports",
  "streaming",
  "music",
  "art",
  "movies-tv",
  "anime",
  "books",
  "technology",
  "programming",
  "science",
  "education",
  "language-learning",
  "sports",
  "hobbies",
] as const;
export const REGIONS = ["EU", "NA", "SA", "AS", "OC", "AF"] as const;
export type Tag = (typeof TAGS)[number];
export type Region = (typeof REGIONS)[number];

export interface DiscoverServer {
  readonly host: string;
  readonly name: string;
  readonly description: string;
  readonly tags: readonly Tag[];
  readonly languages: readonly string[];
  readonly region: Region | "";
  readonly needsApproval: boolean;
  /** Lowercase colon-hex SHA-256, or "" when the list has none. */
  readonly certSha256: string;
  readonly protocolEpoch: number;
}

export interface DiscoverFilter {
  readonly text: string;
  readonly tag: string;
  readonly language: string;
  readonly region: string;
}

const FINGERPRINT = /^[0-9a-f]{2}(?::[0-9a-f]{2}){31}$/;
/** Control characters, line breaks, and characters that draw nothing or reorder the text. */
const UNSEEN =
  /[\p{Cc}\p{Cs}\p{Zl}\p{Zp}\u115f\u1160\u3164\uffa0]|\u034f|[\u180b-\u180f]|[\u{e0100}-\u{e01ef}]|(?!\u200d)\p{Cf}/u;
const STACKED_ACCENTS = /(?:(?!\p{Variation_Selector})[\p{Mn}\p{Me}]){3}/u;

function isPlainText(text: string, max: number): boolean {
  return (
    /[\p{L}\p{N}\p{P}\p{S}]/u.test(text) &&
    [...text].length <= max &&
    !UNSEEN.test(text) &&
    !STACKED_ACCENTS.test(text)
  );
}

const within = <T extends string>(values: readonly T[], value: string): value is T =>
  (values as readonly string[]).includes(value);

/** `row` as this client shows it, or null when a value breaks the list's rules or it is not up. */
export function readRow(row: ListedServer): DiscoverServer | null {
  const { host, tags, languages, region, registration } = row;
  const open = registration === "open";
  if (
    row.status !== "online" ||
    !isValidHost(host) ||
    !isPlainText(row.name, 100) ||
    !isPlainText(row.description, 300) ||
    !(open || registration === "approval") ||
    !(region === "" || within(REGIONS, region)) ||
    tags.length > 5 ||
    languages.length > 3 ||
    !languages.every((l) => /^[a-z]{2}$/.test(l)) ||
    !(row.cert_sha256 === "" || FINGERPRINT.test(row.cert_sha256))
  )
    return null;
  return {
    host: host.toLowerCase(),
    name: row.name,
    description: row.description,
    // A tag this version does not know yet is only not shown.
    tags: tags.filter((tag) => within(TAGS, tag)),
    languages,
    region,
    needsApproval: !open,
    certSha256: row.cert_sha256,
    protocolEpoch: row.protocol_epoch,
  };
}

let cached: { readonly at: number; readonly servers: readonly DiscoverServer[] } | null = null;
let loading: Promise<readonly DiscoverServer[] | null> | null = null;
void registerSessionReset("discovery:serverList", () => {
  cached = null;
  loading = null;
}); // app-lifetime

async function download(): Promise<readonly DiscoverServer[] | null> {
  const answer = await desktop.externalContent.serverList(LIST_URL);
  if (!answer.ok) return cached?.servers ?? null;
  const byHost = new Map<string, DiscoverServer>();
  for (const row of answer.value) {
    const server = readRow(row);
    const key = server === null ? "" : normalizeHostForCertCompare(server.host);
    if (server !== null && !byHost.has(key)) byHost.set(key, server);
  }
  renewListedCerts((host) => byHost.get(host)?.certSha256);
  cached = { at: Date.now(), servers: [...byHost.values()] };
  return cached.servers;
}

/** The servers that can be joined; null when the list could not be read and none is kept. */
export function loadServerList(): Promise<readonly DiscoverServer[] | null> {
  const age = cached === null ? Infinity : Date.now() - cached.at;
  if (cached !== null && age >= 0 && age < FRESH_MS) return Promise.resolve(cached.servers);
  loading ??= download().finally(() => {
    loading = null;
  });
  return loading;
}

/** The servers that match every chosen filter; the text is looked for in the name and description. */
export function filterServers(
  servers: readonly DiscoverServer[],
  filter: DiscoverFilter,
): readonly DiscoverServer[] {
  const text = filter.text.trim().toLowerCase();
  return servers.filter(
    (s) =>
      (filter.tag === "" || within(s.tags, filter.tag)) &&
      (filter.language === "" || s.languages.includes(filter.language)) &&
      (filter.region === "" || s.region === filter.region) &&
      (text === "" || `${s.name}\n${s.description}`.toLowerCase().includes(text)),
  );
}
