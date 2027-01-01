package admin_test

import (
	"testing"

	"go.uber.org/goleak"
	"golang.org/x/crypto/bcrypt"

	"github.com/J3vb/OwnCord/Server/auth"
	"github.com/J3vb/OwnCord/Server/updater"
)

// suite closes the idle keep-alive connections that tests reaching the real
// release host leave on the updater's shared transport. It does so before the
// leak check looks; a goleak.Cleanup would run after it and, by replacing
// goleak's own exit, drop the exit code.
type suite struct{ *testing.M }

func (s suite) Run() int {
	code := s.M.Run()
	updater.CloseIdleConnections()
	return code
}

func TestMain(m *testing.M) {
	// Password hashing dominates this suite's runtime at the production cost
	// of 12; nothing under test depends on hash strength.
	auth.SetCostForTesting(bcrypt.MinCost)
	goleak.VerifyTestMain(suite{m})
}
