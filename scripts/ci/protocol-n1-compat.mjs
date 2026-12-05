#!/usr/bin/env node
// N-1 client compatibility check (ARCH-027).
//
// Runs the PREVIOUS release's client dispatcher against TODAY's server wire
// transcripts (protocol/fixtures/epoch-<N>/, N being protocol/schema.json's
// protocol_epoch, which the server's own contract test forces to match what it
// sends). Two halves:
//
//   strict    every fixture that also exists in the old release is overwritten
//             with the current one, then the old release's own contract test
//             (Client/tests/contract/protocol-fixtures.test.ts) runs. A failure
//             means a frame the old client relied on changed shape.
//   tolerant  every fixture that is NEW since that release is replayed through
//             the old dispatcher (Client/tests/compat/n1-new-frames.compat.ts,
//             copied in); the only assertion is that nothing throws.
//
// An epoch bump is the one planned break. When today's epoch is newer than the
// tag's, the server refuses that release's clients at the handshake and sends
// them to the update screen, so neither half applies. The check then proves the
// refusal instead: today's fixtures must record the old epoch's auth frame
// answered by auth_error protocol_epoch_unsupported with a min_epoch above it,
// and the tag's own client, shown that frame, must stop without reconnecting and
// land on the update screen (Client/tests/compat/epoch-refusal.compat.ts). It
// prints an epoch-boundary report and passes. N-1 resumes against the first
// release tagged on the new epoch.
//
// Usage: node scripts/ci/protocol-n1-compat.mjs [--tag vX.Y.Z] [--keep]
// Exit:  0 pass (or a proven epoch boundary), 1 the change breaks the old
//        client, 2 the check could not run.

import { execFileSync, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const SCHEMA_REL = path.join("protocol", "schema.json");
const EPOCH_REFUSED_CODE = "protocol_epoch_unsupported";
const STRICT_TEST = "tests/contract/protocol-fixtures.test.ts";
const COMPAT_SRC = path.join(REPO, "Client", "tests", "compat", "n1-new-frames.compat.ts");
const COMPAT_DEST = "tests/contract/n1-new-frames.test.ts";
const REFUSAL_SRC = path.join(REPO, "Client", "tests", "compat", "epoch-refusal.compat.ts");
const REFUSAL_DEST = "tests/unit/n1-epoch-refusal.test.ts";
// Anything that is not a plain release tag is not "the previous release".
const PRERELEASE_NOISE = /nightly|[-.]rc\.?\d*$|alpha|dev|snapshot/i;

export class CompatError extends Error {
  constructor(message, code) {
    super(message);
    this.code = code;
  }
}

function git(args, cwd = REPO) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function parseArgs(argv) {
  const opts = { tag: null, keep: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--keep") opts.keep = true;
    else if (a === "--tag") {
      opts.tag = argv[++i] ?? "";
      if (opts.tag === "") throw new CompatError("--tag needs a value", 2);
    } else if (a.startsWith("--tag=")) opts.tag = a.slice(6);
    else throw new CompatError(`unknown argument: ${a}`, 2);
  }
  // An empty tag (an unset workflow_dispatch input) means "use the default".
  if (opts.tag === "") opts.tag = null;
  return opts;
}

function tagExists(tag) {
  try {
    git(["rev-parse", "--verify", "--quiet", `refs/tags/${tag}^{commit}`]);
    return true;
  } catch {
    return false;
  }
}

function ensureTag(tag) {
  if (tagExists(tag)) return;
  console.log(`tag ${tag} not present locally; fetching tags`);
  try {
    git(["fetch", "--tags", "--force", "origin"]);
  } catch (err) {
    throw new CompatError(`cannot fetch tags to find ${tag}: ${err.message}`, 2);
  }
  if (!tagExists(tag)) throw new CompatError(`tag ${tag} does not exist`, 2);
}

function defaultTag() {
  const list = () =>
    git(["-c", "versionsort.suffix=-", "tag", "--list", "v*", "--sort=-v:refname"])
      .split("\n")
      .filter(Boolean);
  const pick = () => {
    const atHead = new Set(git(["tag", "--points-at", "HEAD"]).split("\n").filter(Boolean));
    return list().find((t) => !PRERELEASE_NOISE.test(t) && !atHead.has(t));
  };
  let tag = pick();
  if (tag === undefined) {
    try {
      git(["fetch", "--tags", "--force", "origin"]);
    } catch {
      /* fall through to the error below */
    }
    tag = pick();
  }
  if (tag === undefined) throw new CompatError("no release tag v* found to compare against", 2);
  return tag;
}

// Match the root runner: Windows npm/npx .cmd shims cannot be spawned directly.
// Launch their JavaScript entry points with Node, retaining argument boundaries.
function npmCliPath(command) {
  const entry = `${command}-cli.js`;
  const candidates = [];
  const npmExecPath = process.env.npm_execpath;
  if (npmExecPath && path.basename(npmExecPath) === "npm-cli.js") {
    candidates.push(path.join(path.dirname(npmExecPath), entry));
  }
  for (const dir of (process.env.PATH || "").split(";")) {
    if (dir)
      candidates.push(path.join(dir.replace(/^"|"$/g, ""), "node_modules", "npm", "bin", entry));
  }
  candidates.push(path.join(path.dirname(process.execPath), "node_modules", "npm", "bin", entry));
  return candidates.find((candidate) => existsSync(candidate));
}

function spawnCommand(cmd, args, opts) {
  const where = `cwd: ${opts?.cwd ?? process.cwd()}`;
  const npmCommand = process.platform === "win32" && (cmd === "npm" || cmd === "npx");
  const cli = npmCommand ? npmCliPath(cmd) : undefined;
  if (npmCommand && !cli) {
    throw new CompatError(
      `cannot locate ${cmd}'s JavaScript CLI (${where}); install npm on PATH`,
      2,
    );
  }
  const r = spawnSync(cli ? process.execPath : cmd, cli ? [cli, ...args] : args, {
    ...opts,
    shell: false,
  });
  if (r.error || r.status === null) {
    throw new CompatError(
      `${cmd} could not run (${where}): ${r.error?.code ?? r.signal ?? "no exit status"}`,
      2,
    );
  }
  return r;
}

export function run(cmd, args, opts) {
  const r = spawnCommand(cmd, args, { stdio: "inherit", ...opts });
  return r.status;
}

export function runCaptured(cmd, args, opts) {
  const r = spawnCommand(cmd, args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, ...opts });
  const out = `${r.stdout ?? ""}${r.stderr ?? ""}`;
  process.stdout.write(out);
  return { status: r.status, out };
}

function jsonFiles(dir) {
  return existsSync(dir)
    ? readdirSync(dir)
        .filter((f) => f.endsWith(".json"))
        .sort()
    : [];
}

export function fixturesRel(epoch) {
  return path.join("protocol", "fixtures", `epoch-${epoch}`);
}

/** The wire epoch a tree speaks: protocol/schema.json's protocol_epoch. */
export function readEpoch(root) {
  const file = path.join(root, SCHEMA_REL);
  if (!existsSync(file)) throw new CompatError(`${file} is missing`, 2);
  let epoch;
  try {
    epoch = JSON.parse(readFileSync(file, "utf8")).protocol_epoch;
  } catch (err) {
    throw new CompatError(`${file} is not valid JSON: ${err.message}`, 2);
  }
  if (!Number.isInteger(epoch) || epoch < 1) {
    throw new CompatError(`${file} has no positive integer protocol_epoch`, 2);
  }
  return epoch;
}

function isEpochRefusal(frame, oldEpoch, nowEpoch) {
  const p = frame?.payload;
  return (
    frame?.type === "auth_error" &&
    p?.code === EPOCH_REFUSED_CODE &&
    p.client_epoch === oldEpoch &&
    p.server_epoch === nowEpoch &&
    Number.isInteger(p.min_epoch) &&
    p.min_epoch > oldEpoch
  );
}

/**
 * The fixture under nowDir that shows a client on oldEpoch being refused: its
 * auth frame carries that epoch and the server answers with the epoch refusal.
 * Returns the file name and the refusal frame, or null when no fixture records it.
 */
export function findEpochRefusal(nowDir, oldEpoch, nowEpoch) {
  for (const f of jsonFiles(nowDir)) {
    let transcript;
    try {
      transcript = JSON.parse(readFileSync(path.join(nowDir, f), "utf8"));
    } catch {
      continue;
    }
    for (const frames of Object.values(transcript?.connections ?? {})) {
      if (!Array.isArray(frames)) continue;
      const sent = frames.some(
        (w) => w?.dir === "c2s" && w.frame?.type === "auth" && w.frame.payload?.epoch === oldEpoch,
      );
      const refused = frames.find(
        (w) => w?.dir === "s2c" && isEpochRefusal(w.frame, oldEpoch, nowEpoch),
      );
      if (sent && refused) return { file: f, frame: refused.frame };
    }
  }
  return null;
}

/**
 * Decide what an epoch difference means. Returns null when both trees speak the
 * same epoch (run the N-1 halves); returns the boundary report and the recorded
 * refusal when today's epoch is newer and the refusal is recorded; throws
 * otherwise.
 */
export function epochBoundary({ tag, oldEpoch, nowEpoch, nowDir }) {
  if (nowEpoch === oldEpoch) return null;
  if (nowEpoch < oldEpoch) {
    throw new CompatError(
      `protocol_epoch went backwards: ${tag} speaks epoch ${oldEpoch}, this tree speaks ${nowEpoch}.`,
      1,
    );
  }
  const refusal = findEpochRefusal(nowDir, oldEpoch, nowEpoch);
  if (refusal === null) {
    throw new CompatError(
      `protocol_epoch moved from ${oldEpoch} (${tag}) to ${nowEpoch}, but no fixture under ` +
        `${path.relative(REPO, nowDir) || nowDir} records an epoch-${oldEpoch} auth frame answered by ` +
        `auth_error ${EPOCH_REFUSED_CODE} (client_epoch ${oldEpoch}, server_epoch ${nowEpoch}, min_epoch above ${oldEpoch}). ` +
        `Without it nothing proves ${tag}'s clients are sent to the update screen instead of a reconnect loop.`,
      1,
    );
  }
  const report = [
    `EPOCH BOUNDARY: ${tag} speaks protocol epoch ${oldEpoch}; this tree speaks epoch ${nowEpoch}.`,
    `  - ${tag} clients are refused at the handshake with auth_error ${EPOCH_REFUSED_CODE}`,
    `    (recorded in ${path.join(fixturesRel(nowEpoch), refusal.file)}); ${tag}'s own client was`,
    `    replayed against that frame and lands on the update screen without reconnecting.`,
    `  - Clients and servers on epoch ${oldEpoch} and epoch ${nowEpoch} upgrade together; the strict and`,
    `    tolerant replays do not apply across an epoch bump and were not run.`,
    `  - The N-1 client promise resumes against the first release tagged on epoch ${nowEpoch}.`,
  ].join("\n");
  return { report, refusal };
}

function countPassed(reportFile) {
  const report = JSON.parse(readFileSync(reportFile, "utf8"));
  return { passed: report.numPassedTests ?? 0, failed: report.numFailedTests ?? 0 };
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const tag = opts.tag ?? defaultTag();
  ensureTag(tag);
  console.log(
    `N-1 compatibility: previous release ${tag} vs ${git(["rev-parse", "--short", "HEAD"])}`,
  );

  const work = mkdtempSync(path.join(os.tmpdir(), "owncord-n1-"));
  const tree = path.join(work, "old");
  let added = false;
  try {
    git(["worktree", "add", "--detach", tree, tag]);
    added = true;
    return compat(tag, tree, work);
  } finally {
    if (opts.keep) {
      console.log(`kept: ${tree} (remove with: git worktree remove --force ${tree})`);
    } else {
      if (added) {
        try {
          git(["worktree", "remove", "--force", tree]);
        } catch {
          /* removed below */
        }
      }
      rmSync(work, { recursive: true, force: true });
      try {
        git(["worktree", "prune"]);
      } catch {
        /* best effort */
      }
    }
  }
}

function npmCi(tag, client) {
  const ci = run("npm", ["ci", "--engine-strict=false", "--no-audit", "--no-fund"], {
    cwd: client,
  });
  if (ci !== 0) throw new CompatError(`npm ci failed in the ${tag} client (exit ${ci})`, 2);
}

function missingApi(out) {
  return /Failed to resolve import|Cannot find module|does not provide an export|is not a function/.test(
    out,
  );
}

// Across an epoch bump: the tag's own client, shown today's recorded refusal,
// must stop and land on the update screen (Client/tests/compat/epoch-refusal.compat.ts).
function replayRefusal(tag, tree, frame) {
  const client = path.join(tree, "Client");
  npmCi(tag, client);
  cpSync(REFUSAL_SRC, path.join(client, REFUSAL_DEST));
  const res = runCaptured("npx", ["vitest", "run", REFUSAL_DEST], {
    cwd: client,
    env: { ...process.env, N1_EPOCH_REFUSAL_FRAME: JSON.stringify(frame) },
  });
  if (res.status === 0) return;
  if (missingApi(res.out)) {
    throw new CompatError(
      `The epoch refusal replay could not run against ${tag}: an API it uses is missing from that tree (see the error above). ` +
        `Fix Client/tests/compat/epoch-refusal.compat.ts to use only what ${tag} has; this is not a protocol break.`,
      2,
    );
  }
  throw new CompatError(
    `${tag}'s client does not land on the update screen when this server refuses its epoch (output above). ` +
      `Its users would be stuck; the refusal frame must stay one that release understands.`,
    1,
  );
}

function compat(tag, tree, work) {
  const oldEpoch = readEpoch(tree);
  const nowEpoch = readEpoch(REPO);
  const nowDir = path.join(REPO, fixturesRel(nowEpoch));
  const boundary = epochBoundary({ tag, oldEpoch, nowEpoch, nowDir });
  if (boundary !== null) {
    replayRefusal(tag, tree, boundary.refusal.frame);
    console.log(
      `\n${boundary.report}\n\nN-1 compat OK: epoch boundary ${oldEpoch} -> ${nowEpoch} against ${tag}`,
    );
    return 0;
  }
  const oldDir = path.join(tree, fixturesRel(oldEpoch));
  const nowFiles = jsonFiles(nowDir);
  const oldFiles = new Set(jsonFiles(oldDir));
  const shared = nowFiles.filter((f) => oldFiles.has(f));
  const added = nowFiles.filter((f) => !oldFiles.has(f));
  const dropped = [...oldFiles].filter((f) => !nowFiles.includes(f));
  if (dropped.length > 0) {
    throw new CompatError(
      `fixtures that ${tag} has were removed since: ${dropped.join(", ")}. A journey the last release speaks is gone; that is a protocol break.`,
      1,
    );
  }

  // The dispatcher lives in app/ now and in lib/ in releases before the move.
  const dispatcher = ["Client/src/app/dispatcher.ts", "Client/src/lib/dispatcher.ts"].find((f) =>
    existsSync(path.join(tree, f)),
  );
  for (const required of [
    STRICT_TEST,
    dispatcher ?? "Client/src/app/dispatcher.ts",
    "Client/tests/helpers/mock-ws.ts",
  ]) {
    const p = path.join(
      tree,
      required.startsWith("Client/") ? required : path.join("Client", required),
    );
    if (!existsSync(p)) {
      throw new CompatError(
        `${tag} has no ${path.relative(tree, p)}; it predates the client contract test, so there is nothing to run. Pick a newer --tag.`,
        2,
      );
    }
  }

  // Strict half: today's bytes into the old tree, existing file names only.
  for (const f of shared) cpSync(path.join(nowDir, f), path.join(oldDir, f));
  console.log(`strict: ${shared.length} fixture files overwritten with the current wire`);

  const client = path.join(tree, "Client");
  npmCi(tag, client);

  const strictReport = path.join(work, "strict.json");
  const strict = runCaptured(
    "npx",
    [
      "vitest",
      "run",
      STRICT_TEST,
      "--reporter=default",
      "--reporter=json",
      `--outputFile.json=${strictReport}`,
    ],
    { cwd: client },
  );
  if (strict.status !== 0) {
    throw new CompatError(
      `The current server wire breaks the ${tag} client: its own contract test fails against today's fixtures (output above). ` +
        `A frame that release relied on changed shape. Make the change additive, or plan an epoch bump (docs/protocol.md, Compatibility).`,
      1,
    );
  }
  const strictCount = existsSync(strictReport) ? countPassed(strictReport).passed : "?";
  console.log(`strict: ${strictCount} journey assertions passed against ${tag}`);

  // Tolerant half: only the fixtures the old release has never seen.
  let replayed = 0;
  if (added.length === 0) {
    console.log("tolerant: no fixtures are new since this tag; nothing to replay");
  } else {
    const newDir = path.join(work, "new-fixtures");
    mkdirSync(newDir, { recursive: true });
    for (const f of added) cpSync(path.join(nowDir, f), path.join(newDir, f));
    cpSync(COMPAT_SRC, path.join(client, COMPAT_DEST));
    const tol = runCaptured("npx", ["vitest", "run", COMPAT_DEST], {
      cwd: client,
      env: { ...process.env, N1_NEW_FIXTURE_DIR: newDir },
    });
    if (tol.status !== 0) {
      if (missingApi(tol.out)) {
        throw new CompatError(
          `The tolerant replay could not run against ${tag}: an API it uses is missing from that tree (see the error above). ` +
            `Fix Client/tests/compat/n1-new-frames.compat.ts to use only what ${tag} has; this is not a protocol break.`,
          2,
        );
      }
      throw new CompatError(
        `A frame new since ${tag} makes its dispatcher throw (output above). The old client crashes on it: make it ignorable, or plan an epoch bump.`,
        1,
      );
    }
    replayed = added.length;
  }
  console.log(
    `\nN-1 compat OK: tag ${tag}, ${strictCount} strict journey assertions passed, ${replayed} new fixtures replayed`,
  );
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.exitCode = main();
  } catch (err) {
    if (err instanceof CompatError) {
      console.error(`\nN-1 compat ${err.code === 1 ? "FAILED" : "could not run"}: ${err.message}`);
      process.exitCode = err.code;
    } else {
      console.error(err);
      process.exitCode = 2;
    }
  }
}
