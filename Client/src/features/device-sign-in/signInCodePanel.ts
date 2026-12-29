/**
 * The QR code on the sign-in form: a signed-in phone scans it, this device shows the number the
 * phone asks for, and the server signs this device in. Loaded on demand from the form's button.
 */

import { errorText } from "@lib/api";
import { Disposable } from "@lib/disposable";
import { createElement, setText } from "@lib/dom";
import { isStreamerModeActive, onStreamerModeChange } from "@lib/prefs/streamerMode";
import type { DeviceCodeClaimed, DeviceCodeOpened, DeviceCodePoll } from "@lib/types";
import { qrCodeSvg } from "@lib/ui/qrCode";
import { deviceSignInText as t } from "../../i18n/deviceSignIn";
import {
  approveCodeText,
  aroundAddress,
  LAST_WORD_MS,
  lifeWithin,
  pollFailure,
  repeat,
  timeLeft,
  watchSignIn,
} from "./signInCode";

/** Codes shown one after the other before the panel waits for a click (ten minutes). */
const MAX_AUTO_CODES = 5;

/** The app's side of the sign-in; each call is about the server of the last `open` or `claim`. */
export interface QrSignInSource {
  /** Whether the server can do this, or undefined while that is not known. */
  supported(host: string): boolean | undefined;
  open(host: string): Promise<DeviceCodeOpened>;
  /** Answer the code a signed-in computer shows (the phone app); `poll` then follows it. */
  claim(host: string, code: string): Promise<DeviceCodeClaimed>;
  poll(secret: string): Promise<DeviceCodePoll>;
  /** Start the session the server answered with. */
  finish(host: string, username: string, token: string): Promise<void>;
}

export interface SignInCodePanelOptions {
  readonly host: string;
  readonly source: QrSignInSource;
  /** The form's lifetime. */
  readonly signal: AbortSignal;
  /** The user went back to the password, or the sign-in was cancelled from outside. */
  readonly onBack: () => void;
  readonly onApproved: (username: string, token: string) => void;
}

export interface SignInCodePanel {
  readonly element: HTMLElement;
  /** The server it signs in to. */
  readonly host: string;
  /** Ask for a code again after the first try failed (a certificate the user has now accepted). */
  retry(): void;
  destroy(): void;
}

function openFailure(err: unknown): string {
  return pollFailure(err) === "gone"
    ? t("common.unsupported")
    : errorText(err, t("common.codeFailed"));
}

export function createSignInCodePanel(options: SignInCodePanelOptions): SignInCodePanel {
  const { host, source } = options;
  const life = lifeWithin(options.signal);

  const element = createElement("div", { class: "qr-sign-in", "data-testid": "qr-sign-in" });
  const title = createElement("h2", { class: "qr-sign-in-title", tabindex: "-1" });
  const hint = createElement("p", { class: "qr-sign-in-note" });
  const stage = createElement("div", { class: "qr-sign-in-stage" });
  const covered = createElement(
    "p",
    { class: "qr-sign-in-note", "data-testid": "qr-sign-in-covered" },
    t("pc.covered"),
  );
  const status = createElement("p", { class: "qr-sign-in-note" });
  const problem = createElement("p", { class: "qr-sign-in-problem", role: "alert" });
  const again = createElement(
    "button",
    { type: "button", class: "btn-secondary-wide", "data-testid": "qr-sign-in-again" },
    t("common.newCode"),
  );
  const back = createElement("button", {
    type: "button",
    class: "btn-secondary-wide",
    "data-testid": "qr-sign-in-back",
  });
  element.append(title, hint, stage, covered, status, problem, again, back);

  let round = new Disposable();
  let codes = 0;
  let failed = false;
  let codeDrawn = false;
  life.signal.addEventListener("abort", () => round.destroy(), { once: true });

  /** Like the server's address, the code does not show in streamer mode. The number does. */
  function cover(): void {
    const hide = codeDrawn && isStreamerModeActive();
    stage.hidden = hide;
    covered.hidden = !hide;
  }

  function fillStage(...content: Element[]): void {
    codeDrawn = false;
    stage.replaceChildren(...content);
    cover();
  }

  /** The code screen, before and while a code shows. */
  function showCodeScreen(): void {
    failed = false;
    setText(title, t("pc.title"));
    setText(hint, t("pc.steps"));
    setText(status, t("common.loading"));
    setText(problem, "");
    setText(back, t("pc.usePassword"));
    again.hidden = true;
  }

  /** End the round with a reason and a button for a new code. */
  function stop(message: string): void {
    round.destroy();
    failed = true;
    fillStage();
    setText(title, t("pc.title"));
    setText(hint, t("pc.steps"));
    setText(status, "");
    setText(problem, message);
    setText(back, t("pc.usePassword"));
    again.hidden = false;
  }

  function showNumber(poll: DeviceCodePoll): void {
    setText(title, t("pc.numberTitle"));
    setText(hint, "");
    fillStage(
      createElement(
        "div",
        { class: "qr-sign-in-number", role: "status", "data-testid": "qr-sign-in-number" },
        poll.number ?? "",
      ),
    );
    setText(status, t("pc.numberHint", { username: poll.username ?? "" }));
    setText(back, t("common.cancel"));
  }

  function drawCode(opened: DeviceCodeOpened): void {
    const svg = qrCodeSvg(approveCodeText(host, opened.code), t("pc.qrLabel"));
    if (svg === null) {
      stop(t("common.drawFailed"));
      return;
    }
    const frame = createElement("div", { class: "qr-sign-in-code", "data-testid": "qr-code" });
    frame.append(svg);
    codeDrawn = true;
    cover();
    stage.replaceChildren(frame);
  }

  function countDown(signal: AbortSignal, until: number, waiting: () => boolean): void {
    const tick = (): number | null => {
      if (!waiting()) return null;
      const left = until - Date.now();
      if (left <= -LAST_WORD_MS) {
        renew();
        return null;
      }
      status.replaceChildren(
        ...aroundAddress(host, (server) => t("pc.renews", { server, left: timeLeft(left) })),
      );
      return 1000;
    };
    const wait = tick();
    if (wait !== null) repeat(signal, tick, wait);
  }

  function renew(): void {
    if (codes < MAX_AUTO_CODES) start();
    else stop(t("common.expired"));
  }

  function watch(signal: AbortSignal, opened: DeviceCodeOpened): void {
    let numberShown = false;
    const until = Date.now() + opened.expires_in * 1000;
    countDown(signal, until, () => !numberShown);
    watchSignIn(signal, {
      until,
      poll: () => source.poll(opened.secret),
      onConfirm(poll) {
        numberShown = true;
        showNumber(poll);
      },
      onApproved(username, token) {
        life.destroy();
        options.onApproved(username, token);
      },
      onRefused: stop,
      onOver(why) {
        if (why === "cancelled") goBack();
        else if (numberShown) stop(t("common.numberExpired"));
        else renew();
      },
    });
  }

  function start(): void {
    round.destroy();
    round = new Disposable();
    const { signal } = round;
    codes += 1;
    showCodeScreen();
    void source.open(host).then(
      (opened) => {
        if (signal.aborted) return;
        drawCode(opened);
        if (!signal.aborted) watch(signal, opened);
      },
      (err: unknown) => {
        if (signal.aborted) return;
        if (pollFailure(err) === "cancelled") goBack();
        else stop(openFailure(err));
      },
    );
  }

  function goBack(): void {
    life.destroy();
    options.onBack();
  }

  again.addEventListener(
    "click",
    () => {
      codes = 0;
      start();
      title.focus();
    },
    { signal: life.signal },
  );
  back.addEventListener("click", goBack, { signal: life.signal });
  onStreamerModeChange(cover, life.signal);
  cover();
  start();

  return {
    element,
    host,
    retry() {
      if (!failed || life.signal.aborted) return;
      codes = 0;
      start();
    },
    destroy: () => life.destroy(),
  };
}
