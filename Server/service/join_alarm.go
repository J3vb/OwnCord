package service

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"strconv"
	"strings"
	"time"

	"github.com/J3vb/OwnCord/Server/db"
	"github.com/J3vb/OwnCord/Server/syncutil"
)

// The join alarm counts new accounts (a sign-up that gets a session, an application recorded in approval
// mode; an admin's own approvals do not count) in a sliding
// window held in memory, and tells online staff once when the count reaches the line. A restart forgets the
// window, which at worst delays one alarm.

// Join alarm settings keys and defaults. A count of 0 turns the alarm off.
const (
	JoinAlarmCountKey        = "join_alarm_count"
	JoinAlarmMinutesKey      = "join_alarm_minutes"
	JoinAlarmAutoLockdownKey = "join_alarm_auto_lockdown"

	JoinAlarmDefaultCount   = 10
	JoinAlarmDefaultMinutes = 5
	JoinAlarmMaxCount       = 1000
	JoinAlarmMaxMinutes     = 60
)

// joinAlarmRecordTimeout bounds the work Record does on the sign-up's request after the account committed.
const joinAlarmRecordTimeout = 5 * time.Second

// JoinAlarmEvent is one raised alarm: Count accounts joined within Minutes. Lockdown is true when the alarm
// switched an automatic lockdown on.
type JoinAlarmEvent struct {
	Count    int
	Minutes  int
	Lockdown bool
}

type joinAlarmStore interface {
	settingGetter
	db.Auditor
}

// JoinAlarm is the sliding join window. Record is safe for concurrent use.
type JoinAlarm struct {
	st       joinAlarmStore
	lockdown *LockdownService
	now      func() time.Time
	// notify delivers a raised alarm to staff; installed once at wiring, before any request. It must not
	// block: the hub send is non-blocking and push hands its work to a background group.
	notify func(ctx context.Context, ev JoinAlarmEvent)

	mu syncutil.Mutex
	// joins holds the join times inside the window, oldest first, at most the alarm count; guarded by mu.
	joins []time.Time
	// raisedAt is when the last alarm was raised; zero when never. Guarded by mu.
	raisedAt time.Time
}

// NewJoinAlarm creates the alarm; lockdown may be nil (no automatic lockdown).
func NewJoinAlarm(st joinAlarmStore, lockdown *LockdownService) *JoinAlarm {
	return &JoinAlarm{st: st, lockdown: lockdown, now: time.Now}
}

// SetNotifier installs the staff delivery; call it before serving. nil delivers nothing.
func (j *JoinAlarm) SetNotifier(fn func(ctx context.Context, ev JoinAlarmEvent)) {
	j.notify = fn
}

// joinAlarmConfig is the alarm's settings as read now.
type joinAlarmConfig struct {
	count        int
	window       time.Duration
	autoLockdown bool
}

// joinAlarmIntSetting reads one numeric alarm setting: missing, blank or out of range reads as def.
func joinAlarmIntSetting(ctx context.Context, st settingGetter, key string, def, lo, hi int) int {
	v, err := st.GetSetting(ctx, key)
	if err != nil {
		if !errors.Is(err, db.ErrNotFound) {
			slog.Warn("join alarm: reading a setting failed", "key", key, "err", err)
		}
		return def
	}
	n, err := strconv.Atoi(strings.TrimSpace(v))
	if err != nil || n < lo || n > hi {
		return def
	}
	return n
}

// joinAlarmWindow is the configured window length.
func joinAlarmWindow(ctx context.Context, st settingGetter) time.Duration {
	return time.Duration(joinAlarmIntSetting(ctx, st, JoinAlarmMinutesKey, JoinAlarmDefaultMinutes, 1, JoinAlarmMaxMinutes)) * time.Minute
}

func (j *JoinAlarm) config(ctx context.Context) joinAlarmConfig {
	auto, err := getBooleanSetting(ctx, j.st, JoinAlarmAutoLockdownKey, false)
	if err != nil {
		slog.Warn("join alarm: reading a setting failed", "key", JoinAlarmAutoLockdownKey, "err", err)
		auto = false
	}
	return joinAlarmConfig{
		count:        joinAlarmIntSetting(ctx, j.st, JoinAlarmCountKey, JoinAlarmDefaultCount, 0, JoinAlarmMaxCount),
		window:       joinAlarmWindow(ctx, j.st),
		autoLockdown: auto,
	}
}

// Record counts one new account. When the window reaches the configured count and no alarm was raised
// within the last window, it raises one: an audit row, the staff notice and, when enabled, an automatic
// lockdown. Never fails the caller; it runs after the account committed.
func (j *JoinAlarm) Record(ctx context.Context) {
	if j == nil {
		return
	}
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), joinAlarmRecordTimeout)
	defer cancel()
	cfg := j.config(ctx)
	if cfg.count == 0 {
		return
	}
	ev, raised := j.tally(cfg)
	if !raised {
		return
	}
	slog.Warn("join alarm raised", "count", ev.Count, "minutes", ev.Minutes)
	db.WriteAudit(ctx, j.st, 0, "join_alarm", "setting", 0,
		fmt.Sprintf("%d new members in %d minutes", ev.Count, ev.Minutes))
	if cfg.autoLockdown && j.lockdown != nil {
		locked, err := j.lockdown.AutoLock(ctx)
		if err != nil {
			slog.Error("join alarm: automatic lockdown failed", "err", err)
		}
		ev.Lockdown = locked
	}
	if j.notify != nil {
		j.notify(ctx, ev)
	}
}

// tally adds one join at now and reports whether that raises an alarm.
func (j *JoinAlarm) tally(cfg joinAlarmConfig) (JoinAlarmEvent, bool) {
	j.mu.Lock()
	defer j.mu.Unlock()
	now := j.now() // read under the lock, so joins stay oldest-first for the prune below
	cut := 0
	for cut < len(j.joins) && now.Sub(j.joins[cut]) >= cfg.window {
		cut++
	}
	j.joins = append(j.joins[cut:], now)
	if over := len(j.joins) - cfg.count; over > 0 {
		j.joins = j.joins[over:]
	}
	if len(j.joins) < cfg.count {
		return JoinAlarmEvent{}, false
	}
	if !j.raisedAt.IsZero() && now.Sub(j.raisedAt) < cfg.window {
		return JoinAlarmEvent{}, false
	}
	j.raisedAt = now
	return JoinAlarmEvent{Count: len(j.joins), Minutes: int(cfg.window / time.Minute)}, true
}

// Reset empties the window, after an admin turned lockdown off: the joins that raised the last alarm do not
// count toward the next.
func (j *JoinAlarm) Reset() {
	if j == nil {
		return
	}
	j.mu.Lock()
	defer j.mu.Unlock()
	j.joins = nil
}

// normalizeJoinAlarmSetting validates one of the alarm's settings for the admin PATCH.
func normalizeJoinAlarmSetting(key, value string) (string, error) {
	switch key {
	case JoinAlarmAutoLockdownKey:
		parsed, err := parseSettingsPatchBool(value)
		if err != nil {
			return "", fmt.Errorf("%s: %w", key, err)
		}
		return strconv.FormatBool(parsed), nil
	case JoinAlarmCountKey:
		n, err := strconv.Atoi(strings.TrimSpace(value))
		if err != nil || n < 0 || n > JoinAlarmMaxCount {
			return "", fmt.Errorf("%s: must be 0 (off) to %d", key, JoinAlarmMaxCount)
		}
		if n == 1 {
			return "", fmt.Errorf("%s: must be 0 (off) or at least 2", key)
		}
		return strconv.Itoa(n), nil
	default: // JoinAlarmMinutesKey
		n, err := strconv.Atoi(strings.TrimSpace(value))
		if err != nil || n < 1 || n > JoinAlarmMaxMinutes {
			return "", fmt.Errorf("%s: must be 1 to %d", key, JoinAlarmMaxMinutes)
		}
		return strconv.Itoa(n), nil
	}
}
