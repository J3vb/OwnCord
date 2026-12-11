package service

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"slices"
	"time"
	"unicode/utf8"

	"github.com/J3vb/OwnCord/Server/auth"
	"github.com/J3vb/OwnCord/Server/db"
	"github.com/J3vb/OwnCord/Server/syncutil"
)

// A lockdown stops new accounts in every registration mode and makes invite codes unusable, without
// touching the mode itself, so turning it off puts the server back exactly as it was. It is two settings
// rows (db.LockdownUntilKey, db.LockdownReasonKey) and ends by itself at its end time.

// MaxLockdownReasonLen bounds the optional reason in characters (runes).
const MaxLockdownReasonLen = 128

// LockdownMinuteChoices are the lengths an admin may pick; 0 lasts until an admin turns it off.
var LockdownMinuteChoices = []int{0, 30, 60, 360, 1440}

// autoLockdownLength is how long an automatic lockdown from the join alarm lasts.
const autoLockdownLength = time.Hour

// autoLockdownReason is the reason an automatic lockdown carries.
const autoLockdownReason = "Automatic: many new members joined at once"

// ErrRegistrationPaused refuses a sign-up or an invite while a lockdown is on (403 REGISTRATION_PAUSED).
var ErrRegistrationPaused = &authError{ErrForbidden, "this server is not taking new members right now"}

type lockdownStore interface {
	settingGetter
	db.Auditor
	ApplySettings(ctx context.Context, updates map[string]string) error
}

// LockdownState is the lockdown as the client and admin panel read it. Until is the RFC 3339 end time,
// empty when the lockdown is off or lasts until turned off.
type LockdownState struct {
	Active bool   `json:"active"`
	Until  string `json:"until,omitempty"`
	Reason string `json:"reason,omitempty"`
}

// LockdownService reads and switches the lockdown. Set, Clear and AutoLock run one at a time, so an
// automatic lockdown can never land after an admin's "off" that it raced.
type LockdownService struct {
	st  lockdownStore
	now func() time.Time
	mu  syncutil.Mutex
	// autoHeldUntil keeps automatic lockdown off after an admin turns lockdown off, for one join-alarm
	// window; guarded by mu.
	autoHeldUntil time.Time
	// onManualOff is told when an admin turns lockdown off (the join alarm resets its window); set once at
	// wiring, before any request.
	onManualOff func()
}

// NewLockdownService creates a LockdownService.
func NewLockdownService(st lockdownStore) *LockdownService {
	return &LockdownService{st: st, now: time.Now}
}

// OnManualOff installs the callback run after an admin turns lockdown off; call it before serving.
func (s *LockdownService) OnManualOff(fn func()) {
	s.onManualOff = fn
}

// State reads the live lockdown. A store failure is returned; callers that gate on it fail closed.
func (s *LockdownService) State(ctx context.Context) (LockdownState, error) {
	return lockdownState(ctx, s.st, s.now())
}

func lockdownState(ctx context.Context, st settingGetter, now time.Time) (LockdownState, error) {
	value, err := st.GetSetting(ctx, db.LockdownUntilKey)
	if errors.Is(err, db.ErrNotFound) {
		return LockdownState{}, nil
	}
	if err != nil {
		return LockdownState{}, fmt.Errorf("read %s: %w", db.LockdownUntilKey, err)
	}
	active, until, indefinite, ok := db.LockdownAt(value, now)
	if !ok {
		slog.Error("lockdown_until holds an unknown value; treating the server as locked down")
	}
	if !active {
		return LockdownState{}, nil
	}
	state := LockdownState{Active: true}
	if !indefinite {
		state.Until = until.UTC().Format(time.RFC3339)
	}
	reason, err := st.GetSetting(ctx, db.LockdownReasonKey)
	if err != nil && !errors.Is(err, db.ErrNotFound) {
		return LockdownState{}, fmt.Errorf("read %s: %w", db.LockdownReasonKey, err)
	}
	state.Reason = reason
	return state, nil
}

// lockdownGate refuses new accounts while a lockdown is on: ErrRegistrationPaused, or
// ErrRegistrationPolicyUnavailable when the setting cannot be read.
func lockdownGate(ctx context.Context, st settingGetter) error {
	state, err := lockdownState(ctx, st, time.Now())
	if err != nil {
		slog.Error("registration policy: reading lockdown failed", "err", err)
		return ErrRegistrationPolicyUnavailable
	}
	if state.Active {
		return ErrRegistrationPaused
	}
	return nil
}

// NormalizeLockdownReason collapses spaces and requires single-line visible text of at most
// MaxLockdownReasonLen characters; empty is allowed.
func NormalizeLockdownReason(v string) (string, error) {
	if len(v) > MaxLockdownReasonLen*4 {
		return "", fmt.Errorf("reason must be at most %d characters", MaxLockdownReasonLen)
	}
	reason := auth.CollapseSpaces(v)
	if err := auth.ValidateVisibleText(reason); err != nil {
		return "", fmt.Errorf("reason %w", err)
	}
	if utf8.RuneCountInString(reason) > MaxLockdownReasonLen {
		return "", fmt.Errorf("reason must be at most %d characters", MaxLockdownReasonLen)
	}
	return reason, nil
}

// Set turns lockdown on for minutes (one of LockdownMinuteChoices; 0 = until turned off), replacing any
// lockdown already on. Bad input is ErrBadRequest.
func (s *LockdownService) Set(ctx context.Context, actorID int64, minutes int, reason string) (LockdownState, error) {
	if !slices.Contains(LockdownMinuteChoices, minutes) {
		return LockdownState{}, fmt.Errorf("%w: minutes must be one of 0, 30, 60, 360, 1440", ErrBadRequest)
	}
	reason, err := NormalizeLockdownReason(reason)
	if err != nil {
		return LockdownState{}, fmt.Errorf("%w: %w", ErrBadRequest, err)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	until := db.LockdownIndefinite
	length := "until turned off"
	if minutes > 0 {
		until = s.now().Add(time.Duration(minutes) * time.Minute).UTC().Format(time.RFC3339)
		length = (time.Duration(minutes) * time.Minute).String()
	}
	if err := s.st.ApplySettings(ctx, map[string]string{db.LockdownUntilKey: until, db.LockdownReasonKey: reason}); err != nil {
		return LockdownState{}, fmt.Errorf("%w: lockdown on: %w", ErrInternal, err)
	}
	slog.Info("lockdown on", "actor_id", actorID, "minutes", minutes)
	db.WriteAudit(context.WithoutCancel(ctx), s.st, actorID, "lockdown_on", "setting", 0, "lockdown on, "+length)
	return s.readBack(ctx)
}

// Clear turns lockdown off. Turning off a lockdown that is not on writes nothing. Afterwards the join alarm
// starts a fresh window and cannot lock the server again by itself for one window length.
func (s *LockdownService) Clear(ctx context.Context, actorID int64) (LockdownState, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	state, err := lockdownState(ctx, s.st, s.now())
	if err != nil {
		return LockdownState{}, fmt.Errorf("%w: lockdown off: %w", ErrInternal, err)
	}
	if !state.Active {
		return state, nil
	}
	if err := s.st.ApplySettings(ctx, map[string]string{db.LockdownUntilKey: "", db.LockdownReasonKey: ""}); err != nil {
		return LockdownState{}, fmt.Errorf("%w: lockdown off: %w", ErrInternal, err)
	}
	s.autoHeldUntil = s.now().Add(joinAlarmWindow(ctx, s.st))
	slog.Info("lockdown off", "actor_id", actorID)
	db.WriteAudit(context.WithoutCancel(ctx), s.st, actorID, "lockdown_off", "setting", 0, "lockdown off")
	if s.onManualOff != nil {
		s.onManualOff()
	}
	return LockdownState{}, nil
}

// AutoLock is the join alarm's automatic lockdown: on for autoLockdownLength, unless a lockdown is already
// on or an admin turned it off within the last window. Reports whether it switched lockdown on.
func (s *LockdownService) AutoLock(ctx context.Context) (bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := s.now()
	if now.Before(s.autoHeldUntil) {
		return false, nil
	}
	state, err := lockdownState(ctx, s.st, now)
	if err != nil {
		return false, fmt.Errorf("auto lockdown: %w", err)
	}
	if state.Active {
		return false, nil
	}
	until := now.Add(autoLockdownLength).UTC().Format(time.RFC3339)
	if err := s.st.ApplySettings(ctx, map[string]string{db.LockdownUntilKey: until, db.LockdownReasonKey: autoLockdownReason}); err != nil {
		return false, fmt.Errorf("auto lockdown: %w", err)
	}
	slog.Info("lockdown on", "actor_id", 0, "minutes", int(autoLockdownLength/time.Minute))
	db.WriteAudit(context.WithoutCancel(ctx), s.st, 0, "lockdown_on", "setting", 0, "lockdown on, automatic, "+autoLockdownLength.String())
	return true, nil
}

func (s *LockdownService) readBack(ctx context.Context) (LockdownState, error) {
	state, err := s.State(ctx)
	if err != nil {
		return LockdownState{}, fmt.Errorf("%w: lockdown read-back: %w", ErrInternal, err)
	}
	return state, nil
}
