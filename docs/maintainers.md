# Maintainer guide

For the people who cut releases. Everyone else wants
[Contributing](contributing.md).

The Linux checks every release must pass are in the
[Linux release checklist](linux-release-checklist.md).

## Release lines (3.1.x)

3.0.0 was the first stable release and 3.1.x is the supported line. Feature work
lands on `dev` and ships in a minor release (3.2.0, 3.3.0 and so on) when the
owner says so. Between those, `main` takes **only fixes**, shipped as patch
releases cut from `main` (3.1.1, 3.1.2 and so on).

What counts as a fix:

- a change that makes a shipped feature work as it should;
- a security fix (neutral wording, as everywhere else);
- a change the release pipeline needs to publish a patch release, such as a
  supply-chain scan baseline entry for an advisory published after the last
  release;
- a dependency update that closes a security advisory.

What does not: new features, new settings, refactors, new database migrations,
protocol changes and test-only or tooling work. If a fix cannot be made without
a migration or a protocol change, the owner decides whether it goes on `main`.

Every fix lands on `dev` first, as a normal PR. The same change then goes to
`main` in the next patch release (see
[Patch release from `main`](#patch-release-from-main)). So a fix is made twice;
the `main` copy is a cherry-pick of the `dev` commit, not a new version of it.

From 3.0.0 on, a server accepts clients one release behind it (N-1). Releases
before 3.0.0 carry no such promise: 2.12.x clients and servers upgrade to 3.0.0
together.

## Release procedure

This is the end-to-end procedure for cutting a feature release from `dev`.
For a fix between releases, use
[Patch release from `main`](#patch-release-from-main) instead. Every step runs on
`main` or against it. The order matters, because the release workflow
(`release.yml`) stops on any missing input. In the examples below,
`vX.Y.Z` stands for the version you are releasing. From 2.5.0 on, versions
carry no `-beta.N` suffix: a release with new features bumps the minor number,
a fixes-only release bumps the patch number. Everything before 3.0.0 was a
beta; from 3.0.0 on, releases are stable and keep the hobby-project disclaimer.

1. **Reconcile `main` into `dev` first, if the last release was squashed.**
   A release PR that was squash-merged makes `dev` and `main` drift apart. You
   can tell because `git merge-tree origin/main origin/dev` reports conflicts.
   Fix it with a real merge commit that has `main` as a parent, not a squash.
   Earlier examples: #1425 and #1809.

2. **Set the same version in the three client manifests.**
   - `Client/src-tauri/tauri.conf.json` (`version`)
   - `Client/package.json` (`version`)
   - `Client/src-tauri/Cargo.toml` (`version`)

   `release.yml`'s `verify-versions` job compares each one with the tag. Any
   mismatch fails the whole run. Make this edit at release time, not earlier.

3. **Write the release notes under the tag heading in `CHANGELOG.md`.**
   `release.yml` finds the `## vX.Y.Z` heading (a title may follow the
   tag) and reads everything up to the next `## ` heading. If that section is
   missing or empty, it stops the publish. Normally you rename
   `## Unreleased` to the tag, then start a fresh `## Unreleased` above it.

   **Part of this section becomes the GitHub release page, word for word:**
   the intro paragraph, any `### Upgrading…` steps, `### Highlights` and
   `### Known issues`, then a link to the full entry in `CHANGELOG.md`
   (`scripts/release/release-page-notes.mjs`; a section without Highlights
   stops the publish). Nothing rewrites it, so write it for end users:
   - one short paragraph saying what this release gives them;
   - then **Highlights**, **Added**, **Changed**, **Fixed** and
     **Known issues**, in plain language, without walls of PR numbers;
   - internal, CI and test-only changes in a short **Under the hood** list at
     the end.

   **Known issues is required.** Every release after 2.9.0, fix-only patches
   included, lists at least one bullet under `### Known issues`;
   `release.yml`'s `release-status` job refuses the tag otherwise
   (`scripts/release/verify-release-notes.mjs`). The running list lives under
   `## Unreleased`, and a test keeps it there. Before you rename Unreleased:
   - check each line is still true (open ledger entries, the Linux crash, what
     the hands-on checks did not cover) and drop what a merged fix closed;
   - carry the list into the new section, and copy it back under the fresh
     `## Unreleased`;
   - for a patch release cut from `main`, copy the list from `dev`'s
     Unreleased into the release section on the release branch.

   The section template is under "Release section template" in
   `CHANGELOG.md`. The "How to write an entry" rules there still apply. One early
   release page had to be rewritten after publishing because its
   section was internal prose. This step stops that from happening again.

   **Record the release in [`docs/STATUS.md`](STATUS.md)** in the same PR.
   Update "Current release" and add a row to its Releases table.
   `release.yml`'s `release-status` job refuses a version with no row there.
   Docs & Ledger Consistency also fails a PR whose client version has no row.

4. **Update user-facing status text if it changed.** If the release changes
   what platforms are published or the project stage, update the platform
   table in `docs/quick-start.md` and the status wording in the README badge
   and text, `SECURITY.md`, `CLAUDE.md`, `AGENTS.md` and `docs/summaries/product.md`. The
   hobby-project disclaimer stays.

5. **Open the release PR from `dev` into `main`.** Every CI job runs on a PR
   into `main`, because a skipped check would block the release. This is the
   first full Tauri build of the frozen tree.

6. **Merge the release PR with a merge commit.** Squash-merging `dev` into
   `main` causes the drift from step 1 at every release. A merge commit keeps
   `dev` and `main` sharing history. Squash is still the rule for PRs into
   `dev`.

7. **Run the Linux checklist and check the nightly, then tag on `main`.** Cut the tag (`vX.Y.Z`) on
   the merge commit.
   - The release ruleset forbids deleting a tag. So a failed first run costs
     you the next version number, not a rewrite.
   - The release is a **full release**, not a pre-release. `gh release create`
     runs without `--prerelease`, so existing servers' `/releases/latest`
     updater still sees it.
   - Before tagging, check that the latest nightly `upgrade-rehearsal.yml` run
     and the latest `nightly-test-depth.yml` run are green. `release.yml`'s
     `nightly-drills` job refuses the release if either one's latest run is not
     `success` or is more than 72 hours old. The release's own rehearsal skips
     the failure and recovery drills, and the long-session soak, fuzzing and
     full mutation baseline run only in Nightly Test Depth, so the nightlies
     are the only place they run. For the rehearsal only scheduled runs count.
     For Nightly Test Depth a run you start on `dev`
     (`gh workflow run nightly-test-depth.yml --ref dev`) counts too, so a fix
     can be proven the same day. A cancelled newest run counts as red until a
     newer one finishes.
   - Nightly Test Depth must also show its full-surface mutation score. The
     gate reads the newest run whose `Nightly full-surface mutation score` job
     ran: that job must have passed, the run must be under 72 hours old, and it
     must have started after the `dev` commit the release merges (the second
     parent of the release commit). A scheduled run that started in the
     daytime skips the mutation matrix and a dispatch with the `shards` input
     skips the score; the gate passes over both. So after the release PR
     merges into `main`, start a full run on `dev` and tag once it is green.
     A second dispatch on `dev` waits for the running one; it does not cancel
     it.
   - Before tagging, the [Linux release checklist](linux-release-checklist.md)
     must pass on all three sessions: X11, GNOME Wayland (48 or newer) and KDE
     Plasma Wayland. If any item fails on any session, do not tag. Keep the
     filled-in tables with the release PR.
   - Emergency override: set the `RELEASE_ALLOW_RED_NIGHTLY` repository
     variable to `true` before tagging, and remove it afterwards. A dry run
     uses the `allow_red_nightly` input instead. The job then passes with a
     warning. After a fix for a red rehearsal merges, wait for the next
     nightly rather than using the override; after a fix for a red Nightly
     Test Depth, start a run on `dev`.
     The same override carries a release past advisories reported by the
     dependency scan (the "Dependencies carry no known advisories" job): the
     job passes with a warning and a step-summary line saying the release
     went out with advisories overridden. A scanner that cannot be installed
     or cannot run still fails the job.

   - Before anything is published, the release's "Smoke Android on an
     Emulator" job builds the x86_64 release APK from the tagged commit and
     starts it on an emulator. If it is red for a reason outside the app (the
     emulator did not boot, a runner fault), use "Re-run failed jobs" on the
     run; logcat, the UI tree and a screenshot are uploaded as the
     `android-emulator-smoke-<attempt>` artifact. A crash in the app is a
     release blocker: fix it on `dev`.

8. **Approve the two `environment: release` stops.** The
   `release-server-docker` and `publish` jobs each wait for the required
   reviewer. Record who approved and when. Nothing is pushed to `ghcr.io` or
   published until both pass.

9. **Verify the published files from another machine.** Run the
   [Verifying a download](hosting/reference.md#verifying-a-download) commands from a
   machine that is not the CI runner: checksums, minisign on the server
   files, and `gh attestation verify` for the files and the container image.
   - The Windows client installers are **unsigned**: there is no code-signing
     certificate yet. So first launch shows the SmartScreen "Windows protected
     your PC" prompt, and the quick-start note covers it for users.
   - The server files and every provenance and SBOM attestation are still
     signed and must verify.

Two rules are easy to get wrong, so they are written down here on purpose:

- `dev` → `main` release PRs use a **merge commit** (step 6).
- The release is a **full release, not a pre-release** (step 7).

A major version bump does not change protocol compatibility. Compatibility is
keyed on `protocol_epoch` in `protocol/schema.json`, never on the version
string. 3.0.0 also moves the epoch to **2**, as a change of its own: 2.12.x
clients and servers upgrade together to 3.0.0, and the N-1 client promise
starts at 3.0.0. A server offers a client update only within the epochs it
accepts, so keep a release of the server's epoch as GitHub's "latest" until
servers have moved: a `releases/latest` on a newer epoch leaves clients
below the server's floor with no update offered.

Background: the merge-commit and full-release rules are owner decisions D-13
and D-14, and the unsigned installers are decision D-08.

### Patch release from `main`

A patch release ships fixes that are already on `dev`, without anything else
from `dev`. It is cut from `main`, never from `dev`. Steps 7 to 9 of the
release procedure above (Linux checklist and nightly, tag, the two approvals,
verifying the files) apply with one exception for the nightly; what else differs
is how the commit you tag is made.

**A small patch needs no Nightly Test Depth run of its own.** It uses the green
run of the release it patches: `vX.Y.0`, also for the second and later patches.
The `nightly-drills` job decides this itself. A patch is small when everything
changed since `vX.Y.0` is:

- at most 400 changed lines in at most 20 files, not counting tests and docs;
- outside calls, encryption, sign-in, permissions, the WebSocket server, the
  database and its migrations, and `protocol/`. The exact paths are `RISKY` in
  `scripts/checks/check-pr-process.mjs` and `NEEDS_OWN_RUN` in
  `scripts/release/verify-nightly-drills.mjs`.

Any other patch waits for a full run on `dev`, as in step 7. The job prints a
warning that says why the patch's own run is missing. If that is a red run,
read it before you tag. The upgrade rehearsal and the supply-chain scan must
still be green and recent, and so must every other check and the dry run.

1. **Land each fix on `dev` first.** A normal PR into `dev`, squash merged.
   Note the squash commit; that is what goes to `main`.

2. **Cut a release branch from `main`.**

   ```
   git fetch origin main
   git switch -c release/vX.Y.Z origin/main
   git cherry-pick -x <dev squash commit>   # once per fix, oldest first
   ```

   `-x` records which `dev` commit each one came from. If a cherry-pick does
   not apply cleanly because `dev` has moved on, adapt it by hand and keep the
   change to what the fix needs. A `CHANGELOG.md` conflict is expected: put the
   fix's line under `## Unreleased` on this branch.

3. **Add the release commit on the same branch.** Exactly as in steps 2 and 3
   of the release procedure: the version in the three client manifests,
   rename `## Unreleased` to `## vX.Y.Z` in `CHANGELOG.md` and write it for end
   users (a patch release is usually a short **Fixed** list plus
   **Known issues**), and a row for the version in `docs/STATUS.md`. Then
   refresh the changelog the admin panel shows:
   `cd Server && go test ./admin -run TestBundledChangelog -update-changelog`.

4. **Open a PR from `release/vX.Y.Z` into `main`.** A PR into `main` runs every
   CI job, including the full desktop builds, so this is the first full check
   of the patch. List the `dev` PRs it carries in the description. Merge it
   with a **merge commit**, like every PR into `main`.

5. **Wait for `main`'s own CI on the merge commit, then dry run.** The push to
   `main` runs the full CI again on the merge commit, and release.yml's
   `gate-evidence` job only accepts a commit that has a green push-to-`main`
   run for every required check. Tagging before that run finishes fails the
   release and costs the version number. Then dispatch release.yml on `main`
   with the version (no leading `v`) as a dry run.

6. **Tag the merge commit and publish** (steps 7 to 9 above).

7. **Bring `main` back into `dev`.** Open a PR from a branch off `dev` that
   merges `origin/main` with a real merge commit, as in step 1 of the release
   procedure. This carries the version bump, the `## vX.Y.Z` section and the
   `docs/STATUS.md` row to `dev`. The cherry-picked fixes are already on `dev`;
   where they conflict, keep `dev`'s side. Remove the shipped fixes' lines
   from `dev`'s `## Unreleased` so the next feature release does not list them
   again. Doing this after every patch release keeps the two branches from
   drifting, so the next `dev` → `main` release merges cleanly.

If a new advisory turns the supply-chain scan red on `main` before you tag, fix
it on the release branch (or a new one off `main`) through a PR into `main`,
and make the same change on `dev`.

### README screenshots

Before a release that changes what the app looks like, retake the README
images on the frozen `dev` head with `npm run screenshots:readme` (from
`Client/`) and land them in a PR to `dev` before the release PR. The run starts
a real server in a temporary folder, seeds a demo community through the normal
HTTP and WebSocket routes, and writes four images at 1333x934: `Client.png`
(Command Deck in the Gunmetal theme, what a new desktop install shows),
`Client-classic.png` (the Classic layout in Neon Glow), `loginpage.png` (the
Command Deck sign-in page with its server list) and `Admin_Panel.png`.

### Update signing keys

The desktop app and the server use separate update signing keys. A release
needs these GitHub Actions secrets:

- `TAURI_SIGNING_PRIVATE_KEY`
- `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`
- `SERVER_UPDATE_SIGNING_PRIVATE_KEY`
- `SERVER_UPDATE_SIGNING_PRIVATE_KEY_PASSWORD`

`release.yml` gives a key only to the steps that run `tauri signer sign`. The
client builds run with `--no-sign` and the dependency installs run in their
own steps, so no build script or install script sees a key;
`scripts/checks/check-workflow-guards.mjs` fails a step that holds a key and
also installs or builds.

Each side trusts exactly one key, and a release carries one signature per
file. A server checks updates against the key embedded from
[Server/updater/server_update_public_key.txt](../Server/updater/server_update_public_key.txt);
the desktop app against `plugins.updater.pubkey` in
`Client/src-tauri/tauri.conf.json`. Changing either key therefore cannot be
staged: the first release signed with the new key is refused by every server
or app still running a build with the old one. Those owners and users must
install that release by hand; after that, updates work again.
