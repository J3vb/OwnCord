/**
 * The GIF picked into the composer: one preview chip in the attachment bar
 * that rides along with the next message. It is not an attachment, so it does
 * not count toward the attachment limit and never uploads.
 */
import { createElement } from "@lib/dom";
import { createIcon } from "@lib/icons";
import { loadPref, onPrefChange } from "@lib/prefs/preferences";
import { messagingText } from "../../../i18n/messaging";
import {
  admitDerived,
  EXTERNAL_CONSENT_PREF,
  GIF_PICKER_ITEM,
} from "../../content-consent/external";
import { fetchExternalImage, recoverEvictedImage } from "../content/attachments";
import { showStillFrame } from "../emojiStill";
import type { DraftGif } from "../MessageInput";
import type { InputApi, InputState } from "./inputState";

/** Keys that take the GIF out while its remove button has focus. */
// i18n-exempt: key names, not UI text
const REMOVE_KEYS: ReadonlySet<string> = new Set(["Enter", "Delete", "Backspace"]);

export function createInputGifChip(st: InputState, api: InputApi) {
  /** The decoded preview of the chip showing now, kept to re-paint on a pref change. */
  let shown: {
    readonly img: HTMLImageElement;
    readonly previewUrl: string;
    src: string | null;
  } | null = null;

  function paint(): void {
    if (shown === null || shown.src === null) return;
    // Frozen to its first frame when GIFs are not to animate, as a message's are.
    if (loadPref<boolean>("animateGifs", true)) shown.img.src = shown.src;
    else showStillFrame(shown.img, shown.src);
  }
  onPrefChange(["animateGifs"], paint, st.signal);

  /** A chip restored without consent loads once the viewer gives it. */
  function refreshGifPreview(): void {
    if (shown !== null && shown.src === null) loadPreview(shown.img, shown.previewUrl);
  }

  /** A consent change can withdraw the picture as well as allow it: drop
   *  the shown one and load again under the new choice. */
  function reloadGifPreview(): void {
    if (shown === null) return;
    shown.img.removeAttribute("src");
    shown.img.closest(".gif-chip")?.classList.remove("loaded");
    loadPreview(shown.img, shown.previewUrl);
  }
  onPrefChange([EXTERNAL_CONSENT_PREF], reloadGifPreview, st.signal);

  function loadPreview(img: HTMLImageElement, previewUrl: string): void {
    const mine = { img, previewUrl, src: null as string | null };
    shown = mine;
    // The picker held this thumbnail under the viewer's consent already.
    admitDerived(GIF_PICKER_ITEM, `url:${previewUrl}`);
    recoverEvictedImage(img, { url: previewUrl });
    void fetchExternalImage({ url: previewUrl }).then((src) => {
      if (src === null || st.signal.aborted || shown !== mine) return;
      mine.src = src;
      img.closest(".gif-chip")?.classList.add("loaded");
      paint();
    });
  }

  function buildChip(gif: DraftGif): HTMLDivElement {
    const item = createElement("div", {
      class: "attachment-preview-item gif-chip",
      "data-testid": "gif-chip",
    });
    // The picture is the way back into the picker, to swap the GIF.
    const open = createElement("button", {
      class: "gif-chip-open",
      type: "button",
      "data-testid": "gif-chip-open",
      "aria-label": messagingText("gif.chip.change"),
      title: messagingText("gif.chip.change"),
    });
    const img = createElement("img", {
      class: "attachment-preview-img",
      alt: messagingText("gif.chip.alt"),
    });
    open.appendChild(img);
    open.addEventListener("click", () => st.togglePickerOf?.("gif"), { signal: st.signal });
    item.appendChild(open);
    item.appendChild(
      createElement(
        "span",
        { class: "gif-chip-tag", "aria-hidden": "true" },
        messagingText("gif.itemLabel"),
      ),
    );
    const remove = createElement("button", {
      class: "attachment-preview-remove gif-chip-remove",
      type: "button",
      "data-testid": "gif-chip-remove",
      "aria-label": messagingText("gif.chip.remove"),
    });
    remove.appendChild(createIcon("x", 14));
    const take = (): void => {
      clearPickedGif();
      st.textarea?.focus();
    };
    remove.addEventListener("click", take, { signal: st.signal });
    remove.addEventListener(
      "keydown",
      (e) => {
        if (!REMOVE_KEYS.has(e.key)) return;
        e.preventDefault();
        take();
      },
      { signal: st.signal },
    );
    item.appendChild(remove);
    loadPreview(img, gif.previewUrl);
    return item;
  }

  function removeChip(): void {
    st.gifChipEl?.remove();
    st.gifChipEl = null;
    shown = null;
  }

  /** Put `gif` in the preview bar, in place of the one already there. */
  function setPickedGif(gif: DraftGif): void {
    const bar = st.attachmentPreviewBar;
    if (bar === null) return;
    removeChip();
    st.pendingGif = gif;
    const chip = buildChip(gif);
    st.gifChipEl = chip;
    bar.classList.add("visible");
    bar.prepend(chip);
    api.updateCounter();
    st.options.onDraftChange?.();
  }

  /** Drop the picked GIF, and collapse the bar when it held nothing else. */
  function clearPickedGif(): void {
    if (st.pendingGif === null && st.gifChipEl === null) return;
    removeChip();
    st.pendingGif = null;
    const bar = st.attachmentPreviewBar;
    if (bar !== null && st.pendingAttachments.length === 0 && bar.childElementCount === 0) {
      bar.classList.remove("visible");
    }
    api.updateCounter();
    st.options.onDraftChange?.();
  }

  return { setPickedGif, clearPickedGif, refreshGifPreview };
}
