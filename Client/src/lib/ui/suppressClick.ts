/** Swallows the click that follows a drag's release, so a drop is not also a click. */
import { Disposable } from "@lib/disposable";
import { setOwnedTimeout } from "@lib/dom";

/** Call it while the release event runs: the next click, if one comes, reaches nothing. */
export function suppressNextClick(): void {
  const owner = new Disposable();
  document.addEventListener(
    "click",
    (e) => {
      e.stopPropagation();
      e.preventDefault();
      owner.destroy();
    },
    { capture: true, signal: owner.signal },
  );
  // The click, when one comes, is dispatched before any timer runs.
  setOwnedTimeout(owner.signal, () => owner.destroy(), 0);
}
