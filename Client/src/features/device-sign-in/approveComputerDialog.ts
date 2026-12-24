/**
 * Signing a computer in from this phone: scan the code on the computer's sign-in screen, see
 * which device asks, and type the number it shows.
 */

import { errorText } from "@lib/api";
import { Disposable } from "@lib/disposable";
import { createElement, setText } from "@lib/dom";
import { deviceLabel } from "@lib/net/deviceLabel";
import { normalizeHostForCertCompare } from "@lib/net/hostNormalize";
import { isImeCommit } from "@lib/text/ime";
import type { DeviceCodeRequest } from "@lib/types";
import { createModal } from "@lib/ui/modalFactory";
import { accountText } from "../../i18n/account";
import { deviceSignInText as t } from "../../i18n/deviceSignIn";
import { openScanDialog } from "./scanDialog";
import {
  aroundAddress,
  dialogFrame,
  parseSignInCode,
  POLL_MS,
  pollFailure,
  repeat,
  retryDelay,
  type ScannedCode,
} from "./signInCode";

/** What the screens ask of the signed-in session. */
export interface ApproveComputerSource {
  /** Whether this server can do it. */
  supported(): Promise<boolean>;
  account(): { readonly host: string; readonly username: string };
  scan(code: string): Promise<DeviceCodeRequest>;
  get(id: string): Promise<DeviceCodeRequest>;
  approve(id: string, number: string): Promise<void>;
  cancel(id: string): Promise<void>;
}

export interface ApproveComputerOptions {
  readonly source: ApproveComputerSource;
  /** Closes the screens with their owner. */
  readonly signal: AbortSignal;
  readonly container?: Element;
  /** A computer was signed in, so the list of devices changed. */
  readonly onAdded: () => void;
}

export function openApproveComputer(options: ApproveComputerOptions): void {
  openScanDialog({
    signal: options.signal,
    container: options.container,
    onText(text) {
      const code = parseSignInCode(text);
      if (code === null) return t("scan.other");
      if (code === "newer") return t("scan.newer");
      if (code.kind !== "ok") return t("approve.wrongCode");
      return () => openApproveDialog(options, code);
    },
  });
}

const TITLE_ID = "approve-computer-title";

function openApproveDialog(options: ApproveComputerOptions, code: ScannedCode): void {
  const { source } = options;
  const account = source.account();
  const life = new Disposable();

  const content = createElement("div", {});
  const { header, body, stage } = dialogFrame(TITLE_ID, t("approve.title"));
  const problem = createElement("p", {
    class: "qr-sign-in-problem",
    role: "alert",
    id: "approve-computer-problem",
    "data-testid": "approve-computer-problem",
  });
  body.append(problem);
  const footer = createElement("div", { class: "modal-footer" });
  const go = createElement("button", {
    class: "btn-modal-save",
    type: "button",
    "data-testid": "approve-computer-go",
  });
  const cancel = createElement("button", {
    class: "btn-modal-cancel",
    type: "button",
    "data-testid": "approve-computer-cancel",
  });
  footer.append(cancel, go);
  content.append(header, body, footer);

  /** The sign-in this screen joined and has not finished; closing the screen ends it. */
  let openId: string | null = null;
  let step = new Disposable();
  let next: (() => void) | null = null;

  const modal = createModal(
    {
      content,
      className: "qr-full-screen",
      ariaLabelledBy: TITLE_ID,
      overlayAttrs: { "data-testid": "approve-computer" },
      signal: options.signal,
      closeOnBackdrop: false,
      onClose: () => {
        step.destroy();
        life.destroy();
        const id = openId;
        openId = null;
        // It also runs out by itself, so a failure is no matter.
        if (id !== null) void source.cancel(id).catch(() => {});
      },
    },
    options.container,
  );

  function newStep(cancelText: string): AbortSignal {
    step.destroy();
    step = new Disposable();
    setText(problem, "");
    go.hidden = true;
    go.disabled = false;
    setText(cancel, cancelText);
    return step.signal;
  }

  function showText(text: string, testId: string): void {
    stage.replaceChildren(
      createElement("p", { class: "setting-desc", role: "status", "data-testid": testId }, text),
    );
  }

  /** The sign-in is over: say why and offer the camera again. */
  function over(message: string): void {
    openId = null;
    newStep(t("common.close"));
    stage.replaceChildren();
    setText(problem, message);
    setText(go, t("scan.again"));
    go.hidden = false;
    next = () => {
      modal.close();
      openApproveComputer(options);
    };
    go.focus();
  }

  function scanFailure(err: unknown): string {
    if (pollFailure(err) !== "gone") return errorText(err, t("approve.failed"));
    // This server does not know the code; the code itself says which one does.
    return normalizeHostForCertCompare(code.host) === normalizeHostForCertCompare(account.host)
      ? t("approve.used")
      : t("approve.otherServer", { host: code.host, server: account.host });
  }

  async function join(): Promise<void> {
    const signal = newStep(t("common.cancel"));
    showText(t("approve.checking"), "approve-computer-checking");
    try {
      const request = await source.scan(code.code);
      openId = request.id;
      if (signal.aborted) {
        // Closed while the server answered: nobody will approve this one.
        openId = null;
        void source.cancel(request.id).catch(() => {});
        return;
      }
      showRequest(request);
    } catch (err) {
      if (signal.aborted) return;
      if (pollFailure(err) === "cancelled") modal.close();
      else over(scanFailure(err));
    }
  }

  function requestCard(request: DeviceCodeRequest): HTMLElement {
    const card = createElement("div", { class: "qr-request" });
    const address = createElement("p", { class: "setting-desc" });
    address.append(...aroundAddress(request.ip, (ip) => t("approve.address", { ip })));
    const who = createElement("p", { class: "setting-desc" });
    who.append(
      ...aroundAddress(account.host, (server) =>
        t("approve.account", { username: account.username, server }),
      ),
    );
    card.append(
      createElement("p", { class: "setting-label" }, deviceLabel(request.device, accountText)),
      address,
      who,
    );
    return card;
  }

  function showRequest(request: DeviceCodeRequest): void {
    const signal = newStep(t("common.cancel"));
    const label = createElement(
      "label",
      { class: "setting-label", for: "approve-computer-number" },
      t("approve.numberLabel"),
    );
    const input = createElement("input", {
      class: "form-input qr-number-input",
      id: "approve-computer-number",
      "data-testid": "approve-computer-number",
      type: "text",
      inputmode: "numeric",
      autocomplete: "off",
      maxlength: "2",
      "aria-describedby": problem.id,
    });
    const warning = createElement(
      "p",
      { class: "qr-warning", "data-testid": "approve-computer-warning" },
      request.same_address ? t("approve.warning") : t("approve.warningFar"),
    );
    stage.replaceChildren(requestCard(request), label, input, warning);
    setText(go, t("approve.button"));
    go.hidden = false;
    next = () => void approve(request.id, input, signal);
    input.addEventListener(
      "keydown",
      (e) => {
        if (e.key !== "Enter" || isImeCommit(e)) return;
        e.preventDefault();
        next?.();
      },
      { signal },
    );
    input.focus();
    watch(signal, request.id);
  }

  async function approve(id: string, input: HTMLInputElement, signal: AbortSignal): Promise<void> {
    if (go.disabled) return;
    const number = input.value.trim();
    if (!/^\d{2}$/.test(number)) {
      setText(problem, t("approve.numberRequired"));
      input.focus();
      return;
    }
    setText(problem, "");
    go.disabled = true;
    try {
      await source.approve(id, number);
      // From here the computer collects its sign-in, also when this screen is closed.
      openId = null;
      if (!signal.aborted) showFinishing(id);
    } catch (err) {
      if (!signal.aborted) approveFailed(err);
    }
  }

  function approveFailed(err: unknown): void {
    const message = errorText(err, t("approve.approveFailed"));
    if (pollFailure(err) !== "retry") {
      over(message);
      return;
    }
    // Whether it arrived is unknown; the same number can be sent again.
    go.disabled = false;
    setText(problem, message);
  }

  function showFinishing(id: string): void {
    const signal = newStep(t("common.close"));
    showText(t("approve.finishing"), "approve-computer-finishing");
    cancel.focus();
    watch(signal, id);
  }

  function showDone(): void {
    openId = null;
    newStep(t("common.close"));
    showText(t("approve.done"), "approve-computer-done");
    cancel.focus();
    options.onAdded();
  }

  /** Follow the sign-in until this step ends. */
  function watch(signal: AbortSignal, id: string): void {
    repeat(
      signal,
      async () => {
        try {
          const { status } = await source.get(id);
          if (signal.aborted) return null;
          if (status === "done") showDone();
          else if (status === "refused") over(t("common.refused"));
          return POLL_MS;
        } catch (err) {
          if (signal.aborted) return null;
          const failure = pollFailure(err);
          if (failure === "retry") return retryDelay(err);
          if (failure === "cancelled") modal.close();
          else
            over(
              failure === "gone" ? t("common.numberExpired") : errorText(err, t("common.refused")),
            );
          return null;
        }
      },
      POLL_MS,
    );
  }

  cancel.addEventListener("click", () => modal.close(), { signal: life.signal });
  go.addEventListener("click", () => next?.(), { signal: life.signal });
  void join();
}
