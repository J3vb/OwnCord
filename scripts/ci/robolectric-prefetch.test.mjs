import { strict as assert } from "node:assert";
import { test } from "node:test";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
  mkdirSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  ANDROID_ALL,
  artifactFor,
  download,
  prefetch,
  readConfig,
} from "./robolectric-prefetch.mjs";

const ANDROID = fileURLToPath(new URL("../../Client/src-tauri/gen/android/app/", import.meta.url));
const GRADLE = 'testImplementation("org.robolectric:robolectric:4.18.1")\n';
const PROPS = "# comment\nsdk=34\n";
const JAR = Buffer.from("fake jar bytes");
const SHA = createHash("sha512").update(JAR).digest("hex");
const PATH =
  "org/robolectric/android-all-instrumented/14-robolectric-10818077-i7/android-all-instrumented-14-robolectric-10818077-i7.jar";

function repo(t) {
  const dir = mkdtempSync(join(tmpdir(), "owncord-m2-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// Answers the .sha512 and the .jar; `fail` lists responses to give first.
function maven(fail = [], sha = SHA) {
  const queue = [...fail];
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    const next = queue.shift();
    if (next instanceof Error) throw next;
    if (typeof next === "number") return new Response("no", { status: next });
    return new Response(url.endsWith(".sha512") ? `${sha}  file.jar\n` : JAR, { status: 200 });
  };
  return { fetchImpl, calls };
}

const quiet = { wait: async () => {} };

test("readConfig reads the Robolectric version and SDK list, and the repository's own files", () => {
  assert.deepEqual(readConfig(GRADLE, PROPS), { version: "4.18.1", sdks: [34] });
  assert.deepEqual(readConfig(GRADLE, "sdk = 28, 34,37\nminSdk=21\n"), {
    version: "4.18.1",
    sdks: [28, 34, 37],
  });
  assert.deepEqual(readConfig("", ""), { version: null, sdks: [] });
  const real = readConfig(
    readFileSync(join(ANDROID, "build.gradle.kts"), "utf8"),
    readFileSync(join(ANDROID, "src/test/resources/robolectric.properties"), "utf8"),
  );
  assert.ok(real.version, "no Robolectric version found in build.gradle.kts");
  assert.ok(real.sdks.length > 0, "no sdk found in robolectric.properties");
});

test("every SDK the Android unit tests run against has an android-all entry", () => {
  const real = readConfig(
    readFileSync(join(ANDROID, "build.gradle.kts"), "utf8"),
    readFileSync(join(ANDROID, "src/test/resources/robolectric.properties"), "utf8"),
  );
  for (const sdk of real.sdks) {
    assert.ok(
      ANDROID_ALL[real.version]?.[sdk],
      `add Robolectric ${real.version} SDK ${sdk} to ANDROID_ALL in robolectric-prefetch.mjs`,
    );
  }
});

test("artifactFor maps a known pair to its Maven path and refuses an unknown one", () => {
  const a = artifactFor({ version: "4.18.1", sdk: 34 });
  assert.equal(a.path, PATH);
  assert.equal(a.url, `https://repo1.maven.org/maven2/${PATH}`);
  assert.equal(artifactFor({ version: "4.18.1", sdk: 35 }), null);
  assert.equal(artifactFor({ version: "9.9", sdk: 34 }), null);
});

test("prefetch fetches, verifies and places the jar", async (t) => {
  const dir = repo(t);
  const m = maven();
  const out = [];
  assert.deepEqual(
    await prefetch({
      gradle: GRADLE,
      properties: PROPS,
      repoDir: dir,
      log: (l) => out.push(l),
      fetchImpl: m.fetchImpl,
      ...quiet,
    }),
    ["fetched"],
  );
  assert.deepEqual(readFileSync(join(dir, PATH)), JAR);
  assert.deepEqual(readdirSync(dirname(join(dir, PATH))), [PATH.split("/").at(-1)]);
});

test("prefetch does nothing when the jar is already cached", async (t) => {
  const dir = repo(t);
  mkdirSync(dirname(join(dir, PATH)), { recursive: true });
  writeFileSync(join(dir, PATH), "cached");
  const m = maven();
  assert.deepEqual(
    await prefetch({
      gradle: GRADLE,
      properties: PROPS,
      repoDir: dir,
      log: () => {},
      fetchImpl: m.fetchImpl,
    }),
    ["cached"],
  );
  assert.equal(m.calls.length, 0);
});

test("prefetch rides out a rate limit and a dropped connection", async (t) => {
  const dir = repo(t);
  const m = maven([429, new Error("socket hang up")]);
  assert.deepEqual(
    await prefetch({
      gradle: GRADLE,
      properties: PROPS,
      repoDir: dir,
      log: () => {},
      fetchImpl: m.fetchImpl,
      ...quiet,
    }),
    ["fetched"],
  );
  assert.equal(m.calls.length, 4);
});

test("prefetch leaves nothing behind when the checksum does not match", async (t) => {
  const dir = repo(t);
  const out = [];
  const m = maven([], "0".repeat(128));
  assert.deepEqual(
    await prefetch({
      gradle: GRADLE,
      properties: PROPS,
      repoDir: dir,
      log: (l) => out.push(l),
      fetchImpl: m.fetchImpl,
      ...quiet,
    }),
    ["failed"],
  );
  assert.equal(existsSync(join(dir, PATH)), false);
  assert.ok(
    !existsSync(dirname(join(dir, PATH))) || readdirSync(dirname(join(dir, PATH))).length === 0,
  );
  assert.match(out.at(-1), /^::warning::could not prefetch.*SHA-512 mismatch/);
});

test("prefetch warns instead of failing when Maven Central stays down or the pair is unknown", async (t) => {
  const dir = repo(t);
  const out = [];
  const m = maven([503, 503, 503, 503]);
  assert.deepEqual(
    await prefetch({
      gradle: GRADLE,
      properties: PROPS,
      repoDir: dir,
      log: (l) => out.push(l),
      fetchImpl: m.fetchImpl,
      ...quiet,
    }),
    ["failed"],
  );
  assert.equal(m.calls.length, 4);
  assert.match(out.at(-1), /^::warning::could not prefetch .*: 503/);

  const unknown = [];
  assert.deepEqual(
    await prefetch({
      gradle: GRADLE,
      properties: "sdk=99\n",
      repoDir: dir,
      log: (l) => unknown.push(l),
    }),
    ["unknown"],
  );
  assert.match(unknown[0], /^::warning::no android-all entry for Robolectric 4\.18\.1 and SDK 99/);
});

test("prefetch fetches one jar per SDK, one after another", async (t) => {
  const dir = repo(t);
  const m = maven();
  const statuses = await prefetch({
    gradle: GRADLE,
    properties: "sdk=28,34\n",
    repoDir: dir,
    log: () => {},
    fetchImpl: m.fetchImpl,
    ...quiet,
  });
  assert.deepEqual(statuses, ["fetched", "fetched"]);
  assert.deepEqual(
    m.calls.map((u) => u.split("/").at(-1)),
    [
      "android-all-instrumented-9-robolectric-4913185-2-i7.jar.sha512",
      "android-all-instrumented-9-robolectric-4913185-2-i7.jar",
      "android-all-instrumented-14-robolectric-10818077-i7.jar.sha512",
      "android-all-instrumented-14-robolectric-10818077-i7.jar",
    ],
  );
  assert.ok(existsSync(join(dir, PATH)));
});

test("download doubles its wait between attempts", async () => {
  const waits = [];
  await assert.rejects(
    download("u", {
      fetchImpl: async () => new Response("", { status: 500 }),
      wait: async (ms) => waits.push(ms),
      baseMs: 100,
    }),
    /fetch u: 500/,
  );
  assert.deepEqual(waits, [100, 200, 400]);
});
