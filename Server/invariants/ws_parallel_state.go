package invariants

import (
	"fmt"
	"go/ast"
	"go/parser"
	"go/token"
	"io/fs"
	"path"
	"slices"
	"strconv"
	"strings"
)

// wsParallelStateID is the rule's stable id.
const wsParallelStateID = "ws-parallel-state"

// wsImportPath is how an external ws_test file imports the package under test.
const wsImportPath = "github.com/J3vb/OwnCord/Server/ws"

// sharedStateCalls are the calls outside ws that change process-wide state or
// measure the whole process, keyed by import path. A nil list means every
// function of the package.
var sharedStateCalls = map[string][]string{
	"log/slog":           {"SetDefault", "SetLogLoggerLevel"},
	"log":                {"SetOutput", "SetFlags", "SetPrefix"},
	"testing":            {"AllocsPerRun", "Benchmark"},
	"go.uber.org/goleak": nil,
	"github.com/J3vb/OwnCord/Server/syncutil": {"TakeRankViolations"},
}

// atomicWrites are the methods that write a sync/atomic value.
var atomicWrites = map[string]bool{"Store": true, "Swap": true, "Add": true, "CompareAndSwap": true, "And": true, "Or": true}

// wsParallelState keeps parallel ws tests off package-level state. The ws
// tests run with t.Parallel by default; one that sets a package var (a hook,
// a timeout, a clock), swaps the default logger, counts allocations, checks
// for leaked goroutines or drains the global lock-rank counter stays serial,
// with a paralleltest nolint naming what it touches. The paralleltest linter
// only checks that t.Parallel is there, and four of the knobs are atomics, so
// -race cannot see a parallel test that sets one either. This rule follows
// each parallel test (or parallel subtest closure) through the functions,
// methods and closures declared in ws and its tests, and fails one that
// reaches such a write. Reads are allowed.
//
// It is syntactic: a method call resolves by name to every ws method of that
// name, and a call into another package is followed only for the calls in
// sharedStateCalls. Identifiers resolve through go/ast's per-file scopes
// (ast.Ident.Obj), so a local that shadows a package var is not mistaken for
// it.
var wsParallelState = Rule{
	ID:   wsParallelStateID,
	Tree: func(fsys fs.FS) []Violation { return wsParallelStateCheck(fsys, "ws") },
}

// psNode is one function, method or function literal in the call graph.
type psNode struct {
	name     string   // what a chain prints
	file     string   // where it is declared
	line     int      //
	calls    []string // keys of the nodes it calls or hands on as a value
	touch    string   // the first shared-state touch in its own body, or ""
	parallel bool     // its own body calls X.Parallel()
	top      string   // key of the top-level function it is nested in
}

// psGraph is the call graph over one package directory and its tests.
type psGraph struct {
	fset    *token.FileSet
	nodes   map[string]*psNode
	order   []string                   // node keys in declaration order
	vars    map[string]map[string]bool // package name -> package-level var names
	funcs   map[string]bool            // keys of package-level funcs and func-valued vars
	methods map[string][]string        // method name -> method node keys
	tests   map[string]bool            // keys of top-level Test functions
}

// psFile is the per-file context the scan needs.
type psFile struct {
	f       *ast.File
	rel     string
	pkg     string
	top     map[ast.Node]bool // this file's package-level declarations
	imports map[string]string // local import name -> import path
	loadArg map[ast.Node]bool // &v handed to an atomic Load: a read
}

// wsParallelStateCheck checks the package in dir (slash-separated, relative to
// fsys) and its _test.go files, parsed without build constraints.
func wsParallelStateCheck(fsys fs.FS, dir string) []Violation {
	g, out := buildPSGraph(fsys, dir)
	return append(out, g.report()...)
}

// buildPSGraph parses dir and builds its call graph; the violations are files
// it could not read or parse.
func buildPSGraph(fsys fs.FS, dir string) (*psGraph, []Violation) {
	g := &psGraph{
		fset: token.NewFileSet(), nodes: map[string]*psNode{},
		vars: map[string]map[string]bool{}, funcs: map[string]bool{}, methods: map[string][]string{},
		tests: map[string]bool{},
	}
	files, out := g.parseDir(fsys, dir)
	for _, pf := range files {
		g.declare(pf)
	}
	for _, pf := range files {
		g.scanFile(pf)
	}
	return g, out
}

func (g *psGraph) parseDir(fsys fs.FS, dir string) ([]*psFile, []Violation) {
	entries, err := fs.ReadDir(fsys, dir)
	if err != nil {
		return nil, []Violation{{Rule: wsParallelStateID, File: dir, Msg: "reading the package: " + err.Error()}}
	}
	var files []*psFile
	var out []Violation
	for _, e := range entries {
		if e.IsDir() || !strings.HasSuffix(e.Name(), ".go") {
			continue
		}
		rel := path.Join(dir, e.Name())
		src, err := fs.ReadFile(fsys, rel)
		if err != nil {
			out = append(out, Violation{Rule: wsParallelStateID, File: rel, Msg: err.Error()})
			continue
		}
		// Object resolution stays on: it is what tells a local from a
		// package-level name.
		f, err := parser.ParseFile(g.fset, rel, src, 0)
		if err != nil {
			out = append(out, Violation{Rule: "parse", File: rel, Msg: err.Error()})
			continue
		}
		files = append(files, newPSFile(f, rel))
	}
	return files, out
}

func newPSFile(f *ast.File, rel string) *psFile {
	pf := &psFile{f: f, rel: rel, pkg: f.Name.Name, top: map[ast.Node]bool{}, imports: map[string]string{}, loadArg: map[ast.Node]bool{}}
	for _, imp := range f.Imports {
		p, err := strconv.Unquote(imp.Path.Value)
		if err != nil {
			continue
		}
		name := path.Base(p)
		if imp.Name != nil {
			name = imp.Name.Name
		}
		pf.imports[name] = p
	}
	for _, d := range f.Decls {
		pf.top[d] = true
		if gd, ok := d.(*ast.GenDecl); ok {
			for _, s := range gd.Specs {
				pf.top[s] = true
			}
		}
	}
	return pf
}

// local reports whether id names something declared inside a function. An
// identifier the parser could not resolve lives in another file of the
// package, in an import, or in the universe; none of those is local.
func (pf *psFile) local(id *ast.Ident) bool {
	if id.Obj == nil {
		return false
	}
	d, ok := id.Obj.Decl.(ast.Node)
	return !ok || !pf.top[d]
}

// importPath returns the import path x names, if x is an unshadowed import.
func (pf *psFile) importPath(x ast.Expr) (string, bool) {
	id, ok := x.(*ast.Ident)
	if !ok || pf.local(id) {
		return "", false
	}
	p, ok := pf.imports[id.Name]
	return p, ok
}

// declare records the file's package-level vars, funcs and methods.
func (g *psGraph) declare(pf *psFile) {
	if g.vars[pf.pkg] == nil {
		g.vars[pf.pkg] = map[string]bool{}
	}
	for _, d := range pf.f.Decls {
		switch d := d.(type) {
		case *ast.FuncDecl:
			key := psFuncKey(pf.pkg, d)
			if d.Recv == nil {
				g.funcs[key] = true
				if strings.HasSuffix(pf.rel, "_test.go") && strings.HasPrefix(d.Name.Name, "Test") {
					g.tests[key] = true
				}
			} else if !slices.Contains(g.methods[d.Name.Name], key) {
				g.methods[d.Name.Name] = append(g.methods[d.Name.Name], key)
			}
		case *ast.GenDecl:
			if d.Tok != token.VAR {
				continue
			}
			for _, s := range d.Specs {
				for _, n := range s.(*ast.ValueSpec).Names {
					g.vars[pf.pkg][n.Name] = n.Name != "_"
				}
			}
		}
	}
}

func psFuncKey(pkg string, fd *ast.FuncDecl) string {
	if fd.Recv == nil || len(fd.Recv.List) == 0 {
		return pkg + "." + fd.Name.Name
	}
	return pkg + ".(" + receiverTypeName(fd.Recv.List[0].Type) + ")." + fd.Name.Name
}

// node returns the node for key, creating it at pos the first time. A name
// declared twice (once per build tag) is one node with both bodies.
func (g *psGraph) node(key, name string, pos token.Pos, top string) *psNode {
	if n, ok := g.nodes[key]; ok {
		return n
	}
	p := g.fset.Position(pos)
	n := &psNode{name: name, file: p.Filename, line: p.Line, top: top}
	g.nodes[key] = n
	g.order = append(g.order, key)
	return n
}

func (g *psGraph) scanFile(pf *psFile) {
	for _, d := range pf.f.Decls {
		switch d := d.(type) {
		case *ast.FuncDecl:
			if d.Body == nil {
				continue
			}
			key := psFuncKey(pf.pkg, d)
			name := d.Name.Name
			if d.Recv != nil {
				name = "(" + receiverTypeName(d.Recv.List[0].Type) + ")." + name
			}
			g.scanBody(pf, g.node(key, name, d.Pos(), key), key, d.Body)
		case *ast.GenDecl:
			g.scanVarFuncs(pf, d)
		}
	}
}

// scanVarFuncs treats `var name = func(...) {...}` as a function named name.
func (g *psGraph) scanVarFuncs(pf *psFile, d *ast.GenDecl) {
	if d.Tok != token.VAR {
		return
	}
	for _, s := range d.Specs {
		vs := s.(*ast.ValueSpec)
		for i, v := range vs.Values {
			lit, ok := v.(*ast.FuncLit)
			if !ok || i >= len(vs.Names) {
				continue
			}
			key := pf.pkg + "." + vs.Names[i].Name
			g.funcs[key] = true
			g.scanBody(pf, g.node(key, vs.Names[i].Name, lit.Pos(), key), key, lit.Body)
		}
	}
}

// scanBody records n's calls and its first touch. A nested function literal
// is its own node, called from n: a cleanup, a deferred restore, a subtest
// body and a table entry's closure all belong to the code that wrote them.
func (g *psGraph) scanBody(pf *psFile, n *psNode, top string, body ast.Node) {
	ast.Inspect(body, func(x ast.Node) bool {
		switch x := x.(type) {
		case *ast.FuncLit:
			p := g.fset.Position(x.Pos())
			key := fmt.Sprintf("lit:%s:%d:%d", p.Filename, p.Line, p.Column)
			n.calls = append(n.calls, key)
			g.scanBody(pf, g.node(key, fmt.Sprintf("func literal (%s:%d)", p.Filename, p.Line), x.Pos(), top), top, x.Body)
			return false
		case *ast.CallExpr:
			g.scanCall(pf, n, x)
		case *ast.AssignStmt:
			if x.Tok != token.DEFINE {
				for _, lhs := range x.Lhs {
					n.setTouch(g.rootVar(pf, lhs), "writes ")
				}
			}
		case *ast.IncDecStmt:
			n.setTouch(g.rootVar(pf, x.X), "writes ")
		case *ast.RangeStmt:
			if x.Tok == token.ASSIGN {
				n.setTouch(g.rootVar(pf, x.Key), "writes ")
				n.setTouch(g.rootVar(pf, x.Value), "writes ")
			}
		case *ast.UnaryExpr:
			if x.Op == token.AND && !pf.loadArg[x] {
				n.setTouch(g.rootVar(pf, x.X), "takes the address of ")
			}
		}
		return true
	})
}

func (n *psNode) setTouch(v, verb string) {
	if v != "" && n.touch == "" {
		n.touch = verb + v
	}
}

// scanCall records what one call reaches: a ws function or method, an
// atomic write, a process-wide call, and any function handed on as a value.
func (g *psGraph) scanCall(pf *psFile, n *psNode, call *ast.CallExpr) {
	switch fun := call.Fun.(type) {
	case *ast.Ident:
		n.calls = append(n.calls, g.funcRef(pf, fun)...)
	case *ast.SelectorExpr:
		if p, ok := pf.importPath(fun.X); ok {
			g.scanPkgCall(pf, n, call, p, fun.Sel.Name)
			break
		}
		if fun.Sel.Name == "Parallel" && len(call.Args) == 0 {
			n.parallel = true
		}
		if atomicWrites[fun.Sel.Name] {
			n.setTouch(g.rootVar(pf, fun.X), "calls "+fun.Sel.Name+" on ")
		}
		n.calls = append(n.calls, g.methods[fun.Sel.Name]...)
	}
	for _, a := range call.Args {
		switch a := a.(type) {
		case *ast.Ident:
			n.calls = append(n.calls, g.funcRef(pf, a)...)
		case *ast.SelectorExpr:
			if p, ok := pf.importPath(a.X); ok && p == wsImportPath {
				n.calls = append(n.calls, "ws."+a.Sel.Name)
			} else if !ok {
				n.calls = append(n.calls, g.methods[a.Sel.Name]...)
			}
		}
	}
}

func (g *psGraph) scanPkgCall(pf *psFile, n *psNode, call *ast.CallExpr, p, name string) {
	if p == wsImportPath {
		n.calls = append(n.calls, "ws."+name)
		return
	}
	if p == "sync/atomic" && strings.HasPrefix(name, "Load") && len(call.Args) > 0 {
		pf.loadArg[call.Args[0]] = true
	}
	names, ok := sharedStateCalls[p]
	if ok && (names == nil || slices.Contains(names, name)) {
		n.setTouch(path.Base(p)+"."+name, "calls ")
	}
}

// funcRef resolves a bare identifier to the package-level function it names.
func (g *psGraph) funcRef(pf *psFile, id *ast.Ident) []string {
	key := pf.pkg + "." + id.Name
	if pf.local(id) || !g.funcs[key] {
		return nil
	}
	return []string{key}
}

// rootVar returns the package-level var that e writes through (v, v.f, v[i],
// *v, ws.V), or "" when e is rooted in a local or in anything else.
func (g *psGraph) rootVar(pf *psFile, e ast.Expr) string {
	switch e := e.(type) {
	case *ast.Ident:
		if !pf.local(e) && g.vars[pf.pkg][e.Name] {
			return e.Name
		}
	case *ast.SelectorExpr:
		if p, ok := pf.importPath(e.X); ok {
			if p == wsImportPath && g.vars["ws"][e.Sel.Name] {
				return e.Sel.Name
			}
			return ""
		}
		return g.rootVar(pf, e.X)
	case *ast.IndexExpr:
		return g.rootVar(pf, e.X)
	case *ast.IndexListExpr:
		return g.rootVar(pf, e.X)
	case *ast.StarExpr:
		return g.rootVar(pf, e.X)
	case *ast.ParenExpr:
		return g.rootVar(pf, e.X)
	}
	return ""
}

// report walks the call graph backwards from every touch, so each node learns
// its shortest chain to one, then fails every parallel test or parallel
// subtest that has a chain. A parallel subtest inside a test already reported
// is not reported again.
func (g *psGraph) report() []Violation {
	callers := map[string][]string{}
	var queue []string
	next := map[string]string{}
	for _, k := range g.order {
		n := g.nodes[k]
		for _, c := range n.calls {
			callers[c] = append(callers[c], k)
		}
		if n.touch != "" {
			next[k] = ""
			queue = append(queue, k)
		}
	}
	for len(queue) > 0 {
		k := queue[0]
		queue = queue[1:]
		for _, c := range callers[k] {
			if _, seen := next[c]; !seen {
				next[c] = k
				queue = append(queue, c)
			}
		}
	}

	var out []Violation
	reported := map[string]bool{}
	for _, k := range g.order {
		n := g.nodes[k]
		_, touches := next[k]
		if !n.parallel || !touches || reported[n.top] || !g.tests[n.top] {
			continue
		}
		reported[n.top] = true
		out = append(out, Violation{
			Rule: wsParallelStateID,
			File: n.file,
			Line: n.line,
			Msg: fmt.Sprintf("%s calls t.Parallel() but touches package-level state: %s. "+
				"A parallel test must not set a package var, swap the default logger, count allocations or goroutines, "+
				"or drain the lock-rank counter: keep it serial with //nolint:paralleltest // <what it touches>, "+
				"or pass the value in instead of setting it", n.name, g.chain(k, next)),
		})
	}
	slices.SortStableFunc(out, func(a, b Violation) int {
		if c := strings.Compare(a.File, b.File); c != 0 {
			return c
		}
		return a.Line - b.Line
	})
	return out
}

func (g *psGraph) chain(k string, next map[string]string) string {
	var parts []string
	for {
		n := g.nodes[k]
		parts = append(parts, n.name)
		if next[k] == "" {
			parts = append(parts, n.touch)
			return strings.Join(parts, " -> ")
		}
		k = next[k]
	}
}
