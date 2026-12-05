package invariants

import (
	"strings"
	"testing"
	"testing/fstest"
)

func TestYamlImport_BannedPathsAreFlaggedInEveryForm(t *testing.T) {
	got := yamlImport.Tree(fstest.MapFS{
		"config/a.go":           {Data: []byte("package config\nimport \"gopkg.in/yaml.v3\"\n")},
		"config/b_test.go":      {Data: []byte("package config\nimport y \"gopkg.in/yaml.v3\"\n")},
		"livekitproc/c.go":      {Data: []byte("package p\nimport (\n\t\"os\"\n\t_ \"gopkg.in/yaml.v2\"\n)\n")},
		"livekitproc/d_test.go": {Data: []byte("package p_test\nimport yaml \"gopkg.in/yaml.v2\"\n")},
		"cmd/x/e_test.go":       {Data: []byte("package main\nimport . \"gopkg.in/yaml.v3\"\n")},
	})
	if len(got) != 5 {
		t.Fatalf("violations = %v, want 5", got)
	}
	for _, v := range got {
		if v.Rule != yamlImportID || !strings.Contains(v.Msg, yamlImportCanonical) {
			t.Errorf("violation = %v, want the rule id and the canonical path", v)
		}
	}
	if got[3].File != "livekitproc/c.go" || got[3].Line != 4 {
		t.Errorf("got[3] = %v, want livekitproc/c.go:4", got[3])
	}
}

func TestYamlImport_CanonicalAndOtherImportsAreClean(t *testing.T) {
	got := yamlImport.Tree(fstest.MapFS{
		"config/a.go":      {Data: []byte("package config\nimport \"go.yaml.in/yaml/v3\"\n")},
		"config/b_test.go": {Data: []byte("package config\nimport y \"go.yaml.in/yaml/v3\"\n")},
		"x/c.go":           {Data: []byte("package x\nimport \"gopkg.in/yaml.v3x\"\nvar s = \"gopkg.in/yaml.v3\"\n")},
		"db/dbgen/d.go":    {Data: []byte("package dbgen\nimport \"gopkg.in/yaml.v3\"\n")},
		"x/testdata/e.go":  {Data: []byte("package e\nimport \"gopkg.in/yaml.v2\"\n")},
	})
	if len(got) != 0 {
		t.Errorf("violations = %v, want none", got)
	}
}

func TestYamlImport_RealTreeIsClean(t *testing.T) {
	vs, err := runWith([]Rule{yamlImport}, "..")
	if err != nil {
		t.Fatal(err)
	}
	if len(vs) != 0 {
		t.Errorf("violations = %v, want none", vs)
	}
}
