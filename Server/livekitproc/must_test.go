package livekitproc

import (
	"os"
	"syscall"
	"testing"
)

// mustDo fails the test, naming the operation, when err is non-nil.
func mustDo(t testing.TB, operation string, err error) {
	t.Helper()
	if err != nil {
		t.Fatalf("%s: %v", operation, err)
	}
}

// writeExecutable writes a script the test will run. A process forked while the
// file is open for writing inherits that handle, and until it execs, Linux
// refuses to run the script ("text file busy"), so no fork may start meanwhile.
func writeExecutable(t testing.TB, path, content string) {
	t.Helper()
	syscall.ForkLock.RLock()
	err := os.WriteFile(path, []byte(content), 0o700)
	syscall.ForkLock.RUnlock()
	mustDo(t, "write "+path, err)
}
