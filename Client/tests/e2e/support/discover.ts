/** The public server list as the Discover specs see it, and the start of the sign-in page with it. */
import type { Page } from "@playwright/test";
import { buildTauriMockScript, BASE_SESSION_ROUTES, healthReply } from "../helpers";

export const LISTED = "games.example:8443";
export const FINGERPRINT = Array.from({ length: 32 }, (_, i) => (i + 16).toString(16)).join(":");

const listed = (host: string, name: string, extra: Record<string, unknown> = {}) => ({
  host,
  name,
  description: "Weekly co-op nights and a relaxed voice channel.",
  tags: ["gaming", "friends"],
  languages: ["en"],
  region: "EU",
  registration: "open",
  cert_sha256: FINGERPRINT,
  protocol_epoch: 2,
  status: "online",
  ...extra,
});

export const SERVERS = [
  listed(LISTED, "Game Night"),
  listed("music.example:8443", "Studio Corner", {
    description: "Producers and DJs who share work in progress.",
    tags: ["music"],
    languages: ["nl", "en"],
    region: "NA",
    registration: "approval",
  }),
  listed("down.example:8443", "Not running", { status: "offline" }),
];

/** Counts the servers this client opens a tunnel to, and gives each one its own route. */
function recordTunnels(): void {
  const w = window as unknown as {
    __tunnels: string[];
    __TAURI_INTERNALS__: { invoke: (cmd: string, args?: { remoteHost?: string }) => unknown };
  };
  w.__tunnels = [];
  const inner = w.__TAURI_INTERNALS__.invoke;
  w.__TAURI_INTERNALS__.invoke = (cmd, args) => {
    if (cmd !== "start_http_proxy") return inner(cmd, args);
    const host = args?.remoteHost ?? "";
    w.__tunnels.push(host);
    return Promise.resolve({ port: 45123, token: `t-${host.replace(/\W/g, "-")}` });
  };
}

/** The servers this client opened a tunnel to. */
export const tunnels = (page: Page): Promise<string[]> =>
  page.evaluate(() => (window as unknown as { __tunnels: string[] }).__tunnels);

export async function openSignIn(
  page: Page,
  serverList: Record<string, unknown>[] | string = SERVERS,
): Promise<void> {
  await page.addInitScript(
    buildTauriMockScript({
      httpRoutes: [
        ...BASE_SESSION_ROUTES,
        { pattern: "/api/v1/health", status: 200, body: healthReply({ online_users: 6 }) },
      ],
      simulateWsFlow: true,
      wrappers: [recordTunnels],
      externalContent: { serverList },
    }),
  );
  await page.goto("/");
}
