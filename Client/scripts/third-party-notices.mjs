// Third-party notices for the apps, built at build time by the Vite plugin in
// vite.config.ts: every npm package whose code lands in the bundle, every Rust
// crate `tauri build` compiles for its target (when it runs one), and the parts
// that are not packages (font, speech model, emoji art, Android libraries...).
//
// The output is the format Server/cmd/notices writes for the server (format 1):
//   { format: 1, groups: [{ id, title, packages: [{ name, version, license, url, note?, texts }] }], texts }
// where `texts` holds each distinct licence text once and a package points at
// its texts by index. Settings > About shows it (features/settings/thirdPartyNotices.ts).
//
// The pure helpers are exported for tests/unit/third-party-notices.test.ts.

import { execFile } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";

const CLIENT = resolve(import.meta.dirname, "..");
const APACHE_TEXT = join(CLIENT, "scripts/notices/apache-2.0.txt");

const LICENCE_FILE = /^(licen[cs]e|copying|notice|unlicen[cs]e|copyright|patents)([-._].*)?$/i;
const CODE_FILE = /\.(go|s|c|h|rs|js|cjs|mjs|ts|d\.ts|json|ya?ml|toml|py|sh)$/i;

/** The common licence a text is, or "" when it is none of them (same rules as Server/cmd/notices). */
export function detectLicense(text) {
  const s = text.split(/\s+/).join(" ");
  const has = (sub) => s.includes(sub);
  if (has("Apache License") && has("Version 2.0")) return "Apache-2.0";
  if (has("Mozilla Public License") && /[Vv]ersion 2\.0/.test(s)) return "MPL-2.0";
  if (has("Permission is hereby granted, free of charge")) return "MIT";
  if (has("Redistribution and use in source and binary forms")) {
    return has("Neither the name") || has("names of its contributors")
      ? "BSD-3-Clause"
      : "BSD-2-Clause";
  }
  if (
    /Permission to use, copy, modify, and(\/or)? distribute this software for any purpose/.test(s)
  )
    return "ISC";
  if (has("This is free and unencumbered software released into the public domain"))
    return "Unlicense";
  if (has("SIL OPEN FONT LICENSE")) return "OFL-1.1";
  return "";
}

/** Each distinct licence text once; texts that differ only in whitespace are one. */
export class TextTable {
  texts = [];
  #index = new Map();

  add(text) {
    const key = text.split(/\s+/).join(" ").trim();
    let i = this.#index.get(key);
    if (i === undefined) {
      i = this.texts.push(text.trim()) - 1;
      this.#index.set(key, i);
    }
    return i;
  }

  addFile(path) {
    return this.add(readFileSync(path, "utf8"));
  }

  /** The licence files at the top of `dir`: their text ids and the licences they name. */
  addDir(dir) {
    let names;
    try {
      names = readdirSync(dir, { withFileTypes: true })
        .filter((e) => e.isFile() && LICENCE_FILE.test(e.name) && !CODE_FILE.test(e.name))
        .map((e) => e.name)
        .sort();
    } catch {
      return { ids: [], license: "" };
    }
    const ids = [];
    const found = [];
    for (const name of names) {
      const text = readFileSync(join(dir, name), "utf8");
      if (text.trim() === "") continue;
      ids.push(this.add(text));
      const id = detectLicense(text);
      if (id !== "" && !found.includes(id)) found.push(id);
    }
    return { ids, license: found.join(" AND ") };
  }
}

/** A package that ships no licence file: an Apache-2.0 option gets the standard text, else a note. */
function withoutFile(table, declared) {
  if (/Apache-2\.0/.test(declared)) return { texts: [table.addFile(APACHE_TEXT)] };
  return { texts: [], note: "No licence file ships with this package; see its source." };
}

/** The package root of a bundled module id, or null for our own sources and virtual modules. */
export function packageRoot(id) {
  const path = id.replace(/^\0/, "").split("?")[0].replaceAll("\\", "/");
  const at = path.lastIndexOf("/node_modules/");
  if (at < 0) return null;
  const rest = path.slice(at + "/node_modules/".length).split("/");
  const depth = rest[0].startsWith("@") ? 2 : 1;
  if (rest.length < depth || rest[depth - 1] === "") return null;
  return path.slice(0, at) + "/node_modules/" + rest.slice(0, depth).join("/");
}

function npmLicense(pkg) {
  if (typeof pkg.license === "string") return pkg.license;
  if (pkg.license && typeof pkg.license.type === "string") return pkg.license.type;
  if (Array.isArray(pkg.licenses)) return pkg.licenses.map((l) => l.type).join(" OR ");
  return "";
}

/** Where Node would find package `name` required from the package at `root`, or null. */
function resolveDependency(root, name) {
  for (let dir = root; ; dir = dirname(dir)) {
    const candidate = join(dir, "node_modules", name);
    if (existsSync(join(candidate, "package.json"))) return candidate;
    if (dirname(dir) === dir) return null;
  }
}

/**
 * The npm packages behind `moduleIds` (the modules Rollup bundled) and their
 * runtime dependencies, sorted by name. The dependencies count because a
 * package may ship them inlined: livekit-client's dist carries its own copies
 * of webrtc-adapter, sdp-transform, loglevel and the rest.
 */
export function npmPackages(moduleIds, table) {
  const roots = new Set();
  for (const id of moduleIds) {
    const root = packageRoot(id);
    if (root !== null) roots.add(root);
  }
  const queue = [...roots];
  while (queue.length > 0) {
    const root = queue.pop();
    let deps;
    try {
      deps = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).dependencies ?? {};
    } catch {
      continue;
    }
    for (const name of Object.keys(deps)) {
      if (name.startsWith("@types/")) continue;
      const dep = resolveDependency(root, name);
      if (dep !== null && !roots.has(dep)) {
        roots.add(dep);
        queue.push(dep);
      }
    }
  }
  const byName = new Map();
  for (const root of roots) {
    let pkg;
    try {
      pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    } catch {
      continue;
    }
    if (typeof pkg.name !== "string" || byName.has(`${pkg.name}@${pkg.version}`)) continue;
    const { ids, license } = table.addDir(root);
    const declared = npmLicense(pkg);
    const row = {
      name: pkg.name,
      version: String(pkg.version ?? ""),
      license: declared || license,
      url: `https://www.npmjs.com/package/${pkg.name}/v/${pkg.version}`,
      texts: ids,
    };
    byName.set(
      `${pkg.name}@${pkg.version}`,
      ids.length > 0 ? row : { ...row, ...withoutFile(table, declared) },
    );
  }
  return [...byName.values()].sort(
    (a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version),
  );
}

/**
 * The crates a target links: walk `cargo metadata`'s resolve graph from the
 * root over normal dependencies only (build and dev dependencies do not ship),
 * skipping our own workspace crates but keeping the vendored LiveKit SDK.
 */
export function rustPackages(metadata, table) {
  const nodes = new Map(metadata.resolve.nodes.map((n) => [n.id, n]));
  const packages = new Map(metadata.packages.map((p) => [p.id, p]));
  const seen = new Set();
  const stack = [metadata.resolve.root];
  while (stack.length > 0) {
    const id = stack.pop();
    if (seen.has(id)) continue;
    seen.add(id);
    for (const dep of nodes.get(id)?.deps ?? []) {
      if (dep.dep_kinds.some((k) => k.kind === null)) stack.push(dep.pkg);
    }
  }
  const own = (p) =>
    metadata.workspace_members.includes(p.id) &&
    !p.manifest_path.replaceAll("\\", "/").includes("/vendor/");
  const rows = [];
  for (const id of seen) {
    const p = packages.get(id);
    if (p === undefined || own(p)) continue;
    const { ids, license } = table.addDir(dirname(p.manifest_path));
    const declared = p.license ?? "";
    const row = {
      name: p.name,
      version: p.version,
      license: declared || license,
      url: p.source?.startsWith("registry+")
        ? `https://crates.io/crates/${p.name}/${p.version}`
        : (p.repository ?? ""),
      texts: ids,
    };
    rows.push(ids.length > 0 ? row : { ...row, ...withoutFile(table, declared) });
  }
  return rows.sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));
}

/** Dependency lines of the configurations Gradle packs into the APK. */
const SHIPPED_DEPENDENCY = /^\s*(implementation|api|runtimeOnly)\b/;

/**
 * `implementation("group:artifact:version")` lines of the Android app's Gradle
 * file. A line inside `constraints { }` counts too: it sets the version of a
 * library another dependency packs (tauri-android's Jackson). Any other shape
 * on a shipped configuration (a version catalog entry, a project, a platform,
 * another quote style) throws, so no library slips past the list.
 */
export function gradleDependencies(gradleText) {
  const deps = [];
  for (const line of gradleText.split("\n")) {
    if (!SHIPPED_DEPENDENCY.test(line)) continue;
    const m = /^\s*implementation\("([^":]+):([^":]+):([^"]+)"\)\s*(\/\/.*)?$/.exec(line);
    if (m === null) throw new Error(`unrecognised Android dependency line: ${line.trim()}`);
    deps.push({ id: `${m[1]}:${m[2]}`, version: m[3] });
  }
  return deps;
}

export const ANDROID_GRADLE = join(CLIENT, "src-tauri/gen/android/app/build.gradle.kts");

/** The Android libraries Gradle packs into the APK; every implementation() line, constraints included, needs a row. */
const ANDROID_LIBRARIES = {
  "androidx.webkit:webkit": "AndroidX WebKit",
  "androidx.appcompat:appcompat": "AndroidX AppCompat",
  "androidx.activity:activity-ktx": "AndroidX Activity",
  "com.google.android.material:material": "Material Components for Android",
  "androidx.lifecycle:lifecycle-process": "AndroidX Lifecycle",
  "org.unifiedpush.android:connector": "UnifiedPush connector",
  "com.fasterxml.jackson.core:jackson-databind": "Jackson databind, core and annotations",
  "com.fasterxml.jackson.datatype:jackson-datatype-json-org": "Jackson org.json datatype",
};

/** The Gradle libraries with no row in ANDROID_LIBRARIES. */
export function unlistedAndroidLibraries(gradleText) {
  return gradleDependencies(gradleText)
    .map((d) => d.id)
    .filter((id) => !(id in ANDROID_LIBRARIES));
}

function androidRows(table) {
  const deps = gradleDependencies(readFileSync(ANDROID_GRADLE, "utf8"));
  const missing = unlistedAndroidLibraries(readFileSync(ANDROID_GRADLE, "utf8"));
  if (missing.length > 0) {
    throw new Error(
      `Android libraries with no notice row in scripts/third-party-notices.mjs: ${missing.join(", ")}`,
    );
  }
  const apache = table.addFile(APACHE_TEXT);
  const rows = deps.map((d) => ({
    name: `${ANDROID_LIBRARIES[d.id]} (${d.id})`,
    version: d.version,
    license: "Apache-2.0",
    url: `https://mvnrepository.com/artifact/${d.id.replace(":", "/")}/${d.version}`,
    texts: [apache],
  }));
  rows.push({
    name: "Kotlin standard library and the AndroidX libraries the above depend on",
    version: "",
    license: "Apache-2.0",
    url: "https://developer.android.com/jetpack/androidx",
    texts: [apache],
  });
  return rows;
}

/** Parts that ship with every app but are not bundled modules. */
function commonRows(table) {
  const rnnoise = join(CLIENT, "node_modules/@jitsi/rnnoise-wasm");
  const rnnoiseVersion = JSON.parse(readFileSync(join(rnnoise, "package.json"), "utf8")).version;
  const twemoji = join(CLIENT, "node_modules/@discordapp/twemoji");
  const twemojiVersion = JSON.parse(readFileSync(join(twemoji, "package.json"), "utf8")).version;
  return [
    {
      name: "Inter typeface",
      version: "",
      license: "OFL-1.1",
      url: "https://rsms.me/inter/",
      texts: [table.addFile(join(CLIENT, "src/assets/fonts/Inter-OFL.txt"))],
    },
    {
      name: "Silero VAD speech models",
      version: "5.1.2, 6.2.0",
      license: "MIT",
      url: "https://github.com/snakers4/silero-vad",
      texts: [table.addFile(join(CLIENT, "public/silero-license.txt"))],
    },
    {
      name: "RNNoise noise suppression (@jitsi/rnnoise-wasm)",
      version: rnnoiseVersion,
      license: "Apache-2.0",
      url: "https://github.com/jitsi/rnnoise-wasm",
      texts: table.addDir(rnnoise).ids,
    },
    {
      name: "Twemoji graphics",
      version: twemojiVersion,
      license: "CC-BY-4.0",
      url: "https://creativecommons.org/licenses/by/4.0/",
      note: "Emoji graphics by Twitter, Inc and other contributors, licensed under CC-BY 4.0. The code is MIT.",
      texts: table.addDir(twemoji).ids,
    },
  ];
}

function linuxRows(table) {
  const webrtcDir = process.env.LK_CUSTOM_WEBRTC;
  const fromArchive = webrtcDir && existsSync(webrtcDir) ? table.addDir(webrtcDir).ids : [];
  return [
    {
      name: "libwebrtc (WebRTC, prebuilt by LiveKit)",
      version: "",
      license: "BSD-3-Clause",
      url: "https://webrtc.googlesource.com/src/+/refs/heads/main/LICENSE",
      note:
        fromArchive.length > 0
          ? undefined
          : "Its licence and the notices of the libraries it carries are at the link.",
      texts: fromArchive,
    },
    {
      name: "System libraries in the AppImage (WebKitGTK, GTK, GStreamer and their dependencies)",
      version: "",
      license: "LGPL-2.1-or-later and others",
      url: "https://packages.ubuntu.com/",
      note: "The AppImage carries these unchanged from Ubuntu; each keeps its own licence, and their source is in the Ubuntu archive. The .deb uses the system's copies instead.",
      texts: [],
    },
  ];
}

const run = promisify(execFile);

/** `cargo metadata` for the app's crate graph on `triple`. */
export async function cargoMetadata(triple) {
  const { stdout } = await run(
    "cargo",
    [
      "metadata",
      "--format-version",
      "1",
      "--locked",
      "--filter-platform",
      triple,
      "--manifest-path",
      join(CLIENT, "src-tauri", "Cargo.toml"),
    ],
    { maxBuffer: 256 * 1024 * 1024 },
  );
  return JSON.parse(stdout);
}

/**
 * The notice file for a build. `moduleIds` are the bundled modules; `rust` is
 * `cargo metadata` output when the build is a native one (null for the web
 * and test builds); `platform` is Tauri's target platform ("windows", "linux",
 * "android") or null.
 */
export function buildNotices({ moduleIds, rust, platform }) {
  const table = new TextTable();
  const groups = [];
  const npm = npmPackages(moduleIds, table);
  if (npm.length === 0) throw new Error("third-party notices: no npm package in the bundle");
  groups.push({ id: "npm", title: "JavaScript packages", packages: npm });
  if (rust !== null) {
    const crates = rustPackages(rust, table);
    if (crates.length === 0) throw new Error("third-party notices: no Rust crate in the build");
    groups.push({ id: "rust", title: "Rust crates", packages: crates });
  }
  if (platform === "android") {
    groups.push({ id: "android", title: "Android libraries", packages: androidRows(table) });
  }
  const other = commonRows(table);
  if (platform === "linux") other.push(...linuxRows(table));
  groups.push({ id: "other", title: "Other components", packages: other });
  return { format: 1, groups, texts: table.texts };
}
