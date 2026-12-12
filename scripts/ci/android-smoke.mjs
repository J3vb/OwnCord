#!/usr/bin/env node
// Install the Android APK on a running emulator, start it, and decide whether
// it came up: the main activity is in front, its WebView shows the bundled
// page, and the process stays alive for a while after. Fails on a crash, an
// ANR or the process going away, and saves logcat, the UI tree and a
// screenshot for the run's artifacts.
//
//   SMOKE_APK=<apk> node scripts/ci/android-smoke.mjs   # needs adb and a booted device
//   node --test scripts/ci/android-smoke.test.mjs
//
// android-emulator-smoke.yml runs it inside reactivecircus/android-emulator-runner.
// The release build logs nothing of its own to logcat (Tauri's and the Rust
// log only write to the app's files), so "up" is read from the UI tree: the
// WebView node exists and holds text, which it only does once the page ran.
//
// Environment:
//   SMOKE_APK           the APK to install (required)
//   SMOKE_OUT           where logcat, ui.xml and screen.png go (default $RUNNER_TEMP/android-smoke)
//   SMOKE_UP_SECONDS    how long the page may take to appear (default 120)
//   SMOKE_HOLD_SECONDS  how long the app must then stay up (default 30)

import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export const PACKAGE = "com.owncord.client";
export const ACTIVITY = ".MainActivity";

// `logcat -v threadtime`: "12-12 10:00:00.123  1234  1250 E AndroidRuntime: text".
const THREADTIME =
  /^\d\d-\d\d\s+\d\d:\d\d:\d\d\.\d+\s+(\d+)\s+(\d+)\s+([VDIWEFA])\s+(.*?)\s*:\s?(.*)$/;

export function parseLogcat(text) {
  const lines = [];
  for (const raw of text.split(/\r?\n/)) {
    const m = THREADTIME.exec(raw);
    if (m) lines.push({ pid: Number(m[1]), tid: Number(m[2]), level: m[3], tag: m[4], msg: m[5] });
  }
  return lines;
}

// The app's own process or one of its `:name` sub-processes.
const ours = (proc, pkg) => proc === pkg || proc.startsWith(`${pkg}:`);

// crashes lists why the app counts as crashed, from logcat text. `pids` are
// the app's process ids seen by pidof; the ActivityManager's "Start proc"
// lines add the rest. Other apps' crashes (a system app on a cold emulator)
// are not the app's and are ignored.
export function crashes(text, pkg = PACKAGE, pids = []) {
  const lines = parseLogcat(text);
  const appPids = new Set(pids);
  for (const l of lines) {
    const m = /Start proc (\d+):([\w.:]+)\//.exec(l.msg);
    if (m && ours(m[2], pkg)) appPids.add(Number(m[1]));
  }
  const reasons = [];
  const add = (r) => reasons.includes(r) || reasons.push(r);
  lines.forEach((l, i) => {
    if (l.tag === "AndroidRuntime" && l.msg.startsWith("FATAL EXCEPTION")) {
      const rest = lines.slice(i + 1, i + 6).filter((n) => n.pid === l.pid);
      const at = rest.findIndex((n) => /^Process: [\w.:]+, PID: \d+/.test(n.msg));
      const proc = at >= 0 ? /^Process: ([\w.:]+),/.exec(rest[at].msg)[1] : null;
      if ((proc && ours(proc, pkg)) || (!proc && appPids.has(l.pid))) {
        const what = rest[at + 1]?.msg ?? l.msg;
        add(`FATAL EXCEPTION in ${proc ?? pkg}: ${what}`);
      }
      return;
    }
    const anr = /^ANR in ([\w.:]+)/.exec(l.msg);
    if (anr && ours(anr[1], pkg)) return add(`ANR in ${anr[1]}`);
    const died = /^Process ([\w.:]+) \(pid (\d+)\) has died/.exec(l.msg);
    if (died && ours(died[1], pkg)) return add(`process ${died[1]} (pid ${died[2]}) died`);
    if (l.msg.includes(`>>> ${pkg} <<<`) || l.msg.includes(`>>> ${pkg}:`)) {
      return add(`native crash in ${pkg} (tombstone)`);
    }
    if (!appPids.has(l.pid)) return;
    const signal = /Fatal signal \d+ \(SIG\w+\)/.exec(l.msg);
    if (signal) return add(`native crash in ${pkg}: ${signal[0]}`);
    if (/renderer process.*crash detected/i.test(l.msg)) {
      return add(`WebView renderer crashed in ${pkg}: ${l.msg}`);
    }
  });
  return reasons;
}

const attr = (tag, name) => {
  const m = new RegExp(`\\s${name}="([^"]*)"`).exec(tag);
  return m ? m[1] : null;
};

// webViewShowsPage reads a `uiautomator dump`: true when one of the app's
// WebView nodes has a descendant with text or a content description, which
// the WebView only exposes once the page has rendered something.
export function webViewShowsPage(xml, pkg = PACKAGE) {
  const stack = [];
  for (const m of (xml ?? "").matchAll(/<node\b[^>]*?(\/?)>|<\/node>/g)) {
    const tag = m[0];
    if (tag === "</node>") {
      stack.pop();
      continue;
    }
    const inWebView = stack.at(-1) ?? false;
    const label = (attr(tag, "text") ?? "").trim() || (attr(tag, "content-desc") ?? "").trim();
    if (inWebView && label) return true;
    const isWebView =
      attr(tag, "class") === "android.webkit.WebView" && attr(tag, "package") === pkg;
    if (m[1] !== "/") stack.push(inWebView || isWebView);
  }
  return false;
}

// resumedActivity reads `dumpsys activity activities` and names the activity
// in front ("com.owncord.client/.MainActivity"), or null.
export function resumedActivity(dumpsys) {
  const m =
    /(?:topResumedActivity|mResumedActivity|ResumedActivity)[:=]\s*ActivityRecord\{[^}]*?\s([\w.]+\/[\w.$]+)[\s}]/.exec(
      dumpsys ?? "",
    );
  return m ? m[1] : null;
}

// verdict is one look at the device: "crashed", "up" or "waiting".
export function verdict({ logcat, pids, xml, dumpsys, pkg = PACKAGE, activity = ACTIVITY }) {
  const reasons = crashes(logcat, pkg, pids);
  if (reasons.length > 0) return { state: "crashed", reasons };
  if (pids.length === 0) return { state: "crashed", reasons: [`${pkg} is not running`] };
  const front = resumedActivity(dumpsys);
  const wanted = [`${pkg}/${activity}`, `${pkg}/${pkg}${activity}`];
  if (!wanted.includes(front)) {
    return { state: "waiting", reasons: [`in front: ${front ?? "nothing"}`] };
  }
  if (!webViewShowsPage(xml, pkg)) {
    return { state: "waiting", reasons: ["the WebView shows no page content yet"] };
  }
  return { state: "up", reasons: [] };
}

const text = (r) => (Buffer.isBuffer(r.stdout) ? r.stdout.toString("utf8") : (r.stdout ?? ""));

// look reads the device once. The UI dump is skipped while the app is not
// running or has crashed: it is slow, and there is nothing to read.
function look(adb, pkg) {
  const pidof = adb(["shell", "pidof", pkg]);
  const pids =
    pidof.status === 0 ? text(pidof).trim().split(/\s+/).filter(Boolean).map(Number) : [];
  const logcat = text(adb(["logcat", "-d", "-v", "threadtime"]));
  const dumpsys = text(adb(["shell", "dumpsys", "activity", "activities"]));
  let xml = "";
  if (pids.length > 0 && crashes(logcat, pkg, pids).length === 0) {
    // A busy or animating UI makes the dump fail ("could not get idle
    // state"); that is a "not yet", never a failure on its own.
    const dump = adb(["shell", "uiautomator", "dump", "/sdcard/owncord-ui.xml"]);
    if (dump.status === 0) xml = text(adb(["exec-out", "cat", "/sdcard/owncord-ui.xml"]));
  }
  return { pids, logcat, dumpsys, xml };
}

// smoke installs, starts and watches the app. `adb(args)` returns
// { status, stdout } like spawnSync; `now` and `sleep` are injectable so the
// test can run the whole loop without a device or real time.
export async function smoke({
  adb,
  apk,
  pkg = PACKAGE,
  activity = ACTIVITY,
  upMs = 120_000,
  holdMs = 30_000,
  pollMs = 3_000,
  now = Date.now,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  log = console.log,
}) {
  let last = { pids: [], logcat: "", dumpsys: "", xml: "" };
  const fail = (reasons) => ({ ok: false, reasons, last });

  // -g grants the runtime permissions up front, so a permission dialog
  // cannot take the front of the screen from the activity.
  let install;
  for (let attempt = 1; attempt <= 3; attempt++) {
    install = adb(["install", "-r", "-g", apk]);
    if (install.status === 0) break;
    log(`adb install failed (attempt ${attempt}/3): ${text(install).trim()}`);
    if (attempt < 3) await sleep(5_000);
  }
  if (install.status !== 0) return fail([`adb install failed: ${text(install).trim()}`]);

  adb(["logcat", "-c"]);
  const start = adb(["shell", "am", "start", "-W", "-n", `${pkg}/${activity}`]);
  const started = text(start);
  if (start.status !== 0 || !/Status: ok/.test(started) || /Error/.test(started)) {
    last = look(adb, pkg);
    return fail([`am start failed: ${started.trim()}`, ...crashes(last.logcat, pkg, last.pids)]);
  }

  const upBy = now() + upMs;
  let v;
  for (;;) {
    last = look(adb, pkg);
    v = verdict({ ...last, pkg, activity });
    if (v.state !== "waiting") break;
    if (now() >= upBy) {
      return fail([`not up after ${Math.round(upMs / 1000)} s`, ...v.reasons]);
    }
    await sleep(pollMs);
  }
  if (v.state === "crashed") return fail(v.reasons);
  log(`up after ${Math.round((now() - (upBy - upMs)) / 1000)} s; watching for ${holdMs / 1000} s`);

  // Up is not enough: a crash in the seconds after the first frame (a
  // plugin loading late, the first IPC call) must fail too.
  const holdUntil = now() + holdMs;
  while (now() < holdUntil) {
    await sleep(pollMs);
    last = look(adb, pkg);
    const reasons = crashes(last.logcat, pkg, last.pids);
    if (last.pids.length === 0) reasons.push(`${pkg} stopped running after it was up`);
    if (reasons.length > 0) return fail(reasons);
  }
  return { ok: true, reasons: [], last };
}

function adbPath() {
  const home = process.env.ANDROID_HOME ?? process.env.ANDROID_SDK_ROOT;
  const sdkAdb = home ? join(home, "platform-tools", "adb") : null;
  return sdkAdb && existsSync(sdkAdb) ? sdkAdb : "adb";
}

async function main() {
  const apk = process.env.SMOKE_APK;
  if (!apk || !existsSync(apk)) {
    console.error(`::error::SMOKE_APK must name the APK to install (got ${apk ?? "nothing"})`);
    process.exit(2);
  }
  const out = process.env.SMOKE_OUT ?? join(process.env.RUNNER_TEMP ?? tmpdir(), "android-smoke");
  mkdirSync(out, { recursive: true });
  const bin = adbPath();
  const adb = (args) =>
    spawnSync(bin, args, { encoding: "buffer", timeout: 60_000, maxBuffer: 256 * 1024 * 1024 });
  const seconds = (name, fallback) => Number(process.env[name] ?? fallback) * 1000;
  const started = Date.now();
  const result = await smoke({
    adb,
    apk,
    upMs: seconds("SMOKE_UP_SECONDS", 120),
    holdMs: seconds("SMOKE_HOLD_SECONDS", 30),
  });

  writeFileSync(join(out, "logcat.txt"), result.last.logcat);
  writeFileSync(join(out, "ui.xml"), result.last.xml);
  writeFileSync(join(out, "activities.txt"), result.last.dumpsys);
  const shot = adb(["exec-out", "screencap", "-p"]);
  if (shot.status === 0 && shot.stdout?.length) writeFileSync(join(out, "screen.png"), shot.stdout);

  const summary = [
    "### Android emulator smoke",
    "",
    `- APK: \`${apk}\``,
    `- Result: ${result.ok ? "up, and stayed up" : "FAILED"} (${Math.round((Date.now() - started) / 1000)} s)`,
    ...result.reasons.map((r) => `- ${r}`),
  ].join("\n");
  console.log(summary);
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${summary}\n`);
  if (!result.ok) {
    for (const r of result.reasons) console.log(`::error::${r.replace(/\r?\n/g, " ")}`);
    process.exit(1);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
