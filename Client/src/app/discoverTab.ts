/**
 * The Discover tab beside "My servers" on the desktop connect page: a public list of servers whose
 * owners asked to be in it. Loaded by the connect route in its own chunk.
 *
 * The list is downloaded only when the tab is opened, and only the server the user picks is
 * contacted: checking all of them would show every listed owner this user's address.
 */

import { createElement } from "@lib/dom";
import { normalizeHostForCertCompare } from "@lib/net/hostNormalize";
import { noteListedCert, startLook } from "@lib/net/listedCert";
import type { SessionScope } from "@lib/net/sessionScope";
import { onPrefChange } from "@lib/prefs/preferences";
import type { HealthStatus, ServerProfile } from "@lib/presence/profiles";
import type { SimpleProfile } from "../features/connection/ServerPanel";
import { createDiscoverDetails, type Reach } from "../features/discovery/DiscoverDetails";
import { createDiscoverList } from "../features/discovery/DiscoverList";
import { SHOW_DISCOVERY_PREF, showDiscovery } from "../features/discovery/discoveryPref";
import { discoverText as t } from "../i18n/discover";
import type { checkHealth } from "./serverHealth";

const TABS = ["mine", "discover"] as const;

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

export interface DiscoverTabOptions {
  readonly page: SignInPage;
  getProfiles(): readonly (SimpleProfile & Partial<ServerProfile>)[];
  addServer(name: string, host: string): void;
  readonly checkHealth: typeof checkHealth;
  /** Checks the saved servers again, which may raise a certificate prompt. */
  recheck(): void;
}

interface Tab {
  /** Back to "My servers". */
  leave(): void;
  remove(): void;
}

/** Mounts the tab for as long as `owner` lives and the setting is on; returns "back to My servers". */
export function mountDiscoverTab(
  appEl: HTMLElement,
  owner: SessionScope,
  options: DiscoverTabOptions,
): () => void {
  if (appEl.querySelector(".connect-page .server-panel") === null) return () => {};
  let tab: Tab | null = null;
  const sync = (): void => {
    if (!owner.isCurrent() || showDiscovery() === (tab !== null)) return;
    tab?.remove();
    tab = tab === null ? buildTab(appEl, owner.fork(), options) : null;
  };
  onPrefChange([SHOW_DISCOVERY_PREF], sync, owner.signal);
  sync();
  return () => tab?.leave();
}

/**
 * Checks picked servers and reports what it finds. A server that is only looked at must not raise
 * the certificate prompt, so a look lasts until the tab is left and its check has ended.
 */
function createLooks(
  owner: SessionScope,
  check: DiscoverTabOptions["checkHealth"],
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

function buildTab(
  appEl: HTMLElement,
  owner: SessionScope,
  { page, getProfiles, addServer, checkHealth, recheck }: DiscoverTabOptions,
): Tab | null {
  const root = appEl.querySelector(".connect-page");
  const panel = root?.querySelector(".server-panel");
  const header = panel?.querySelector(".server-panel-header");
  const mine = panel?.querySelector(".server-list");
  const form = root?.querySelector(".form-panel");
  if (!root || !panel || !header || !mine || !form) return null;
  const { signal } = owner;

  const reached = new Map<string, Reach>();
  let picked: string | null = null;
  const looks = createLooks(owner, checkHealth, (host, reach) => {
    reached.set(host, reach);
    if (host === picked) details.setReach(reach);
  });
  const savedProfile = (host: string): ReturnType<typeof getProfiles>[number] | undefined =>
    getProfiles().find((p) => p.synthetic !== true && sameHost(p.host, host));

  const list = createDiscoverList(signal, (server, byUser) => {
    picked = server?.host ?? null;
    details.show(server, server !== null && savedProfile(server.host) !== undefined);
    if (server === null) return;
    details.setReach(reached.get(server.host) ?? { state: "checking" });
    if (!byUser) return;
    looks.start(server.host);
    // Stacked (a narrow window), the details are below the list.
    details.element.scrollIntoView?.({ block: "nearest" });
  });

  const details = createDiscoverDetails(signal, (server) => {
    looks.join(server.host);
    noteListedCert(server.host, server.certSha256);
    choose(0);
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

  const tablist = createElement("div", {
    class: "discover-tabs",
    role: "tablist",
    "aria-label": t("tabs.label"),
  });
  const panels = [mine, list.element];
  const tabs = TABS.map((name) =>
    createElement(
      "button",
      {
        type: "button",
        class: "discover-tab",
        role: "tab",
        id: `server-tab-${name}`,
        "aria-controls": name === "mine" ? "server-list" : "discover-list",
      },
      // i18n-exempt: catalog key assembled from the tab
      t(`tabs.${name}`),
    ),
  );
  tablist.append(...tabs);
  list.element.id = "discover-list";
  panels.forEach((el, i) => {
    el.setAttribute("role", "tabpanel");
    el.setAttribute("aria-labelledby", tabs[i]!.id);
  });

  function choose(index: number): void {
    tabs.forEach((tab, i) => {
      tab.setAttribute("aria-selected", String(i === index));
      tab.tabIndex = i === index ? 0 : -1;
    });
    root!.classList.toggle("discovering", index === 1);
    if (index === 1) list.load();
    else looks.leave();
  }
  tabs.forEach((tab, i) => tab.addEventListener("click", () => choose(i), { signal }));
  tablist.addEventListener(
    "keydown",
    (e) => {
      const other = tabs[0]!.tabIndex === 0 ? 1 : 0;
      const to = { ArrowLeft: other, ArrowRight: other, Home: 0, End: 1 }[e.key];
      if (to === undefined) return;
      e.preventDefault();
      choose(to);
      tabs[to]!.focus();
    },
    { signal },
  );

  header.prepend(tablist);
  root.classList.add("has-discover");
  panel.append(list.element);
  form.append(details.element);
  choose(0);
  owner.addCleanup(looks.leave);

  return {
    leave: () => choose(0),
    remove(): void {
      choose(0);
      owner.dispose();
      root.classList.remove("has-discover");
      for (const el of [tablist, list.element, details.element]) el.remove();
      mine.removeAttribute("role");
      mine.removeAttribute("aria-labelledby");
    },
  };
}
