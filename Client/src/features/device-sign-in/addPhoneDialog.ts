/**
 * "Add a phone": after the account password, this signed-in app shows a QR code. The phone that
 * scans it shows a number, which is typed here before the server signs the phone in.
 */

import { errorText } from "@lib/api";
import { Disposable } from "@lib/disposable";
import { createElement, setText } from "@lib/dom";
import { deviceLabel } from "@lib/net/deviceLabel";
import { isStreamerModeActive, onStreamerModeChange } from "@lib/prefs/streamerMode";
import { isImeCommit } from "@lib/text/ime";
import type { DeviceCodeAdded, DeviceCodeRequest } from "@lib/types";
import { createModal, type ModalInstance } from "@lib/ui/modalFactory";
import { qrCodeSvg } from "@lib/ui/qrCode";
import { accountText } from "../../i18n/account";
import { deviceSignInText as t } from "../../i18n/deviceSignIn";
import {
  addCodeText,
  aroundAddress,
  dialogFrame,
  isLocalOnly,
  LAST_WORD_MS,
  POLL_MS,
  pollFailure,
  repeat,
  retryDelay,
  timeLeft,
} from "./signInCode";

/** What the dialog asks of the signed-in session. */
export interface AddPhoneSource {
  /** Whether this server can do it. */
  supported(): Promise<boolean>;
  /** The server this app is signed in to, and its certificate as this app trusts it (64 hex
   *  digits) when that is known. */
  server(): { readonly host: string; readonly fingerprint: string | undefined };
  open(password: string): Promise<DeviceCodeAdded>;
  get(id: string): Promise<DeviceCodeRequest>;
  approve(id: string, number: string): Promise<void>;
  cancel(id: string): Promise<void>;
}

export interface AddPhoneDialogOptions {
  readonly source: AddPhoneSource;
  /** Closes the dialog with its owner. */
  readonly signal: AbortSignal;
  /** Where to mount the dialog: Settings passes its own root, so it stacks above it. */
  readonly container?: Element;
  /** A phone was signed in, so the list of devices changed. */
  readonly onAdded: () => void;
}

const TITLE_ID = "add-phone-title";

/** The phone app names itself like the desktop app does; here it is always the app. */
function phoneLabel(userAgent: string): string {
  return /^(OwnCord-Client|tauri-plugin-http)\//.test(userAgent)
    ? t("add.app")
    : deviceLabel(userAgent, accountText);
}

function buildField(
  id: string,
  label: string,
  attrs: Record<string, string>,
): { group: HTMLElement; input: HTMLInputElement } {
  const group = createElement("div", { class: "form-group" });
  const input = createElement("input", { class: "form-input", id, "data-testid": id, ...attrs });
  group.append(createElement("label", { class: "form-label", for: id }, label), input);
  return { group, input };
}

export function openAddPhoneDialog(options: AddPhoneDialogOptions): ModalInstance {
  const { source } = options;
  const { host, fingerprint } = source.server();
  const life = new Disposable();

  const content = createElement("div", {});
  const { header, body, stage } = dialogFrame(TITLE_ID, t("add.title"));
  const problem = createElement("p", {
    class: "qr-sign-in-problem",
    role: "alert",
    id: "add-phone-problem",
    "data-testid": "add-phone-problem",
  });
  body.append(problem);
  const footer = createElement("div", { class: "modal-footer" });
  const cancel = createElement(
    "button",
    { class: "btn-modal-cancel", type: "button", "data-testid": "add-phone-cancel" },
    t("common.cancel"),
  );
  const next = createElement("button", {
    class: "btn-modal-save",
    type: "button",
    "data-testid": "add-phone-next",
  });
  footer.append(cancel, next);
  content.append(header, body, footer);

  /** The sign-in this dialog opened and has not finished; closing the dialog ends it. */
  let openId: string | null = null;
  let step = new Disposable();
  let submit: (() => void) | null = null;

  const modal = createModal(
    {
      content,
      ariaLabelledBy: TITLE_ID,
      overlayAttrs: { "data-testid": "add-phone-dialog" },
      signal: options.signal,
      closeOnBackdrop: false,
      onClose: () => {
        step.destroy();
        life.destroy();
        dropOpen();
      },
    },
    options.container,
  );

  /** End the sign-in that is still open; it also runs out by itself, so a failure is no matter. */
  function dropOpen(): void {
    const id = openId;
    openId = null;
    if (id !== null) void source.cancel(id).catch(() => {});
  }

  function newStep(message: string): AbortSignal {
    step.destroy();
    step = new Disposable();
    setText(problem, message);
    return step.signal;
  }

  function onEnter(input: HTMLInputElement, signal: AbortSignal): void {
    input.addEventListener(
      "keydown",
      (e) => {
        if (e.key !== "Enter" || isImeCommit(e)) return;
        e.preventDefault();
        submit?.();
      },
      { signal },
    );
  }

  function showPassword(message = ""): void {
    const signal = newStep(message);
    dropOpen();
    const { group, input } = buildField("add-phone-password", t("add.passwordLabel"), {
      type: "password",
      autocomplete: "current-password",
      "aria-describedby": problem.id,
    });
    stage.replaceChildren(
      createElement("p", { class: "setting-desc" }, t("add.passwordHint")),
      group,
    );
    setText(next, t("add.continue"));
    next.hidden = false;
    next.disabled = false;
    submit = () => void openCode(input, signal);
    onEnter(input, signal);
    input.focus();
  }

  async function openCode(input: HTMLInputElement, signal: AbortSignal): Promise<void> {
    if (next.disabled) return;
    if (input.value === "") {
      setText(problem, t("add.passwordRequired"));
      input.focus();
      return;
    }
    setText(problem, "");
    next.disabled = true;
    try {
      const added = await source.open(input.value);
      openId = added.id;
      // Closed while the server answered: nobody will use this code.
      if (signal.aborted) dropOpen();
      else showCode(added);
    } catch (err) {
      if (signal.aborted) return;
      next.disabled = false;
      setText(
        problem,
        pollFailure(err) === "gone"
          ? t("common.unsupported")
          : errorText(err, t("common.codeFailed")),
      );
      input.select();
      input.focus();
    }
  }

  function showCode(added: DeviceCodeAdded): void {
    const signal = newStep("");
    next.hidden = true;
    submit = null;
    const svg = qrCodeSvg(addCodeText(host, added.code, fingerprint), t("add.qrLabel"));
    if (svg === null) {
      showPassword(t("common.drawFailed"));
      return;
    }
    const frame = createElement("div", { class: "qr-sign-in-code", "data-testid": "qr-code" });
    frame.append(svg);
    const codeStage = createElement("div", { class: "qr-sign-in-stage" });
    codeStage.append(frame);
    const covered = createElement("p", { class: "qr-sign-in-note" }, t("add.covered"));
    const left = createElement("p", { class: "qr-sign-in-note" });
    stage.replaceChildren(
      createElement("p", { class: "setting-desc" }, t("add.steps")),
      codeStage,
      covered,
      left,
    );
    // Whoever reads this code can ask for a sign-in, so it only shows while the user looks at it.
    const cover = (): void => {
      const hide = !document.hasFocus() || isStreamerModeActive();
      codeStage.hidden = hide;
      covered.hidden = !hide;
    };
    window.addEventListener("focus", cover, { signal });
    window.addEventListener("blur", cover, { signal });
    onStreamerModeChange(cover, signal);
    cover();

    const until = Date.now() + added.expires_in * 1000;
    const tick = (): number | null => {
      const rest = until - Date.now();
      if (rest <= -LAST_WORD_MS) {
        showPassword(t("common.expired"));
        return null;
      }
      setText(left, t("add.left", { left: timeLeft(rest) }));
      return 1000;
    };
    tick();
    repeat(signal, tick, 1000);
    watch(
      signal,
      added.id,
      (request) => {
        if (request.status !== "waiting") showNumber(request);
      },
      until,
    );
    cancel.focus();
  }

  /** Ask how the sign-in stands until this step ends. */
  function watch(
    signal: AbortSignal,
    id: string,
    apply: (request: DeviceCodeRequest) => void,
    until = Infinity,
  ): void {
    repeat(
      signal,
      async () => {
        const late = Date.now() >= until;
        try {
          const request = await source.get(id);
          if (signal.aborted) return null;
          if (request.status === "refused") over(t("common.refused"));
          else if (request.status === "waiting" && late) showPassword(t("common.expired"));
          else apply(request);
          return POLL_MS;
        } catch (err) {
          if (signal.aborted) return null;
          return watchFailed(
            err,
            t(Date.now() < until ? "common.numberExpired" : "common.expired"),
          );
        }
      },
      POLL_MS,
    );
  }

  function watchFailed(err: unknown, gone: string): number | null {
    const failure = pollFailure(err);
    if (failure === "retry") return retryDelay(err);
    if (failure === "cancelled") modal.close();
    else if (failure === "gone") over(gone);
    else over(errorText(err, t("common.refused")));
    return null;
  }

  /** The server already ended this sign-in: back to the password for a new code. */
  function over(message: string): void {
    openId = null;
    showPassword(message);
  }

  function showNumber(request: DeviceCodeRequest): void {
    const signal = newStep("");
    const { group, input } = buildField("add-phone-number", t("add.numberLabel"), {
      type: "text",
      inputmode: "numeric",
      autocomplete: "off",
      maxlength: "2",
      "aria-describedby": problem.id,
    });
    const device = createElement("p", { class: "setting-label" });
    device.append(
      ...aroundAddress(request.ip, (ip) =>
        t("add.device", { device: phoneLabel(request.device), ip }),
      ),
    );
    stage.replaceChildren(
      device,
      group,
      createElement("p", { class: "setting-desc" }, t("add.notYou")),
    );
    setText(next, t("add.approve"));
    next.hidden = false;
    next.disabled = false;
    submit = () => void approve(request.id, input, signal);
    onEnter(input, signal);
    input.focus();
    watch(signal, request.id, (now) => {
      if (now.status === "done") showDone();
    });
  }

  async function approve(id: string, input: HTMLInputElement, signal: AbortSignal): Promise<void> {
    if (next.disabled) return;
    const number = input.value.trim();
    if (!/^\d{2}$/.test(number)) {
      setText(problem, t("add.numberRequired"));
      input.focus();
      return;
    }
    setText(problem, "");
    next.disabled = true;
    try {
      await source.approve(id, number);
      // From here the phone collects its sign-in, also when this dialog is closed.
      openId = null;
      if (!signal.aborted) showFinishing(id);
    } catch (err) {
      if (signal.aborted) return;
      if (pollFailure(err) === "retry") {
        // Whether it arrived is unknown; the same number can be sent again.
        next.disabled = false;
        setText(problem, errorText(err, t("add.approveFailed")));
      } else {
        over(errorText(err, t("add.approveFailed")));
      }
    }
  }

  function showFinishing(id: string): void {
    const signal = newStep("");
    next.hidden = true;
    submit = null;
    stage.replaceChildren(
      createElement("p", { class: "setting-desc", role: "status" }, t("add.finishing")),
    );
    setText(cancel, t("common.close"));
    cancel.focus();
    watch(signal, id, (request) => {
      if (request.status === "done") showDone();
    });
  }

  function showDone(): void {
    newStep("");
    openId = null;
    next.hidden = true;
    submit = null;
    stage.replaceChildren(
      createElement(
        "p",
        { class: "setting-desc", role: "status", "data-testid": "add-phone-done" },
        t("add.done"),
      ),
    );
    setText(cancel, t("common.close"));
    cancel.focus();
    options.onAdded();
  }

  cancel.addEventListener("click", () => modal.close(), { signal: life.signal });
  next.addEventListener("click", () => submit?.(), { signal: life.signal });
  if (isLocalOnly(host)) {
    stage.replaceChildren(
      createElement("p", { class: "setting-desc" }, t("add.localOnly", { host })),
    );
    next.hidden = true;
    setText(cancel, t("common.close"));
  } else {
    showPassword();
  }
  return modal;
}
