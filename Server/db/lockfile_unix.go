//go:build linux || darwin

package db

import (
	"errors"
	"os"
	"syscall"
)

func tryLockFile(path string) (func(), error) {
	f, err := os.OpenFile(path, os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		return nil, err
	}
	if err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		_ = f.Close()
		if errors.Is(err, syscall.EWOULDBLOCK) || errors.Is(err, syscall.EAGAIN) {
			return nil, ErrAlreadyLocked
		}
		return nil, err
	}
	return func() {
		// Unlock before close is redundant (close releases flock) but keeps
		// the intent explicit. The file itself is left behind on purpose:
		// removing it opens an inode-swap race with a concurrent acquirer,
		// and a leftover zero-byte .lock file is harmless.
		_ = syscall.Flock(int(f.Fd()), syscall.LOCK_UN)
		_ = f.Close()
	}, nil
}
