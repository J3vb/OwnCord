/**
 * Signing this phone in with the "Add a phone" code of a signed-in computer: scan, confirm the
 * account, then show the number that is typed on the computer. The panel takes the place of the
 * sign-in form. Loaded on demand from the form's button.
 */

import { errorText } from "@lib/api";
import { createElement, setText } from "@lib/dom";
import { expectScannedCert } from "@lib/net/scannedCert";
import type { DeviceCodeClaimed } from "@lib/types";
import type { ModalInstance } from "@lib/ui/modalFactory";
import { deviceSignInText as t } from "../../i18n/deviceSignIn";
import { openScanDialog } from "./scanDialog";
import {
  aroundAddress,
  lifeWithin,
  parseSignInCode,
  pollFailure,
  watchSignIn,
  type ScannedCode,
} from "./signInCode";
import type { QrSignInSource, SignInCodePanel } from "./signInCodePanel";

/** Open the camera for an "Add a phone" code. */
export function scanToSignIn(
  signal: AbortSignal,
  onCode: (code: ScannedCode) => void,
): ModalInstance {
  return openScanDialog({
    signal,
    onText(text) {
      const code = parseSignInCode(text);
      if (code === null) return t("scan.other");
      if (code === "newer") return t("scan.newer");
      if (code.kind !== "add") return t("phone.wrongCode");
      return () => onCode(code);
    },
  });
}

export interface PhoneSignInPanelOptions {
  readonly code: ScannedCode;
  readonly source: QrSignInSource;
  /** The form's lifetime. */
  readonly signal: AbortSignal;
  readonly onBack: () => void;
  readonly onScanAgain: () => void;
  readonly onApproved: (username: string, token: string) => void;
}

function wideButton(className: string, testId: string, text: string): HTMLButtonElement {
  return createElement("button", { type: "button", class: className, "data-testid": testId }, text);
}

export function createPhoneSignInPanel(options: PhoneSignInPanelOptions): SignInCodePanel {
  const { code, source } = options;
  const life = lifeWithin(options.signal);
  const element = createElement("div", { class: "qr-sign-in", "data-testid": "phone-sign-in" });
  const title = createElement("h2", { class: "qr-sign-in-title", tabindex: "-1" });
  const stage = createElement("div", { class: "qr-sign-in-stage" });
  const note = createElement("p", { class: "qr-sign-in-note" });
  const problem = createElement("p", { class: "qr-sign-in-problem", role: "alert" });
  const go = wideButton("btn-primary", "phone-sign-in-continue", t("phone.continue"));
  const again = wideButton("btn-secondary-wide", "phone-sign-in-again", t("scan.again"));
  const back = wideButton("btn-secondary-wide", "phone-sign-in-back", t("common.cancel"));
  element.append(title, stage, note, problem, go, again, back);

  let failed = false;
  let otherCert = false;
  let next: (() => void) | null = null;

  function screen(heading: string, message: readonly (string | Node)[], wrong = ""): void {
    setText(title, heading);
    stage.replaceChildren();
    note.replaceChildren(...message);
    setText(problem, wrong);
    failed = wrong !== "";
    go.hidden = true;
    again.hidden = !failed;
    setText(back, failed ? t("pc.usePassword") : t("common.cancel"));
  }

  function stop(message: string): void {
    screen(t("phone.title"), [], message);
  }

  function goBack(): void {
    life.destroy();
    options.onBack();
  }

  function joinFailed(err: unknown): void {
    if (life.signal.aborted) return;
    const failure = pollFailure(err);
    if (failure === "cancelled") goBack();
    else if (otherCert) stop(t("phone.otherCert"));
    else if (failure === "gone") stop(t("phone.used"));
    else stop(errorText(err, t("phone.failed")));
  }

  function start(): void {
    otherCert = false;
    screen(
      t("phone.title"),
      aroundAddress(code.host, (server) => t("phone.contacting", { server })),
    );
    source.claim(code.host, code.code).then((claimed) => {
      if (!life.signal.aborted) confirm(claimed);
    }, joinFailed);
  }

  /** Whoever made the code chose the account, so the user says it is theirs first. */
  function confirm(claimed: DeviceCodeClaimed): void {
    screen(
      t("phone.confirmTitle", { username: claimed.username }),
      aroundAddress(code.host, (server) => t("phone.confirmHint", { server })),
    );
    go.hidden = false;
    next = () => showNumber(claimed);
    title.focus();
  }

  function showNumber(claimed: DeviceCodeClaimed): void {
    screen(t("phone.numberTitle"), [t("phone.numberHint")]);
    stage.append(
      createElement(
        "div",
        { class: "qr-sign-in-number", role: "status", "data-testid": "phone-sign-in-number" },
        claimed.number,
      ),
    );
    title.focus();
    watchSignIn(life.signal, {
      poll: () => source.poll(claimed.secret),
      onApproved(username, token) {
        life.destroy();
        options.onApproved(username, token);
      },
      onRefused: stop,
      onOver(why) {
        if (why === "cancelled") goBack();
        else stop(t("common.numberExpired"));
      },
    });
  }

  go.addEventListener("click", () => next?.(), { signal: life.signal });
  again.addEventListener(
    "click",
    () => {
      life.destroy();
      options.onScanAgain();
    },
    { signal: life.signal },
  );
  back.addEventListener("click", goBack, { signal: life.signal });
  if (code.fingerprint !== undefined) {
    expectScannedCert(code.host, code.fingerprint, code.text, life.signal, () => {
      otherCert = true;
      stop(t("phone.otherCert"));
    });
  }
  start();

  return {
    element,
    host: code.host,
    retry() {
      if (failed && !life.signal.aborted) start();
    },
    destroy: () => life.destroy(),
  };
}
