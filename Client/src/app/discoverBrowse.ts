/**
 * What the Discover tab (desktop) and the Discover page (Android) share: the list of public servers
 * whose owners asked to be in it, the details of the picked one, and Join.
 *
 * The list is downloaded only when Discover is opened, and only the server the user picks is
 * contacted: checking all of them would show every listed owner this user's address.
 */

import { normalizeHostForCertCompare } from "@lib/net/hostNormalize";
import { noteListedCert, startLook } from "@lib/net/listedCert";
import type { SessionScope } from "@lib/net/sessionScope";
import { onPrefChange } from "@lib/prefs/preferences";
import type { HealthStatus, ServerProfile } from "@lib/presence/profiles";
import type { SimpleProfile } from "../features/connection/ServerPanel";
import {
  createDiscoverDetails,
  type DiscoverDetails,
  type Reach,
} from "../features/discovery/DiscoverDetails";
import { createDiscoverList, type DiscoverList } from "../features/discovery/DiscoverList";
import { SHOW_DISCOVERY_PREF, showDiscovery } from "../features/discovery/discoveryPref";
import type { DiscoverServer } from "../features/discovery/serverList";
import type { checkHealth } from "./serverHealth";

/** Whether `a` and `b` name one server, with or without the default port. */
const sameHost = (a: string, b: string): boolean =>
  normalizeHostForCertCompare(a) === normalizeHostForCertCompare(b);

/** The parts of the connect page that Join uses. */
export interface SignInPage {
  pickServer(
    host: string,
    username?: string,
    autoConnect?: boolean,
    rememberPassword?: boolean,
  ): void;
  /** Turns the form to creating an account, with an empty code when no invite is needed. */
  applyInviteLink(code: string, host?: string): void;
}

export interface DiscoverOptions {
  readonly page: SignInPage;
  getProfiles(): readonly (SimpleProfile & Partial<ServerProfile>)[];
  addServer(name: string, host: string): void;
  readonly checkHealth: typeof checkHealth;
  /** Checks the saved servers again, which may raise a certificate prompt. */
  recheck(): void;
}

/** Discover as the connect page shows it: a tab or a page of its own. */
export interface DiscoverView {
  open(): void;
  /** Back to the saved servers. */
  leave(): void;
  remove(): void;
}

export interface DiscoverMount {
  leave(): void;
  /** Opens Discover, or null while the setting is off. */
  browse(): (() => void) | null;
}

/** Keeps what `build` makes on the page for as long as `owner` lives and the setting is on. */
export function mountDiscovery(
  appEl: HTMLElement,
  owner: SessionScope,
  build: (owner: SessionScope) => DiscoverView | null,
): DiscoverMount {
  if (appEl.querySelector(".connect-page .server-panel") === null) {
    return { leave() {}, browse: () => null };
  }
  let view: DiscoverView | null = null;
  const sync = (): void => {
    if (!owner.isCurrent() || showDiscovery() === (view !== null)) return;
    view?.remove();
    view = view === null ? build(owner.fork()) : null;
  };
  onPrefChange([SHOW_DISCOVERY_PREF], sync, owner.signal);
  sync();
  return {
    leave: () => view?.leave(),
    browse: () => view?.open ?? null,
  };
}

/**
 * Checks picked servers and reports what it finds. A server that is only looked at must not raise
 * the certificate prompt, so a look lasts until the tab is left and its check has ended.
 */
function createLooks(
  owner: SessionScope,
  check: DiscoverOptions["checkHealth"],
  report: (host: string, reach: Reach) => void,
) {
  const looks = new Map<string, { readonly end: () => void; settled: boolean }>();
  let left = true;

  function endSettled(): void {
    if (!left) return;
    for (const [host, look] of looks) {
      if (!look.settled) continue;
      look.end();
      looks.delete(host);
    }
  }

  return {
    start(host: string): void {
      left = false;
      if (looks.get(host)?.settled === false) return;
      let answered = false;
      const end = startLook(host, () => {
        answered = true;
        report(host, { state: "reachable", ms: null });
      });
      const look = { end, settled: false };
      looks.set(host, look);
      const readout = {
        updateHealthStatus(_host: string, health: HealthStatus): void {
          // A certificate nobody trusts yet fails the check, but it did come from the server.
          if (answered) return;
          const { status, latencyMs } = health;
          if (status === "checking" || status === "offline") report(host, { state: status });
          else report(host, { state: "reachable", ms: latencyMs });
        },
        updateCompatibility(): void {},
      };
      void check(readout, host, owner).finally(() => {
        look.settled = true;
        endSettled();
      });
    },
    /** The user goes on with `host`: its certificate prompt may come now. */
    join(host: string): void {
      looks.get(host)?.end();
      looks.delete(host);
    },
    leave(): void {
      left = true;
      endSettled();
    },
  };
}

export interface BrowseHooks {
  /** `byUser` is false when the list itself changed or dropped the picked server. */
  onPicked(server: DiscoverServer | null, byUser: boolean): void;
  /** Join was pressed: show the sign-in form, which it fills next. */
  showForm(): void;
  /** The list was filtered again, with this many filters chosen. */
  onFiltered?(chosen: number): void;
}

export interface Browse {
  readonly list: DiscoverList;
  readonly details: DiscoverDetails;
  /** The user left Discover: what is still being checked may ask about certificates again. */
  leave(): void;
}

export function createBrowse(
  form: Element,
  owner: SessionScope,
  { page, getProfiles, addServer, checkHealth, recheck }: DiscoverOptions,
  hooks: BrowseHooks,
): Browse {
  const { signal } = owner;
  const reached = new Map<string, Reach>();
  let picked: string | null = null;
  const looks = createLooks(owner, checkHealth, (host, reach) => {
    reached.set(host, reach);
    if (host === picked) details.setReach(reach);
  });
  const savedProfile = (host: string): ReturnType<typeof getProfiles>[number] | undefined =>
    getProfiles().find((p) => p.synthetic !== true && sameHost(p.host, host));

  const list = createDiscoverList(
    signal,
    (server, byUser) => {
      picked = server?.host ?? null;
      details.show(server, server !== null && savedProfile(server.host) !== undefined);
      if (server === null) {
        hooks.onPicked(null, byUser);
        return;
      }
      details.setReach(reached.get(server.host) ?? { state: "checking" });
      if (!byUser) return;
      looks.start(server.host);
      hooks.onPicked(server, true);
    },
    hooks.onFiltered,
  );

  const details = createDiscoverDetails(signal, (server) => {
    looks.join(server.host);
    noteListedCert(server.host, server.certSha256);
    hooks.showForm();
    const saved = savedProfile(server.host);
    if (saved === undefined) {
      addServer(server.name, server.host);
      page.pickServer(server.host, undefined, false, false);
      page.applyInviteLink("", server.host);
    } else {
      page.pickServer(saved.host, saved.username, saved.autoConnect, saved.rememberPassword);
      form.querySelector<HTMLElement>(saved.username ? "#password" : "#username")?.focus();
      recheck();
    }
  });

  owner.addCleanup(looks.leave);
  return { list, details, leave: looks.leave };
}
