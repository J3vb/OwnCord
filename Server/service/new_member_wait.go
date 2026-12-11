package service

import (
	"context"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"

	"github.com/J3vb/OwnCord/Server/db"
)

// The new-member wait: an account younger than the wait, holding only the default role, cannot post, react,
// start a DM, upload or join voice. It rides the timeout gate (Subject.TimedOut) with its own reason
// (Subject.NewMemberUntil), so every path a timeout refuses refuses it too; no moderation record is written.

// NewMemberWaitKey holds the wait in minutes: 0 is off, blank or missing is automatic (newMemberWaitOpenDefault
// while the registration mode is open, off otherwise).
const NewMemberWaitKey = "new_member_wait_minutes"

// NewMemberWaitMaxMinutes is the longest wait an admin may set (one day).
const NewMemberWaitMaxMinutes = 1440

// newMemberWaitOpenDefault is the automatic wait in open mode.
const newMemberWaitOpenDefault = 5 * time.Minute

// newMemberWaitCacheTTL bounds how long a read of the setting is reused; a settings save drops it at once.
const newMemberWaitCacheTTL = 30 * time.Second

type newMemberWaitEntry struct {
	wait   time.Duration
	readAt time.Time
}

// effectiveNewMemberWait turns the stored value and the registration mode into the wait in force.
func effectiveNewMemberWait(stored string, mode RegistrationMode) time.Duration {
	v := strings.TrimSpace(stored)
	if v == "" {
		if mode == RegistrationOpen {
			return newMemberWaitOpenDefault
		}
		return 0
	}
	n, err := strconv.Atoi(v)
	if err != nil || n < 0 || n > NewMemberWaitMaxMinutes {
		// A hand-edited row: the longest wait, so a damaged value never lets new accounts straight in.
		return NewMemberWaitMaxMinutes * time.Minute
	}
	return time.Duration(n) * time.Minute
}

// normalizeNewMemberWait validates the admin PATCH value: blank (automatic) or 0 to NewMemberWaitMaxMinutes.
func normalizeNewMemberWait(key, value string) (string, error) {
	v := strings.TrimSpace(value)
	if v == "" {
		return "", nil
	}
	n, err := strconv.Atoi(v)
	if err != nil || n < 0 || n > NewMemberWaitMaxMinutes {
		return "", fmt.Errorf("%s: must be blank (automatic) or 0 to %d", key, NewMemberWaitMaxMinutes)
	}
	return strconv.Itoa(n), nil
}

// newMemberWait is the wait in force, read through a short cache.
func (s *PermissionService) newMemberWait(ctx context.Context) (time.Duration, error) {
	now := time.Now()
	if e := s.waitCache.Load(); e != nil && now.Sub(e.readAt) < newMemberWaitCacheTTL {
		return e.wait, nil
	}
	stored, err := s.st.GetSetting(ctx, NewMemberWaitKey)
	if err != nil && !errors.Is(err, db.ErrNotFound) {
		return 0, fmt.Errorf("read %s: %w", NewMemberWaitKey, err)
	}
	mode, err := registrationModeSetting(ctx, s.st)
	if err != nil {
		return 0, fmt.Errorf("read registration mode: %w", err)
	}
	wait := effectiveNewMemberWait(stored, mode)
	s.waitCache.Store(&newMemberWaitEntry{wait: wait, readAt: now})
	return wait, nil
}

// ForgetNewMemberWait drops the cached wait after a save of the wait or the registration mode, and drops
// the permission cache so connected clients are told their new verdicts.
func (s *PermissionService) ForgetNewMemberWait() {
	s.waitCache.Store(nil)
	s.InvalidateAll()
}

// newMemberUntil is when cp's new-member wait ends, or zero when it does not apply or has ended.
func (s *PermissionService) newMemberUntil(ctx context.Context, cp *cachedPerms) (time.Time, error) {
	if !cp.waitCandidate {
		return time.Time{}, nil
	}
	wait, err := s.newMemberWait(ctx)
	if err != nil {
		return time.Time{}, err
	}
	if wait <= 0 {
		return time.Time{}, nil
	}
	until := cp.createdAt.Add(wait)
	if !time.Now().Before(until) {
		return time.Time{}, nil
	}
	return until, nil
}
