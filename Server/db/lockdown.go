package db

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/J3vb/OwnCord/Server/db/dbgen"
)

// Lockdown settings rows. LockdownUntilKey holds when the lockdown ends as an RFC 3339 UTC time, or
// LockdownIndefinite for one that lasts until an admin turns it off; a missing or blank row is off.
const (
	LockdownUntilKey   = "lockdown_until"
	LockdownReasonKey  = "lockdown_reason"
	LockdownIndefinite = "indefinite"
)

// ErrRegistrationPaused is an account insert refused because a lockdown is on at the moment of the write.
var ErrRegistrationPaused = errors.New("registration paused by lockdown")

// LockdownAt reads a stored lockdown_until value at now. active is false for a blank value and for a time
// already past; indefinite is true for LockdownIndefinite. A value that is neither (a hand-edited row)
// reads as active and indefinite with ok false, so a damaged row keeps new accounts out until an admin
// turns the lockdown off.
func LockdownAt(value string, now time.Time) (active bool, until time.Time, indefinite, ok bool) {
	v := strings.TrimSpace(value)
	switch v {
	case "":
		return false, time.Time{}, false, true
	case LockdownIndefinite:
		return true, time.Time{}, true, true
	}
	t, err := time.Parse(time.RFC3339, v)
	if err != nil {
		return true, time.Time{}, true, false
	}
	return now.Before(t), t, false, true
}

// lockdownGateTx refuses an account insert while a lockdown is on. It runs inside the insert's own
// transaction on the single writer, so a lockdown committed while the password was hashing is seen here.
func lockdownGateTx(ctx context.Context, q *dbgen.Queries) error {
	value, err := q.GetSetting(ctx, LockdownUntilKey)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("read %s: %w", LockdownUntilKey, err)
	}
	if active, _, _, _ := LockdownAt(value, time.Now()); active {
		return ErrRegistrationPaused
	}
	return nil
}
