package admin_test

import (
	"bytes"
	"flag"
	"os"
	"path/filepath"
	"regexp"
	"testing"
)

var updateChangelog = flag.Bool("update-changelog", false, "rewrite static/changelog.md from the repository's CHANGELOG.md")

// betaHeading is the first heading of a release before 3.0.0. The panel ships
// the stable line only; the full history stays in CHANGELOG.md on GitHub,
// which the panel links. The client bundles the same part (vite.config.ts,
// bundledReleaseNotes).
var betaHeading = regexp.MustCompile(`(?m)^## v[0-2]\.`)

// releasedSections is CHANGELOG.md from its first released version heading
// ("## v…") up to the first release before 3.0.0: the preamble and
// "Unreleased" are not release notes.
func releasedSections(t *testing.T, changelog []byte) []byte {
	t.Helper()
	loc := regexp.MustCompile(`(?m)^## v\d`).FindIndex(changelog)
	if loc == nil {
		t.Fatal("CHANGELOG.md has no released version heading (## v…)")
	}
	released := changelog[loc[0]:]
	if beta := betaHeading.FindIndex(released); beta != nil {
		released = released[:beta[0]]
	}
	if len(bytes.TrimSpace(released)) == 0 {
		t.Fatal("CHANGELOG.md has no release from 3.0.0 on to bundle")
	}
	return released
}

// TestBundledChangelogStartsAtStable keeps beta release notes out of the panel.
func TestBundledChangelogStartsAtStable(t *testing.T) {
	bundled, err := os.ReadFile(filepath.Join("static", "changelog.md"))
	if err != nil {
		t.Fatalf("read bundled changelog: %v", err)
	}
	if loc := betaHeading.Find(bundled); loc != nil {
		t.Fatalf("static/changelog.md carries a release before 3.0.0: %q", loc)
	}
	if !regexp.MustCompile(`(?m)^## v3\.0\.0\b`).Match(bundled) {
		t.Fatal("static/changelog.md has no v3.0.0 section")
	}
}

// TestBundledChangelog keeps the admin panel's embedded release notes equal to
// the released part of the repository's CHANGELOG.md. Release images build
// from Server/ alone, so the panel cannot read the root file; the copy is what
// ships. Edits under "Unreleased" never touch it. A release PR, which moves
// those notes under a version heading, refreshes it with:
//
//	cd Server && go test ./admin -run TestBundledChangelog -update-changelog
func TestBundledChangelog(t *testing.T) {
	source, err := os.ReadFile(filepath.Join("..", "..", "CHANGELOG.md"))
	if err != nil {
		t.Fatalf("read CHANGELOG.md: %v", err)
	}
	want := releasedSections(t, source)
	bundled := filepath.Join("static", "changelog.md")
	if *updateChangelog {
		if err := os.WriteFile(bundled, want, 0o644); err != nil {
			t.Fatalf("write %s: %v", bundled, err)
		}
		return
	}
	got, err := os.ReadFile(bundled)
	if err != nil {
		t.Fatalf("read %s: %v", bundled, err)
	}
	if !bytes.Equal(got, want) {
		t.Fatalf("%s is out of date with CHANGELOG.md's released sections; run:\n\tcd Server && go test ./admin -run TestBundledChangelog -update-changelog", bundled)
	}
}
