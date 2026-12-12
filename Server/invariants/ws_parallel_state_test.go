package invariants

import (
	"os"
	"strings"
	"testing"
	"testing/fstest"
)

// psKnobs is a ws package with the kinds of state the rule guards: a plain
// var, an atomic, and a struct var written through a field.
const psKnobs = `package ws

import (
	"sync/atomic"
	"time"
)

var graceWindow = time.Second

var deadline atomic.Int64

var hooks struct{ before func() }

func readGrace() time.Duration { return graceWindow + time.Duration(atomic.LoadInt64(new(int64))) }
`

// psCheck runs the rule over a ws package made of psKnobs and one test file.
func psCheck(t *testing.T, test string) []Violation {
	t.Helper()
	fsys := fstest.MapFS{
		"ws/knobs.go":    {Data: []byte(psKnobs)},
		"ws/fix_test.go": {Data: []byte(test)},
	}
	return wsParallelStateCheck(fsys, "ws")
}

// wantOne asserts exactly one violation, on test, carrying chain.
func wantOne(t *testing.T, got []Violation, test, chain string) {
	t.Helper()
	if len(got) != 1 {
		t.Fatalf("violations = %v, want one for %s", got, test)
	}
	v := got[0]
	if v.Rule != wsParallelStateID || v.File != "ws/fix_test.go" || !strings.HasPrefix(v.Msg, test+" calls t.Parallel()") {
		t.Errorf("violation = %v, want %s in ws/fix_test.go", v, test)
	}
	if !strings.Contains(v.Msg, ": "+chain+". ") {
		t.Errorf("violation = %v, want the chain %q", v, chain)
	}
}

func TestWSParallelState_FlagsTouches(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name, body, chain string
	}{
		{
			"direct write",
			`func TestX(t *testing.T) { t.Parallel(); graceWindow = 0 }`,
			"TestX -> writes graceWindow",
		},
		{
			"helper two calls deep",
			`func TestX(t *testing.T) { t.Parallel(); withGrace(t) }
func withGrace(t *testing.T) { setGrace(time.Millisecond) }
func setGrace(d time.Duration) { graceWindow = d }`,
			"TestX -> withGrace -> setGrace -> writes graceWindow",
		},
		{
			"atomic store",
			`func TestX(t *testing.T) { t.Parallel(); deadline.Store(1) }`,
			"TestX -> calls Store on deadline",
		},
		{
			"default logger",
			`func TestX(t *testing.T) { t.Parallel(); slog.SetDefault(slog.Default()) }`,
			"TestX -> calls slog.SetDefault",
		},
		{
			"allocation count",
			`func TestX(t *testing.T) { t.Parallel(); _ = testing.AllocsPerRun(1, func() {}) }`,
			"TestX -> calls testing.AllocsPerRun",
		},
		{
			"field of a package var",
			`func TestX(t *testing.T) { t.Parallel(); hooks.before = func() {} }`,
			"TestX -> writes hooks",
		},
		{
			"address handed to atomic store",
			`func TestX(t *testing.T) { t.Parallel(); var n int64; atomic.StoreInt64(&n, 1); p := &graceWindow; _ = p }`,
			"TestX -> takes the address of graceWindow",
		},
		{
			"increment",
			`func TestX(t *testing.T) { t.Parallel(); graceWindow++ }`,
			"TestX -> writes graceWindow",
		},
		{
			"write only in a cleanup restore",
			`func TestX(t *testing.T) { t.Parallel(); old := graceWindow; t.Cleanup(func() { graceWindow = old }) }`,
			"TestX -> func literal (ws/fix_test.go:10) -> writes graceWindow",
		},
		{
			"restore handed on as a function value",
			`func TestX(t *testing.T) { t.Parallel(); t.Cleanup(resetGrace) }
func resetGrace() { graceWindow = time.Second }`,
			"TestX -> resetGrace -> writes graceWindow",
		},
		{
			"method on a test type",
			`type env struct{}
func (env) widen() { deadline.Add(1) }
func TestX(t *testing.T) { t.Parallel(); var e env; e.widen() }`,
			"TestX -> (env).widen -> calls Add on deadline",
		},
		{
			"package-level func var",
			`var restore = func() { graceWindow = 0 }
func TestX(t *testing.T) { t.Parallel(); restore() }`,
			"TestX -> restore -> writes graceWindow",
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			// Fixtures are parsed, never compiled, so unused imports are fine.
			// The body starts on line 10.
			src := "package ws\n\nimport (\n\t\"log/slog\"\n\t\"sync/atomic\"\n\t\"testing\"\n\t\"time\"\n)\n\n" + tc.body + "\n"
			wantOne(t, psCheck(t, src), "TestX", tc.chain)
		})
	}
}

func TestWSParallelState_SerialTestPasses(t *testing.T) {
	t.Parallel()
	src := `package ws

import (
	"log/slog"
	"testing"
	"time"
)

//nolint:paralleltest // sets graceWindow
func TestSerial(t *testing.T) {
	withGrace(t)
	deadline.Store(1)
	slog.SetDefault(slog.Default())
	t.Run("sub", func(t *testing.T) { graceWindow = 0 })
}

func withGrace(t *testing.T) { setGrace(time.Millisecond) }
func setGrace(d time.Duration) { graceWindow = d }
`
	if got := psCheck(t, src); len(got) != 0 {
		t.Fatalf("violations = %v, want none for a serial test", got)
	}
}

func TestWSParallelState_ReadsAndLocalsPass(t *testing.T) {
	t.Parallel()
	src := `package ws

import (
	"sync/atomic"
	"testing"
	"time"
)

func TestShadow(t *testing.T) {
	t.Parallel()
	graceWindow := time.Second
	graceWindow = 2 * graceWindow
	deadline := new(atomic.Int64)
	deadline.Store(1)
	var hooks struct{ before func() }
	hooks.before = nil
	_, _ = graceWindow, &hooks
	setLocal(3)
}

func setLocal(graceWindow time.Duration) { graceWindow++; _ = graceWindow }

func TestReads(t *testing.T) {
	t.Parallel()
	_ = readGrace() + graceWindow
	_ = deadline.Load()
	_ = atomic.LoadInt64(new(int64))
	if hooks.before != nil {
		hooks.before()
	}
}
`
	if got := psCheck(t, src); len(got) != 0 {
		t.Fatalf("violations = %v, want none for locals and reads", got)
	}
}

func TestWSParallelState_ParallelSubtest(t *testing.T) {
	t.Parallel()
	// A serial parent whose parallel subtest writes is caught at the subtest;
	// a parallel parent is reported once, not again for its subtest.
	src := `package ws

import "testing"

//nolint:paralleltest // the subtest is the subject
func TestParent(t *testing.T) {
	t.Run("a", func(t *testing.T) {
		t.Parallel()
		graceWindow = 0
	})
}

func TestBoth(t *testing.T) {
	t.Parallel()
	t.Run("a", func(t *testing.T) {
		t.Parallel()
		graceWindow = 0
	})
}
`
	got := psCheck(t, src)
	if len(got) != 2 {
		t.Fatalf("violations = %v, want the subtest of TestParent and TestBoth", got)
	}
	if got[0].Line != 7 || !strings.Contains(got[0].Msg, "func literal (ws/fix_test.go:7) -> writes graceWindow") {
		t.Errorf("first = %v, want TestParent's subtest at line 7", got[0])
	}
	if got[1].Line != 13 || !strings.HasPrefix(got[1].Msg, "TestBoth calls t.Parallel()") {
		t.Errorf("second = %v, want TestBoth at line 13", got[1])
	}
}

func TestWSParallelState_ExternalTestThroughExportedSetter(t *testing.T) {
	t.Parallel()
	// The export_test.go pattern: an external test reaches an unexported
	// knob through a setter the package's own test file exports, and an
	// exported var through the package selector.
	fsys := fstest.MapFS{
		"ws/knobs.go": {Data: []byte(psKnobs + "\nvar Exported int\n")},
		"ws/export_test.go": {Data: []byte(`package ws

func SetDeadlineForTest(d int64) { deadline.Store(d) }
`)},
		"ws/ext_test.go": {Data: []byte(`package ws_test

import (
	"testing"

	"github.com/J3vb/OwnCord/Server/ws"
)

func TestSetter(t *testing.T) {
	t.Parallel()
	ws.SetDeadlineForTest(1)
}

func TestExported(t *testing.T) {
	t.Parallel()
	ws.Exported = 2
}

func TestLocalPackageName(t *testing.T) {
	t.Parallel()
	ws := struct{ Exported int }{}
	ws.Exported = 3
}
`)},
	}
	got := wsParallelStateCheck(fsys, "ws")
	if len(got) != 2 {
		t.Fatalf("violations = %v, want TestSetter and TestExported", got)
	}
	if !strings.Contains(got[0].Msg, "TestSetter -> SetDeadlineForTest -> calls Store on deadline") {
		t.Errorf("first = %v, want the setter chain", got[0])
	}
	if !strings.Contains(got[1].Msg, "TestExported -> writes Exported") {
		t.Errorf("second = %v, want the exported var write", got[1])
	}
}

func TestWSParallelState_BuildTaggedFilesAreRead(t *testing.T) {
	t.Parallel()
	// Under a directory other than ws, to show the checker reads the one it is given.
	fsys := fstest.MapFS{
		"other/ws/knobs.go": {Data: []byte(psKnobs)},
		"other/ws/x_test.go": {Data: []byte(`package ws

import "testing"

func TestX(t *testing.T) { t.Parallel(); tagged() }
`)},
		"other/ws/tagged_deadlock_test.go": {Data: []byte(`//go:build deadlock

package ws

func tagged() { graceWindow = 0 }
`)},
		"other/ws/tagged_other_test.go": {Data: []byte(`//go:build !deadlock

package ws

func tagged() {}
`)},
	}
	got := wsParallelStateCheck(fsys, "other/ws")
	if len(got) != 1 || got[0].File != "other/ws/x_test.go" || !strings.Contains(got[0].Msg, "TestX -> tagged -> writes graceWindow") {
		t.Fatalf("violations = %v, want TestX through the deadlock-tagged helper", got)
	}
}

func TestWSParallelState_UnparsableFileIsReported(t *testing.T) {
	t.Parallel()
	got := wsParallelStateCheck(fstest.MapFS{"ws/bad_test.go": {Data: []byte("package ws\nfunc {")}}, "ws")
	if len(got) != 1 || got[0].Rule != "parse" {
		t.Fatalf("violations = %v, want one parse failure", got)
	}
	if got := wsParallelStateCheck(fstest.MapFS{}, "ws"); len(got) != 1 {
		t.Fatalf("violations = %v, want one for a missing package", got)
	}
}

func TestWSParallelState_RealTreeIsClean(t *testing.T) {
	t.Parallel()
	vs, err := runWith([]Rule{wsParallelState}, "..")
	if err != nil {
		t.Fatal(err)
	}
	for _, v := range vs {
		t.Errorf("%s", v)
	}
}

// TestWSParallelState_RealTreeIsNotVacuous makes every real ws test parallel
// and expects the serial ones that set package state to fail, so a green run
// means the graph reached them rather than that it saw nothing.
func TestWSParallelState_RealTreeIsNotVacuous(t *testing.T) {
	t.Parallel()
	g, errs := buildPSGraph(os.DirFS(".."), "ws")
	if len(errs) != 0 {
		t.Fatalf("parsing ws: %v", errs)
	}
	for k := range g.tests {
		g.nodes[k].parallel = true
	}
	got := g.report()
	// About 220 ws tests stay serial for package state; allow some to go.
	if len(got) < 150 {
		t.Fatalf("only %d tests would fail if made parallel, want the serial ones that set state", len(got))
	}
	var joined strings.Builder
	for _, v := range got {
		joined.WriteString(v.Msg + "\n")
	}
	for _, want := range []string{
		"withGraceWindow -> writes voiceGraceWindow",
		"SetCommandDeadlineForTest -> calls Swap on wsCommandDeadline",
		"calls slog.SetDefault",
	} {
		if !strings.Contains(joined.String(), want) {
			t.Errorf("no would-be violation mentions %q", want)
		}
	}
}
