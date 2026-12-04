package storage_test

import (
	"slices"
	"strings"
	"testing"

	"github.com/J3vb/OwnCord/Server/storage"
)

// The owner-configurable extension policy: plain-text Windows scripts carry no
// magic signature, so they are refused by name.

func TestFileTypePolicy_DefaultsBlockWindowsScripts(t *testing.T) {
	p := storage.FileTypePolicy{Blocked: storage.DefaultBlockedExtensions}
	for _, name := range []string{
		"run.bat", "run.cmd", "setup.ps1", "mod.psm1", "x.vbs", "x.vbe", "app.js", "x.jse",
		"x.wsf", "x.wsh", "page.hta", "screen.scr", "setup.msi", "pkg.msix", "pkg.appx",
		"app.jar", "keys.reg", "panel.cpl", "old.com", "x.pif", "x.application", "x.gadget",
		"setup.inf", "link.lnk", "site.url", "disk.iso", "disk.img", "disk.vhd", "disk.vhdx",
		"x.ws", "x.appref-ms", "docs.library-ms", "x.searchconnector-ms", "host.rdp", "fix.diagcab",
	} {
		err := p.Check(name)
		if err == nil {
			t.Errorf("Check(%q) = nil, want a blocked file type", name)
			continue
		}
		if !strings.HasPrefix(err.Error(), "blocked file type: ") {
			t.Errorf("Check(%q) = %q, want the blocked file type shape", name, err)
		}
	}
	for _, name := range []string{
		"photo.png", "notes.txt", "report.pdf", "archive.zip", "README", "v1.2.3.tar.gz",
		"www.amazon.com.png", "backup-example.com.zip", "jquery.js.map", "photo.img.jpg", "setup.inf.txt",
	} {
		if err := p.Check(name); err != nil {
			t.Errorf("Check(%q) = %v, want allowed", name, err)
		}
	}
}

// Files that run, or run macros, when opened from a download: web pages and
// SVG in a browser, shell scripts, macro-enabled Office documents, and Linux
// and macOS launchers.
func TestFileTypePolicy_DefaultsBlockOpenToRunFiles(t *testing.T) {
	p := storage.FileTypePolicy{Blocked: storage.DefaultBlockedExtensions}
	for _, name := range []string{
		"page.html", "page.htm", "page.xhtml", "page.xht", "page.shtml", "page.mht", "page.mhtml",
		"logo.svg", "logo.svgz", "install.sh", "report.docm", "budget.xlsm", "app.desktop", "run.command",
	} {
		if err := p.Check(name); err == nil {
			t.Errorf("Check(%q) = nil, want a blocked file type", name)
		}
	}
}

func TestFileTypePolicy_CaseAndDoubleExtensions(t *testing.T) {
	p := storage.FileTypePolicy{Blocked: []string{"bat", "js"}}
	for _, name := range []string{
		"RUN.BAT", "Run.Bat", // case-insensitive
		"report.pdf.bat",         // the final extension
		"photo.jpg.bat",          // a disguised final extension
		"evil.bat.", "evil.bat ", // Windows drops trailing dots and spaces
		"evil.bat. . ",
		".bat",
		"lib.min.JS",
	} {
		if err := p.Check(name); err == nil {
			t.Errorf("Check(%q) = nil, want blocked", name)
		}
	}
	if err := p.Check("report.pdf.bat"); err == nil || err.Error() != "blocked file type: .bat" {
		t.Errorf("Check(report.pdf.bat) = %v, want %q", err, "blocked file type: .bat")
	}
	for _, name := range []string{"batch.txt", "report.bat.pdf", "lib.js.map"} {
		if err := p.Check(name); err != nil {
			t.Errorf("Check(%q) = %v, want allowed (only the final extension counts)", name, err)
		}
	}
}

func TestFileTypePolicy_AllowOnlyMode(t *testing.T) {
	p := storage.FileTypePolicy{Blocked: []string{"bat"}, Allowed: []string{"png", "pdf"}}
	for _, name := range []string{"a.png", "A.PNG", "doc.pdf", "v1.2.pdf", "a.bat.pdf"} {
		if err := p.Check(name); err != nil {
			t.Errorf("Check(%q) = %v, want allowed", name, err)
		}
	}
	for _, name := range []string{"a.txt", "README", "a.png.exe", "a.pdf.bat"} {
		err := p.Check(name)
		if err == nil || !strings.HasPrefix(err.Error(), "blocked file type: ") {
			t.Errorf("Check(%q) = %v, want a blocked file type", name, err)
		}
	}
	// An extension on both lists stays blocked.
	both := storage.FileTypePolicy{Blocked: []string{"js"}, Allowed: []string{"js"}}
	if err := both.Check("a.js"); err == nil {
		t.Error("Check(a.js) with js on both lists = nil, want blocked")
	}
}

func TestParseExtensionList(t *testing.T) {
	got, err := storage.ParseExtensionList(" .BAT, cmd  ps1,,bat\n.Hta ")
	if err != nil {
		t.Fatalf("ParseExtensionList: %v", err)
	}
	if want := []string{"bat", "cmd", "ps1", "hta"}; !slices.Equal(got, want) {
		t.Errorf("ParseExtensionList = %q, want %q", got, want)
	}
	if got, err := storage.ParseExtensionList("  "); err != nil || len(got) != 0 {
		t.Errorf("ParseExtensionList(blank) = %q, %v; want empty, nil", got, err)
	}
	for _, bad := range []string{"tar.gz", "a/b", `a\b`, "a:b", strings.Repeat("x", 33), "a\u202eb", "...", "."} {
		if _, err := storage.ParseExtensionList(bad); err == nil {
			t.Errorf("ParseExtensionList(%q) = nil error, want invalid", bad)
		}
	}
}

func TestNormalizeExtensions(t *testing.T) {
	got, err := storage.NormalizeExtensions([]string{".EXE", " dll ", "exe", ""})
	if err != nil || !slices.Equal(got, []string{"exe", "dll"}) {
		t.Errorf("NormalizeExtensions = %q, %v; want [exe dll], nil", got, err)
	}
	if _, err := storage.NormalizeExtensions([]string{"a b"}); err == nil {
		t.Error("NormalizeExtensions(a b) = nil error, want invalid")
	}
}

func TestFileTypePolicy_AllowedContent(t *testing.T) {
	cases := []struct {
		name   string
		policy storage.FileTypePolicy
		file   string
		want   []string
	}{
		{"default blocks exe", storage.FileTypePolicy{Blocked: storage.DefaultBlockedExtensions}, "tool.exe", nil},
		{"unblocked exe", storage.FileTypePolicy{Blocked: []string{"bat"}}, "Tool.EXE. ", []string{storage.PEExecutable}},
		{"unblocked dll", storage.FileTypePolicy{}, "lib.dll", []string{storage.PEExecutable}},
		{"renamed program", storage.FileTypePolicy{}, "photo.txt", nil},
		{"inner extension only", storage.FileTypePolicy{}, "tool.exe.txt", nil},
		{"no extension", storage.FileTypePolicy{}, "exe", nil},
		{"allow-only without exe", storage.FileTypePolicy{Allowed: []string{"txt"}}, "tool.exe", nil},
		{"allow-only with exe", storage.FileTypePolicy{Allowed: []string{"exe"}}, "tool.exe", []string{storage.PEExecutable}},
	}
	for _, tc := range cases {
		if got := tc.policy.AllowedContent(tc.file); !slices.Equal(got, tc.want) {
			t.Errorf("%s: AllowedContent(%q) = %v, want %v", tc.name, tc.file, got, tc.want)
		}
	}
}

func TestValidateFileType_AllowedSkipsOnlyThatBlock(t *testing.T) {
	pe := []byte("MZ\x90\x00\x03\x00\x00\x00")
	if err := storage.ValidateFileType(pe); err == nil {
		t.Fatal("ValidateFileType(PE) = nil, want a block")
	}
	if err := storage.ValidateFileType(pe, storage.PEExecutable); err != nil {
		t.Fatalf("ValidateFileType(PE, allowed) = %v, want nil", err)
	}
	if err := storage.ValidateFileType([]byte("\x7fELF\x02\x01"), storage.PEExecutable); err == nil {
		t.Fatal("ValidateFileType(ELF, PE allowed) = nil, want the ELF block")
	}
}
