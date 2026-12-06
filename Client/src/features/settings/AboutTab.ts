/**
 * About tab: the app version, the update check, this version's release notes,
 * the earlier versions and a link to the repository. The notes are the
 * CHANGELOG.md bundled into the build (features/whats-new), so nothing here
 * goes to the network except the update check itself. An offer's own notes
 * come with that check, from the server, and are drawn by `renderUpdateNotes`.
 */

import { createElement, appendChildren, clearChildren, setText } from "@lib/dom";
import { buildSettingsSection } from "./settingsSection";
import { createIcon } from "@lib/icons";
import { createLogger } from "@lib/logger";
import { createDisclosure } from "./status";
import { buildUpdateCheckRow } from "../updates/UpdateCheckRow";
import {
  installInProgressText,
  installStateText,
  isActionableFailure,
  meteredUpdateNote,
} from "../updates/installText";
import { subscribeAvailableUpdate } from "../updates/availableUpdate";
import type { AvailableUpdate } from "../updates/availableUpdate";
import { desktop } from "../../platform/desktop";
import { platformText } from "./helpers";
import { downloadAndInstallUpdate, subscribeToUpdateInstall } from "@lib/net/updater";
import type { UpdateInstallState } from "@lib/net/updater";
import {
  REPO_URL,
  findVersion,
  releaseUrl,
  renderChangelogBody,
  renderUpdateNotes,
} from "../whats-new/changelog";
import type { ChangelogVersion } from "../whats-new/changelog";
import { loadChangelog } from "../whats-new/changelogSource";
import { readAppVersion } from "../whats-new/appVersion";
import { whatsNewText as t } from "../../i18n/whatsNew";

const log = createLogger("AboutTab");

function externalLink(href: string, text: string, className: string): HTMLAnchorElement {
  const a = createElement("a", {
    class: className,
    href,
    target: "_blank",
    rel: "noopener noreferrer",
  });
  a.append(text, " ");
  a.appendChild(createIcon("external-link", 14));
  return a;
}

function buildHistory(versions: readonly ChangelogVersion[]): HTMLDivElement {
  const list = createElement("div", { class: "about-history", "data-testid": "about-history" });
  // The build carries only the stable line's notes; older ones live on GitHub.
  const fullHistory = externalLink(
    `${REPO_URL}/blob/main/CHANGELOG.md`,
    t("about.fullHistory"),
    "about-full-history",
  );
  if (versions.length === 0) {
    list.append(
      createElement("p", { class: "setting-desc" }, t("about.historyEmpty")),
      fullHistory,
    );
    return list;
  }
  for (const entry of versions) {
    const { details } = createDisclosure(t("about.version", { version: entry.version }));
    // Rendered on first open: the full history is long and mostly unread.
    let rendered = false;
    details.addEventListener("toggle", () => {
      if (!details.open || rendered) return;
      rendered = true;
      details.appendChild(renderChangelogBody(entry.body, 3));
    });
    list.appendChild(details);
  }
  list.appendChild(fullHistory);
  return list;
}

/**
 * The offer the update check found, with its own notes: what installing it
 * brings, next to what this version already has. Hidden while there is none.
 */
function buildUpdateCard(signal: AbortSignal, installed: Promise<string | null>): HTMLDivElement {
  const card = createElement("div", { class: "about-update", "data-testid": "about-update" });
  card.hidden = true;
  let offer: AvailableUpdate | null = null;
  let installState: UpdateInstallState = { status: "idle" };
  let current: string | null = null;

  const title = createElement("div", { class: "about-update-title" });
  const desc = createElement("div", { class: "setting-desc" });
  const text = createElement("div", { class: "about-update-text" });
  const meteredNote = createElement("div", {
    class: "setting-desc about-update-metered",
    "data-testid": "about-update-metered",
  });
  meteredNote.hidden = true;
  appendChildren(text, title, desc, meteredNote);
  const installBtn = createElement(
    "button",
    { class: "ac-btn about-update-install", type: "button" },
    t("about.updateNow"),
  );
  const head = createElement("div", { class: "about-update-head" });
  const tile = createElement("div", { class: "about-update-icon" });
  tile.appendChild(createIcon("download", 22));
  appendChildren(head, tile, text, installBtn);
  const notesTitle = createElement("div", { class: "about-update-eyebrow" });
  const notes = createElement("div", {
    class: "about-update-notes",
    tabindex: "0",
    role: "region",
  });
  card.append(head, notes);

  // On a phone Settings covers the whole screen, update banner included, so
  // the card says where an install it started stands: progress, the next
  // step in Android's own screens, or why it failed.
  const renderDesc = (): void => {
    installBtn.disabled = installInProgressText(installState) !== null;
    const failed = isActionableFailure(installState);
    desc.classList.toggle("about-update-failed", failed);
    // Read out once when it fails; progress ticks stay silent here (the
    // banner's live region carries the phase).
    if (failed) desc.setAttribute("role", "alert");
    else desc.removeAttribute("role");
    if (installState.status !== "idle") desc.textContent = installStateText(installState);
    else if (current !== null) desc.textContent = t("about.updateDesc", { current });
    else desc.textContent = t("about.updateDescNoVersion");
    const metered = installState.status === "idle" ? meteredUpdateNote() : null;
    setText(meteredNote, metered ?? "");
    meteredNote.hidden = metered === null;
  };

  const render = (next: AvailableUpdate | null): void => {
    offer = next;
    card.hidden = next === null;
    if (next === null) return;
    title.textContent = t("about.updateTitle", { version: next.version });
    notesTitle.textContent = t("about.updateNotesFor", { version: next.version });
    notes.setAttribute("aria-label", t("about.updateNotesLabel", { version: next.version }));
    clearChildren(notes);
    notes.appendChild(notesTitle);
    notes.appendChild(
      next.body.trim() !== ""
        ? renderUpdateNotes(next.body, 3)
        : externalLink(
            releaseUrl(next.version),
            t("about.updateNotesMissing"),
            "about-notes-missing",
          ),
    );
    renderDesc();
  };

  installBtn.addEventListener(
    "click",
    () => {
      if (offer === null) return;
      void downloadAndInstallUpdate(offer.serverUrl, offer.version).catch((err: unknown) => {
        log.error("Update install failed", { error: String(err) });
      });
    },
    { signal },
  );

  const unsubOffer = subscribeAvailableUpdate(render);
  const unsubInstall = subscribeToUpdateInstall((state) => {
    installState = state;
    renderDesc();
  });
  signal.addEventListener(
    "abort",
    () => {
      unsubOffer();
      unsubInstall();
    },
    { once: true },
  );
  void installed.then((version) => {
    if (version === null || signal.aborted) return;
    current = version;
    renderDesc();
  });
  return card;
}

/** OwnCord's own licence, and the source tree of a released version (dev when unknown). */
const LICENCE_URL = `${REPO_URL}/blob/dev/LICENSE`;
function sourceUrl(version: string | null): string {
  return version !== null && /^\d+\.\d+\.\d+$/.test(version)
    ? `${REPO_URL}/tree/v${version}`
    : `${REPO_URL}/tree/dev`;
}

/**
 * The licence, the source of this version and the third-party notices. The
 * notices are a lazy chunk of their own (thirdPartyNotices.ts), loaded the
 * first time the disclosure opens.
 */
function buildLicenceCard(versionRead: Promise<string | null>): HTMLDivElement {
  const card = createElement("div", { class: "about-header about-licence" });
  const sourceLink = externalLink(sourceUrl(null), t("about.sourceLink"), "about-repo-link");
  void versionRead.then((version) => {
    sourceLink.href = sourceUrl(version);
  });
  const { details } = createDisclosure(t("about.noticesTitle"));
  details.classList.add("about-notices-disclosure");
  const status = createElement("p", { class: "setting-desc" }, t("about.noticesLoading"));
  // Loaded on the first open; a failed load tries again on the next one.
  let loading = false;
  details.addEventListener("toggle", () => {
    if (!details.open || loading) return;
    loading = true;
    status.textContent = t("about.noticesLoading");
    details.appendChild(status);
    import("./thirdPartyNotices")
      .then(async (m) => {
        status.replaceWith(m.renderNotices(await m.loadNotices()));
      })
      .catch((err: unknown) => {
        log.warn("Third-party notices unavailable", { error: String(err) });
        status.textContent = t("about.noticesFailed");
        loading = false;
      });
  });
  appendChildren(
    card,
    createElement("div", { class: "setting-desc" }, t("about.licenceText")),
    externalLink(LICENCE_URL, t("about.licenceLink"), "about-repo-link"),
    sourceLink,
    createElement("div", { class: "setting-desc" }, t("about.noticesDesc")),
    details,
  );
  return card;
}

/** The licence of the Twemoji graphics (features/messaging/content/emojiImage.ts). */
const EMOJI_LICENSE_URL = "https://creativecommons.org/licenses/by/4.0/";

export function buildAboutTab(signal: AbortSignal): HTMLDivElement {
  const section = createElement("div", { class: "settings-pane active about-tab" });

  const header = createElement("div", { class: "about-header" });
  const name = createElement(
    "div",
    { class: "about-name", "data-testid": "about-version" },
    t("about.appNameUnknown"),
  );
  appendChildren(
    header,
    name,
    createElement(
      "div",
      { class: "setting-desc" },
      platformText(t("about.desktop"), t("about.android")),
    ),
    externalLink(REPO_URL, t("about.github"), "about-repo-link"),
    createElement("div", { class: "setting-desc" }, t("about.emojiCredit")),
    externalLink(EMOJI_LICENSE_URL, t("about.emojiLicense"), "about-repo-link"),
  );
  section.appendChild(buildSettingsSection({ label: t("about.appSection"), card: header }).el);

  const versionRead = readAppVersion();
  // The update offer and the check are the desktop updater's; a platform with
  // none (the web build) does not draw them.
  if (desktop.updater.available) {
    header.append(buildUpdateCard(signal, versionRead), buildUpdateCheckRow(signal));
  }

  // Focusable so the keyboard can scroll long notes, as in the What's new window.
  const notes = createElement("div", {
    class: "about-notes",
    "data-testid": "about-notes",
    tabindex: "0",
    role: "region",
    "aria-label": t("about.notesLabel"),
  });
  // The heading becomes "What's new in X" once the notes load; search still
  // finds it by the label it is indexed under.
  const notesSection = buildSettingsSection({
    label: t("about.notesLabel"),
    headingAttrs: { "data-search-label": t("about.notesLabel") },
    card: notes,
  });
  const notesTitle = notesSection.heading;
  const historySection = buildSettingsSection({ label: t("about.history") });
  const history = createElement("div", {});
  historySection.card.appendChild(history);
  const licenceSection = buildSettingsSection({
    label: t("about.licenceSection"),
    card: buildLicenceCard(versionRead),
  });
  appendChildren(section, notesSection.el, historySection.el, licenceSection.el);

  void versionRead.then((version) => {
    if (version !== null && !signal.aborted) name.textContent = t("about.appName", { version });
  });
  void Promise.all([versionRead, loadChangelog()])
    .then(([version, versions]) => {
      if (signal.aborted) return;
      const current = version !== null ? findVersion(versions, version) : null;
      clearChildren(notes);
      if (current !== null) {
        notesTitle.textContent = t("about.notesFor", { version: current.version });
        notes.appendChild(renderChangelogBody(current.body, 3));
      } else {
        notes.appendChild(
          externalLink(
            version !== null ? releaseUrl(version) : `${REPO_URL}/releases`,
            t("about.notesMissing"),
            "about-notes-missing",
          ),
        );
      }
      history.replaceWith(buildHistory(versions.filter((v) => v !== current)));
    })
    .catch((err: unknown) => {
      log.warn("Release notes unavailable", { error: String(err) });
      if (signal.aborted) return;
      historySection.el.hidden = true;
      clearChildren(notes);
      notes.appendChild(externalLink(`${REPO_URL}/releases`, t("about.loadFailed"), ""));
    });

  return section;
}
