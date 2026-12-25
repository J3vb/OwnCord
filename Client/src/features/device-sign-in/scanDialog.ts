/**
 * The camera screen that reads a QR code (the phone app). It reads live frames only, never a
 * picture: a code that someone sent is not on a computer in front of the user.
 */

import { Disposable } from "@lib/disposable";
import { createElement, setText } from "@lib/dom";
import { createIcon } from "@lib/icons";
import { createLogger } from "@lib/logger";
import { createModal, type ModalInstance } from "@lib/ui/modalFactory";
import { decodeQR } from "qr/decode.js";
import { deviceSignInText as t } from "../../i18n/deviceSignIn";
import { repeat } from "./signInCode";

const log = createLogger("qr-scan");

/** The side of the square that is read. A sign-in code has up to 60 dots across, so this leaves
 *  each one about ten pixels. */
const FRAME_PX = 640;
const FRAME_MS = 150;

export interface ScanDialogOptions {
  /** Closes the dialog with its owner. */
  readonly signal: AbortSignal;
  readonly container?: Element;
  /** A code was read. Answer what is wrong with it, and the camera keeps looking, or what to do
   *  with it, which runs once the dialog is closed. */
  readonly onText: (text: string) => string | (() => void);
}

/** The text of the QR code in the middle of the picture, or null. */
function readFrame(video: HTMLVideoElement, context: CanvasRenderingContext2D): string | null {
  const side = Math.min(video.videoWidth, video.videoHeight);
  if (side === 0) return null;
  const x = (video.videoWidth - side) / 2;
  const y = (video.videoHeight - side) / 2;
  context.drawImage(video, x, y, side, side, 0, 0, FRAME_PX, FRAME_PX);
  try {
    return decodeQR(context.getImageData(0, 0, FRAME_PX, FRAME_PX));
  } catch {
    // The reader throws while no code is in view.
    return null;
  }
}

function cameraProblem(err: unknown): string {
  return err instanceof DOMException && err.name === "NotAllowedError"
    ? t("scan.denied")
    : t("scan.failed");
}

export function openScanDialog(options: ScanDialogOptions): ModalInstance {
  const life = new Disposable();
  const content = createElement("div", { class: "qr-scan" });
  const header = createElement("div", { class: "modal-header" });
  const close = createElement("button", {
    class: "modal-close",
    type: "button",
    "aria-label": t("common.close"),
    "data-testid": "qr-scan-close",
  });
  close.append(createIcon("x", 18));
  header.append(createElement("h3", { id: "qr-scan-title" }, t("scan.title")), close);
  const view = createElement("div", { class: "qr-scan-view" });
  const video = createElement("video", { "aria-hidden": "true", playsinline: "", muted: "" });
  video.muted = true;
  view.append(video, createElement("div", { class: "qr-scan-frame", "aria-hidden": "true" }));
  const problem = createElement("p", {
    class: "qr-sign-in-problem",
    role: "alert",
    "data-testid": "qr-scan-problem",
  });
  const hint = createElement("p", { class: "qr-sign-in-note" }, t("scan.starting"));
  const text = createElement("div", { class: "qr-scan-text" });
  text.append(problem, hint);
  content.append(header, view, text);

  const modal = createModal(
    {
      content,
      className: "qr-full-screen",
      ariaLabelledBy: "qr-scan-title",
      overlayAttrs: { "data-testid": "qr-scan" },
      signal: options.signal,
      closeOnBackdrop: false,
      onClose: () => life.destroy(),
    },
    options.container,
  );
  close.addEventListener("click", () => modal.close(), { signal: life.signal });

  function look(): void {
    const canvas = createElement("canvas", {});
    canvas.width = FRAME_PX;
    canvas.height = FRAME_PX;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (context === null) {
      setText(problem, t("scan.failed"));
      return;
    }
    repeat(
      life.signal,
      () => {
        const found = readFrame(video, context);
        if (found === null) return FRAME_MS;
        const answer = options.onText(found);
        if (typeof answer === "string") {
          setText(problem, answer);
          return FRAME_MS;
        }
        modal.close();
        answer();
        return null;
      },
      FRAME_MS,
    );
  }

  async function start(): Promise<void> {
    let stream: MediaStream | null = null;
    const stop = (): void => {
      for (const track of stream?.getTracks() ?? []) track.stop();
      video.srcObject = null;
    };
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          facingMode: "environment",
          width: { ideal: 1280 },
          height: { ideal: 1280 },
        },
      });
      if (life.signal.aborted) {
        stop();
        return;
      }
      life.signal.addEventListener("abort", stop, { once: true });
      video.srcObject = stream;
      await video.play();
      if (life.signal.aborted) return;
      setText(hint, t("scan.hint"));
      look();
    } catch (err) {
      stop();
      if (life.signal.aborted) return;
      log.warn("The camera did not start", { error: String(err) });
      setText(hint, "");
      setText(problem, cameraProblem(err));
    }
  }

  void start();
  return modal;
}
