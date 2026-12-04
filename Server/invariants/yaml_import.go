package invariants

import (
	"go/parser"
	"go/token"
	"io/fs"
	"sort"
	"strconv"
	"strings"
)

// yamlImportID is the rule's stable id.
const yamlImportID = "yaml-import"

// yamlImportCanonical is the one YAML library the tree uses.
const yamlImportCanonical = "go.yaml.in/yaml/v3"

// yamlImportBanned are the retired import paths of the same library family.
var yamlImportBanned = map[string]bool{
	"gopkg.in/yaml.v2": true,
	"gopkg.in/yaml.v3": true,
}

// yamlImport keeps the tree on one YAML library. Two parsers with different
// edge-case behaviour in one module means a config file can be read one way by
// the server and another way by its tests.
//
// It is a Tree rule rather than a per-file one because the walker skips
// _test.go files and the imports this rule exists to stop were in tests. It
// matches the import path, so an aliased, blank or unaliased import is caught
// alike. //invariant:allow does not apply to a Tree rule.
var yamlImport = Rule{
	ID: yamlImportID,
	Tree: func(fsys fs.FS) []Violation {
		var out []Violation
		fset := token.NewFileSet()
		_ = fs.WalkDir(fsys, ".", func(p string, d fs.DirEntry, err error) error {
			if err != nil {
				return nil
			}
			if d.IsDir() {
				if p != "." && (skipDirs[d.Name()] || strings.HasPrefix(d.Name(), ".")) {
					return fs.SkipDir
				}
				return nil
			}
			if !strings.HasSuffix(p, ".go") {
				return nil
			}
			src, err := fs.ReadFile(fsys, p)
			if err != nil {
				return nil
			}
			f, err := parser.ParseFile(fset, p, src, parser.ImportsOnly)
			if err != nil {
				return nil
			}
			for _, imp := range f.Imports {
				ip, err := strconv.Unquote(imp.Path.Value)
				if err != nil || !yamlImportBanned[ip] {
					continue
				}
				out = append(out, Violation{
					Rule: yamlImportID,
					File: p,
					Line: fset.Position(imp.Pos()).Line,
					Msg:  "import of " + ip + ": the tree uses " + yamlImportCanonical + " only",
				})
			}
			return nil
		})
		sort.SliceStable(out, func(i, j int) bool {
			if out[i].File != out[j].File {
				return out[i].File < out[j].File
			}
			return out[i].Line < out[j].Line
		})
		return out
	},
}
