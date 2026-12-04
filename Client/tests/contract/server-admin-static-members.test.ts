// CONTRACT TEST. The artifact under test is owned by Server/admin; the runner
// lives here because placement follows capability, not ownership — the Go
// module carries no JavaScript engine, so nothing under Server/ can execute
// this SPA. See docs/contributing.md#testing for the membership rule.
//
// AO-4, the Members page: search, the role filter and the Banned tab go to the
// server; the tabs and the row overflow menu work from the keyboard; and the
// page never offers an action on your own account or on anyone at or above
// your rank. Server/admin/members_test.go pins the server half of both.
import { describe, it, expect, afterEach } from "vitest";
import { JSDOM } from "jsdom";
import {
  adminHtmlWithBridge,
  jsonResponder,
  loadPanelWithFetch,
  recordLabelled,
  scriptedPanelFetch,
  type SentBody as Sent,
} from "../helpers/adminPanelFetch";

const BRIDGE = `<script>
window.__test = {
  get state(){return state},
  renderUsers: renderUsers,
  closeModal: closeModal
};
</script>`;
const ADMIN_HTML = adminHtmlWithBridge(BRIDGE);

const ADMINISTRATOR = 0x40000000;
const MANAGE_ROLES = 0x1000000;
const BAN_MEMBERS = 0x80000;
const MANAGE_NICKNAMES = 0x800000;

type Responder = (path: string, method: string) => unknown;

interface Bridge {
  state: any;
  renderUsers: () => Promise<string>;
  closeModal: () => void;
}

let dom: JSDOM | undefined;

async function boot(calls: string[], respond: Responder, sent: Sent[] = []) {
  dom = loadPanelWithFetch(
    ADMIN_HTML,
    scriptedPanelFetch(recordLabelled(calls, sent), jsonResponder(respond)),
  );
  const settle = (ms = 0) => new Promise((resolve) => dom!.window.setTimeout(resolve, ms));
  await settle();
  calls.length = 0;
  // What core.js showApp does after sign-in: jsdom, like a browser, only
  // focuses what is displayed.
  dom.window.document.getElementById("adminShell")!.classList.remove("hidden");
  const bridge = (dom.window as unknown as { __test: Bridge }).__test;
  const doc = dom.window.document;
  const show = async (me: Record<string, unknown>) => {
    bridge.state.me = me;
    bridge.state.section = "users";
    doc.getElementById("content")!.innerHTML = await bridge.renderUsers();
  };
  const key = (el: Element, k: string) =>
    el.dispatchEvent(new dom!.window.KeyboardEvent("keydown", { key: k, bubbles: true }));
  return { bridge, doc, settle, show, key };
}

const ROLES = [
  { id: 1, name: "Owner", position: 100 },
  { id: 2, name: "Admin", position: 80 },
  { id: 3, name: "Moderator", position: 60 },
  { id: 4, name: "Member", position: 40 },
];

afterEach(() => {
  dom?.window?.close();
  dom = undefined;
});

/** Clicks Edit on member `id`'s row and returns the dialog it opens. */
async function openEditUser(env: Awaited<ReturnType<typeof boot>>, id: number) {
  (
    env.doc.querySelector(`[data-action="openEditUser"][data-args^="[${id},"]`) as HTMLElement
  ).click();
  await env.settle();
  return env.doc.getElementById("modalInner")!;
}

describe("Server/admin/static — Members", () => {
  it("searches, filters by role and lists bans on the server, keeping focus in the search box", async () => {
    const calls: string[] = [];
    const { doc, settle, show, key } = await boot(calls, (p) => {
      if (p.startsWith("/registrations"))
        return [{ id: 9, username: "applicant", created_at: "2026-09-01 10:00:00" }];
      if (p === "/roles") return ROLES;
      if (p.startsWith("/users?"))
        return p.includes("q=ali")
          ? [{ id: 5, username: "alice", role_id: 4, role_position: 40 }]
          : [
              { id: 5, username: "alice", role_id: 4, role_position: 40 },
              { id: 6, username: "bob", role_id: 4, role_position: 40 },
            ];
      return {};
    });
    await show({ id: 1, permissions: ADMINISTRATOR, role_position: 100, is_owner: true });
    const users = () => calls.filter((c) => c.startsWith("GET /users?"));

    // Unfiltered: the plain over-fetch, nothing appended.
    expect(users()).toEqual(["GET /users?limit=51&offset=0"]);
    expect(doc.getElementById("membersSummary")!.textContent).toBe("2 members");
    const tabs = [...doc.querySelectorAll('[role="tab"]')];
    expect(tabs.map((t) => t.textContent)).toEqual(["All", "Pending1", "Banned"]);
    expect(tabs[0]!.getAttribute("aria-selected")).toBe("true");

    // Typing searches the server after a pause and replaces only the list.
    const search = doc.getElementById("membersSearch") as HTMLInputElement;
    search.focus();
    search.value = "ali";
    search.dispatchEvent(new dom!.window.Event("input", { bubbles: true }));
    await settle(300);
    expect(users().at(-1)).toBe("GET /users?limit=51&offset=0&q=ali");
    expect(doc.activeElement).toBe(search);
    expect(doc.querySelectorAll("#membersList tbody tr")).toHaveLength(1);
    expect(doc.getElementById("membersSummary")!.textContent).toBe("1 member match");

    // The role filter is a query parameter too, and goes back to page 1.
    const role = doc.getElementById("membersRole") as HTMLSelectElement;
    expect([...role.options].map((o) => o.textContent)).toEqual([
      "All roles",
      "Owner",
      "Admin",
      "Moderator",
      "Member",
    ]);
    role.value = "3";
    role.dispatchEvent(new dom!.window.Event("change", { bubbles: true }));
    await settle();
    expect(users().at(-1)).toBe("GET /users?limit=51&offset=0&q=ali&role_id=3");

    // Banned is a server filter, not a hidden column; focus stays on the tab.
    (doc.getElementById("membersTab-banned") as HTMLElement).click();
    await settle();
    expect(users().at(-1)).toBe("GET /users?limit=51&offset=0&q=ali&role_id=3&banned=1");
    expect(doc.activeElement?.id).toBe("membersTab-banned");
    expect(doc.getElementById("membersPanel")!.getAttribute("aria-labelledby")).toBe(
      "membersTab-banned",
    );

    // Arrow keys move between tabs (ARIA tabs); Pending lists the applications.
    key(doc.activeElement!, "ArrowLeft");
    await settle();
    expect(doc.activeElement?.id).toBe("membersTab-pending");
    expect(doc.getElementById("membersSearch")).toBeNull();
    expect(doc.getElementById("membersPanel")!.textContent).toContain("applicant");
    expect(doc.querySelector('[data-action="decideRegistration"]')!.textContent).toBe(
      "Approve applicant",
    );
  });

  it("says the pending list failed to load instead of showing an empty queue", async () => {
    let fail = true;
    const { doc, settle, show } = await boot([], (p) => {
      if (p.startsWith("/registrations"))
        return fail
          ? { __status: 500, body: { error: "INTERNAL", message: "database is locked" } }
          : [{ id: 9, username: "applicant", created_at: "2026-09-01 10:00:00" }];
      if (p === "/roles") return ROLES;
      if (p.startsWith("/users?")) return [];
      return {};
    });
    await show({ id: 1, permissions: ADMINISTRATOR, role_position: 100, is_owner: true });
    (doc.getElementById("membersTab-pending") as HTMLElement).click();
    await settle();
    const panel = doc.getElementById("membersPanel")!;
    expect(panel.textContent).toContain("database is locked");
    expect(panel.textContent).not.toContain("No registrations are waiting");
    fail = false;
    (panel.querySelector('[data-action="renderContent"]') as HTMLElement).click();
    await settle(20);
    expect(doc.getElementById("membersPanel")!.textContent).toContain("applicant");
  });

  it("asks for confirmation before denying an application, and can cancel", async () => {
    const calls: string[] = [];
    const { doc, settle, show } = await boot(calls, (p) => {
      if (p.startsWith("/registrations"))
        return [{ id: 9, username: "applicant", created_at: "2026-09-01 10:00:00" }];
      if (p === "/roles") return ROLES;
      if (p.startsWith("/users?")) return [];
      return {};
    });
    await show({ id: 1, permissions: ADMINISTRATOR, role_position: 100, is_owner: true });
    (doc.getElementById("membersTab-pending") as HTMLElement).click();
    await settle();

    // Deny opens a confirmation naming the applicant; no request is sent yet.
    (
      doc.querySelector(
        '[data-action="decideRegistration"][data-args=\'[9,"deny","applicant"]\']',
      ) as HTMLElement
    ).click();
    await settle();
    expect(doc.getElementById("modal")!.classList.contains("visible")).toBe(true);
    expect(doc.getElementById("modalInner")!.textContent).toContain("applicant");
    expect(calls).not.toContain("POST /registrations/9/deny");

    // Cancel closes it and still sends nothing.
    (doc.querySelector('#modalInner [data-action="closeModal"]') as HTMLElement).click();
    await settle();
    expect(calls).not.toContain("POST /registrations/9/deny");

    // Reopening and confirming sends exactly the deny.
    (
      doc.querySelector(
        '[data-action="decideRegistration"][data-args=\'[9,"deny","applicant"]\']',
      ) as HTMLElement
    ).click();
    await settle();
    (
      doc.querySelector('#modalInner [data-action="confirmDenyRegistration"]') as HTMLElement
    ).click();
    await settle();
    expect(calls).toContain("POST /registrations/9/deny");
  });

  it("hides the Pending tab from a principal who cannot decide registrations", async () => {
    const calls: string[] = [];
    const { doc, show } = await boot(calls, (p) => (p.startsWith("/users?") ? [] : {}));
    await show({ id: 1, permissions: BAN_MEMBERS, role_position: 60 });
    expect([...doc.querySelectorAll('[role="tab"]')].map((t) => t.textContent)).toEqual([
      "All",
      "Banned",
    ]);
    expect(calls).not.toContain("GET /registrations");
    expect(doc.getElementById("membersSummary")!.textContent).toBe("No members yet");
  });

  it("offers only Upload limit on your own account and nothing on anyone at or above your rank", async () => {
    const calls: string[] = [];
    const { doc, settle, show } = await boot(calls, (p) => {
      if (p === "/roles") return ROLES;
      if (p.startsWith("/users?"))
        return [
          { id: 1, username: "me", role_id: 2, role_position: 80 },
          { id: 2, username: "boss", role_id: 1, role_position: 100 },
          { id: 3, username: "peer", role_id: 2, role_position: 80 },
          { id: 4, username: "member", role_id: 4, role_position: 40 },
        ];
      return {};
    });
    // An admin (position 80), not the owner.
    await show({ id: 1, permissions: ADMINISTRATOR, role_position: 80, is_owner: false });

    const more = (id: number) =>
      doc.querySelector(
        `[data-action="toggleMemberMenu"][data-args="[${id}]"]`,
      ) as HTMLButtonElement;
    expect(more(1).disabled).toBe(false);
    more(1).click();
    expect(
      [...doc.querySelectorAll("#memberMenu [data-action]")].map((b) =>
        b.getAttribute("data-action"),
      ),
    ).toEqual(["openUploadLimit"]);
    more(1).click();
    expect(more(2).disabled).toBe(true);
    expect(more(2).getAttribute("aria-label")).toMatch(/at or above yours/);
    expect(more(3).disabled).toBe(true);
    expect(more(4).disabled).toBe(false);
    // Every row keeps its one visible Manage button, so the columns line up.
    expect(doc.querySelectorAll('[data-action="openEditUser"]')).toHaveLength(4);
    expect(doc.querySelector("tbody tr")!.textContent).toContain("You");

    const manage = async (id: number) => {
      (
        doc.querySelector(`[data-action="openEditUser"][data-args^="[${id},"]`) as HTMLElement
      ).click();
      await settle();
      const body = doc.getElementById("modalInner")!;
      const out = { select: !!body.querySelector("#editRoleSelect"), text: body.textContent ?? "" };
      dom!.window.document.getElementById("modal")!.classList.remove("visible");
      return out;
    };
    for (const id of [1, 2, 3]) {
      const m = await manage(id);
      expect(m.select, `row ${id}`).toBe(false);
      expect(m.text, `row ${id}`).toMatch(/cannot/);
    }
    expect((await manage(4)).select).toBe(true);

    // The lower-ranked row's menu is gated like the routes: no recovery
    // credential for a non-owner, erasure behind a separator.
    more(4).click();
    const items = [...doc.querySelectorAll("#memberMenu [role=menuitem]")].map((b) =>
      b.getAttribute("data-action"),
    );
    expect(items).toEqual(["openUploadLimit", "forceLogout", "openBanUser", "openEraseUser"]);
  });

  it("drives the overflow menu from the keyboard and returns focus to its button", async () => {
    const { bridge, doc, settle, show, key } = await boot([], (p) => {
      if (p.startsWith("/users?"))
        return [{ id: 4, username: "member", role_id: 4, role_position: 40 }];
      if (p === "/roles") return ROLES;
      return {};
    });
    await show({
      id: 1,
      permissions: ADMINISTRATOR | MANAGE_ROLES,
      role_position: 100,
      is_owner: true,
    });
    const more = doc.querySelector('[data-action="toggleMemberMenu"]') as HTMLButtonElement;
    const menu = doc.getElementById("memberMenu")!;

    more.focus();
    more.click();
    expect(more.getAttribute("aria-expanded")).toBe("true");
    expect(menu.getAttribute("aria-label")).toBe("Actions for member");
    const items = [...menu.querySelectorAll<HTMLElement>("[role=menuitem]")];
    expect(items.map((i) => i.textContent)).toEqual([
      "Upload limit",
      "Force logout",
      "Issue recovery credential",
      "Ban",
      "Erase account permanently",
    ]);
    expect(doc.activeElement).toBe(items[0]);
    key(doc.activeElement!, "ArrowDown");
    expect(doc.activeElement).toBe(items[1]);
    key(doc.activeElement!, "ArrowUp");
    key(doc.activeElement!, "ArrowUp");
    expect(doc.activeElement).toBe(items[4]);
    key(doc.activeElement!, "Home");
    expect(doc.activeElement).toBe(items[0]);

    // Escape closes the menu only (no dialog is open) and restores focus.
    key(doc.activeElement!, "Escape");
    expect(menu.classList.contains("hidden")).toBe(true);
    expect(more.getAttribute("aria-expanded")).toBe("false");
    expect(doc.activeElement).toBe(more);

    // Choosing an item closes the menu, opens its dialog, and closing the
    // dialog lands back on the menu button, not on a detached item.
    more.click();
    (menu.querySelector('[data-action="openBanUser"]') as HTMLElement).click();
    await settle();
    expect(menu.classList.contains("hidden")).toBe(true);
    expect(doc.getElementById("modal")!.classList.contains("visible")).toBe(true);
    expect(doc.getElementById("modalInner")!.textContent).toContain("Ban member from the server?");
    bridge.closeModal();
    expect(doc.activeElement).toBe(more);

    // A click elsewhere closes an open menu.
    more.click();
    doc.body.click();
    expect(menu.classList.contains("hidden")).toBe(true);
  });

  it("ignores a late, superseded list response instead of swapping the rows the menus act on", async () => {
    const held: Record<string, (rows: unknown) => void> = {};
    const hold = (q: string) => new Promise((resolve) => (held[q] = resolve));
    const ALL = [
      { id: 5, username: "alice", role_id: 4, role_position: 40 },
      { id: 6, username: "bob", role_id: 4, role_position: 40 },
    ];
    const { doc, settle, show } = await boot([], (p) => {
      if (p === "/roles") return ROLES;
      if (p.includes("banned=1"))
        return [{ id: 7, username: "tempbanned", role_id: 4, role_position: 40, banned: true }];
      if (p.includes("q=zz")) return hold("zz");
      if (p.includes("q=spam")) return hold("spam");
      if (p.startsWith("/users?")) return ALL;
      return {};
    });
    await show({ id: 1, permissions: ADMINISTRATOR, role_position: 100, is_owner: true });
    const search = (v: string) => {
      const box = doc.getElementById("membersSearch") as HTMLInputElement;
      box.value = v;
      box.dispatchEvent(new dom!.window.Event("input", { bubbles: true }));
    };
    const menuOpensFor = (id: number) => {
      const more = doc.querySelector(
        `[data-action="toggleMemberMenu"][data-args="[${id}]"]`,
      ) as HTMLButtonElement;
      more.click();
      const open = !doc.getElementById("memberMenu")!.classList.contains("hidden");
      doc.body.click();
      return open;
    };

    // Search "zz", clear it, and let the "zz" response land last.
    search("zz");
    await settle(300);
    search("");
    await settle(300);
    held.zz!([]);
    await settle();
    expect(doc.querySelectorAll("#membersList tbody tr")).toHaveLength(2);
    expect(menuOpensFor(5)).toBe(true);

    // Search "spam", switch to Banned, and let the search response land last.
    search("spam");
    await settle(300);
    (doc.getElementById("membersTab-banned") as HTMLElement).click();
    await settle();
    held.spam!([]);
    await settle();
    expect(doc.getElementById("membersList")!.textContent).toContain("tempbanned");
    expect(menuOpensFor(7)).toBe(true);
  });

  it("bans for the chosen duration, or permanently by default", async () => {
    const sent: Sent[] = [];
    const { doc, settle, show } = await boot(
      [],
      (p) => {
        if (p === "/roles") return ROLES;
        if (p.startsWith("/users?"))
          return [{ id: 4, username: "member", role_id: 4, role_position: 40 }];
        return {};
      },
      sent,
    );
    await show({ id: 1, permissions: ADMINISTRATOR, role_position: 100, is_owner: true });
    const ban = async (duration?: string) => {
      (doc.querySelector('[data-action="toggleMemberMenu"]') as HTMLElement).click();
      (doc.querySelector('#memberMenu [data-action="openBanUser"]') as HTMLElement).click();
      await settle();
      const select = doc.getElementById("banDuration") as HTMLSelectElement;
      expect(select.value).toBe("0");
      expect([...select.options].map((o) => [o.value, o.textContent])).toEqual([
        ["0", "Permanent"],
        ["1", "1 hour"],
        ["24", "1 day"],
        ["168", "7 days"],
        ["720", "30 days"],
      ]);
      expect(doc.querySelector('label[for="banDuration"]')).not.toBeNull();
      if (duration) select.value = duration;
      (doc.getElementById("banReason") as HTMLTextAreaElement).value = "spam";
      (doc.querySelector('#modalInner [data-action="confirmBan"]') as HTMLElement).click();
      await settle();
      return sent.filter((c) => c.call === "PATCH /users/4").at(-1)?.body;
    };

    expect(await ban()).toEqual({ banned: true, ban_reason: "spam" });
    expect(await ban("168")).toEqual({ banned: true, ban_reason: "spam", ban_duration_hours: 168 });
    expect(await ban("1")).toEqual({ banned: true, ban_reason: "spam", ban_duration_hours: 1 });
  });

  it("pages through more than one page of pending registrations", async () => {
    const calls: string[] = [];
    const applicants = Array.from({ length: 57 }, (_, i) => ({
      id: 100 + i,
      username: "applicant" + i,
      created_at: "2026-09-01 10:00:00",
    }));
    const { doc, settle, show } = await boot(calls, (p) => {
      const m = /^\/registrations\?limit=(\d+)&offset=(\d+)$/.exec(p);
      if (m) return applicants.slice(Number(m[2]), Number(m[2]) + Number(m[1]));
      if (p === "/registrations") return applicants.slice(0, 50);
      if (p === "/roles") return ROLES;
      if (p.startsWith("/users?")) return [];
      return {};
    });
    await show({ id: 1, permissions: ADMINISTRATOR, role_position: 100, is_owner: true });
    (doc.getElementById("membersTab-pending") as HTMLElement).click();
    await settle();

    const rows = () => doc.querySelectorAll("#membersPanel tbody tr");
    const next = () =>
      doc.querySelector('[data-action="turnPendingPage"][data-args="[1]"]') as HTMLButtonElement;
    const prev = () =>
      doc.querySelector('[data-action="turnPendingPage"][data-args="[-1]"]') as HTMLButtonElement;
    expect(calls).toContain("GET /registrations?limit=51&offset=0");
    expect(rows()).toHaveLength(50);
    expect(doc.getElementById("membersTab-pending")!.textContent).toBe("Pending50+");
    expect(prev().disabled).toBe(true);
    expect(next().disabled).toBe(false);

    next().click();
    await settle();
    expect(calls).toContain("GET /registrations?limit=51&offset=50");
    expect(rows()).toHaveLength(7);
    expect(doc.getElementById("membersPanel")!.textContent).toContain("applicant56");
    expect(doc.getElementById("membersPanel")!.textContent).not.toContain("applicant49");
    expect(doc.querySelector("#membersPanel .pagination-info")!.textContent).toBe("Page 2");
    expect(next().disabled).toBe(true);
    // The tab keeps the queue's size, not the size of the page on screen.
    expect(doc.getElementById("membersTab-pending")!.textContent).toBe("Pending50+");

    prev().click();
    await settle();
    expect(rows()).toHaveLength(50);
    expect(prev().disabled).toBe(true);
  });

  // WP 6.3g: a member can hold several roles. The row lists every one, and the
  // Manage dialog adds and removes them one at a time (PUT/DELETE
  // /users/{id}/roles/{roleId}) instead of replacing the whole set.
  describe("role chips", () => {
    const ME = {
      id: 1,
      permissions: ADMINISTRATOR | MANAGE_ROLES,
      role_position: 80,
      is_owner: false,
    };
    const chips = (el: Element) =>
      [...el.querySelectorAll(".role-chip .role-chip-name")].map((c) => c.textContent);

    it("lists every held role in the row and adds one with PUT", async () => {
      const calls: string[] = [];
      let held = [4];
      const env = await boot(calls, (p, method) => {
        if (p.startsWith("/users?"))
          return [
            { id: 4, username: "member", role_id: held[0], role_ids: held, role_position: 40 },
          ];
        if (p === "/roles") return ROLES;
        if (method === "PUT") held = [3, 4];
        return {};
      });
      await env.show(ME);
      expect(env.doc.querySelector("tbody tr td.col-role")!.textContent).toBe("Member");

      const body = await openEditUser(env, 4);
      expect(chips(body)).toEqual(["Member"]);
      // Only roles below the actor's own (80) and not already held are offered.
      const sel = body.querySelector("#editRoleSelect") as HTMLSelectElement;
      expect([...sel.options].map((o) => o.textContent)).toEqual(["Moderator"]);
      sel.value = "3";
      (body.querySelector('[data-action="addMemberRole"]') as HTMLElement).click();
      await env.settle();
      expect(calls).toContain("PUT /users/4/roles/3");
      expect(chips(env.doc.getElementById("modalInner")!)).toEqual(["Moderator", "Member"]);
    });

    it("names the top role from the list row on a fresh load with no role list", async () => {
      const env = await boot([], (p) => {
        if (p.startsWith("/users?"))
          return [
            {
              id: 4,
              username: "member",
              role_id: 7,
              role_name: "Helper",
              role_ids: [7, 4],
              role_position: 50,
            },
          ];
        return {};
      });
      await env.show({ id: 1, permissions: BAN_MEMBERS, role_position: 80, is_owner: false });
      expect(env.bridge.state.roleList?.length ?? 0).toBe(0);
      expect(chips(env.doc.querySelector("tbody tr td.col-role")!)).toEqual(["Helper", "Member"]);
    });

    it("removes a chip with DELETE, and the last chip has no remove button", async () => {
      const calls: string[] = [];
      let held = [3, 4];
      const env = await boot(calls, (p, method) => {
        if (p.startsWith("/users?"))
          return [
            { id: 4, username: "member", role_id: held[0], role_ids: held, role_position: 40 },
          ];
        if (p === "/roles") return ROLES;
        if (method === "DELETE") held = [4];
        return {};
      });
      await env.show(ME);
      expect(env.doc.querySelector("tbody tr td.col-role")!.textContent).toBe("ModeratorMember");

      let body = await openEditUser(env, 4);
      expect(body.querySelectorAll('[data-action="removeMemberRole"]')).toHaveLength(2);
      (
        body.querySelector('[data-action="removeMemberRole"][data-args="[4,3]"]') as HTMLElement
      ).click();
      await env.settle();
      expect(calls).toContain("DELETE /users/4/roles/3");

      body = env.doc.getElementById("modalInner")!;
      expect(chips(body)).toEqual(["Member"]);
      // Edge case 2: the last role cannot be removed from the panel.
      expect(body.querySelectorAll('[data-action="removeMemberRole"]')).toHaveLength(0);
      expect(body.textContent).toContain("must keep at least one role");
    });

    it("shows a role the actor cannot assign but does not let it be removed", async () => {
      // Edge case 1: Admin (80) sits at the actor's own rank, so it is shown
      // as a chip with no remove button while the lower role stays removable.
      const env = await boot([], (p) => {
        if (p.startsWith("/users?"))
          return [{ id: 4, username: "member", role_id: 4, role_ids: [2, 4], role_position: 40 }];
        if (p === "/roles") return ROLES;
        return {};
      });
      await env.show(ME);
      const body = await openEditUser(env, 4);
      expect(chips(body)).toEqual(["Admin", "Member"]);
      const removers = [...body.querySelectorAll('[data-action="removeMemberRole"]')];
      expect(removers.map((b) => b.getAttribute("data-args"))).toEqual(["[4,4]"]);
      expect(body.querySelector(".role-chip")!.getAttribute("title")).toMatch(/cannot/);
    });
  });
  // WP 6.4d: the nickname (users.display_name) in the list and the Manage
  // drawer, edited through PUT /api/v1/moderation/users/{id}/nickname.
  describe("nickname", () => {
    const NICK_PATH = "/api/v1/moderation/users/4/nickname";
    const ME = { id: 1, permissions: MANAGE_NICKNAMES, role_position: 80, is_owner: false };
    const member = (extra: Record<string, unknown> = {}) => ({
      id: 4,
      username: "member",
      role_id: 4,
      role_position: 40,
      ...extra,
    });
    const input = (body: HTMLElement) => body.querySelector("#memberNickInput") as HTMLInputElement;
    const press = async (env: Awaited<ReturnType<typeof boot>>, id: string) => {
      (env.doc.getElementById(id) as HTMLElement).click();
      await env.settle();
    };

    it("shows the nickname under the username and escapes it", async () => {
      const env = await boot([], (p) => {
        if (p.startsWith("/users?"))
          return [member({ display_name: "<b>Cap</b>" }), member({ id: 5, username: "plain" })];
        return {};
      });
      await env.show(ME);
      const rows = [...env.doc.querySelectorAll("#membersList tbody tr")];
      expect(rows[0]!.querySelector(".member-nick")!.textContent).toBe("<b>Cap</b>");
      expect(rows[0]!.querySelector(".member-nick b")).toBeNull();
      expect(rows[1]!.querySelector(".member-nick")).toBeNull();
    });

    it("shows the nickname read-only, with no Save or Reset, without the bit", async () => {
      const env = await boot([], (p) => {
        if (p.startsWith("/users?")) return [member({ display_name: "Cap" })];
        if (p === "/roles") return ROLES;
        return {};
      });
      await env.show({ ...ME, permissions: MANAGE_ROLES });
      const body = await openEditUser(env, 4);
      expect(body.querySelector("#memberNickRo")!.textContent).toBe("Cap");
      expect(body.querySelector("#memberNickInput")).toBeNull();
      expect(body.querySelector('[data-action="saveMemberNickname"]')).toBeNull();
      expect(body.querySelector('[data-action="resetMemberNickname"]')).toBeNull();
    });

    it("shows the nickname read-only for a peer even with the bit", async () => {
      const env = await boot([], (p) => {
        if (p.startsWith("/users?")) return [member({ role_position: 80, display_name: "Cap" })];
        return {};
      });
      await env.show(ME);
      const body = await openEditUser(env, 4);
      expect(body.querySelector("#memberNickRo")!.textContent).toBe("Cap");
      expect(body.querySelector('[data-action="saveMemberNickname"]')).toBeNull();
    });

    it("saves a collapsed, trimmed nickname with PUT and shows the result", async () => {
      const calls: string[] = [];
      const sent: Sent[] = [];
      const env = await boot(
        calls,
        (p, method) => {
          if (p.startsWith("/users?")) return [member()];
          if (p === "/roles") return ROLES;
          if (method === "PUT" && p === NICK_PATH) return { user_id: 4, display_name: "Cap Hook" };
          return {};
        },
        sent,
      );
      await env.show(ME);
      const body = await openEditUser(env, 4);
      input(body).value = "  Cap \t  Hook  ";
      await press(env, "memberNickSave");
      expect(sent.filter((x) => x.call === `PUT ${NICK_PATH}`)).toEqual([
        { call: `PUT ${NICK_PATH}`, body: { display_name: "Cap Hook" } },
      ]);
      expect(input(body).value).toBe("Cap Hook");
      expect(body.querySelector("#memberNickMsg")!.textContent).toBe("Nickname saved");
      expect(env.bridge.state.section).toBe("users");
    });

    it("closes without a discard prompt after a save, and refreshes the list behind", async () => {
      const calls: string[] = [];
      const env = await boot(calls, (p, method) => {
        if (p.startsWith("/users?")) return [member()];
        if (p === "/roles") return ROLES;
        if (method === "PUT" && p === NICK_PATH) return { user_id: 4, display_name: "Cap" };
        return {};
      });
      const asked: string[] = [];
      dom!.window.confirm = (m?: string) => {
        asked.push(String(m));
        return false;
      };
      await env.show(ME);
      const body = await openEditUser(env, 4);
      input(body).value = "Cap";
      input(body).dispatchEvent(new dom!.window.Event("input", { bubbles: true }));
      expect(env.bridge.state.modalDirty).toBe(true);
      await press(env, "memberNickSave");
      expect(env.bridge.state.modalDirty).toBe(false);
      calls.length = 0;
      env.key(env.doc.body, "Escape");
      await env.settle(20);
      expect(asked).toEqual([]);
      expect(env.doc.getElementById("modal")!.classList.contains("visible")).toBe(false);
      expect(calls.some((c) => c.startsWith("GET /users?"))).toBe(true);
    });

    it("sends null when Reset is pressed", async () => {
      const sent: Sent[] = [];
      const env = await boot(
        [],
        (p, method) => {
          if (p.startsWith("/users?")) return [member({ display_name: "Cap" })];
          if (p === "/roles") return ROLES;
          if (method === "PUT" && p === NICK_PATH) return { user_id: 4, display_name: null };
          return {};
        },
        sent,
      );
      await env.show(ME);
      const body = await openEditUser(env, 4);
      expect(input(body).value).toBe("Cap");
      await press(env, "memberNickReset");
      expect(sent.filter((x) => x.call === `PUT ${NICK_PATH}`)).toEqual([
        { call: `PUT ${NICK_PATH}`, body: { display_name: null } },
      ]);
      expect(input(body).value).toBe("");
      expect(body.querySelector("#memberNickMsg")!.textContent).toBe("Nickname reset");
    });

    it("blocks more than 32 code points before sending, counting astral characters once", async () => {
      const sent: Sent[] = [];
      const env = await boot(
        [],
        (p, method) => {
          if (p.startsWith("/users?")) return [member()];
          if (p === "/roles") return ROLES;
          if (method === "PUT") return { user_id: 4, display_name: "x" };
          return {};
        },
        sent,
      );
      await env.show(ME);
      const body = await openEditUser(env, 4);
      // 33 astral characters: 66 UTF-16 units, 33 code points.
      input(body).value = "\u{1F600}".repeat(33);
      await press(env, "memberNickSave");
      expect(sent.filter((x) => x.call.startsWith("PUT"))).toHaveLength(0);
      expect(body.querySelector("#memberNickMsg")!.textContent).toMatch(/at most 32/);
      // Exactly 32 code points (64 units) goes through.
      input(body).value = "\u{1F600}".repeat(32);
      await press(env, "memberNickSave");
      expect(sent.filter((x) => x.call.startsWith("PUT"))).toHaveLength(1);
    });

    it("shows the server's message inline on a refusal and keeps the drawer open", async () => {
      const env = await boot([], (p, method) => {
        if (p.startsWith("/users?")) return [member()];
        if (p === "/roles") return ROLES;
        if (method === "PUT" && p === NICK_PATH)
          return {
            __status: 400,
            body: { error: "INVALID_INPUT", message: "display_name contains invalid characters" },
          };
        return {};
      });
      await env.show(ME);
      const body = await openEditUser(env, 4);
      input(body).value = "bad";
      await press(env, "memberNickSave");
      const msg = body.querySelector("#memberNickMsg") as HTMLElement;
      expect(msg.textContent).toBe("display_name contains invalid characters");
      expect(env.doc.getElementById("modalInner")).toBe(body);
      expect((env.doc.getElementById("memberNickSave") as HTMLButtonElement).disabled).toBe(false);
    });
  });
});
