import { strict as assert } from "node:assert";
import { test } from "node:test";
import { auditQuarantine, quarantinePattern } from "./check-quarantine.mjs";

const TODAY = new Date("2026-09-28T00:00:00Z");

/** A valid entry; each test mutates one field. */
const entry = (over = {}) => ({
  file: "tests/e2e/native/native-extra.spec.ts",
  title: "F5 and Ctrl+R never reload the app and a release build opens no DevTools",
  reason: "Windows/WebView2 only race.",
  owner: "ci",
  added: "2026-09-28",
  expires: "2026-12-20",
  ...over,
});

const SPEC = "tests/e2e/native/native-extra.spec.ts";
const files = new Map([
  [
    SPEC,
    'test("F5 and Ctrl+R never reload the app and a release build opens no DevTools", async () => {});',
  ],
]);

const audit = (entries, { today = TODAY, fileMap = files } = {}) =>
  auditQuarantine({ entries, today, readFile: (p) => fileMap.get(p) });

test("a well-formed, unexpired, present entry passes", () => {
  assert.deepEqual(audit([entry()]), []);
});

test("an empty quarantine passes", () => {
  assert.deepEqual(audit([]), []);
});

test("a missing required field is reported", () => {
  const out = audit([entry({ owner: undefined })]);
  assert.equal(out.length, 1);
  assert.match(out[0], /owner/);
});

test("an unparseable date is reported", () => {
  const out = audit([entry({ expires: "soon" })]);
  assert.match(out[0], /expires/);
});

test("expiry in the past is reported as expired", () => {
  const out = audit([entry({ expires: "2026-09-27" })]);
  assert.match(out[0], /expired/);
});

test("an expiry on today is not yet stale", () => {
  assert.deepEqual(audit([entry({ expires: "2026-09-28" })]), []);
});

test("an expiry up to 90 days ahead passes, and a later one is reported", () => {
  assert.deepEqual(audit([entry({ expires: "2026-12-27" })]), []);
  const out = audit([entry({ expires: "2026-12-28" })]);
  assert.equal(out.length, 1);
  assert.match(out[0], /more than 90 days ahead/);
  assert.match(audit([entry({ expires: "2099-12-31" })])[0], /more than 90 days ahead/);
});

test("the 90-day window runs from the day the guard runs, so a renewal is checked the same way", () => {
  const renewed = entry({ added: "2026-01-02", expires: "2027-03-20" });
  assert.deepEqual(audit([renewed], { today: new Date("2026-12-31T22:00:00Z") }), []);
  assert.match(audit([renewed])[0], /more than 90 days ahead/);
});

test("an entry whose spec file does not exist is reported", () => {
  const out = audit([entry({ file: "tests/e2e/native/gone.spec.ts" })]);
  assert.match(out[0], /gone\.spec\.ts/);
});

test("an entry whose title is not in the named file is reported", () => {
  const out = audit([entry({ title: "a test that was renamed" })]);
  assert.match(out[0], /renamed/);
});

test("a title that is only part of a test's title is reported", () => {
  const out = audit([entry({ title: "never reload the app" })]);
  assert.equal(out.length, 1);
  assert.match(out[0], /renamed/);
});

test("a title quoted with single quotes or backticks is found", () => {
  const title = "F5 and Ctrl+R never reload the app and a release build opens no DevTools";
  for (const q of ["'", "`"]) {
    const fileMap = new Map([[SPEC, `test(${q}${title}${q}, async () => {});`]]);
    assert.deepEqual(audit([entry()], { fileMap }), []);
  }
});

test("a duplicate (file, title) pair is reported", () => {
  const out = audit([entry(), entry()]);
  assert.equal(out.length, 1);
  assert.match(out[0], /duplicate/i);
});

test("the pattern matches the quarantined test and escapes regex metacharacters", () => {
  const re = quarantinePattern([entry({ title: "a (weird) title [1] + more" })]);
  assert.ok(re.test("tests/e2e/native/native-extra.spec.ts:287:1 › a (weird) title [1] + more"));
  assert.ok(!re.test("tests/e2e/native/native-extra.spec.ts:287:1 › a different test"));
});

test("the pattern matches the spec path from the root config and from tests/e2e/config", () => {
  const re = quarantinePattern([entry()]);
  const title = "F5 and Ctrl+R never reload the app and a release build opens no DevTools";
  assert.ok(re.test(`tests/e2e/native/native-extra.spec.ts:287:1 › ${title}`));
  assert.ok(re.test(`../native/native-extra.spec.ts:287:1 › ${title}`));
  assert.ok(!re.test(`../native/other-native-extra.spec.ts:287:1 › ${title}`));
});

test("without a rootDir the pattern is the folder form only", () => {
  const re = quarantinePattern([entry({ file: "tests/e2e/fullstack/chat.spec.ts", title: "T" })]);
  assert.equal(re.source, "(?:^|\\/)fullstack\\/chat\\.spec\\.ts.*T");
});

// The grep title joins the project name and the spec path with a space; a
// config whose rootDir is a test folder names the spec below that folder.
const twin = entry({ file: "tests/e2e/native/long-session.spec.ts", title: "T" });

test("an entry outside the config's rootDir never matches a same-named spec there", () => {
  const fullstack = quarantinePattern([twin], { rootDir: "tests/e2e/fullstack" });
  assert.ok(!fullstack.test(" long-session.spec.ts T"));
  assert.ok(!fullstack.test("chromium long-session.spec.ts T"));
  assert.ok(fullstack.test("../native/long-session.spec.ts T"));
});

test("under the root config's rootDir an entry matches its own folder, not a root-level twin", () => {
  const root = quarantinePattern([twin], { rootDir: "tests/e2e" });
  assert.ok(!root.test("chromium long-session.spec.ts T"));
  assert.ok(root.test("chromium native/long-session.spec.ts T"));
  const rootLevel = entry({ file: "tests/e2e/long-session.spec.ts", title: "T" });
  assert.ok(
    quarantinePattern([rootLevel], { rootDir: "tests/e2e" }).test(
      "chromium long-session.spec.ts T",
    ),
  );
});

test("an entry under the rootDir matches the bare spec name only with that rootDir", () => {
  const chat = entry({ file: "tests/e2e/fullstack/chat.spec.ts", title: "two users" });
  assert.ok(
    quarantinePattern([chat], { rootDir: "tests/e2e/fullstack" }).test(" chat.spec.ts two users"),
  );
  assert.ok(
    !quarantinePattern([chat], { rootDir: "tests/e2e/fullstack" }).test(
      " group-chat.spec.ts two users",
    ),
  );
  assert.ok(
    !quarantinePattern([chat], { rootDir: "tests/e2e/web" }).test(" chat.spec.ts two users"),
  );
  assert.ok(!quarantinePattern([chat]).test(" chat.spec.ts two users"));
});

test("an empty list yields no pattern", () => {
  assert.equal(quarantinePattern([]), undefined);
});
