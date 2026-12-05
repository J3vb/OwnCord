import { describe, it, expect, vi, afterEach } from "vitest";
import { useMountContainer } from "../helpers/mountContainer";
import {
  CHANNEL_TYPES,
  createCreateChannelModal,
} from "../../src/features/channels/CreateChannelModal";
import type { CreateChannelModalOptions } from "../../src/features/channels/CreateChannelModal";
import { NO_CATEGORY, setChannels, type CategoryRef } from "@stores/channels.store";
import { applyReadyCapabilities, resetServerCapabilities } from "@lib/net/serverCapabilities";
import {
  checkBackdropClickCloses,
  checkClickCloses,
  checkCloseButtonLabelled,
  checkFocusMovesInAndRestores,
  checkModalSemantics,
  checkDragSelectKeepsOpen,
  checkEscapeCancels,
  checkEscapeIgnoredAfterDestroy,
  checkEscapeKeepsImeCandidate,
  checkOverlayRemovedOnDestroy,
  type MakeDialog,
} from "../helpers/modalHarness";
import { CHANNEL_VERDICTS, readyChannel } from "../helpers/channelVerdicts";

describe("CHANNEL_TYPES", () => {
  it("offers every channel type, regardless of category", () => {
    expect([...CHANNEL_TYPES]).toEqual(["text", "voice", "announcement"]);
  });
});

describe("Forum in the type list", () => {
  afterEach(() => {
    resetServerCapabilities();
    document.body.replaceChildren();
  });
  const typeOptions = (): string[] => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const modal = createCreateChannelModal({
      category: { id: 0, name: "Text Channels" },
      onCreate: vi.fn(async () => {}),
      onClose: vi.fn(),
    });
    modal.mount(container);
    const values = Array.from(
      container.querySelectorAll<HTMLElement>("[data-testid='channel-type-select'] [role='radio']"),
    ).map((o) => o.dataset["value"] ?? "");
    modal.destroy?.();
    return values;
  };

  it("is offered only when the server has the forums capability", () => {
    applyReadyCapabilities({});
    expect(typeOptions()).toEqual(["text", "voice", "announcement"]);
    applyReadyCapabilities({ forums: true });
    expect(typeOptions()).toEqual(["text", "voice", "announcement", "forum"]);
  });
});

// ---------------------------------------------------------------------------
// Component tests
// ---------------------------------------------------------------------------

describe("CreateChannelModal", () => {
  let container: HTMLDivElement;

  useMountContainer(
    (c) => {
      container = c;
    },
    () => {
      // Clean up any modals attached to document.body
      document
        .querySelectorAll("[data-testid='create-channel-modal']")
        .forEach((el) => el.remove());
    },
  );

  /** A bare string is a name-only category (a server that sends no ids). */
  function makeModal(
    category: string | CategoryRef,
    overrides?: Partial<CreateChannelModalOptions>,
  ) {
    const options: CreateChannelModalOptions = {
      category: typeof category === "string" ? { id: 0, name: category } : category,
      ...(overrides?.type === undefined ? {} : { type: overrides.type }),
      onCreate: overrides?.onCreate ?? vi.fn(async () => {}),
      onClose: overrides?.onClose ?? vi.fn(),
    };
    const modal = createCreateChannelModal(options);
    modal.mount(container);
    return { modal, options };
  }

  function submitNamed(name: string): HTMLButtonElement {
    (container.querySelector("[data-testid='channel-name-input']") as HTMLInputElement).value =
      name;
    const submit = container.querySelector(
      "[data-testid='channel-create-submit']",
    ) as HTMLButtonElement;
    submit.click();
    return submit;
  }

  function typeOptionValues(): string[] {
    return typeCards().map((card) => card.dataset["value"] ?? "");
  }

  function typeCards(): HTMLButtonElement[] {
    return Array.from(
      container.querySelectorAll<HTMLButtonElement>(
        "[data-testid='channel-type-select'] [role='radio']",
      ),
    );
  }

  function checkedType(): string | undefined {
    const checked = typeCards().filter((card) => card.getAttribute("aria-checked") === "true");
    expect(checked).toHaveLength(1);
    return checked[0]!.dataset["value"];
  }

  function pickType(type: string): void {
    (
      container.querySelector(`[data-testid='channel-type-select-${type}']`) as HTMLButtonElement
    ).click();
  }

  const openDialog: MakeDialog = ({ action, onClose }) =>
    makeModal("Text Channels", { onCreate: action, onClose }).modal;

  it("names each form control by its visible label", () => {
    const { modal } = makeModal("Text Channels");
    const labelOf = (testId: string) =>
      [
        ...((container.querySelector(`[data-testid='${testId}']`) as HTMLInputElement).labels ??
          []),
      ].map((l) => l.textContent);
    expect(labelOf("channel-category-select")).toEqual(["Category"]);
    expect(labelOf("channel-name-input")).toEqual(["Name"]);
    expect(labelOf("channel-topic-input")).toEqual(["Topic (optional)"]);
    const group = container.querySelector("[data-testid='channel-type-select']")!;
    expect(group.getAttribute("role")).toBe("radiogroup");
    const labelId = group.getAttribute("aria-labelledby")!;
    expect(container.querySelector(`#${labelId}`)?.textContent).toBe("Type");
    modal.destroy?.();
  });

  it("renders the modal overlay", () => {
    const { modal } = makeModal("Text Channels");
    const overlay = container.querySelector("[data-testid='create-channel-modal']");
    expect(overlay).not.toBeNull();
    modal.destroy?.();
  });

  it("offers every channel type under a text-sounding category", () => {
    const { modal } = makeModal("Text Channels");
    expect(typeOptionValues()).toEqual(["text", "voice", "announcement"]);
    modal.destroy?.();
  });

  it("offers every channel type under a voice-sounding category too", () => {
    const { modal } = makeModal("Voice Channels");
    expect(typeOptionValues()).toEqual(["text", "voice", "announcement"]);
    modal.destroy?.();
  });

  const categoryChannels = [
    {
      id: 1,
      name: "general",
      type: "text",
      category: "Chat",
      category_id: 2,
      category_position: 0,
      position: 0,
      can_send: true,
      can_delete_others: false,
      can_pin: false,
    },
    {
      id: 2,
      name: "lounge",
      type: "voice",
      category: "Gaming",
      category_id: 5,
      category_position: 1,
      position: 1,
      can_send: true,
      can_delete_others: false,
      can_pin: false,
    },
    {
      id: 3,
      name: "loose",
      type: "text",
      category: null,
      category_id: 0,
      position: 2,
      can_send: true,
      can_delete_others: false,
      can_pin: false,
    },
  ] as const;
  const select = () =>
    container.querySelector("[data-testid='channel-category-select']") as HTMLSelectElement;

  it("pre-selects the category the create was opened from", () => {
    setChannels(categoryChannels);
    const { modal } = makeModal({ id: 5, name: "Gaming" });
    expect(select().value).toBe("id:5");
    expect(select().hasAttribute("disabled")).toBe(false);
    modal.destroy?.();
  });

  it("pre-selects No category from the server menu", () => {
    setChannels(categoryChannels);
    const { modal } = makeModal(NO_CATEGORY);
    expect(select().value).toBe("");
    modal.destroy?.();
  });

  it("offers No category first, then the known categories", () => {
    setChannels(categoryChannels);
    const { modal } = makeModal({ id: 2, name: "Chat" });
    expect(Array.from(select().options).map((o) => [o.value, o.textContent])).toEqual([
      ["", "No category"],
      ["id:2", "Chat"],
      ["id:5", "Gaming"],
    ]);
    modal.destroy?.();
  });

  it("offers the free-text categories of a server that sends no ids, by name", () => {
    setChannels([
      {
        ...CHANNEL_VERDICTS,
        id: 1,
        name: "general",
        type: "text",
        category: "Chat",
        position: 0,
      },
    ]);
    const { modal } = makeModal("Chat");
    expect(select().value).toBe("name:Chat");
    modal.destroy?.();
  });

  it("pre-selects the type hint it was given and submits that type", async () => {
    const onCreate = vi.fn(async (_data: { type: string }) => {});
    const { modal } = makeModal(NO_CATEGORY, { type: "voice", onCreate });
    expect(checkedType()).toBe("voice");
    const voice = container.querySelector("[data-testid='channel-type-select-voice']")!;
    expect(voice.getAttribute("tabindex")).toBe("0");
    expect(
      container.querySelector("[data-testid='channel-name-input']")?.getAttribute("placeholder"),
    ).toBe("lounge");
    submitNamed("lounge");
    await vi.waitFor(() => expect(onCreate).toHaveBeenCalledTimes(1));
    expect(onCreate.mock.calls[0]![0].type).toBe("voice");
    modal.destroy?.();
  });

  it("starts on Text without a type hint", () => {
    const { modal } = makeModal("Chat");
    expect(checkedType()).toBe("text");
    modal.destroy?.();
  });

  it("orders the fields Type, Name, Topic, Category", () => {
    const { modal } = makeModal("Chat");
    const groups = Array.from(container.querySelectorAll(".modal-body > .form-group"));
    const groupOf = (testId: string): number =>
      groups.indexOf(container.querySelector(`[data-testid='${testId}']`)!.closest(".form-group")!);
    expect(
      [
        "channel-type-select",
        "channel-name-input",
        "channel-topic-input",
        "channel-category-select",
      ].map(groupOf),
    ).toEqual([0, 1, 2, 3]);
    modal.destroy?.();
  });

  it("describes what each type is for", () => {
    applyReadyCapabilities({ forums: true });
    const { modal } = makeModal("Chat");
    expect(
      typeCards().map((card) => [
        card.querySelector(".radio-card-label")?.textContent,
        card.querySelector(".radio-card-desc")?.textContent,
      ]),
    ).toEqual([
      ["Text", "Chat, images and links"],
      ["Voice", "Talk, camera and screen share"],
      ["Announcement", "Only some roles can post"],
      ["Forum", "Posts, each with its own replies"],
    ]);
    modal.destroy?.();
    resetServerCapabilities();
  });

  it("arrow keys move the choice, wrap, and submit the type they land on", async () => {
    const onCreate = vi.fn(async (_data: { type: string }) => {});
    const { modal } = makeModal("Chat", { onCreate });
    const key = (k: string): KeyboardEvent => {
      const e = new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true });
      (document.activeElement as HTMLElement).dispatchEvent(e);
      return e;
    };
    const text = container.querySelector<HTMLButtonElement>(
      "[data-testid='channel-type-select-text']",
    )!;
    text.focus();
    expect(key("ArrowRight").defaultPrevented).toBe(true);
    expect(checkedType()).toBe("voice");
    expect(document.activeElement?.getAttribute("data-value")).toBe("voice");
    expect(text.getAttribute("tabindex")).toBe("-1");
    key("ArrowDown");
    expect(checkedType()).toBe("announcement");
    key("ArrowDown");
    expect(checkedType()).toBe("text");
    key("ArrowUp");
    expect(checkedType()).toBe("announcement");
    expect(key("Tab").defaultPrevented).toBe(false);
    submitNamed("news");
    await vi.waitFor(() => expect(onCreate).toHaveBeenCalledTimes(1));
    expect(onCreate.mock.calls[0]![0].type).toBe("announcement");
    modal.destroy?.();
  });

  it("leads the name field with the chosen type's icon", () => {
    const { modal } = makeModal("Chat");
    const icon = (): string | null | undefined =>
      container.querySelector(".input-leading-icon svg")?.getAttribute("data-icon");
    expect(icon()).toBe("hash");
    pickType("voice");
    expect(icon()).toBe("volume-2");
    pickType("announcement");
    expect(icon()).toBe("megaphone");
    modal.destroy?.();
  });

  it("submits the chosen category id rather than the one it opened on", async () => {
    setChannels(categoryChannels);
    const onCreate = vi.fn(async () => {});
    const { modal } = makeModal({ id: 2, name: "Chat" }, { onCreate });

    (container.querySelector("[data-testid='channel-name-input']") as HTMLInputElement).value =
      "lounge";
    select().value = "id:5";
    pickType("voice");
    (container.querySelector("[data-testid='channel-create-submit']") as HTMLButtonElement).click();

    await vi.waitFor(() => {
      expect(onCreate).toHaveBeenCalledWith({
        name: "lounge",
        type: "voice",
        category_id: 5,
        position: expect.any(Number),
      });
    });
    modal.destroy?.();
  });

  it("No category sends both fields, so a server from before categories clears it too", async () => {
    setChannels(categoryChannels);
    const onCreate = vi.fn(async (_data: object) => {});
    const { modal } = makeModal({ id: 2, name: "Chat" }, { onCreate });
    (container.querySelector("[data-testid='channel-name-input']") as HTMLInputElement).value = "x";
    select().value = "";
    (container.querySelector("[data-testid='channel-create-submit']") as HTMLButtonElement).click();
    await vi.waitFor(() => expect(onCreate).toHaveBeenCalled());
    expect(onCreate.mock.calls[0]![0]).toMatchObject({ category_id: 0, category: "" });
    modal.destroy?.();
  });

  it("shows error when submitting with empty name", () => {
    const onCreate = vi.fn(async () => {});
    const { modal } = makeModal("Text Channels", { onCreate });

    const submitBtn = container.querySelector(
      "[data-testid='channel-create-submit']",
    ) as HTMLButtonElement;
    submitBtn.click();

    const error = container.querySelector("[data-testid='channel-create-error']");
    expect(error?.textContent).toContain("required");
    expect(onCreate).not.toHaveBeenCalled();
    modal.destroy?.();
  });

  it("calls onCreate with correct data when name is provided", async () => {
    const onCreate = vi.fn(async () => {});
    const { modal } = makeModal("Text Channels", { onCreate });

    submitNamed("test-channel");

    // Wait for async handler
    await vi.waitFor(() => {
      expect(onCreate).toHaveBeenCalledWith({
        name: "test-channel",
        type: "text",
        category: "Text Channels",
        position: expect.any(Number),
      });
    });

    modal.destroy?.();
  });

  describe("topic and Enter", () => {
    const q = <T extends HTMLElement>(id: string): T =>
      container.querySelector(`[data-testid='${id}']`) as T;
    const press = (init: KeyboardEventInit): KeyboardEvent => {
      const e = new KeyboardEvent("keydown", {
        key: "Enter",
        bubbles: true,
        cancelable: true,
        ...init,
      });
      q("channel-name-input").dispatchEvent(e);
      return e;
    };

    it("has an optional topic field capped at the server's length", () => {
      const { modal } = makeModal("Chat");
      const topic = q<HTMLInputElement>("channel-topic-input");
      expect(topic.getAttribute("maxlength")).toBe("1024");
      expect(container.querySelector("label[for='create-channel-topic']")).not.toBeNull();
      modal.destroy?.();
    });

    it("caps the name at the server's 100 characters and shows the limit", () => {
      const { modal } = makeModal("Chat");
      const name = q<HTMLInputElement>("channel-name-input");
      expect(name.maxLength).toBe(200);
      const hintId = name.getAttribute("aria-describedby")!.split(" ").at(-1)!;
      expect(container.querySelector(`#${hintId}`)?.textContent).toContain("100 characters");
      name.value = "n".repeat(120);
      name.dispatchEvent(new Event("input", { bubbles: true }));
      expect(name.value).toHaveLength(100);
      modal.destroy?.();
    });

    it("sends a trimmed topic when given", async () => {
      const onCreate = vi.fn(async (_d: { name: string; topic?: string }) => {});
      const { modal } = makeModal("Chat", { onCreate });
      q<HTMLInputElement>("channel-name-input").value = "a";
      q<HTMLInputElement>("channel-topic-input").value = "  hello  ";
      q<HTMLButtonElement>("channel-create-submit").click();
      await vi.waitFor(() => expect(onCreate).toHaveBeenCalledTimes(1));
      expect(onCreate.mock.calls[0]![0]).toMatchObject({ name: "a", topic: "hello" });

      modal.destroy?.();
    });

    it("omits a blank topic", async () => {
      const onCreate = vi.fn(async (_d: { name: string; topic?: string }) => {});
      const { modal } = makeModal("Chat", { onCreate });
      q<HTMLInputElement>("channel-name-input").value = "a";
      q<HTMLInputElement>("channel-topic-input").value = "   ";
      q<HTMLButtonElement>("channel-create-submit").click();
      await vi.waitFor(() => expect(onCreate).toHaveBeenCalledTimes(1));
      expect("topic" in onCreate.mock.calls[0]![0]).toBe(false);
      modal.destroy?.();
    });

    it("Enter in the name field submits", async () => {
      const onCreate = vi.fn(async () => {});
      const { modal } = makeModal("Chat", { onCreate });
      q<HTMLInputElement>("channel-name-input").value = "fresh";
      const e = press({});
      expect(e.defaultPrevented).toBe(true);
      await vi.waitFor(() => expect(onCreate).toHaveBeenCalledTimes(1));
      modal.destroy?.();
    });

    it("Enter does not submit while an IME is composing", () => {
      const onCreate = vi.fn(async () => {});
      const { modal } = makeModal("Chat", { onCreate });
      q<HTMLInputElement>("channel-name-input").value = "fresh";
      press({ isComposing: true });
      press({ keyCode: 229 });
      expect(onCreate).not.toHaveBeenCalled();
      modal.destroy?.();
    });

    it("Enter does not submit an empty name, and shows no error", () => {
      const onCreate = vi.fn(async () => {});
      const { modal } = makeModal("Chat", { onCreate });
      q<HTMLInputElement>("channel-name-input").value = "   ";
      press({});
      expect(onCreate).not.toHaveBeenCalled();
      modal.destroy?.();
    });

    it("a second Enter while the create is in flight does not submit twice", async () => {
      let release: () => void = () => {};
      const onCreate = vi.fn(
        () =>
          new Promise<void>((resolve) => {
            release = resolve;
          }),
      );
      const { modal } = makeModal("Chat", { onCreate });
      q<HTMLInputElement>("channel-name-input").value = "fresh";
      press({});
      press({});
      expect(onCreate).toHaveBeenCalledTimes(1);
      release();
      modal.destroy?.();
    });
  });

  it("sends position one past the highest in the category so the channel lands last", async () => {
    setChannels([
      {
        ...CHANNEL_VERDICTS,
        id: 1,
        name: "a",
        type: "text",
        category: "Chat",
        position: 3,
      },
      {
        ...CHANNEL_VERDICTS,
        id: 2,
        name: "b",
        type: "voice",
        category: "Chat",
        position: 7,
      },
      {
        ...CHANNEL_VERDICTS,
        id: 3,
        name: "c",
        type: "text",
        category: "Other",
        position: 40,
      },
    ]);
    const onCreate = vi.fn(
      async (_data: { position: number; category?: string; category_id?: number }) => {},
    );
    const { modal } = makeModal("Chat", { onCreate });
    submitNamed("fresh");
    await vi.waitFor(() => expect(onCreate).toHaveBeenCalled());
    expect(onCreate.mock.calls[0]![0]).toMatchObject({ category: "Chat", position: 8 });
    modal.destroy?.();
  });

  it("counts uncategorized voice channels when creating from the synthetic Voice group", async () => {
    setChannels([
      readyChannel(1, "v1", 3, "voice"),
      {
        ...CHANNEL_VERDICTS,
        id: 2,
        name: "v2",
        type: "voice",
        category: "",
        position: 5,
      },
      readyChannel(3, "t", 9),
    ]);
    const onCreate = vi.fn(
      async (_data: { position: number; category?: string; category_id?: number }) => {},
    );
    const { modal } = makeModal(NO_CATEGORY, { onCreate, type: "voice" });
    submitNamed("fresh");
    await vi.waitFor(() => expect(onCreate).toHaveBeenCalled());
    expect(onCreate.mock.calls[0]![0].position).toBe(6);
    modal.destroy?.();
  });

  it("sends position one past the highest in a category chosen by id", async () => {
    setChannels([
      {
        can_send: true,
        can_delete_others: false,
        can_pin: false,
        id: 1,
        name: "a",
        type: "text",
        category: "Chat",
        category_id: 2,
        position: 3,
      },
      {
        can_send: true,
        can_delete_others: false,
        can_pin: false,
        id: 2,
        name: "b",
        type: "voice",
        category: "Chat",
        category_id: 2,
        position: 7,
      },
      {
        can_send: true,
        can_delete_others: false,
        can_pin: false,
        id: 3,
        name: "c",
        type: "text",
        category: "Other",
        category_id: 3,
        position: 40,
      },
    ]);
    const onCreate = vi.fn(async (_data: { position: number; category_id?: number }) => {});
    const { modal } = makeModal({ id: 2, name: "Chat" }, { onCreate });
    submitNamed("fresh");
    await vi.waitFor(() => expect(onCreate).toHaveBeenCalled());
    expect(onCreate.mock.calls[0]![0]).toMatchObject({ category_id: 2, position: 8 });
    modal.destroy?.();
  });

  it("sorts the first channel of a brand-new category below every other channel", async () => {
    setChannels([
      {
        ...CHANNEL_VERDICTS,
        id: 1,
        name: "a",
        type: "text",
        category: "Chat",
        position: 3,
      },
    ]);
    const onCreate = vi.fn(
      async (_data: { position: number; category?: string; category_id?: number }) => {},
    );
    const { modal } = makeModal("Brand New", { onCreate });
    submitNamed("fresh");
    await vi.waitFor(() => expect(onCreate).toHaveBeenCalled());
    expect(onCreate.mock.calls[0]![0]).toMatchObject({ position: 4 });
    modal.destroy?.();
  });

  it("calls onClose when close button is clicked", () =>
    checkClickCloses(openDialog, container, ".modal-close"));

  it("removes overlay on destroy", () =>
    checkOverlayRemovedOnDestroy(openDialog, container, "[data-testid='create-channel-modal']"));

  it("shows error message when onCreate rejects with Error", async () => {
    const onCreate = vi.fn().mockRejectedValue(new Error("Name already exists"));
    const { modal } = makeModal("Text Channels", { onCreate });

    const submitBtn = submitNamed("duplicate");

    await vi.waitFor(() => {
      const error = container.querySelector("[data-testid='channel-create-error']");
      expect(error?.textContent).toBe("Name already exists");
    });

    // Button should be re-enabled
    expect(submitBtn.hasAttribute("disabled")).toBe(false);
    expect(submitBtn.textContent).toBe("Create channel");

    modal.destroy?.();
  });

  it("shows generic error when onCreate rejects with non-Error", async () => {
    const onCreate = vi.fn().mockRejectedValue("string error");
    const { modal } = makeModal("Text Channels", { onCreate });

    submitNamed("test");

    await vi.waitFor(() => {
      const error = container.querySelector("[data-testid='channel-create-error']");
      expect(error?.textContent).toBe("Failed to create channel");
    });

    modal.destroy?.();
  });

  it("disables submit button and shows 'Creating...' while creating", async () => {
    let resolveCreate: (() => void) | undefined;
    const onCreate = vi.fn<NonNullable<CreateChannelModalOptions["onCreate"]>>(
      () =>
        new Promise<void>((resolve) => {
          resolveCreate = resolve;
        }),
    );
    const { modal } = makeModal("Text Channels", { onCreate });

    const submitBtn = submitNamed("new-channel");

    expect(submitBtn.hasAttribute("disabled")).toBe(true);
    expect(submitBtn.textContent).toBe("Creating...");

    resolveCreate?.();
    modal.destroy?.();
  });

  it("calls onClose when cancel button is clicked", () =>
    checkClickCloses(openDialog, container, ".btn-modal-cancel"));

  it("calls onClose on backdrop click", () =>
    checkBackdropClickCloses(openDialog, container, "[data-testid='create-channel-modal']"));

  it("stays open when a drag-select ends on the backdrop", () =>
    checkDragSelectKeepsOpen(openDialog, container, "[data-testid='create-channel-modal']"));

  it("clears previous error when submitting valid data after error", async () => {
    const onCreate = vi
      .fn()
      .mockRejectedValueOnce(new Error("First error"))
      .mockResolvedValueOnce(undefined);
    const { modal } = makeModal("Text Channels", { onCreate });

    const nameInput = container.querySelector(
      "[data-testid='channel-name-input']",
    ) as HTMLInputElement;
    nameInput.value = "test";

    const submitBtn = container.querySelector(
      "[data-testid='channel-create-submit']",
    ) as HTMLButtonElement;
    submitBtn.click();

    await vi.waitFor(() => {
      expect(container.querySelector("[data-testid='channel-create-error']")?.textContent).toBe(
        "First error",
      );
    });

    // Try again with a valid name
    nameInput.value = "valid-name";
    submitBtn.click();

    // Error should be hidden
    const error = container.querySelector("[data-testid='channel-create-error']") as HTMLElement;
    expect(error.style.display).toBe("none");

    modal.destroy?.();
  });

  // ── dialog accessibility contract (DC-13) ──────────────────────────────────

  it("stamps dialog semantics named by the header title", () =>
    checkModalSemantics(openDialog, container, "create-channel-title", "Create channel"));

  it("labels the icon-only close button", () => checkCloseButtonLabelled(openDialog, container));

  it("Escape calls onClose without creating", () => checkEscapeCancels(openDialog));

  it("Escape that cancels an IME candidate keeps it open; a plain Escape still closes", () =>
    checkEscapeKeepsImeCandidate(openDialog));

  it("ignores Escape after destroy", () => checkEscapeIgnoredAfterDestroy(openDialog));

  it("focuses the name input on open and restores focus on destroy", () =>
    checkFocusMovesInAndRestores(openDialog, container, "[data-testid='channel-name-input']"));
});
