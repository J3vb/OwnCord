// The page a one-time startup notice mounts on: a focused button behind it and
// the container it goes in.
import { expect, vi } from "vitest";
import type { MountableComponent } from "../../src/lib/text/safeRender";

/** The notice on the page, by its test id. */
export const noticeByTestId = (testId: string): HTMLElement | null =>
  document.querySelector<HTMLElement>(`[data-testid=${testId}]`);

export interface NoticePage {
  /** Has the focus until the notice opens. */
  readonly opener: HTMLButtonElement;
  /** Mounts the notice and waits until its dialog is there. */
  shown(component: MountableComponent): Promise<HTMLElement>;
  /** Mounts the notice and checks that no dialog comes. */
  expectNothingShown(component: MountableComponent): Promise<void>;
  /** Checks that no dialog comes when the page goes before it loaded. */
  expectNothingAfterTeardown(component: MountableComponent): Promise<void>;
  remove(): void;
}

export function buildNoticePage(testId: string): NoticePage {
  const container = document.createElement("div");
  const opener = document.createElement("button");
  document.body.append(opener, container);
  opener.focus();
  return {
    opener,
    async shown(component) {
      component.mount(container);
      await vi.waitFor(() => expect(noticeByTestId(testId)).not.toBeNull());
      return noticeByTestId(testId)!;
    },
    async expectNothingShown(component) {
      component.mount(container);
      await vi.dynamicImportSettled();
      expect(noticeByTestId(testId)).toBeNull();
    },
    async expectNothingAfterTeardown(component) {
      component.mount(container);
      component.destroy?.();
      await vi.dynamicImportSettled();
      expect(noticeByTestId(testId)).toBeNull();
    },
    remove() {
      container.remove();
      opener.remove();
    },
  };
}
