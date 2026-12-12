package invariants

import (
	"strings"
	"testing"
	"testing/fstest"
)

// ddl builds a statement from parts so this file never contains the pattern
// the rule scans for.
func ddl(words ...string) string { return strings.Join(words, " ") + " t (id INTEGER)" }

func TestTestSchemaCopies_FlagsEveryFormOutsideTheAllowList(t *testing.T) {
	fsys := fstest.MapFS{
		"api/a_test.go":      {Data: []byte("package api\n\nvar s = `" + ddl("CREATE", "TABLE") + "`\n")},
		"ws/b_test.go":       {Data: []byte("package ws\nvar s = `" + ddl("create", "virtual", "table") + "`\n")},
		"ws/c_test.go":       {Data: []byte("package ws\nvar s = `" + ddl("Create", "\n\tTemp", "Table") + "`\n")},
		"ws/d_test.go":       {Data: []byte("package ws\nvar s = `" + ddl("CREATE", "TEMPORARY", "TABLE") + "`\n")},
		"api/e_test.go":      {Data: []byte("package api\nvar s = `CREATE INDEX i ON t(id)`\n")},
		"api/f.go":           {Data: []byte("package api\nvar s = `" + ddl("CREATE", "TABLE") + "`\n")},
		"db/dbgen/g_test.go": {Data: []byte("package dbgen\nvar s = `" + ddl("CREATE", "TABLE") + "`\n")},
	}
	got := testSchemaCopiesCheck(fsys, nil)
	files := make([]string, 0, len(got))
	for _, v := range got {
		files = append(files, v.File)
		if v.Rule != testSchemaCopiesID || !strings.Contains(v.Msg, "testdb.Open") {
			t.Errorf("violation = %v, want the rule id and the fix", v)
		}
	}
	want := []string{"api/a_test.go", "ws/b_test.go", "ws/c_test.go", "ws/d_test.go"}
	if strings.Join(files, ",") != strings.Join(want, ",") {
		t.Fatalf("flagged %v, want %v", files, want)
	}
	if got[0].Line != 3 {
		t.Errorf("api/a_test.go reported at line %d, want 3", got[0].Line)
	}
}

func TestTestSchemaCopies_AllowedFileAndStaleEntries(t *testing.T) {
	fsys := fstest.MapFS{
		"db/ok_test.go":    {Data: []byte("package db\nvar s = `" + ddl("CREATE", "TABLE") + "`\n")},
		"db/clean_test.go": {Data: []byte("package db\n")},
	}
	allow := map[string]string{
		"db/ok_test.go":      "fixture",
		"db/clean_test.go":   "no longer declares a table",
		"db/missing_test.go": "file is gone",
	}
	got := testSchemaCopiesCheck(fsys, allow)
	if len(got) != 2 {
		t.Fatalf("violations = %v, want the two stale entries only", got)
	}
	for _, v := range got {
		if !strings.Contains(v.Msg, "drop the entry") {
			t.Errorf("violation = %v, want a stale-entry message", v)
		}
	}
	if len(testSchemaCopiesCheck(fstest.MapFS{"db/ok_test.go": fsys["db/ok_test.go"]}, map[string]string{"db/ok_test.go": "fixture"})) != 0 {
		t.Error("an allow-listed file that declares a table must pass")
	}
}

func TestTestSchemaCopies_AllowEntryNeedsAReason(t *testing.T) {
	fsys := fstest.MapFS{"db/ok_test.go": {Data: []byte(ddl("CREATE", "TABLE"))}}
	got := testSchemaCopiesCheck(fsys, map[string]string{"db/ok_test.go": ""})
	if len(got) != 1 || !strings.Contains(got[0].Msg, "no reason") {
		t.Fatalf("violations = %v, want one missing-reason entry", got)
	}
}

func TestTestSchemaCopies_RealTreeIsClean(t *testing.T) {
	vs, err := runWith([]Rule{testSchemaCopies}, "..")
	if err != nil {
		t.Fatal(err)
	}
	for _, v := range vs {
		t.Errorf("%s", v)
	}
}
