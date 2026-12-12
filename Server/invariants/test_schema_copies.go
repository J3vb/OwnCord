package invariants

import (
	"io/fs"
	"maps"
	"regexp"
	"slices"
	"strings"
)

// testSchemaCopiesID is the rule's stable id.
const testSchemaCopiesID = "test-schema-copies"

// createTableRE matches the statements that declare a table, in any case and
// with any whitespace between the words.
var createTableRE = regexp.MustCompile(`(?i)\bcreate\s+(?:virtual\s+|temp(?:orary)?\s+)?table\b`)

// TestSchemaCopyAllow lists the _test.go files that may declare a table. A test
// opens its database with internal/testdb.Open, which applies the production
// migrations, so a column added by a migration reaches every test without an
// edit and no test passes on a schema the server does not have. A file belongs
// here only when the table it declares is the subject of the test: a migration
// runner fed fixture migrations, a database image built outside the app, or a
// table the code under test must not know about. Keys are paths relative to
// the Server tree; the value says why.
var TestSchemaCopyAllow = map[string]string{
	"api/external_dependency_absence_test.go": "negative control: a planted contacts table the column scanner must flag",
	"db/db_test.go":             "fixture migrations fed to MigrateFS, and a probe table to grow the WAL",
	"db/diagnostics_test.go":    "a table name outside the compiled catalogue, which the snapshot must not expose",
	"db/migrate_memory_test.go": "a pre-existing table in a memory database that Migrate must keep",
	"db/migrate_test.go":        "fixture migrations exercising the migration runner",
	"db/staged_restore_test.go": "restore images written outside the app, including one from a newer server",
	"db/wal_limit_test.go":      "a blob table that grows the WAL past its size limit",
}

// testSchemaCopies keeps hand-written schemas out of the tests. A copy of a
// table definition drifts from the migrations the moment one changes, and a
// test that passes on the copy proves nothing about the schema the server
// ships. It is a Tree rule because the per-file walk skips _test.go files.
var testSchemaCopies = Rule{
	ID:   testSchemaCopiesID,
	Tree: func(fsys fs.FS) []Violation { return testSchemaCopiesCheck(fsys, TestSchemaCopyAllow) },
}

func testSchemaCopiesCheck(fsys fs.FS, allow map[string]string) []Violation {
	var out []Violation
	seen := map[string]bool{}
	_ = walkGoFiles(fsys, ".", func(p string) error {
		if !strings.HasSuffix(p, "_test.go") {
			return nil
		}
		src, err := fs.ReadFile(fsys, p)
		if err != nil {
			return err
		}
		loc := createTableRE.FindIndex(src)
		if loc == nil {
			return nil
		}
		if _, ok := allow[p]; ok {
			seen[p] = true
			return nil
		}
		out = append(out, Violation{
			Rule: testSchemaCopiesID,
			File: p,
			Line: 1 + strings.Count(string(src[:loc[0]]), "\n"),
			Msg: "declares a table in a test. Open the database with testdb.Open " +
				"(internal/testdb) so the test runs on the production migrations, and " +
				"seed any row or permission it needs on top. A test whose subject is a " +
				"foreign or fixture schema goes in TestSchemaCopyAllow with a reason",
		})
		return nil
	})
	for _, k := range slices.Sorted(maps.Keys(allow)) {
		if allow[k] == "" {
			out = append(out, Violation{
				Rule: testSchemaCopiesID, File: "invariants/test_schema_copies.go",
				Msg: "TestSchemaCopyAllow: " + k + " has no reason",
			})
		}
		if !seen[k] {
			out = append(out, Violation{
				Rule: testSchemaCopiesID, File: "invariants/test_schema_copies.go",
				Msg: "TestSchemaCopyAllow: " + k + " no longer exists or no longer declares a table; drop the entry",
			})
		}
	}
	return out
}
