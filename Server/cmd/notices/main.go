// Command notices writes admin/static/third-party-notices.json: every Go module compiled into the server
// binary with the licence files it ships, the Go toolchain's own licence, and the parts the server ships that
// are not Go modules. Release builds and the Dockerfile run it from Server/ right before `go build`:
//
//	go run ./cmd/notices [-goos linux -goarch arm64]
//
// The file is gitignored, so a plain `go build` simply has none and the admin panel says so. The output is
// sorted and holds no paths, so two checkouts of one commit write the same bytes (release.yml compares the
// two server builds). Client/scripts/third-party-notices.mjs writes the same format for the apps.
package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"strings"
	"time"

	"github.com/J3vb/OwnCord/Server/livekitproc"
)

const defaultOut = "admin/static/third-party-notices.json"

// errNoModules is the fail-closed guard: a listing that finds nothing would ship an empty, wrong notice list.
var errNoModules = errors.New("go list found no third-party modules")

// Notices is the shared file format (format 1). Texts holds each distinct licence text once; a package
// points at its texts by index.
type Notices struct {
	Format int      `json:"format"`
	Groups []Group  `json:"groups"`
	Texts  []string `json:"texts"`
}

// Group is one kind of component, such as "Go modules".
type Group struct {
	ID       string    `json:"id"`
	Title    string    `json:"title"`
	Packages []Package `json:"packages"`
}

// Package is one component and the licence texts that cover it.
type Package struct {
	Name    string `json:"name"`
	Version string `json:"version"`
	License string `json:"license"`
	URL     string `json:"url"`
	Note    string `json:"note,omitempty"`
	Texts   []int  `json:"texts"`
}

// module is the part of `go list -json` output this command reads.
type module struct {
	Path    string
	Version string
	Dir     string
	Main    bool
	Replace *module
}

func main() {
	if err := run(os.Args[1:]); err != nil {
		fmt.Fprintln(os.Stderr, "notices:", err)
		os.Exit(1)
	}
}

func run(args []string) error {
	fs := flag.NewFlagSet("notices", flag.ContinueOnError)
	goos := fs.String("goos", runtime.GOOS, "target GOOS the binary is built for")
	goarch := fs.String("goarch", runtime.GOARCH, "target GOARCH the binary is built for")
	out := fs.String("out", defaultOut, "file to write")
	dir := fs.String("dir", ".", "directory of the main package")
	if err := fs.Parse(args); err != nil {
		return fmt.Errorf("flags: %w", err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
	defer cancel()
	mods, err := listModules(ctx, *dir, *goos, *goarch)
	if err != nil {
		return err
	}
	goroot, goversion, err := goEnv(ctx)
	if err != nil {
		return err
	}
	n, err := build(mods, goroot, goversion)
	if err != nil {
		return err
	}
	data, err := json.Marshal(n)
	if err != nil {
		return fmt.Errorf("encode: %w", err)
	}
	if err := os.WriteFile(*out, append(data, '\n'), 0o644); err != nil { //nolint:gosec // G306: a public notice file
		return fmt.Errorf("write %s: %w", *out, err)
	}
	fmt.Fprintf(os.Stderr, "notices: %d Go modules, %d licence texts -> %s\n", len(n.Groups[0].Packages), len(n.Texts), *out)
	return nil
}

// listModules returns the modules of every package the main package compiles for goos/goarch, sorted by path.
func listModules(ctx context.Context, dir, goos, goarch string) ([]module, error) {
	cmd := exec.CommandContext(ctx, "go", "list", "-deps", "-json=Module", ".")
	cmd.Dir = dir
	// CGO_ENABLED is inherited, so the listing compiles what the build beside it compiles.
	cmd.Env = append(os.Environ(), "GOOS="+goos, "GOARCH="+goarch)
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	raw, err := cmd.Output()
	if err != nil {
		return nil, fmt.Errorf("go list: %w: %s", err, strings.TrimSpace(stderr.String()))
	}
	mods, err := parseModules(bytes.NewReader(raw))
	return mods, err
}

// parseModules reads a `go list -json` stream and keeps each third-party module once, replacements resolved.
func parseModules(r io.Reader) ([]module, error) {
	seen := map[string]module{}
	dec := json.NewDecoder(r)
	for {
		var p struct{ Module *module }
		if err := dec.Decode(&p); errors.Is(err, io.EOF) {
			break
		} else if err != nil {
			return nil, fmt.Errorf("decode go list output: %w", err)
		}
		m := p.Module
		if m == nil || m.Main {
			continue
		}
		if m.Replace != nil {
			m = &module{Path: m.Path, Version: m.Replace.Version, Dir: m.Replace.Dir}
		}
		seen[m.Path] = *m
	}
	if len(seen) == 0 {
		return nil, errNoModules
	}
	mods := make([]module, 0, len(seen))
	for _, m := range seen {
		mods = append(mods, m)
	}
	slices.SortFunc(mods, func(a, b module) int { return strings.Compare(a.Path, b.Path) })
	return mods, nil
}

func goEnv(ctx context.Context) (goroot, goversion string, err error) {
	raw, err := exec.CommandContext(ctx, "go", "env", "GOROOT", "GOVERSION").Output()
	if err != nil {
		return "", "", fmt.Errorf("go env: %w", err)
	}
	lines := strings.Fields(string(raw))
	if len(lines) != 2 {
		return "", "", fmt.Errorf("go env: unexpected output %q", raw)
	}
	return lines[0], lines[1], nil
}

// build assembles the notice file: the Go modules, then the toolchain and the server's other parts.
func build(mods []module, goroot, goversion string) (Notices, error) {
	t := newTextTable()
	goPkgs := make([]Package, 0, len(mods))
	texts := map[string][]int{}
	for _, m := range mods {
		ids, license := t.addDir(m.Dir)
		texts[m.Path] = ids
		p := Package{Name: m.Path, Version: m.Version, License: license, URL: moduleURL(m), Texts: ids}
		if len(ids) == 0 {
			p.Note = "No licence file ships with this module; see its source."
		}
		goPkgs = append(goPkgs, p)
	}
	stdIDs, stdLicense := t.addDir(goroot)
	other := []Package{{
		Name: "Go standard library and runtime", Version: goversion, License: stdLicense,
		URL: "https://go.dev/LICENSE", Texts: stdIDs,
	}}
	// The Docker image bundles livekit-server and other installs download it as the voice companion. It is
	// LiveKit's Apache-2.0 work, as is the protocol module, whose licence file is the one LiveKit ships.
	lk, ok := texts["github.com/livekit/protocol"]
	if !ok || len(lk) == 0 {
		return Notices{}, errors.New("github.com/livekit/protocol has no licence text to credit the LiveKit server with")
	}
	other = append(other, Package{
		Name: "LiveKit server", Version: livekitproc.DefaultVersion, License: "Apache-2.0",
		URL: "https://github.com/livekit/livekit", Note: "Bundled in the Docker image, or downloaded as the voice companion.", Texts: lk,
	})
	n := Notices{
		Format: 1,
		Groups: []Group{
			{ID: "go", Title: "Go modules", Packages: goPkgs},
			{ID: "other", Title: "Other components", Packages: other},
		},
		Texts: t.texts,
	}
	return n, nil
}

// moduleURL is the module's pkg.go.dev page; a local replacement has no version to pin.
func moduleURL(m module) string {
	if m.Version == "" {
		return "https://pkg.go.dev/" + m.Path
	}
	return "https://pkg.go.dev/" + m.Path + "@" + m.Version
}

var (
	licenceFile = regexp.MustCompile(`(?i)^(licen[cs]e|copying|notice|unlicen[cs]e|copyright|patents)([-._].*)?$`)
	// codeFile keeps source files named after licences (license.go, licence_test.go) out.
	codeFile = regexp.MustCompile(`(?i)\.(go|s|c|h|rs|js|mjs|ts|json|ya?ml|toml|py|sh)$`)
)

// textTable keeps each distinct licence text once. Texts that differ only in whitespace are one text.
type textTable struct {
	texts []string
	index map[string]int
}

func newTextTable() *textTable { return &textTable{index: map[string]int{}} }

func (t *textTable) add(text string) int {
	key := strings.Join(strings.Fields(text), " ")
	if i, ok := t.index[key]; ok {
		return i
	}
	t.texts = append(t.texts, strings.TrimSpace(text))
	t.index[key] = len(t.texts) - 1
	return len(t.texts) - 1
}

// addDir adds the licence files at the top of dir and returns their text ids and the licences they name.
func (t *textTable) addDir(dir string) (ids []int, license string) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil, ""
	}
	var names []string
	for _, e := range entries {
		if e.Type().IsRegular() && licenceFile.MatchString(e.Name()) && !codeFile.MatchString(e.Name()) {
			names = append(names, e.Name())
		}
	}
	slices.Sort(names)
	var found []string
	for _, name := range names {
		raw, err := os.ReadFile(filepath.Join(dir, name)) //nolint:gosec // G304: a licence file inside a module directory go list named
		if err != nil || len(bytes.TrimSpace(raw)) == 0 {
			continue
		}
		text := string(raw)
		ids = append(ids, t.add(text))
		if id := detectLicense(text); id != "" && !slices.Contains(found, id) {
			found = append(found, id)
		}
	}
	return ids, strings.Join(found, " AND ")
}

// detectLicense names the common licence a text is, or returns "" when it is none of them.
func detectLicense(text string) string {
	s := strings.Join(strings.Fields(text), " ")
	has := func(sub string) bool { return strings.Contains(s, sub) }
	switch {
	case has("Apache License") && has("Version 2.0"):
		return "Apache-2.0"
	case has("Mozilla Public License") && (has("Version 2.0") || has("version 2.0")):
		return "MPL-2.0"
	case has("Permission is hereby granted, free of charge"):
		return "MIT"
	case has("Redistribution and use in source and binary forms"):
		if has("Neither the name") || has("names of its contributors") {
			return "BSD-3-Clause"
		}
		return "BSD-2-Clause"
	case has("Permission to use, copy, modify, and/or distribute this software for any purpose"),
		has("Permission to use, copy, modify, and distribute this software for any purpose"):
		return "ISC"
	case has("This is free and unencumbered software released into the public domain"):
		return "Unlicense"
	case has("CC0 1.0 Universal"):
		return "CC0-1.0"
	default:
		return ""
	}
}
