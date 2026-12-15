package admin_test

import (
	"bytes"
	"encoding/json"
	"flag"
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"testing"
)

var updateSettingsSchema = flag.Bool("update-settings-schema", false, "rewrite testdata/settings-schema.json from GET /settings/schema")

// settingsSchemaFixture is the reply the admin panel's contract tests (Client/tests/contract) answer GET
// /settings/schema with, so the panel is driven by the server's real defaults and limits, not a copy.
var settingsSchemaFixture = filepath.Join("testdata", "settings-schema.json")

// TestSettingsSchemaFixtureIsCurrent fails when the fixture does not hold what the route serves (compared as
// JSON values, so prettier's layout of the file does not matter). Regenerate with
// `go test ./admin -run TestSettingsSchemaFixtureIsCurrent -update-settings-schema`, then prettier.
func TestSettingsSchemaFixtureIsCurrent(t *testing.T) {
	_, handler, token := newAdminHarness(t)
	w := doRequest(t, handler, http.MethodGet, "/settings/schema", token, nil)
	requireStatus(t, w, http.StatusOK)
	var want bytes.Buffer
	if err := json.Indent(&want, bytes.TrimSpace(w.Body.Bytes()), "", "  "); err != nil {
		t.Fatalf("indent: %v", err)
	}
	want.WriteByte('\n')
	if *updateSettingsSchema {
		if err := os.WriteFile(settingsSchemaFixture, want.Bytes(), 0o644); err != nil {
			t.Fatal(err)
		}
		return
	}
	got, err := os.ReadFile(settingsSchemaFixture)
	if err != nil {
		t.Fatalf("read %s: %v (regenerate with -update-settings-schema)", settingsSchemaFixture, err)
	}
	var gotValue, wantValue any
	if err := json.Unmarshal(got, &gotValue); err != nil {
		t.Fatalf("parse %s: %v", settingsSchemaFixture, err)
	}
	if err := json.Unmarshal(want.Bytes(), &wantValue); err != nil {
		t.Fatalf("parse reply: %v", err)
	}
	if !reflect.DeepEqual(gotValue, wantValue) {
		t.Fatalf("%s is stale: run `go test ./admin -run TestSettingsSchemaFixtureIsCurrent -update-settings-schema`", settingsSchemaFixture)
	}
}
