// Self-test for verify-client-updater-signatures.mjs. Every key is generated
// here at test time and the signatures are written in the exact format
// `tauri signer sign --app-version` writes.
import { strict as assert } from "node:assert";
import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import {
  ASSETS_GO,
  TAURI_CONF,
  checkArtifact,
  evaluate,
  parsePublicKey,
  parseSignature,
  updaterSuffixes,
} from "./verify-client-updater-signatures.mjs";

const VERSION = "9.8.7";
const SUFFIXES = updaterSuffixes(readFileSync(ASSETS_GO, "utf8"));

function makeKey() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const id = randomBytes(8);
  const raw = Buffer.from(publicKey.export({ format: "jwk" }).x, "base64url");
  const box = `untrusted comment: minisign public key\n${Buffer.concat([Buffer.from("Ed"), id, raw]).toString("base64")}\n`;
  return { id, privateKey, pubkey: Buffer.from(box).toString("base64") };
}

// signBox writes what Tauri writes: a prehashed (BLAKE2b-512) minisign
// signature box, base64-wrapped, with the version-bound trusted comment.
function signBox(key, bytes, comment, { prehashed = true } = {}) {
  const message = prehashed ? createHash("blake2b512").update(bytes).digest() : bytes;
  const sig = sign(null, message, key.privateKey);
  const global = sign(null, Buffer.concat([sig, Buffer.from(comment)]), key.privateKey);
  const alg = Buffer.from(prehashed ? "ED" : "Ed");
  const box = [
    "untrusted comment: signature from tauri secret key",
    Buffer.concat([alg, key.id, sig]).toString("base64"),
    `trusted comment: ${comment}`,
    global.toString("base64"),
    "",
  ].join("\n");
  return Buffer.from(box).toString("base64");
}

const comment = (name, version = VERSION) =>
  `timestamp:1700000000\tfile:${name}\tversion:${version}`;

const roots = [];
after(() => roots.forEach((r) => rmSync(r, { recursive: true, force: true })));

// stage lays out publish's windows/ linux/ android/ directories as the release
// downloads them: the client files with their signatures, plus server assets
// signed with another key.
function stage(key) {
  const root = mkdtempSync(join(tmpdir(), "client-sigs-"));
  roots.push(root);
  for (const d of ["windows", "linux", "android"]) mkdirSync(join(root, d));
  const put = (rel, signed) => {
    const bytes = randomBytes(256);
    writeFileSync(join(root, rel), bytes);
    const name = rel.split("/").pop();
    if (signed) writeFileSync(join(root, `${rel}.sig`), signBox(signed, bytes, comment(name)));
  };
  const server = makeKey();
  put(`windows/OwnCord_${VERSION}_x64-setup.exe`);
  put(`windows/OwnCord_${VERSION}_x64-setup.nsis.zip`, key);
  put(`windows/OwnCord_${VERSION}_arm64-setup.exe`);
  put(`windows/OwnCord_${VERSION}_arm64-setup.nsis.zip`, key);
  put("windows/chatserver.exe", server);
  put("windows/chatserver-windows-arm64.exe", server);
  put("windows/server-update-manifest.json", server);
  put("windows/chatserver.exe.cdx.json");
  put(`linux/OwnCord_${VERSION}_amd64.AppImage`, key);
  put(`linux/OwnCord_${VERSION}_amd64.AppImage.tar.gz`, key);
  put(`linux/OwnCord_${VERSION}_aarch64.AppImage`, key);
  put(`linux/OwnCord_${VERSION}_aarch64.AppImage.tar.gz`, key);
  put(`linux/OwnCord_${VERSION}_amd64.deb`, key);
  put(`linux/OwnCord_${VERSION}_arm64.deb`, key);
  put("linux/chatserver-linux-amd64.tar.gz");
  put(`android/OwnCord_${VERSION}_arm64.apk`, key);
  const dirs = ["windows", "linux", "android"].map((d) => join(root, d));
  return { root, dirs };
}

const run = (key, dirs, version = VERSION) =>
  evaluate({ dirs, version, pubkey: key.pubkey, suffixes: SUFFIXES });

const errors = (result) => result.lines.filter((l) => l.startsWith("::error::"));

test("the kinds come from the server's table, one per updater target", () => {
  const targets = SUFFIXES.map((s) => s.target).sort();
  assert.deepEqual(targets, [
    "android-aarch64-apk",
    "linux-aarch64-appimage",
    "linux-aarch64-deb",
    "linux-x86_64-appimage",
    "linux-x86_64-deb",
    "windows-aarch64-nsis",
    "windows-x86_64-nsis",
  ]);
  assert.ok(SUFFIXES.every((s) => s.suffix.startsWith("_")));
});

test("the updater public key in tauri.conf.json parses", () => {
  const pubkey = JSON.parse(readFileSync(TAURI_CONF, "utf8")).plugins.updater.pubkey;
  assert.match(parsePublicKey(pubkey).keyId, /^[0-9A-F]{16}$/);
});

test("a complete, correctly signed release passes", async () => {
  const key = makeKey();
  const { dirs } = stage(key);
  const result = await run(key, dirs);
  assert.deepEqual(errors(result), []);
  assert.ok(result.ok);
  // Seven updater kinds plus the two AppImage signatures that also ship.
  assert.equal(result.verified.length, 9);
  assert.ok(result.rows.every((r) => r.ok));
  assert.ok(!result.verified.some((p) => /chatserver|server-update-manifest/.test(p)));
});

test("a missing artifact kind fails instead of passing an empty loop", async () => {
  const key = makeKey();
  const { root, dirs } = stage(key);
  rmSync(join(root, `android/OwnCord_${VERSION}_arm64.apk`));
  rmSync(join(root, `android/OwnCord_${VERSION}_arm64.apk.sig`));
  const result = await run(key, dirs);
  assert.ok(!result.ok);
  assert.match(
    errors(result).join("\n"),
    /expected one \*_arm64\.apk \(android-aarch64-apk\).*found 0/,
  );
});

test("two files of one kind fail", async () => {
  const key = makeKey();
  const { root, dirs } = stage(key);
  writeFileSync(join(root, "linux/Other_1.0.0_amd64.deb"), "x");
  const result = await run(key, dirs);
  assert.match(errors(result).join("\n"), /expected one \*_amd64\.deb .*found 2/);
});

test("an empty directory set fails every kind", async () => {
  const key = makeKey();
  const root = mkdtempSync(join(tmpdir(), "client-sigs-empty-"));
  roots.push(root);
  const result = await run(key, [root]);
  assert.equal(errors(result).length, SUFFIXES.length);
});

test("a missing or empty .sig fails", async () => {
  const key = makeKey();
  const { root, dirs } = stage(key);
  rmSync(join(root, `windows/OwnCord_${VERSION}_x64-setup.nsis.zip.sig`));
  writeFileSync(join(root, `linux/OwnCord_${VERSION}_arm64.deb.sig`), "");
  const text = errors(await run(key, dirs)).join("\n");
  assert.match(text, /x64-setup\.nsis\.zip has no \.sig or an empty one/);
  assert.match(text, /arm64\.deb has no \.sig or an empty one/);
});

test("a signature by another key fails and names both keys", async () => {
  const key = makeKey();
  const { dirs } = stage(makeKey());
  const text = errors(await run(key, dirs)).join("\n");
  assert.match(
    text,
    /was made by key [0-9A-F]{16}, but tauri\.conf\.json's updater public key is [0-9A-F]{16}/,
  );
});

test("a signature bound to another version fails", async () => {
  const key = makeKey();
  const { root, dirs } = stage(key);
  const apk = join(root, `android/OwnCord_${VERSION}_arm64.apk`);
  writeFileSync(
    `${apk}.sig`,
    signBox(key, readFileSync(apk), comment(`OwnCord_${VERSION}_arm64.apk`, "9.8.6")),
  );
  const result = await run(key, dirs);
  assert.deepEqual(errors(result), [
    `::error::OwnCord_${VERSION}_arm64.apk.sig is bound to version 9.8.6, expected ${VERSION}`,
  ]);
});

test("a signature without a version fails", async () => {
  const key = makeKey();
  const { root, dirs } = stage(key);
  const deb = join(root, `linux/OwnCord_${VERSION}_amd64.deb`);
  writeFileSync(
    `${deb}.sig`,
    signBox(key, readFileSync(deb), `timestamp:1\tfile:OwnCord_${VERSION}_amd64.deb`),
  );
  assert.match(errors(await run(key, dirs)).join("\n"), /bound to version <none>/);
});

test("the whole release is checked against the release's version", async () => {
  const key = makeKey();
  const { dirs } = stage(key);
  const result = await run(key, dirs, "v9.8.8");
  assert.equal(errors(result).length, 9);
  assert.ok(errors(result).every((l) => /expected 9\.8\.8$/.test(l)));
});

test("a signature naming another file fails", async () => {
  const key = makeKey();
  const { root, dirs } = stage(key);
  const zip = join(root, `windows/OwnCord_${VERSION}_arm64-setup.nsis.zip`);
  writeFileSync(
    `${zip}.sig`,
    signBox(key, readFileSync(zip), comment(`OwnCord_${VERSION}_x64-setup.nsis.zip`)),
  );
  assert.match(
    errors(await run(key, dirs)).join("\n"),
    /names file OwnCord_9\.8\.7_x64-setup\.nsis\.zip, expected OwnCord_9\.8\.7_arm64-setup\.nsis\.zip/,
  );
});

test("a changed artifact fails", async () => {
  const key = makeKey();
  const { root, dirs } = stage(key);
  writeFileSync(join(root, `linux/OwnCord_${VERSION}_amd64.AppImage.tar.gz`), "changed");
  assert.match(
    errors(await run(key, dirs)).join("\n"),
    /amd64\.AppImage\.tar\.gz\.sig does not verify/,
  );
});

test("an edited trusted comment fails", async () => {
  const key = makeKey();
  const { root, dirs } = stage(key);
  const sigPath = join(root, `android/OwnCord_${VERSION}_arm64.apk.sig`);
  const box = Buffer.from(readFileSync(sigPath, "utf8"), "base64")
    .toString()
    .replace("version:9.8.7", "version:9.8.8");
  writeFileSync(sigPath, Buffer.from(box).toString("base64"));
  const text = errors(await run(key, dirs, "9.8.8")).join("\n");
  assert.match(text, /arm64\.apk\.sig: the trusted comment does not verify/);
});

test("a bad signature on a shipped AppImage fails although it is not an updater kind", async () => {
  const key = makeKey();
  const { root, dirs } = stage(key);
  writeFileSync(join(root, `linux/OwnCord_${VERSION}_amd64.AppImage`), "changed");
  const result = await run(key, dirs);
  assert.match(errors(result).join("\n"), /OwnCord_9\.8\.7_amd64\.AppImage\.sig does not verify/);
});

test("a .sig with nothing beside it fails", async () => {
  const key = makeKey();
  const { root, dirs } = stage(key);
  writeFileSync(join(root, "linux/stray.zip.sig"), "x");
  assert.match(
    errors(await run(key, dirs)).join("\n"),
    /stray\.zip\.sig has no artifact beside it/,
  );
});

test("garbage in a .sig fails cleanly", async () => {
  const key = makeKey();
  const { root, dirs } = stage(key);
  writeFileSync(join(root, `linux/OwnCord_${VERSION}_arm64.deb.sig`), "bm90IGEgc2lnbmF0dXJl");
  assert.match(
    errors(await run(key, dirs)).join("\n"),
    /arm64\.deb\.sig: not a minisign signature/,
  );
});

test("a legacy (not prehashed) signature verifies too", async () => {
  const key = makeKey();
  const root = mkdtempSync(join(tmpdir(), "client-sigs-legacy-"));
  roots.push(root);
  const file = join(root, "a.bin");
  writeFileSync(file, "payload");
  writeFileSync(
    `${file}.sig`,
    signBox(key, Buffer.from("payload"), comment("a.bin"), { prehashed: false }),
  );
  assert.deepEqual(await checkArtifact(file, VERSION, parsePublicKey(key.pubkey)), []);
  assert.equal(parseSignature(readFileSync(`${file}.sig`, "utf8")).prehashed, false);
});

test("no version, or a key that is not a minisign key, fails", async () => {
  const key = makeKey();
  const { dirs } = stage(key);
  assert.ok(!(await run(key, dirs, "")).ok);
  const bad = await evaluate({ dirs, version: VERSION, pubkey: "eA==", suffixes: SUFFIXES });
  assert.match(bad.lines[0], /^::error::updater public key: not a minisign public key/);
});

test("release.yml runs this check over every client staging directory", () => {
  const yml = readFileSync(
    join(ASSETS_GO, "..", "..", "..", ".github", "workflows", "release.yml"),
    "utf8",
  );
  assert.match(
    yml,
    /node scripts\/release\/verify-client-updater-signatures\.mjs "\$VERSION" windows linux android/,
  );
});
