/** The right side of Discover: everything known about the picked server, and Join. */

import { createElement } from "@lib/dom";
import { deriveCompatibility } from "@lib/presence/profiles";
import { markSensitive } from "@lib/prefs/streamerMode";
import { PROTOCOL_EPOCH } from "@lib/protocolTypes";
import { discoverText as t } from "../../i18n/discover";
import { externalLink, serverTile } from "./DiscoverList";
import { languageName, regionName, tagName } from "./labels";
import { DIRECTORY_URL, type DiscoverServer } from "./serverList";

/** What this client found when it looked at the server itself; `ms` once it is trusted. */
export type Reach =
  | { readonly state: "checking" | "offline" }
  | { readonly state: "reachable"; readonly ms: number | null };

export interface DiscoverDetails {
  readonly element: HTMLElement;
  /** Show `server`; null shows the hint to pick one. */
  show(server: DiscoverServer | null, saved: boolean): void;
  setReach(reach: Reach): void;
}

function reachText(reach: Reach): string {
  // i18n-exempt: catalog key assembled from the state
  if (reach.state !== "reachable") return t(`status.${reach.state}`);
  return reach.ms === null ? t("status.reachable") : t("status.ping", { ms: reach.ms });
}

export function createDiscoverDetails(
  signal: AbortSignal,
  onJoin: (server: DiscoverServer) => void,
): DiscoverDetails {
  const element = createElement("section", {
    class: "discover-details",
    "data-testid": "discover-details",
  });
  const status = createElement("dd", { class: "discover-status", role: "status" });
  let current: DiscoverServer | null = null;

  function facts(server: DiscoverServer): HTMLElement {
    const list = createElement("dl", { class: "discover-facts" });
    const add = (label: string, value: HTMLElement | string): void => {
      if (value === "") return;
      list.append(
        createElement("dt", {}, label),
        typeof value === "string" ? createElement("dd", {}, value) : value,
      );
    };
    const address = createElement("dd", { class: "discover-address" });
    address.append(markSensitive(createElement("span", {}, server.host)));
    add(t("details.status"), status);
    add(t("details.address"), address);
    add(
      t("details.signUp"),
      t(server.needsApproval ? "details.signUp.approval" : "details.signUp.open"),
    );
    add(t("details.languages"), server.languages.map(languageName).join(", "));
    add(t("details.region"), server.region === "" ? "" : regionName(server.region));
    add(t("details.tags"), server.tags.map(tagName).join(", "));
    return list;
  }

  function show(server: DiscoverServer | null, saved: boolean): void {
    current = server;
    if (server === null) {
      element.replaceChildren(createElement("p", { class: "discover-message" }, t("details.none")));
      return;
    }
    const fit = deriveCompatibility(server.protocolEpoch, PROTOCOL_EPOCH);
    const report = `${DIRECTORY_URL}/issues/new?template=report.yml&host=${encodeURIComponent(server.host)}`;
    element.replaceChildren(
      serverTile(server.name),
      createElement("h2", { class: "discover-title" }, server.name),
      createElement("p", { class: "discover-about" }, server.description),
      facts(server),
      ...(fit === "client-older" || fit === "server-older"
        ? [
            createElement(
              "p",
              { class: "discover-warning" },
              t(fit === "client-older" ? "details.clientOlder" : "details.serverOlder"),
            ),
          ]
        : []),
      createElement("p", { class: "discover-warning" }, t("details.warning")),
      createElement(
        "button",
        { type: "button", class: "btn-primary discover-join", "data-testid": "discover-join" },
        t(saved ? "details.saved" : "details.join", { name: server.name }),
      ),
      externalLink(report, t("details.report")),
    );
  }

  element.addEventListener(
    "click",
    (e) => {
      if (current !== null && (e.target as Element).closest(".discover-join")) onJoin(current);
    },
    { signal },
  );
  show(null, false);
  return {
    element,
    show,
    setReach(reach) {
      status.textContent = reachText(reach);
      status.dataset.reach = reach.state;
    },
  };
}
