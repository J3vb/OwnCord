/** Dispatches the Enter keydown an input method sends to commit a composition. */
export function pressComposingEnter(target: EventTarget): void {
  target.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "Enter",
      isComposing: true,
      bubbles: true,
      cancelable: true,
    }),
  );
}

/** Presses Enter in a field and returns the event. */
export function pressEnter(field: HTMLElement, extra: KeyboardEventInit = {}): KeyboardEvent {
  const event = new KeyboardEvent("keydown", { key: "Enter", cancelable: true, ...extra });
  field.dispatchEvent(event);
  return event;
}

/** Clicks an element itself, with the presses a real click sends first. */
export function clickOn(element: HTMLElement): void {
  for (const type of ["mousedown", "mouseup", "click"]) {
    element.dispatchEvent(new MouseEvent(type, { bubbles: true }));
  }
}
