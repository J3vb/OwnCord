/** Account tab: status selector, signed-in sessions, data retention and account deletion. */

import { createElement, appendChildren, setText, focusIsOurs } from "@lib/dom";
import { Disposable } from "@lib/disposable";
import type { UserStatus } from "@lib/types";
import { errorText } from "@lib/api";
import { loadUserStatus, onUserStatusChange, saveUserStatus } from "@lib/presence/userStatus";
import { showToast } from "@lib/ui/toast";
import type { SettingsOverlayOptions } from "./SettingsOverlay";
import { platformText, outcomeEl } from "./helpers";
import { createStatusRow, createRevealToggle, setStatusIcon, createDisclosure } from "./status";
import { accountText as t } from "../../i18n/account";
import { buildSessionRow, buildApiTokensBlock } from "./AccountDevices";
import { createLogger } from "@lib/logger";
import { buildSettingsSection } from "./settingsSection";

const log = createLogger("AccountTab");

// ---------------------------------------------------------------------------
// Status selector builder
// ---------------------------------------------------------------------------

const STATUS_OPTIONS: readonly { readonly value: UserStatus; readonly label: string }[] = [
  { value: "online", label: t("status.online") },
  { value: "idle", label: t("status.idle") },
  { value: "dnd", label: t("status.dnd") },
  // Its own status now, not "offline" relabeled: the server stores it as
  // chosen, shows everyone else offline, and honours it across reconnects.
  { value: "invisible", label: t("status.invisible") },
];

/** One labelled select; only Do Not Disturb's side effect needs saying. */
export function buildStatusSelector(
  options: SettingsOverlayOptions,
  signal: AbortSignal,
): HTMLElement {
  const { el, card } = buildSettingsSection({ label: t("status.sectionTitle") });
  const row = createElement("div", { class: "setting-row" });
  const info = createElement("div", {});
  appendChildren(
    info,
    createElement("label", { class: "setting-label", for: "status-select" }, t("status.showMeAs")),
    createElement(
      "div",
      { class: "setting-desc" },
      platformText(t("status.hint"), t("status.hint.android")),
    ),
  );
  const select = createElement("select", {
    class: "settings-select",
    id: "status-select",
    "data-testid": "status-select",
  });
  for (const opt of STATUS_OPTIONS) {
    select.appendChild(createElement("option", { value: opt.value }, opt.label));
  }
  select.value = loadUserStatus();
  // The tray, a timed status and auto-idle change it while Settings is open.
  onUserStatusChange(
    (status) => {
      select.value = status;
    },
    { signal },
  );
  select.addEventListener(
    "change",
    () => {
      const status = select.value as UserStatus;
      saveUserStatus(status);
      options.onStatusChange(status);
    },
    { signal },
  );
  appendChildren(row, info, select);
  card.appendChild(row);
  return el;
}

// ---------------------------------------------------------------------------
// Devices (sessions) section
// ---------------------------------------------------------------------------

/** Asks a devices section for a fresh listing, superseding one in flight. */
const SESSIONS_RELOAD = "sessions-reload";

/** Show the signed-in devices list (the sign-in alert's Review devices): open
 *  it, list it afresh when `reload`, bring it into view and focus its toggle. */
export function revealSessions(root: ParentNode, reload: boolean): void {
  const toggle = root.querySelector<HTMLButtonElement>("[data-testid='sessions-manage']");
  if (toggle === null) return;
  if (toggle.getAttribute("aria-expanded") !== "true") toggle.click();
  const row = toggle.closest("li");
  if (reload) row?.dispatchEvent(new Event(SESSIONS_RELOAD));
  row?.scrollIntoView?.({ block: "start" });
  toggle.focus();
}

/** A button for a QR code sign-in, shown once the server says it can; `open` loads its screens. */
function buildCodeButton(
  label: string,
  testId: string,
  supported: Promise<boolean>,
  signal: AbortSignal,
  open: (container: Element | undefined) => Promise<void>,
): HTMLButtonElement {
  const button = createElement(
    "button",
    { class: "ac-btn", type: "button", style: "margin:12px 0", "data-testid": testId },
    label,
  );
  button.hidden = true;
  supported.then(
    (yes) => {
      button.hidden = !yes;
    },
    (err: unknown) => log.debug("Could not ask the server about QR sign-in", err),
  );
  button.addEventListener(
    "click",
    () => {
      button.disabled = true;
      open(button.closest(".settings-overlay") ?? undefined)
        .catch((err: unknown) => {
          log.warn("QR sign-in failed to load", err);
          showToast(t("devices.codeFailed"), "error");
        })
        .finally(() => {
          button.disabled = false;
        });
    },
    { signal },
  );
  return button;
}

/** "Add a phone" on a computer, "Scan QR code" in the phone app. */
function buildCodeButtons(
  { addPhone, scanCode }: SettingsOverlayOptions,
  signal: AbortSignal,
  onAdded: () => void,
): HTMLButtonElement[] {
  const buttons: HTMLButtonElement[] = [];
  if (addPhone !== undefined) {
    buttons.push(
      buildCodeButton(
        t("devices.addPhone"),
        "add-phone",
        addPhone.supported(),
        signal,
        async (container) => {
          const { openAddPhoneDialog } = await import("../device-sign-in/addPhoneDialog");
          if (!signal.aborted) openAddPhoneDialog({ source: addPhone, signal, onAdded, container });
        },
      ),
    );
  }
  if (scanCode !== undefined) {
    buttons.push(
      buildCodeButton(
        t("devices.scanCode"),
        "scan-code",
        scanCode.supported(),
        signal,
        async (container) => {
          const { openApproveComputer } = await import("../device-sign-in/approveComputerDialog");
          if (!signal.aborted)
            openApproveComputer({ source: scanCode, signal, onAdded, container });
        },
      ),
    );
  }
  return buttons;
}

export function buildSessionsSection(
  options: SettingsOverlayOptions,
  signal: AbortSignal,
  tokensChanged?: EventTarget,
  sessionsChanged?: EventTarget,
): HTMLLIElement {
  const { row, icon, result, body } = createStatusRow(
    t("devices.sectionTitle"),
    "sessions-section",
  );
  const panel = createElement("div", {});
  row.insertBefore(createRevealToggle(t("devices.manage"), panel, signal, "sessions-manage"), body);
  body.appendChild(panel);
  const description = createElement("div", { class: "setting-desc" }, t("devices.description"));
  const list = createElement("div", { class: "session-list", "data-testid": "sessions-list" });
  const status = createElement(
    "div",
    { style: "color:var(--text-muted);font-size:13px" },
    t("devices.loading"),
  );

  const recount = (): void => {
    setText(result, t("devices.count", { count: list.childElementCount }));
  };

  // Each listing's rows listen on their own signal: a listener registered with the
  // section's signal would keep every replaced row alive until the tab closes.
  let rows = new Disposable();
  signal.addEventListener("abort", () => rows.destroy(), { once: true });

  /** Only the latest listing is applied: an older reply that lands late is dropped. */
  let latest = 0;
  function load(): void {
    const request = ++latest;
    list.replaceChildren(status);
    setText(status, t("devices.loading"));
    setText(result, t("devices.loading"));
    setStatusIcon(icon, "pending");
    void options
      .onListSessions()
      .then((sessions) => {
        if (signal.aborted || request !== latest) return;
        rows.destroy();
        rows = new Disposable();
        const rowSignal = rows.signal;
        list.replaceChildren(
          ...sessions.map((s) => buildSessionRow(s, options, rowSignal, recount)),
        );
        recount();
        setStatusIcon(icon, "ok");
      })
      .catch((err: unknown) => {
        if (signal.aborted || request !== latest) return;
        log.warn("Failed to list sessions", err);
        setText(status, t("devices.loadFailed"));
        setText(result, t("devices.loadFailed"));
        setStatusIcon(icon, "warn");
      });
  }

  sessionsChanged?.addEventListener("change", load, { signal });
  row.addEventListener(SESSIONS_RELOAD, load, { signal });

  const revokeAllBtn = createElement(
    "button",
    {
      class: "ac-btn secondary destructive",
      style: "margin-top:12px",
      "data-testid": "sessions-revoke-all",
    },
    t("devices.signOutEverywhere"),
  );
  const confirmArea = createElement("div", {
    style: "display:none;margin-top:12px",
    "data-testid": "sessions-revoke-all-confirm-area",
  });
  const warning = createElement(
    "div",
    { style: "color:var(--text-danger);font-size:13px;margin-bottom:12px;line-height:1.4" },
    t("devices.signOutEverywhereWarning"),
  );
  const errorEl = outcomeEl("error");
  errorEl.style.marginBottom = "8px";
  const btnRow = createElement("div", { style: "display:flex;gap:8px" });
  const confirmBtn = createElement(
    "button",
    { class: "ac-btn account-delete-btn", "data-testid": "sessions-revoke-all-confirm" },
    t("devices.signOutEverywhere"),
  );
  const cancelBtn = createElement("button", { class: "ac-btn secondary" }, t("recovery.cancel"));
  appendChildren(btnRow, confirmBtn, cancelBtn);
  appendChildren(confirmArea, warning, errorEl, btnRow);

  const closeConfirm = (): void => {
    confirmArea.style.display = "none";
    revokeAllBtn.style.display = "";
    setText(errorEl, "");
    if (focusIsOurs(confirmArea)) revokeAllBtn.focus();
  };
  revokeAllBtn.addEventListener(
    "click",
    () => {
      revokeAllBtn.style.display = "none";
      confirmArea.style.display = "block";
      cancelBtn.focus();
    },
    { signal },
  );
  cancelBtn.addEventListener("click", closeConfirm, { signal });
  confirmBtn.addEventListener(
    "click",
    () => {
      confirmBtn.disabled = true;
      setText(errorEl, "");
      void options
        .onRevokeAllSessions()
        .then((revoked) => {
          // A revoked current session is handled by the page: auth is
          // cleared and the app leaves. Otherwise refresh what is left.
          if (revoked.current_session_revoked || signal.aborted) return;
          closeConfirm();
          load();
        })
        .catch((err: unknown) => {
          setText(errorEl, errorText(err, t("devices.signOutEverywhereFailed")));
          confirmBtn.disabled = false;
          if (focusIsOurs(confirmBtn)) confirmBtn.focus();
        })
        .finally(() => {
          confirmBtn.disabled = false;
        });
    },
    { signal },
  );

  panel.append(
    description,
    ...buildCodeButtons(options, signal, load),
    list,
    revokeAllBtn,
    confirmArea,
  );
  const tokensBlock = buildApiTokensBlock(options, signal, tokensChanged);
  if (tokensBlock !== null) {
    tokensBlock.style.marginTop = "16px";
    panel.appendChild(tokensBlock);
  }
  load();
  return row;
}

// ---------------------------------------------------------------------------
// Message retention
// ---------------------------------------------------------------------------

/** The server-default retention window, when the server reported one. */
export function buildRetentionSection(notice: string): HTMLElement {
  const { el, card } = buildSettingsSection({
    label: t("retention.sectionTitle"),
    attrs: { "data-testid": "account-retention" },
  });
  card.appendChild(
    createElement("div", { style: "color:var(--text-muted);font-size:13px" }, notice),
  );
  return el;
}

// ---------------------------------------------------------------------------
// Delete account (danger zone) builder
// ---------------------------------------------------------------------------

export function buildDeleteAccountSection(
  options: SettingsOverlayOptions,
  signal: AbortSignal,
): HTMLDetailsElement {
  // Rarely needed and irreversible: behind a closed disclosure, last.
  const { details: wrapper } = createDisclosure(t("delete.sectionTitle"));
  wrapper.classList.add("danger-zone");

  const description = createElement(
    "div",
    {
      style: "color:var(--text-muted);font-size:13px;margin-bottom:12px",
    },
    t("delete.description"),
  );

  const deleteBtn = createElement(
    "button",
    {
      class: "ac-btn secondary destructive",
      "data-testid": "delete-account-trigger",
    },
    t("delete.button"),
  );

  // Inline confirmation area (hidden by default)
  const confirmArea = createElement("div", {
    class: "account-delete-confirm",
    style: "display:none",
    "data-testid": "delete-account-confirm-area",
  });

  const warningText = createElement(
    "div",
    {
      style: "color:var(--text-danger);font-size:13px;margin-bottom:12px;line-height:1.4",
    },
    // No retention window here. Erasure hard-deletes
    // the account's messages and attachments at once (Server/db/erasure.go),
    // so a "kept N days" line would imply a grace period that does not exist.
    t("delete.warning"),
  );

  const passwordLabel = createElement(
    "label",
    { class: "form-label", for: "delete-account-password" },
    // Same text as the placeholder, so the field's accessible name is
    // unchanged by gaining a real <label>.
    t("totp.passwordPlaceholder"),
  );
  const passwordInput = createElement("input", {
    class: "form-input",
    type: "password",
    id: "delete-account-password",
    placeholder: t("totp.passwordPlaceholder"),
    style: "margin:4px 0 12px",
    "data-testid": "delete-account-password",
    "aria-describedby": "delete-account-error",
  });

  const errorEl = outcomeEl("error", "delete-account-error");
  errorEl.id = "delete-account-error";
  errorEl.style.marginBottom = "8px";

  const btnRow = createElement("div", { style: "display:flex;gap:8px" });
  const confirmBtn = createElement(
    "button",
    {
      class: "ac-btn account-delete-btn",
      "data-testid": "delete-account-confirm",
    },
    t("delete.confirm"),
  );
  const cancelBtn = createElement("button", { class: "ac-btn secondary" }, t("recovery.cancel"));

  appendChildren(btnRow, confirmBtn, cancelBtn);
  appendChildren(confirmArea, warningText, passwordLabel, passwordInput, errorEl, btnRow);

  // Show confirmation area
  deleteBtn.addEventListener(
    "click",
    () => {
      deleteBtn.style.display = "none";
      confirmArea.style.display = "block";
      passwordInput.value = "";
      setText(errorEl, "");
      passwordInput.focus();
    },
    { signal },
  );

  // Cancel — hide confirmation
  cancelBtn.addEventListener(
    "click",
    () => {
      confirmArea.style.display = "none";
      deleteBtn.style.display = "";
      passwordInput.value = "";
      setText(errorEl, "");
      if (focusIsOurs(confirmArea)) deleteBtn.focus();
    },
    { signal },
  );

  // Confirm delete
  confirmBtn.addEventListener(
    "click",
    () => {
      const pw = passwordInput.value;
      if (pw.length === 0) {
        setText(errorEl, t("password.required"));
        return;
      }
      setText(errorEl, "");
      confirmBtn.disabled = true;
      setText(confirmBtn, t("delete.deleting"));

      void options
        .onDeleteAccount(pw)
        .then(() => {
          // Success — cleanup is handled by the callback (clears auth, navigates away)
        })
        .catch((err: unknown) => {
          setText(errorEl, errorText(err, t("delete.failed")));
          confirmBtn.disabled = false;
          setText(confirmBtn, t("delete.confirm"));
          if (focusIsOurs(confirmBtn)) confirmBtn.focus();
        });
    },
    { signal },
  );

  appendChildren(wrapper, description, deleteBtn, confirmArea);
  return wrapper;
}
