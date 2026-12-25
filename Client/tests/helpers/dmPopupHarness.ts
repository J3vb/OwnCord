// What the Deck's popup chat tests share: the REST client and the page deps it takes.
import { vi } from "vitest";
import { createDmPopup, type DmPopup } from "../../src/features/direct-messages/dmTabs/dmPopup";
import type { DmCallPanelComponent } from "../../src/features/direct-messages/DmCallPanel";
import type { PopupCallKit } from "../../src/features/direct-messages/callPanelWiring";
import type { DmPopupDeps } from "../../src/features/direct-messages/dmTabs/dmPopupDeps";
import type { ApiClient } from "../../src/lib/api";
import type { Disposable } from "../../src/lib/disposable";
import type { DmChannel } from "../../src/stores/dm.store";
import { createMockWsClient } from "./mock-ws";

export const POPUP_HOST = "popup.example";

export const popupApi = {
  getConfig: () => ({ host: POPUP_HOST }),
  uploadFile: vi.fn(),
  discardUpload: vi.fn(async () => {}),
  getMessagesAround: vi.fn(async () => ({ messages: [] })),
} as unknown as ApiClient;

export function popupDeps(
  loadMessages: DmPopupDeps["msgCtrl"]["loadMessages"] = vi.fn(async () => {}),
): DmPopupDeps {
  return {
    ws: createMockWsClient(),
    api: popupApi,
    msgCtrl: {
      loadMessages,
      loadOlderMessages: vi.fn(async () => {}),
      loadNewerMessages: vi.fn(async () => {}),
    },
    typingLimiter: { tryConsume: () => true },
    showToast: vi.fn(),
    calls: vi.fn(async () => null),
    startCall: vi.fn(),
  };
}

export interface PopupPage {
  readonly page: HTMLElement;
  readonly chatArea: HTMLElement;
  readonly statusBar: HTMLElement;
  readonly host: HTMLElement;
}

/** The page: a chat area beside a status bar that holds the dock, in the document. */
export function mountPopupPage(): PopupPage {
  const page = document.createElement("div");
  const chatArea = document.createElement("div");
  const statusBar = document.createElement("div");
  const host = document.createElement("div");
  statusBar.appendChild(host);
  page.append(chatArea, statusBar);
  document.body.appendChild(page);
  return { page, chatArea, statusBar, host };
}

/** A popup in `where`, owned by `owner`, anchored on nothing (above the host). */
export function makePopup(
  where: PopupPage,
  owner: Disposable,
  onOpenInMain: (dm: DmChannel) => void,
  deps: DmPopupDeps = popupDeps(),
): DmPopup {
  return createDmPopup({
    deps,
    host: where.host,
    owner,
    anchor: () => null,
    base: () => where.statusBar,
    tabs: () => null,
    onOpenInMain,
    onCall: undefined,
  });
}

/** What the page's call kit did, in order, with the strip it handed out. */
export interface FakeCallKit {
  readonly kit: PopupCallKit;
  /** Each step the popup took with the strip, e.g. "showDm:50", "detach", "destroy". */
  readonly log: string[];
  /** Whether the strip was still inside the document when each step (its last occurrence) ran. */
  readonly connected: Map<string, boolean>;
  readonly panels: DmCallPanelComponent[];
}

/** A call kit whose strips are bare elements that write every call they get to a log. */
export function fakeCallKit(): FakeCallKit {
  const log: string[] = [];
  const connected = new Map<string, boolean>();
  const panels: DmCallPanelComponent[] = [];
  const els = new Map<DmCallPanelComponent, HTMLElement>();
  const note = (panel: DmCallPanelComponent, step: string): void => {
    log.push(step);
    connected.set(step, els.get(panel)?.isConnected ?? false);
  };
  const create = (): DmCallPanelComponent => {
    const el = document.createElement("section");
    el.dataset.testid = "fake-call-strip";
    let shown: number | null = null;
    const panel: DmCallPanelComponent = {
      mount: (container: Element) => void container.appendChild(el),
      destroy: () => {
        note(panel, "destroy");
        el.remove();
      },
      // As the real panel: showing what it already shows is no change.
      showDm: (id: number | null) => {
        if (id === shown) return;
        shown = id;
        note(panel, `showDm:${String(id)}`);
      },
      setIncoming: vi.fn(),
      setOutgoing: vi.fn(),
      showsRingFor: () => false,
      ownsCall: () => false,
      videoElement: () => null,
      setVideoActive: vi.fn(),
    };
    els.set(panel, el);
    panels.push(panel);
    return panel;
  };
  const kit: PopupCallKit = {
    create,
    attach: (panel) => note(panel, "attach"),
    detach: (panel) => note(panel, "detach"),
    syncRing: () => log.push("syncRing"),
  };
  return { kit, log, connected, panels };
}
