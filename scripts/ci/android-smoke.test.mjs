import { strict as assert } from "node:assert";
import { test } from "node:test";
import {
  crashes,
  parseLogcat,
  resumedActivity,
  smoke,
  verdict,
  webViewShowsPage,
} from "./android-smoke.mjs";

const PKG = "com.owncord.client";
const at = (pid, level, tag, msg, tid = pid) =>
  `12-12 10:00:01.234  ${pid}  ${tid} ${level} ${tag}: ${msg}`;

const START = at(
  540,
  "I",
  "ActivityManager",
  `Start proc 4242:${PKG}/u0a190 for next-top-activity {${PKG}/${PKG}.MainActivity}`,
);
const JAVA_CRASH = [
  at(4242, "E", "AndroidRuntime", "FATAL EXCEPTION: main"),
  at(4242, "E", "AndroidRuntime", `Process: ${PKG}, PID: 4242`),
  at(
    4242,
    "E",
    "AndroidRuntime",
    "java.lang.ClassNotFoundException: com.owncord.client.SecretsPlugin",
  ),
  at(4242, "E", "AndroidRuntime", "\tat java.lang.Class.forName(Native Method)"),
].join("\n");
const OTHER_APP_CRASH = [
  at(777, "E", "AndroidRuntime", "FATAL EXCEPTION: main"),
  at(777, "E", "AndroidRuntime", "Process: com.android.systemui, PID: 777"),
  at(777, "E", "AndroidRuntime", "java.lang.IllegalStateException: boom"),
].join("\n");

const DUMPSYS_OURS = `  ResumedActivity: ActivityRecord{a1b2c3 u0 ${PKG}/.MainActivity t12}\n  topResumedActivity=ActivityRecord{a1b2c3 u0 ${PKG}/.MainActivity t12}`;
const DUMPSYS_LAUNCHER =
  "  topResumedActivity=ActivityRecord{ff u0 com.google.android.apps.nexuslauncher/.NexusLauncherActivity t1}";

const node = (attrs, children = "") =>
  `<node ${Object.entries(attrs)
    .map(([k, v]) => `${k}="${v}"`)
    .join(" ")}${children ? `>${children}</node>` : " />"}`;
const webview = (children) =>
  `<?xml version='1.0' encoding='UTF-8' standalone='yes' ?><hierarchy rotation="0">${node(
    { index: 0, text: "", class: "android.widget.FrameLayout", package: PKG, "content-desc": "" },
    node(
      { index: 0, text: "", class: "android.webkit.WebView", package: PKG, "content-desc": "" },
      children,
    ),
  )}</hierarchy>`;
const RENDERED = webview(
  node(
    { index: 0, text: "", class: "android.view.View", package: PKG, "content-desc": "" },
    node({
      index: 0,
      text: "Connect",
      class: "android.widget.Button",
      package: PKG,
      "content-desc": "",
    }),
  ),
);
const BLANK = webview(
  node({ index: 0, text: "", class: "android.view.View", package: PKG, "content-desc": "" }),
);

test("parseLogcat reads threadtime lines and skips the rest", () => {
  const lines = parseLogcat(`--------- beginning of main\n${START}\n`);
  assert.equal(lines.length, 1);
  assert.deepEqual(
    { pid: lines[0].pid, level: lines[0].level, tag: lines[0].tag },
    { pid: 540, level: "I", tag: "ActivityManager" },
  );
});

test("a Java crash in the app is reported with its exception", () => {
  assert.deepEqual(crashes(`${START}\n${JAVA_CRASH}`, PKG), [
    `FATAL EXCEPTION in ${PKG}: java.lang.ClassNotFoundException: com.owncord.client.SecretsPlugin`,
  ]);
});

test("another app's crash is not the app's", () => {
  assert.deepEqual(crashes(`${START}\n${OTHER_APP_CRASH}`, PKG, [4242]), []);
});

test("an ANR, a process death and native crashes are reported", () => {
  assert.deepEqual(
    crashes(at(540, "E", "ActivityManager", `ANR in ${PKG} (${PKG}/.MainActivity)`)),
    [`ANR in ${PKG}`],
  );
  assert.deepEqual(
    crashes(at(540, "I", "ActivityManager", `Process ${PKG} (pid 4242) has died: fg  TOP `)),
    [`process ${PKG} (pid 4242) died`],
  );
  assert.deepEqual(
    crashes(at(9000, "F", "DEBUG", `pid: 4242, tid: 4300, name: tokio-runtime  >>> ${PKG} <<<`)),
    [`native crash in ${PKG} (tombstone)`],
  );
  const signal = at(4242, "F", "libc", "Fatal signal 6 (SIGABRT), code -1 (SI_QUEUE) in tid 4300");
  assert.deepEqual(crashes(signal, PKG, [4242]), [
    `native crash in ${PKG}: Fatal signal 6 (SIGABRT)`,
  ]);
  // The same line from a process that is not the app's is ignored.
  assert.deepEqual(crashes(signal, PKG, [1]), []);
  assert.deepEqual(
    crashes(
      at(
        4242,
        "E",
        "chromium",
        "[ERROR:aw_browser_terminator.cc(165)] Renderer process (4500) crash detected (code -1).",
      ),
      PKG,
      [4242],
    ).length,
    1,
  );
});

test("a death of an unrelated process is ignored", () => {
  assert.deepEqual(
    crashes(
      at(540, "I", "ActivityManager", "Process com.android.chrome (pid 99) has died: cch+5 CEM "),
    ),
    [],
  );
});

test("webViewShowsPage needs text inside the app's WebView", () => {
  assert.equal(webViewShowsPage(RENDERED), true);
  assert.equal(webViewShowsPage(BLANK), false);
  assert.equal(webViewShowsPage(""), false);
  // Text outside the WebView (a toolbar, a system dialog) does not count.
  const outside = `<hierarchy>${node({ text: "Connect", class: "android.widget.TextView", package: PKG })}${node(
    { text: "", class: "android.webkit.WebView", package: PKG },
    node({ text: "", class: "android.view.View", package: PKG }),
  )}</hierarchy>`;
  assert.equal(webViewShowsPage(outside), false);
  // Another app's WebView does not count either.
  assert.equal(webViewShowsPage(RENDERED.replaceAll(PKG, "com.example.other")), false);
  // A content description counts like text.
  assert.equal(
    webViewShowsPage(BLANK.replace('content-desc="" />', 'content-desc="OwnCord" />')),
    true,
  );
});

test("resumedActivity names the activity in front", () => {
  assert.equal(resumedActivity(DUMPSYS_OURS), `${PKG}/.MainActivity`);
  assert.equal(
    resumedActivity(DUMPSYS_LAUNCHER),
    "com.google.android.apps.nexuslauncher/.NexusLauncherActivity",
  );
  assert.equal(resumedActivity("nothing here"), null);
});

test("verdict: crashed before up, waiting until the page shows, then up", () => {
  const base = { logcat: START, pids: [4242], xml: RENDERED, dumpsys: DUMPSYS_OURS };
  assert.equal(verdict(base).state, "up");
  assert.equal(verdict({ ...base, xml: BLANK }).state, "waiting");
  assert.equal(verdict({ ...base, dumpsys: DUMPSYS_LAUNCHER }).state, "waiting");
  assert.equal(verdict({ ...base, pids: [] }).state, "crashed");
  const crashed = verdict({ ...base, logcat: `${START}\n${JAVA_CRASH}` });
  assert.equal(crashed.state, "crashed");
  assert.match(crashed.reasons[0], /ClassNotFoundException/);
});

// A fake device: `frames` is what each look at the device returns, in order;
// the last frame repeats. A clock that `sleep` advances keeps the test instant.
function device(frames, { install = 0, start = "Status: ok\nLaunchState: COLD\n" } = {}) {
  let look = -1;
  let t = 0;
  const calls = [];
  const frame = () => frames[Math.min(look, frames.length - 1)];
  const adb = (args) => {
    calls.push(args.join(" "));
    const ok = (stdout) => ({ status: 0, stdout });
    switch (args[0]) {
      case "install":
        return {
          status: install,
          stdout: install === 0 ? "Success" : "Failure [INSTALL_FAILED_NO_MATCHING_ABIS]",
        };
      case "logcat":
        return ok(args[1] === "-d" ? frame().logcat : "");
      case "exec-out":
        return ok(frame().xml);
      default:
        break;
    }
    const cmd = args.slice(1).join(" ");
    if (cmd.startsWith("am start")) return ok(start);
    if (cmd.startsWith("pidof")) {
      look++;
      const pids = frame().pids;
      return pids.length ? ok(`${pids.join(" ")}\n`) : { status: 1, stdout: "" };
    }
    if (cmd.startsWith("dumpsys")) return ok(frame().dumpsys);
    if (cmd.startsWith("uiautomator"))
      return frame().dumpFails ? { status: 1, stdout: "ERROR: could not get idle state." } : ok("");
    throw new Error(`unexpected adb ${args.join(" ")}`);
  };
  return {
    adb,
    calls,
    opts: { now: () => t, sleep: async (ms) => void (t += ms), log: () => {} },
  };
}

const UP = { logcat: START, pids: [4242], xml: RENDERED, dumpsys: DUMPSYS_OURS };
const LOADING = { logcat: START, pids: [4242], xml: BLANK, dumpsys: DUMPSYS_OURS };

test("smoke passes when the page shows and the app stays up", async () => {
  const d = device([LOADING, LOADING, UP]);
  const r = await smoke({ adb: d.adb, apk: "app.apk", upMs: 60_000, holdMs: 9_000, ...d.opts });
  assert.deepEqual(r.reasons, []);
  assert.equal(r.ok, true);
  assert.ok(d.calls.includes("install -r -g app.apk"));
  assert.ok(d.calls.includes(`shell am start -W -n ${PKG}/.MainActivity`));
});

test("smoke fails when the app crashes after it was up", async () => {
  const late = { ...UP, logcat: `${START}\n${JAVA_CRASH}`, pids: [] };
  const d = device([UP, UP, late]);
  const r = await smoke({ adb: d.adb, apk: "app.apk", upMs: 60_000, holdMs: 30_000, ...d.opts });
  assert.equal(r.ok, false);
  assert.match(
    r.reasons[0],
    /FATAL EXCEPTION in com\.owncord\.client: java\.lang\.ClassNotFoundException/,
  );
  assert.ok(r.reasons.some((x) => /stopped running after it was up/.test(x)));
  assert.match(r.last.logcat, /FATAL EXCEPTION/);
});

test("smoke fails at once on a crash during start, without waiting out the timeout", async () => {
  const d = device([{ ...LOADING, logcat: `${START}\n${JAVA_CRASH}`, pids: [] }]);
  const r = await smoke({ adb: d.adb, apk: "app.apk", upMs: 120_000, ...d.opts });
  assert.equal(r.ok, false);
  assert.match(r.reasons[0], /FATAL EXCEPTION/);
  assert.equal(d.opts.now(), 0);
});

test("a UI dump that keeps failing is a timeout, not a pass", async () => {
  const d = device([{ ...UP, dumpFails: true }]);
  const r = await smoke({ adb: d.adb, apk: "app.apk", upMs: 30_000, ...d.opts });
  assert.equal(r.ok, false);
  assert.match(r.reasons[0], /^not up after 30 s$/);
  assert.match(r.reasons[1], /no page content/);
});

test("a UI dump that fails once, then works, still passes", async () => {
  const d = device([{ ...UP, dumpFails: true }, UP]);
  const r = await smoke({ adb: d.adb, apk: "app.apk", upMs: 30_000, holdMs: 6_000, ...d.opts });
  assert.equal(r.ok, true);
});

test("a failed install and a failed start are failures", async () => {
  const bad = device([UP], { install: 1 });
  const r1 = await smoke({ adb: bad.adb, apk: "app.apk", ...bad.opts });
  assert.equal(r1.ok, false);
  assert.match(r1.reasons[0], /adb install failed: Failure \[INSTALL_FAILED_NO_MATCHING_ABIS\]/);
  assert.equal(bad.calls.filter((c) => c.startsWith("install")).length, 3);

  const noStart = device([UP], {
    start: "Error: Activity class {com.owncord.client/.MainActivity} does not exist.",
  });
  const r2 = await smoke({ adb: noStart.adb, apk: "app.apk", ...noStart.opts });
  assert.equal(r2.ok, false);
  assert.match(r2.reasons[0], /^am start failed: Error: Activity class/);
});
