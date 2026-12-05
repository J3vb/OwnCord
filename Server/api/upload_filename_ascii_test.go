package api

import (
	"strings"
	"testing"
	"unicode"
)

// TestSanitizeUploadFilename_ASCIIMatchesRuneRule pins the ASCII fast path to the general rule:
// every ASCII character is kept or dropped exactly as unicode.IsControl / unicode.Cf decide,
// and both path separators cut the name down to its last element.
func TestSanitizeUploadFilename_ASCIIMatchesRuneRule(t *testing.T) {
	for c := rune(0); c < 0x80; c++ {
		in := "a" + string(c) + "b"
		want := in
		if unicode.IsControl(c) || unicode.In(c, unicode.Cf) {
			want = "ab"
		}
		if c == '\\' || c == '/' {
			want = "b"
		}
		if got := sanitizeUploadFilename(in); got != strings.TrimSpace(want) {
			t.Errorf("char %#x: got %q, want %q", c, got, want)
		}
	}
}

func TestSanitizeUploadFilename_MixedASCIIAndUnicode(t *testing.T) {
	cases := map[string]string{
		"report\u202Etxt.exe": "reporttxt.exe",
		"caf\u00e9\tmenu.pdf": "cafémenu.pdf",
		"  \x00name\x7f.png ": "name.png",
		"emoji😀.gif":          "emoji😀.gif",
		"/":                   "unnamed",
		"a\xffb":              "a\uFFFDb",
	}
	for in, want := range cases {
		if got := sanitizeUploadFilename(in); got != want {
			t.Errorf("%q: got %q, want %q", in, got, want)
		}
	}
}

func TestSanitizeUploadFilename_ASCIIAllocatesOnce(t *testing.T) {
	allocs := testing.AllocsPerRun(100, func() {
		_ = sanitizeUploadFilename("holiday-photos_2026 (final).tar.gz")
	})
	if allocs > 1 {
		t.Fatalf("ASCII filename allocated %.0f times, want at most 1", allocs)
	}
}
