// The part of CHANGELOG.md the app and its build ship: everything above the
// first release before 3.0.0. The beta history stays in the file on GitHub,
// which About links. Server/admin/changelog_bundle_test.go cuts the admin
// panel's copy at the same heading.

const BETA_HEADING = /^## v[0-2]\./m;

export function bundledReleaseNotes(changelog) {
  const beta = BETA_HEADING.exec(changelog);
  return beta ? changelog.slice(0, beta.index) : changelog;
}
