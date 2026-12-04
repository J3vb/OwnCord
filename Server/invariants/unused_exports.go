package invariants

import (
	"go/ast"
	"go/parser"
	"go/token"
	"io/fs"
	"path"
	"strconv"
	"strings"
)

// unusedExportsID is the rule's stable id.
const unusedExportsID = "unused-exports"

// unusedExports fails on an exported function or method that nothing outside
// a _test.go file refers to. Such a symbol is either dead code or an export
// that only needs to be package-private; either way the exported surface
// claims a caller that does not exist.
//
// The check is name-based, not type-checked: go/types would need every build
// tag variant loaded and resolved, and a tag-fragile check could be evaded by
// moving a caller behind a tag. Instead every non-test .go file under the
// tree is parsed regardless of build constraints (otel, wazero, deadlock,
// per-OS), so a caller that exists in only one variant still counts.
//
// A function is referenced when a bare identifier with its name appears in a
// file of its own package, or a selector pkg.Name appears in a file that
// imports that package. A method is referenced when a selector .Name appears
// in any non-test file of the tree; the receiver's type is not resolved, so
// two types sharing a method name shelter each other.
// That is the known blind spot: the check can miss a dead method, never
// invent one.
var unusedExports = Rule{
	ID:   unusedExportsID,
	Tree: func(fsys fs.FS) []Violation { return unusedExportsCheck(fsys, UnusedExportAllow) },
}

// unusedExportInterfaceMethods are method names that satisfy a standard
// library or third-party interface by name, so a method carrying one is
// called through the interface and has no direct reference. Names declared by
// an interface inside the tree are added to this set automatically.
var unusedExportInterfaceMethods = map[string]bool{
	"Error": true, "Unwrap": true, "String": true, "Is": true, "As": true,
	"Read": true, "Write": true, "Close": true, "ReadFrom": true, "WriteTo": true,
	"ServeHTTP": true, "RoundTrip": true, "Flush": true, "Hijack": true,
	"LogValue": true, "Enabled": true, "Handle": true, "WithAttrs": true, "WithGroup": true,
	"Describe": true, "Collect": true,
	"Len": true, "Less": true, "Swap": true, "Push": true, "Pop": true,
	"Scan": true, "Value": true, "Format": true,
	"Lock": true, "Unlock": true, "RLock": true, "RUnlock": true,
	"Open": true, "Stat": true, "ReadDir": true, "Sys": true, "Name": true,
	"Size": true, "Mode": true, "ModTime": true, "IsDir": true,
}

// unusedExportInterfacePrefixes are method-name prefixes whose methods are
// invoked by encoders and decoders (MarshalJSON, UnmarshalText, ...).
var unusedExportInterfacePrefixes = []string{"Marshal", "Unmarshal"}

// UnusedExportAllow lists exported functions and methods that are referenced
// only from tests in other packages: oracles a test in one package needs from
// another that no production code calls. Keys are "<dir>.<Symbol>" in the
// form enclosingSymbol uses, e.g. "db.(*DB).TakeInventory"; "<dir>.*" covers
// every unreferenced export of one directory. The map only shrinks: an entry
// that no longer names an unreferenced export fails the rule.
var UnusedExportAllow = map[string]string{
	"db/audittest.*":                                       "audit-recorder test helpers imported by other packages' tests",
	"auth.(*AdmissionBudget).InFlight":                     "admission gauge read by service tests to prove release on every path",
	"auth.(*AdmissionBudget).Peak":                         "admission high-water mark read by service and ws tests",
	"db.(*DB).TakeInventory":                               "schema inventory oracle used by db and service erasure tests",
	"db.(*DB).GetMentionCount":                             "read-back used by db, ws and service tests",
	"db.(*DB).GetReactions":                                "read-back used by ws and service tests",
	"db.MigrateFS":                                         "migration runner over a fixture filesystem, used by app tests",
	"internal/alphasnap.Copy":                              "alpha snapshot fixture copier used by db and service tests",
	"service.(*PermissionService).SetInvalidationObserver": "observer hook installed by admin and service tests",
	"service.(*PushService).SetEndpointResolver":           "resolver seam used by the api push handler test",
	"service.VoiceQualityPresets":                          "preset list the ws test pins against the protocol",
	"syncutil.TakeRankViolations":                          "lock-rank violation counter drained by ws test main",
	"updater.CloseIdleConnections":                         "goleak cleanup hook for other packages' test mains",
	"updater.(*Updater).SetBaseURL":                        "points the updater at an httptest server in api and admin tests",
	"ws.(*Hub).CurrentSeq":                                 "sequence read-back used by app restore tests",
	"ws.(*EventRingBuffer).NewestSeq":                      "ring-buffer read-back used by app lifecycle tests",
	"ws/voicestate.(*UserLocks).Refs":                      "lock refcount read by ws voice tests",
}

type unusedDecl struct {
	dir, name, recv string
	rel             string
	line            int
}

func (d unusedDecl) key() string {
	if d.recv == "" {
		return d.dir + "." + d.name
	}
	return d.dir + ".(" + d.recv + ")." + d.name
}

type unusedFile struct {
	f        *ast.File
	fset     *token.FileSet
	rel, dir string
	imports  map[string]string // local alias -> in-tree directory
	dotDirs  []string
}

type unusedRefs map[string]map[string]bool

func (r unusedRefs) mark(dir, name string) {
	if r[dir] == nil {
		r[dir] = map[string]bool{}
	}
	r[dir][name] = true
}

// unusedExportsCheck is the rule body with the allow map injected so tests
// can run it against a fixture tree and their own allow entries.
func unusedExportsCheck(fsys fs.FS, allow map[string]string) []Violation {
	files, modPath := unusedParse(fsys)
	if modPath == "" {
		return []Violation{{Rule: unusedExportsID, File: "go.mod", Msg: "no module line; cannot resolve in-tree imports"}}
	}
	pkgName := map[string]string{}
	for _, uf := range files {
		if _, ok := pkgName[uf.dir]; !ok {
			pkgName[uf.dir] = uf.f.Name.Name
		}
	}
	ifaceMethods := map[string]bool{}
	for _, uf := range files {
		unusedResolveImports(uf, modPath, pkgName)
		ast.Inspect(uf.f, func(n ast.Node) bool {
			if it, ok := n.(*ast.InterfaceType); ok {
				for _, m := range it.Methods.List {
					for _, nm := range m.Names {
						ifaceMethods[nm.Name] = true
					}
				}
			}
			return true
		})
	}

	funcRefs, methRefs := unusedRefs{}, unusedRefs{}
	var decls []unusedDecl
	for _, uf := range files {
		decls = append(decls, unusedCollect(uf, ifaceMethods, funcRefs, methRefs)...)
	}

	// A method is matched on its name tree-wide: the receiver's type is not
	// resolved, and a value can reach a file through a package that file does
	// not import itself.
	refDir := func(d unusedDecl) string {
		if d.recv != "" {
			return ""
		}
		return d.dir
	}
	unref := map[string]unusedDecl{}
	eligible := map[string]bool{}
	for _, d := range decls {
		eligible[d.key()] = true
		refs := funcRefs
		if d.recv != "" {
			refs = methRefs
		}
		if !refs[refDir(d)][d.name] {
			unref[d.key()] = d
		}
	}
	var out []Violation
	for _, k := range sortedKeys(unref) {
		d := unref[k]
		if _, ok := allow[k]; ok {
			continue
		}
		if _, ok := allow[d.dir+".*"]; ok {
			continue
		}
		out = append(out, Violation{
			Rule: unusedExportsID, File: d.rel, Line: d.line,
			Msg: d.key() + " is exported but nothing outside tests refers to it. Delete it if nobody needs it, " +
				"unexport it if only its own package does, or (for a cross-package test oracle) add it to " +
				"UnusedExportAllow with a reason. The allow map only shrinks.",
		})
	}
	for _, k := range sortedKeys(allow) {
		out = append(out, unusedStaleAllow(k, eligible, unref)...)
	}
	return out
}

func unusedStaleAllow(k string, eligible map[string]bool, unref map[string]unusedDecl) []Violation {
	bad := func(msg string) []Violation {
		return []Violation{{Rule: unusedExportsID, File: "invariants/unused_exports.go", Msg: "UnusedExportAllow: " + k + " " + msg}}
	}
	if dir, ok := strings.CutSuffix(k, ".*"); ok {
		for _, d := range unref {
			if d.dir == dir {
				return nil
			}
		}
		return bad("covers no unreferenced export any more; drop the entry")
	}
	if !eligible[k] {
		return bad("names no exported function or method in the tree; drop or rename the entry")
	}
	if _, ok := unref[k]; !ok {
		return bad("is referenced by production code now; drop the entry")
	}
	return nil
}

// unusedParse parses every non-test, non-generated .go file regardless of
// build constraints and returns them with the module path from go.mod.
func unusedParse(fsys fs.FS) (files []*unusedFile, modPath string) {
	if b, err := fs.ReadFile(fsys, "go.mod"); err == nil {
		for _, line := range strings.Split(string(b), "\n") {
			if rest, ok := strings.CutPrefix(strings.TrimSpace(line), "module "); ok {
				modPath = strings.Trim(strings.TrimSpace(rest), `"`)
				break
			}
		}
	}
	fset := token.NewFileSet()
	_ = fs.WalkDir(fsys, ".", func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() {
			if p != "." && (skipDirs[d.Name()] || strings.HasPrefix(d.Name(), ".")) {
				return fs.SkipDir
			}
			return nil
		}
		if !strings.HasSuffix(p, ".go") || strings.HasSuffix(p, "_test.go") {
			return nil
		}
		src, rerr := fs.ReadFile(fsys, p)
		if rerr != nil {
			return rerr
		}
		f, perr := parser.ParseFile(fset, p, src, parser.ParseComments|parser.SkipObjectResolution)
		if perr != nil || ast.IsGenerated(f) {
			return nil
		}
		dir := path.Dir(p)
		if dir == "." {
			dir = ""
		}
		files = append(files, &unusedFile{f: f, fset: fset, rel: p, dir: dir, imports: map[string]string{}})
		return nil
	})
	return files, modPath
}

func unusedResolveImports(uf *unusedFile, modPath string, pkgName map[string]string) {
	for _, imp := range uf.f.Imports {
		p, err := strconv.Unquote(imp.Path.Value)
		if err != nil {
			continue
		}
		dir, ok := strings.CutPrefix(p, modPath+"/")
		if !ok {
			continue
		}
		name := pkgName[dir]
		switch {
		case imp.Name == nil:
		case imp.Name.Name == "_":
			continue
		case imp.Name.Name == ".":
			uf.dotDirs = append(uf.dotDirs, dir)
			continue
		default:
			name = imp.Name.Name
		}
		if name == "" {
			name = path.Base(dir)
		}
		uf.imports[name] = dir
	}
}

// unusedCollect records the references in one file and returns its eligible
// exported declarations.
func unusedCollect(uf *unusedFile, ifaceMethods map[string]bool, funcRefs, methRefs unusedRefs) []unusedDecl {
	own := append([]string{uf.dir}, uf.dotDirs...)
	var walk func(n ast.Node)
	walk = func(root ast.Node) {
		ast.Inspect(root, func(n ast.Node) bool {
			switch x := n.(type) {
			case *ast.SelectorExpr:
				if id, ok := x.X.(*ast.Ident); ok {
					if dir, ok := uf.imports[id.Name]; ok {
						funcRefs.mark(dir, x.Sel.Name)
						return false
					}
				}
				methRefs.mark("", x.Sel.Name)
				walk(x.X)
				return false
			case *ast.Ident:
				for _, dir := range own {
					funcRefs.mark(dir, x.Name)
				}
			case *ast.FuncDecl:
				// The declaration's own name is not a use of it.
				if x.Recv != nil {
					walk(x.Recv)
				}
				walk(x.Type)
				if x.Body != nil {
					walk(x.Body)
				}
				return false
			case *ast.InterfaceType:
				for _, m := range x.Methods.List {
					walk(m.Type)
				}
				return false
			}
			return true
		})
	}
	var decls []unusedDecl
	for _, decl := range uf.f.Decls {
		walk(decl)
		fd, ok := decl.(*ast.FuncDecl)
		if !ok || uf.f.Name.Name == "main" || !fd.Name.IsExported() || unusedExempt(fd.Name.Name, ifaceMethods, fd.Recv != nil) {
			continue
		}
		d := unusedDecl{dir: uf.dir, name: fd.Name.Name, rel: uf.rel, line: uf.fset.Position(fd.Name.Pos()).Line}
		if fd.Recv != nil && len(fd.Recv.List) > 0 {
			d.recv = receiverTypeName(fd.Recv.List[0].Type)
		}
		decls = append(decls, d)
	}
	return decls
}

func unusedExempt(name string, ifaceMethods map[string]bool, isMethod bool) bool {
	if strings.HasSuffix(name, "ForTest") || strings.HasSuffix(name, "ForTesting") {
		return true
	}
	if !isMethod {
		return false
	}
	if ifaceMethods[name] || unusedExportInterfaceMethods[name] {
		return true
	}
	for _, p := range unusedExportInterfacePrefixes {
		if strings.HasPrefix(name, p) {
			return true
		}
	}
	return false
}
