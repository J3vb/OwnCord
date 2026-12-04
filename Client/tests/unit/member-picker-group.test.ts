import { describe, it, expect, vi, beforeEach } from "vitest";
import { memberRow, useMemberPickerHarness } from "../helpers/memberPickerHarness";
import { createMemberPickerModal } from "../../src/features/direct-messages/MemberPickerModal";
import { membersStore } from "@stores/members.store";
import { MAX_GROUP_DM_PARTICIPANTS } from "@lib/constants";

function seedMembers(count: number): void {
  const members = new Map<number, ReturnType<typeof memberRow>>();
  members.set(1, memberRow(1, "me"));
  for (let i = 2; i <= count + 1; i++) {
    members.set(i, memberRow(i, `user${i}`));
  }
  membersStore.setState((prev) => ({ ...prev, members }));
}

let container: HTMLDivElement;
// Every picker a test opens is destroyed in afterEach so its document keydown
// listener does not outlive the test.
const { opened } = useMemberPickerHarness((c) => {
  container = c;
});

beforeEach(() => {
  seedMembers(4);
});

function open(opts: Partial<Parameters<typeof createMemberPickerModal>[0]> = {}) {
  const picker = createMemberPickerModal({
    onSelect: vi.fn(),
    onSelectGroup: vi.fn().mockResolvedValue(null),
    onClose: vi.fn(),
    ...opts,
  });
  picker.mount(container);
  opened.push(picker);
  return picker;
}

const rows = (): HTMLElement[] => [
  ...document.querySelectorAll<HTMLElement>(".dm-member-picker-item"),
];
const confirm = (): HTMLElement =>
  document.querySelector('[data-testid="dm-picker-create"]') as HTMLElement;
const nameInput = (): HTMLInputElement =>
  document.querySelector('[data-testid="dm-group-name"]') as HTMLInputElement;

describe("member picker — multi-select", () => {
  it("excludes the current user from the list", () => {
    open();
    expect(rows()).toHaveLength(4);
    expect(document.querySelector('[data-testid="dm-picker-member-1"]')).toBeNull();
  });

  it("hides the confirm button until something is selected", () => {
    open();
    expect(confirm().style.display).toBe("none");
  });

  it("offers a plain DM for a single selection", () => {
    const onSelect = vi.fn();
    open({ onSelect });

    rows()[0]!.click();
    expect(confirm().style.display).toBe("");
    expect(confirm().textContent).toBe("Create DM");
    // A one-person selection is not a group, so it is not offered a name.
    expect(nameInput().style.display).toBe("none");

    confirm().click();
    expect(onSelect).toHaveBeenCalledWith(2);
  });

  it("offers a group DM for two or more selections", () => {
    const onSelectGroup = vi.fn().mockResolvedValue(null);
    open({ onSelectGroup });

    rows()[0]!.click();
    rows()[1]!.click();
    expect(confirm().textContent).toBe("Create Group DM (3)");
    expect(nameInput().style.display).toBe("");

    nameInput().value = "  Lunch crew  ";
    confirm().click();
    expect(onSelectGroup).toHaveBeenCalledWith([2, 3], "Lunch crew");
  });

  it("toggles a selection off on a second click", () => {
    open();
    rows()[0]!.click();
    expect(rows()[0]!.classList.contains("selected")).toBe(true);
    rows()[0]!.click();
    expect(rows()[0]!.classList.contains("selected")).toBe(false);
    expect(confirm().style.display).toBe("none");
  });

  // The server's cap counts the creator, so the picker allows one fewer.
  it("refuses selections past the participant cap", () => {
    seedMembers(MAX_GROUP_DM_PARTICIPANTS + 3);
    const picker = open();

    const all = rows();
    for (const row of all) row.click();

    const selected = all.filter((r) => r.classList.contains("selected"));
    expect(selected).toHaveLength(MAX_GROUP_DM_PARTICIPANTS - 1);
    expect(confirm().textContent).toBe(`Create Group DM (${MAX_GROUP_DM_PARTICIPANTS})`);

    picker.destroy?.();
  });

  it("stays single-select when no group callback is supplied", () => {
    const onSelect = vi.fn();
    createMemberPickerModal({ onSelect, onClose: vi.fn() }).mount(container);

    rows()[0]!.click();
    expect(onSelect).toHaveBeenCalledWith(2);
    // No confirm step: one click is the whole interaction.
    expect(document.querySelector(".modal-overlay.visible")).toBeNull();
  });

  it("closes the modal on confirm", () => {
    open();
    rows()[0]!.click();
    confirm().click();
    expect(document.querySelector(".modal-overlay.visible")).toBeNull();
  });

  it("closes once a group is created", async () => {
    open();
    rows()[0]!.click();
    rows()[1]!.click();
    confirm().click();
    // Held while the request runs, so a second press cannot create it twice.
    expect((confirm() as HTMLButtonElement).disabled).toBe(true);
    await vi.waitFor(() => expect(document.querySelector(".modal-overlay.visible")).toBeNull());
  });

  it("stays open with the picks and the name when the create is refused, and tries again", async () => {
    const onSelectGroup = vi
      .fn()
      .mockResolvedValueOnce("One of these people can't be added right now.")
      .mockResolvedValueOnce(null);
    open({ onSelectGroup });
    rows()[0]!.click();
    rows()[1]!.click();
    nameInput().value = "Lunch crew";
    confirm().click();

    const error = (): HTMLElement =>
      document.querySelector('[data-testid="dm-picker-error"]') as HTMLElement;
    await vi.waitFor(() => expect(error().hidden).toBe(false));
    expect(error().textContent).toBe("One of these people can't be added right now.");
    expect(document.querySelector(".modal-overlay.visible")).not.toBeNull();
    expect(nameInput().value).toBe("Lunch crew");
    expect(confirm().textContent).toBe("Create Group DM (3)");
    expect((confirm() as HTMLButtonElement).disabled).toBe(false);

    confirm().click();
    await vi.waitFor(() => expect(document.querySelector(".modal-overlay.visible")).toBeNull());
    expect(onSelectGroup).toHaveBeenCalledTimes(2);
    expect(onSelectGroup).toHaveBeenLastCalledWith([2, 3], "Lunch crew");
  });
});
