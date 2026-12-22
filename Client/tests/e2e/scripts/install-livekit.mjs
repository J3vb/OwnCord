import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

// Fixed release and archive digests: never execute a floating download.
const release = "1.14.1";
// Keyed by `${platform}-${arch}`; the arm64 pair serves B7-17's ARM64
// artifact smoke. Digests match the release's own checksums.txt.
const archives = {
  "linux-x64": [
    "linux_amd64.tar.gz",
    "29343c0fec9fd0ef87e68fd339eb7aae4b8c9c22217db7b5695bb0290f91eb54",
  ],
  "linux-arm64": [
    "linux_arm64.tar.gz",
    "b1c0e69aee187f43b31bf819abd269458a1d592cea10a6b2e7b839739740d21b",
  ],
  "win32-x64": [
    "windows_amd64.zip",
    "e97e314cde8907ed0a99aebca43f569f9e1ddb0a04e995c37bd04c4acf202734",
  ],
  "win32-arm64": [
    "windows_arm64.zip",
    "856c0f35332630ea1ab067824a9e35b64c61b065c573bfc51ecdf87fc6960dca",
  ],
};
const target = archives[`${process.platform}-${process.arch}`];
if (!target) throw new Error("Media CI supports Linux/Windows on x64 and arm64");
const [suffix, digest] = target;
const dir = resolve("tests/e2e/.bin");
// The archive is kept, not unlinked, so an actions/cache restore of this one
// directory lets a runner skip the download entirely. It stays in its own
// subdirectory so the cache never sweeps up built installers or test configs.
const cacheDir = resolve(dir, "livekit-cache");
await mkdir(cacheDir, { recursive: true });
const archive = resolve(cacheDir, `livekit_${release}_${suffix}`);
const url = `https://github.com/livekit/livekit/releases/download/v${release}/livekit_${release}_${suffix}`;

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

// A cached archive is trusted only after the same pinned digest check a
// download gets, so a populated cache can never substitute a different binary.
let bytes;
try {
  const cached = await readFile(archive);
  if (sha256(cached) === digest) {
    console.log("LiveKit archive: using cached copy");
    bytes = cached;
  } else {
    console.warn("LiveKit archive: cached copy failed its checksum; re-downloading");
  }
} catch {
  // No cache: the ordinary path.
}

if (bytes === undefined) {
  const attempts = 3;
  for (let attempt = 1; bytes === undefined; attempt++) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(180_000) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const downloaded = Buffer.from(await response.arrayBuffer());
      const got = sha256(downloaded);
      if (got !== digest) throw new Error(`checksum mismatch (got ${got})`);
      bytes = downloaded;
      console.log(`LiveKit archive: downloaded on attempt ${attempt}/${attempts}`);
    } catch (error) {
      // Bounded and visible: transient GitHub/CDN failures are the re-run tax
      // this retry exists to remove, and each one is printed for the log.
      if (attempt >= attempts)
        throw new Error(`LiveKit download failed after ${attempts} attempts: ${error}`);
      const delay = attempt * 2_000;
      console.warn(
        `LiveKit download attempt ${attempt}/${attempts} failed (${error}); retrying in ${delay}ms`,
      );
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
  await writeFile(archive, bytes);
}

// Windows ships bsdtar, which also reads zip archives. Named by path: under
// Git Bash a bare `tar` is GNU tar, which reads `D:\...` as a remote host.
const result = spawnSync(
  process.platform === "win32"
    ? resolve(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe")
    : "tar",
  [
    "-xf",
    archive,
    "-C",
    dir,
    process.platform === "win32" ? "livekit-server.exe" : "livekit-server",
  ],
  { stdio: "inherit" },
);
if (result.error) throw result.error;
if (result.status !== 0) throw new Error(`LiveKit extraction failed: ${result.status}`);
