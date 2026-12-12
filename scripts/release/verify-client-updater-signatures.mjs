#!/usr/bin/env node
// Check every client updater artifact a release is about to publish, and its
// detached updater signature, before anything is published.
//
//   node scripts/release/verify-client-updater-signatures.mjs <version> <dir>... \
//     [--verified-list <file>] [--config <tauri.conf.json>]
//   node --test scripts/release/verify-client-updater-signatures.test.mjs
//
// The artifact kinds are read from the server's clientAssetSuffixByTarget table
// (Server/updater/assets.go), the table that decides which file each client is
// offered, so a kind added there cannot ship unchecked. Each kind must match
// exactly one file across the staging directories, so a build that stopped
// uploading fails here rather than publishing a release with one platform
// missing. Every other client `.sig` in those directories is checked the same
// way; the server's own signatures use another key and have their own step.
//
// For each file: the `.sig` exists and is not empty, it was made by the key
// whose public half ships in tauri.conf.json (plugins.updater.pubkey), the
// signature and the signed trusted comment both verify, and the trusted comment
// names exactly this file (`file:`) and this release (`version:`). The client
// checks the same three things: the signature, `requireSignedVersion`, and
// that the signed file name matches its platform.
//
// A script rather than a `run:` block for the reason verify-gate-evidence.mjs
// gives: a step that exists only in release.yml first executes at tag time.
// ci.yml runs the test file on every pull request.

import { createHash, createPublicKey, verify } from "node:crypto";
import { createReadStream, existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { appendFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const ASSETS_GO = join(ROOT, "Server", "updater", "assets.go");
export const TAURI_CONF = join(ROOT, "Client", "src-tauri", "tauri.conf.json");

// Server update assets and their signatures, signed with the server update key
// and verified by release.yml's own step for them.
const SERVER_ASSET = /^(chatserver|server-update-manifest\.json)/;

// updaterSuffixes reads clientAssetSuffixByTarget out of assets.go's source.
export function updaterSuffixes(goSource) {
  const body = goSource.match(/clientAssetSuffixByTarget\s*=\s*map\[string\]string\{([^}]*)\}/);
  if (!body) throw new Error("clientAssetSuffixByTarget not found in assets.go");
  const out = [];
  for (const m of body[1].matchAll(/"([^"]+)"\s*:\s*"([^"]+)"/g)) {
    out.push({ target: m[1], suffix: m[2] });
  }
  if (out.length === 0) throw new Error("clientAssetSuffixByTarget is empty");
  return out;
}

// decodeBox turns the base64 text Tauri writes (pubkey config value, .sig
// file) into the minisign box lines it wraps.
function decodeBox(b64) {
  const text = Buffer.from(String(b64).trim(), "base64").toString("utf8");
  return text.split(/\r?\n/);
}

// parsePublicKey reads a minisign public key in Tauri's base64-wrapped form.
export function parsePublicKey(b64) {
  const lines = decodeBox(b64);
  const raw = Buffer.from(lines[1] ?? "", "base64");
  if (!lines[0]?.startsWith("untrusted comment:") || raw.length !== 42) {
    throw new Error("not a minisign public key");
  }
  if (raw.subarray(0, 2).toString("latin1") !== "Ed") {
    throw new Error("unsupported public key algorithm");
  }
  const key = createPublicKey({
    key: { kty: "OKP", crv: "Ed25519", x: raw.subarray(10).toString("base64url") },
    format: "jwk",
  });
  return { keyId: keyId(raw.subarray(2, 10)), key };
}

// minisign prints key ids as the little-endian 8-byte number in hex.
const keyId = (bytes) => Buffer.from(bytes).reverse().toString("hex").toUpperCase();

// parseSignature reads a minisign signature box in Tauri's base64-wrapped form.
export function parseSignature(b64) {
  const lines = decodeBox(b64);
  const raw = Buffer.from(lines[1] ?? "", "base64");
  const global = Buffer.from(lines[3] ?? "", "base64");
  if (
    !lines[0]?.startsWith("untrusted comment:") ||
    raw.length !== 74 ||
    !lines[2]?.startsWith("trusted comment: ") ||
    global.length !== 64
  ) {
    throw new Error("not a minisign signature");
  }
  const alg = raw.subarray(0, 2).toString("latin1");
  if (alg !== "ED" && alg !== "Ed") throw new Error(`unsupported signature algorithm ${alg}`);
  return {
    prehashed: alg === "ED",
    keyId: keyId(raw.subarray(2, 10)),
    signature: raw.subarray(10),
    trustedComment: lines[2].slice("trusted comment: ".length),
    globalSignature: global,
  };
}

async function blake2b512(path) {
  const hash = createHash("blake2b512");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest();
}

// checkArtifact returns the problems with one artifact and its `.sig`; an
// empty list means it verifies.
export async function checkArtifact(path, version, publicKey) {
  const name = basename(path);
  const sigPath = `${path}.sig`;
  if (!existsSync(sigPath) || statSync(sigPath).size === 0) {
    return [`${name} has no .sig or an empty one`];
  }
  let sig;
  try {
    sig = parseSignature(readFileSync(sigPath, "utf8"));
  } catch (err) {
    return [`${name}.sig: ${err.message}`];
  }
  if (sig.keyId !== publicKey.keyId) {
    return [
      `${name}.sig was made by key ${sig.keyId}, but tauri.conf.json's updater public key is ${publicKey.keyId}`,
    ];
  }
  const problems = [];
  const message = sig.prehashed ? await blake2b512(path) : readFileSync(path);
  if (!verify(null, message, publicKey.key, sig.signature)) {
    problems.push(`${name}.sig does not verify against ${name}`);
  }
  const signedComment = Buffer.concat([sig.signature, Buffer.from(sig.trustedComment, "utf8")]);
  if (!verify(null, signedComment, publicKey.key, sig.globalSignature)) {
    problems.push(`${name}.sig: the trusted comment does not verify`);
  }
  const fields = sig.trustedComment.split("\t");
  const values = (prefix) =>
    fields.filter((f) => f.startsWith(prefix)).map((f) => f.slice(prefix.length));
  const files = values("file:");
  if (files.length !== 1 || files[0] !== name) {
    problems.push(`${name}.sig names file ${files.join(", ") || "<none>"}, expected ${name}`);
  }
  const versions = values("version:");
  if (versions.length !== 1 || versions[0] !== version) {
    problems.push(
      `${name}.sig is bound to version ${versions.join(", ") || "<none>"}, expected ${version}`,
    );
  }
  return problems;
}

// evaluate checks the staging directories. It returns the lines to print, the
// summary rows, the artifacts that verified, and whether the release may go on.
export async function evaluate({ dirs, version, pubkey, suffixes }) {
  const lines = [];
  const rows = [];
  const verified = [];
  const wanted = String(version ?? "").replace(/^v/, "");
  if (!wanted) return { ok: false, lines: ["::error::no release version given"], rows, verified };

  let publicKey;
  try {
    publicKey = parsePublicKey(pubkey);
  } catch (err) {
    return { ok: false, lines: [`::error::updater public key: ${err.message}`], rows, verified };
  }

  const files = [];
  for (const dir of dirs) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isFile()) files.push(join(dir, entry.name));
    }
  }
  const artifacts = files.filter((f) => !f.endsWith(".sig"));

  const toCheck = [];
  for (const { target, suffix } of suffixes) {
    const matches = artifacts.filter((f) => basename(f).endsWith(suffix));
    if (matches.length !== 1) {
      lines.push(
        `::error::expected one *${suffix} (${target}) in ${dirs.join(", ")}, found ${matches.length}`,
      );
      continue;
    }
    toCheck.push({ path: matches[0], kind: target });
  }
  const required = new Set(toCheck.map((c) => c.path));
  for (const sigPath of files.filter((f) => f.endsWith(".sig"))) {
    const path = sigPath.slice(0, -".sig".length);
    if (required.has(path) || SERVER_ASSET.test(basename(path))) continue;
    if (!artifacts.includes(path)) {
      lines.push(`::error::${basename(sigPath)} has no artifact beside it`);
      continue;
    }
    toCheck.push({ path, kind: "other signed file" });
  }

  for (const { path, kind } of toCheck) {
    const problems = await checkArtifact(path, wanted, publicKey);
    for (const p of problems) lines.push(`::error::${p}`);
    rows.push({ name: basename(path), kind, ok: problems.length === 0 });
    if (problems.length === 0) verified.push(path);
  }
  const ok = !lines.some((l) => l.startsWith("::error::"));
  if (ok) {
    lines.push(
      `${verified.length} client updater artifacts carry a signature by key ${publicKey.keyId} bound to ${wanted}`,
    );
  }
  return { ok, lines, rows, verified };
}

// takeOption removes `--name value` from args and returns the value.
function takeOption(args, name, fallback) {
  const at = args.indexOf(name);
  if (at < 0) return fallback;
  const [, value] = args.splice(at, 2);
  return value ?? fallback;
}

async function main() {
  const args = process.argv.slice(2);
  const listFile = takeOption(args, "--verified-list", "");
  const config = takeOption(args, "--config", TAURI_CONF);
  const [version, ...dirs] = args;
  if (!version || dirs.length === 0) {
    console.log(
      "usage: verify-client-updater-signatures.mjs <version> <dir>... [--verified-list <file>] [--config <tauri.conf.json>]",
    );
    process.exit(2);
  }
  const pubkey = JSON.parse(readFileSync(config, "utf8")).plugins?.updater?.pubkey ?? "";
  const suffixes = updaterSuffixes(readFileSync(ASSETS_GO, "utf8"));
  const { ok, lines, rows, verified } = await evaluate({ dirs, version, pubkey, suffixes });
  for (const line of lines) console.log(line);
  if (process.env.GITHUB_STEP_SUMMARY) {
    const table = [
      "### Client updater signatures",
      "| artifact | kind | signature |",
      "| --- | --- | --- |",
      ...rows.map((r) => `| ${r.name} | ${r.kind} | ${r.ok ? "verified" : "FAILED"} |`),
      "",
    ];
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, table.join("\n"));
  }
  if (listFile) writeFileSync(listFile, verified.map((p) => `${p}\n`).join(""));
  if (!ok) process.exit(1);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
