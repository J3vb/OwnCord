package main

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

const mitText = `MIT License

Copyright (c) 2024 Someone

Permission is hereby granted, free of charge, to any person obtaining a copy of this software.`

func TestDetectLicense(t *testing.T) {
	for _, tc := range []struct{ text, want string }{
		{mitText, "MIT"},
		{"Apache License\n  Version 2.0, January 2004", "Apache-2.0"},
		{"Mozilla Public License Version 2.0\n==", "MPL-2.0"},
		{"Redistribution and use in source and binary forms ... Neither the name of Google", "BSD-3-Clause"},
		{"Redistribution and use in source and binary forms, with or without modification", "BSD-2-Clause"},
		{"Permission to use, copy, modify, and/or distribute this software for any purpose", "ISC"},
		{"This is free and unencumbered software released into the public domain.", "Unlicense"},
		{"Additional IP Rights Grant (Patents)", ""},
	} {
		if got := detectLicense(tc.text); got != tc.want {
			t.Errorf("detectLicense(%.30q) = %q, want %q", tc.text, got, tc.want)
		}
	}
}

func TestAddDir_ReadsLicenceFilesOnceAndNamesThem(t *testing.T) {
	a, b := t.TempDir(), t.TempDir()
	write := func(dir, name, text string) {
		t.Helper()
		if err := os.WriteFile(filepath.Join(dir, name), []byte(text), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	write(a, "LICENSE", mitText)
	write(a, "PATENTS", "Additional IP Rights Grant")
	write(a, "main.go", "package x")
	write(a, "license_test.go", "package x")
	// The same text with other line breaks is the same text.
	write(b, "LICENSE.md", strings.ReplaceAll(mitText, "\n", "\r\n"))

	tab := newTextTable()
	ids, license := tab.addDir(a)
	if license != "MIT" || len(ids) != 2 {
		t.Fatalf("addDir(a) = %v, %q; want two texts named MIT", ids, license)
	}
	idsB, _ := tab.addDir(b)
	if len(idsB) != 1 || idsB[0] != ids[0] {
		t.Fatalf("addDir(b) = %v; want the MIT text shared with a (%d)", idsB, ids[0])
	}
	if len(tab.texts) != 2 {
		t.Fatalf("table holds %d texts, want 2", len(tab.texts))
	}
}

// A module without a licence file still gets a row, pointing at its source, rather than failing the build.
func TestBuild_ModuleWithoutLicenceFileGetsANote(t *testing.T) {
	withLicense, bare, goroot := t.TempDir(), t.TempDir(), t.TempDir()
	for _, dir := range []string{withLicense, goroot} {
		if err := os.WriteFile(filepath.Join(dir, "LICENSE"), []byte("Apache License Version 2.0"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	n, err := build([]module{
		{Path: "github.com/livekit/protocol", Version: "v1.0.0", Dir: withLicense},
		{Path: "example.com/bare", Version: "v0.1.0", Dir: bare},
	}, goroot, "go1.27.3")
	if err != nil {
		t.Fatal(err)
	}
	bareRow := n.Groups[0].Packages[1]
	if bareRow.Note == "" || len(bareRow.Texts) != 0 || bareRow.URL != "https://pkg.go.dev/example.com/bare@v0.1.0" {
		t.Fatalf("bare module row = %+v; want a note, no texts and its pkg.go.dev link", bareRow)
	}
	names := make([]string, 0, len(n.Groups[1].Packages))
	for _, p := range n.Groups[1].Packages {
		names = append(names, p.Name)
	}
	if !slices.Contains(names, "LiveKit server") || !slices.Contains(names, "Go standard library and runtime") {
		t.Fatalf("other components = %v; want the Go toolchain and the LiveKit server", names)
	}
}

func TestModuleURL_LocalReplacementHasNoVersion(t *testing.T) {
	if got := moduleURL(module{Path: "example.com/fork"}); got != "https://pkg.go.dev/example.com/fork" {
		t.Fatalf("moduleURL = %q", got)
	}
}

func TestBuild_FailsWithoutLiveKitLicence(t *testing.T) {
	_, err := build([]module{{Path: "example.com/x", Version: "v1", Dir: t.TempDir()}}, t.TempDir(), "go1")
	if err == nil {
		t.Fatal("build credited the LiveKit server with no licence text")
	}
}

func TestParseModules(t *testing.T) {
	stream := `{"ImportPath":"fmt"}
{"Module":{"Path":"github.com/J3vb/OwnCord/Server","Main":true}}
{"Module":{"Path":"example.com/a","Version":"v1.0.0","Dir":"/m/a"}}
{"Module":{"Path":"example.com/a","Version":"v1.0.0","Dir":"/m/a"}}
{"Module":{"Path":"example.com/b","Version":"v1.0.0","Dir":"/m/b","Replace":{"Path":"example.com/fork","Version":"v1.0.1","Dir":"/m/fork"}}}`
	mods, err := parseModules(strings.NewReader(stream))
	if err != nil {
		t.Fatal(err)
	}
	if len(mods) != 2 || mods[0].Path != "example.com/a" || mods[1].Dir != "/m/fork" || mods[1].Version != "v1.0.1" {
		t.Fatalf("parseModules = %+v", mods)
	}
	if _, err := parseModules(strings.NewReader(`{"ImportPath":"fmt"}`)); !errors.Is(err, errNoModules) {
		t.Fatalf("std-only listing: err = %v, want errNoModules", err)
	}
}

// The real server: every compiled module is listed with a licence, and the output is stable.
func TestRun_ServerModules(t *testing.T) {
	if testing.Short() {
		t.Skip("runs go list over the whole server")
	}
	out := filepath.Join(t.TempDir(), "notices.json")
	if err := run([]string{"-dir", "../..", "-goos", "linux", "-goarch", "amd64", "-out", out}); err != nil {
		t.Fatal(err)
	}
	raw, err := os.ReadFile(out) //nolint:gosec // G304: the test's own temp file
	if err != nil {
		t.Fatal(err)
	}
	var n Notices
	if err := json.Unmarshal(raw, &n); err != nil {
		t.Fatal(err)
	}
	goroot, _, err := goEnv(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(raw), goroot) {
		t.Fatalf("output carries the local GOROOT %q; two checkouts would not match", goroot)
	}
	var chi *Package
	for i, p := range n.Groups[0].Packages {
		if p.Name == "github.com/go-chi/chi/v5" {
			chi = &n.Groups[0].Packages[i]
		}
	}
	if chi == nil || chi.License != "MIT" || len(chi.Texts) == 0 {
		t.Fatalf("chi row = %+v; want MIT with its licence text", chi)
	}
}
