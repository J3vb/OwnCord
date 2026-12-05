package api

import (
	"strings"
	"testing"
	"unicode"
)

// TestSanitizeUploadFilename_ASCIIMatchesRuneRule pins the ASCII fast path to the general rule:
// every ASCII character is kept or dropped exactly as unicode.IsControl / unicode.Cf decide,
// and both path separators cut the name down to its last element. The character sits after two
// letters so that Windows never reads "x:" as a drive prefix.
func TestSanitizeUploadFilename_ASCIIMatchesRuneRule(t *testing.T) {
	for i := range 0x80 {
		c := rune(i)
		in := "ab" + string(c) + "cd"
		want := in
		if unicode.IsControl(c) || unicode.In(c, unicode.Cf) {
			want = "abcd"
		}
		if c == '\\' || c == '/' {
			want = "cd"
		}
		if got := sanitizeUploadFilename(in); got != strings.TrimSpace(want) {
			t.Errorf("char %#x: got %q, want %q", c, got, want)
		}
	}
}

func TestSanitizeUploadFilename_MixedASCIIAndUnicode(t *testing.T) {
	cases := []struct{ in, want string }{
		{"report\u202Etxt.exe", "reporttxt.exe"},
		{"caf\u00e9\tmenu.pdf", "caf\u00e9menu.pdf"},
		{"  \x00name\x7f.png ", "name.png"},
		{"emoji\U0001F600.gif", "emoji\U0001F600.gif"},
		{"/", "unnamed"},
		{"a\xffb", "a\uFFFDb"},
	}
	for _, tc := range cases {
		if got := sanitizeUploadFilename(tc.in); got != tc.want {
			t.Errorf("%q: got %q, want %q", tc.in, got, tc.want)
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
