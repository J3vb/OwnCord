#!/usr/bin/env node
// Put the android-all jars Robolectric needs (one per SDK level the tests run
// against) into the local Maven repository before the Android unit tests
// start, with retries.
//
//   node scripts/ci/robolectric-prefetch.mjs
//   node --test scripts/ci/robolectric-prefetch.test.mjs
//
// Robolectric downloads this jar (hundreds of MB) from Maven Central the first
// time a test runs, in one try, inside the test task: a rate limit (429) or a
// dropped connection there fails the test job. When the jar is already in
// ~/.m2, Robolectric uses it and never goes to the network. On a cache hit
// this script does nothing; otherwise it fetches the jar, checks it against
// Maven Central's SHA-512, and moves it into place.
//
// It never fails the job: if it cannot fetch the jar, or does not know which
// one the configured Robolectric and SDK need, it warns and Robolectric
// fetches the jar itself, as it would without this step.

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const ANDROID = join(ROOT, "Client/src-tauri/gen/android/app");
const MAVEN = "https://repo1.maven.org/maven2";

// Robolectric version -> SDK level -> android-all-instrumented version. The
// value is DefaultSdkProvider's entry for that SDK in that Robolectric release
// (the release, build and instrumentation suffix). Add a row when Robolectric
// or an SDK in robolectric.properties changes; until then this step warns.
export const ANDROID_ALL = {
  "4.18.1": {
    28: "9-robolectric-4913185-2-i7",
    34: "14-robolectric-10818077-i7",
    37: "17-robolectric-16653203-i7",
  },
};

// `sdk` in robolectric.properties is one level or a list ("28, 34, 37"), as
// Robolectric's Config reads it.
export function readConfig(gradle, properties) {
  const version = gradle.match(/"org\.robolectric:robolectric:([^"]+)"/)?.[1] ?? null;
  const list = properties.match(/^[ \t]*sdk[ \t]*=[ \t]*([\d, \t]+?)[ \t]*$/m)?.[1] ?? "";
  const sdks = list
    .split(/[,\s]+/)
    .filter(Boolean)
    .map(Number)
    .filter((n) => Number.isInteger(n));
  return { version, sdks };
}

export function artifactFor({ version, sdk }, table = ANDROID_ALL) {
  const v = table[version]?.[sdk];
  if (!v) return null;
  const name = `android-all-instrumented-${v}.jar`;
  const path = `org/robolectric/android-all-instrumented/${v}/${name}`;
  return { version: v, path, url: `${MAVEN}/${path}` };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// download fetches a URL, retrying any failure with a doubling wait. Maven
// Central answers bursts with 429, so the waits are long.
export async function download(
  url,
  { fetchImpl = fetch, wait = sleep, attempts = 4, baseMs = 15_000 } = {},
) {
  let last;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const res = await fetchImpl(url);
      if (res.ok) return Buffer.from(await res.arrayBuffer());
      last = new Error(`${res.status}`);
    } catch (err) {
      last = err;
    }
    if (attempt < attempts) {
      console.log(`fetch ${url} failed (${last.message}), attempt ${attempt}/${attempts}`);
      await wait(baseMs * 2 ** (attempt - 1));
    }
  }
  throw new Error(`fetch ${url}: ${last.message}`);
}

// prefetch returns one status per configured SDK, in order: "fetched",
// "cached", "failed" or "unknown".
export async function prefetch({ gradle, properties, ...rest }) {
  const { version, sdks } = readConfig(gradle, properties);
  const statuses = [];
  // One at a time: parallel downloads of several hundred MB each are what
  // Maven Central rate-limits.
  for (const sdk of sdks.length > 0 ? sdks : [null]) {
    statuses.push(await prefetchOne({ version, sdk }, rest));
  }
  return statuses;
}

async function prefetchOne(config, { repoDir, log = console.log, ...opts }) {
  const artifact = artifactFor(config);
  if (!artifact) {
    log(
      `::warning::no android-all entry for Robolectric ${config.version} and SDK ${config.sdk} in scripts/ci/robolectric-prefetch.mjs; Robolectric will fetch it during the tests`,
    );
    return "unknown";
  }
  const target = join(repoDir, artifact.path);
  if (existsSync(target)) {
    log(`${artifact.version} already in ${repoDir}`);
    return "cached";
  }
  const temporary = `${target}.${process.pid}.tmp`;
  try {
    const expected = (await download(`${artifact.url}.sha512`, opts))
      .toString("utf8")
      .trim()
      .split(/\s+/)[0];
    const jar = await download(artifact.url, opts);
    const actual = createHash("sha512").update(jar).digest("hex");
    if (actual !== expected.toLowerCase()) throw new Error(`SHA-512 mismatch for ${artifact.url}`);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(temporary, jar);
    renameSync(temporary, target);
  } catch (err) {
    log(
      `::warning::could not prefetch the Robolectric android-all jar (${err.message}); Robolectric will fetch it during the tests`,
    );
    return "failed";
  } finally {
    rmSync(temporary, { force: true });
  }
  log(`fetched ${artifact.version} into ${repoDir}`);
  return "fetched";
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await prefetch({
    gradle: readFileSync(join(ANDROID, "build.gradle.kts"), "utf8"),
    properties: readFileSync(join(ANDROID, "src/test/resources/robolectric.properties"), "utf8"),
    repoDir: join(homedir(), ".m2", "repository"),
  });
}
