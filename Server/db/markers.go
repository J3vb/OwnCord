package db

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"strconv"
)

// MarkerStore is the durable deletion-marker file (data/erasure/markers.sqlite),
// a second SQLite database outside the file a restore overwrites. Every
// account erasure records a marker; on every open the server replays them and
// erases again whatever a restored backup brought back. A marker names its
// subject only through SubjectToken (HMAC-SHA256 under the erasure key), so
// the file identifies nobody without the key.
type MarkerStore struct {
	sqlDB *sql.DB
	key   []byte
	path  string
}

// DeletionMarker is one row of deletion_markers.
type DeletionMarker struct {
	SubjectToken string
	Scope        string
	ChannelID    *int64
	Cutoff       *string
	State        string
	ErasedAt     string
	Replays      int
	LastReplay   *string
	// SweepID names the last retention sweep a messages marker recorded.
	SweepID string
}

const (
	MarkerScopeAccount  = "account"
	MarkerScopeMessages = "messages"
	// MarkerPending is written before the erasure transaction and resolved after:
	// confirmed on commit, discarded when refused. A crash-left pending marker is
	// applied on the next open like a recorded one (ReplayAccounts), because
	// whether the transaction committed cannot be read off a restored database.
	MarkerPending  = "pending"
	MarkerRecorded = "recorded"
)

// Sequence floors the marker file keeps (RaiseSequenceFloor): the AUTOINCREMENT counters of the
// tables whose ids markers name.
const (
	SequenceFloorUsers    = "users"
	SequenceFloorChannels = "channels"
)

// markerSchema is the marker file: deletion_markers, sequence_floors and marker_meta,
// which binds the file to one erasure key.
var markerSchema = []string{`
CREATE TABLE IF NOT EXISTS deletion_markers (
    subject_token TEXT    PRIMARY KEY,
    scope         TEXT    NOT NULL CHECK (scope IN ('account', 'messages')),
    channel_id    INTEGER,
    cutoff        TEXT,
    state         TEXT    NOT NULL DEFAULT 'recorded' CHECK (state IN ('pending', 'recorded')),
    erased_at     TEXT    NOT NULL DEFAULT (datetime('now')),
    replays       INTEGER NOT NULL DEFAULT 0,
    last_replay   TEXT,
    sweep_id      TEXT    NOT NULL DEFAULT ''
);`, `
CREATE TABLE IF NOT EXISTS sequence_floors (
    name TEXT    PRIMARY KEY,
    seq  INTEGER NOT NULL
);`, `
CREATE TABLE IF NOT EXISTS floor_probes (
    name      TEXT PRIMARY KEY,
    probed_at TEXT NOT NULL DEFAULT (datetime('now'))
);`, `
CREATE TABLE IF NOT EXISTS marker_meta (
    name  TEXT PRIMARY KEY,
    value TEXT NOT NULL
);`}

// markerKeyFingerprintName is the marker_meta row binding the file to the erasure key;
// a swapped key would make every token miss and the replay silently erase nothing.
const markerKeyFingerprintName = "erasure-key-fingerprint"

// markerKeyFingerprint names the key without revealing it: hex of
// HMAC-SHA256(key, "owncord-marker-fingerprint"), sharing no preimage with other tokens.
func markerKeyFingerprint(key []byte) string {
	mac := hmac.New(sha256.New, key)
	mac.Write([]byte("owncord-marker-fingerprint"))
	return hex.EncodeToString(mac.Sum(nil))
}

func fingerprintPrefix(fp string) string { return fp[:min(12, len(fp))] }

// ErrMarkerKeyMismatch is the refusal when the marker file records a different erasure
// key than the running one: a replay would erase nothing, so start-up fails until the
// operator restores or blesses the key (docs/security.md).
var ErrMarkerKeyMismatch = errors.New("marker store: the marker file was created under a different erasure key")

// ErrMarkerKeyUnverified is the refusal when a marker file holds markers but no key
// fingerprint: adopting the present key would void every marker if it was regenerated.
var ErrMarkerKeyUnverified = errors.New("marker store: the marker file holds markers but records no erasure key")

// errNoMarkersToAdopt is the ErrMarkerKeyMismatch of a source file that holds no markers: nothing in it
// needs the other key.
var errNoMarkersToAdopt = fmt.Errorf("%w, but holds no markers", ErrMarkerKeyMismatch)

// OpenMarkerStore opens (creating if absent) the marker file with the 32-byte erasure
// key; ":memory:" is for tests.
func OpenMarkerStore(path string, key []byte) (*MarkerStore, error) {
	return openMarkerStore(path, path, key)
}

// openMarkerStore is OpenMarkerStore for a path that may be a scratch copy of source, the file a
// refusal names.
func openMarkerStore(path, source string, key []byte) (*MarkerStore, error) {
	if len(key) != sha256.Size {
		return nil, fmt.Errorf("marker store: key must be %d bytes, got %d", sha256.Size, len(key))
	}
	dsn := path
	if !isMemoryPath(path) {
		if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
			return nil, fmt.Errorf("marker store: creating %s: %w", filepath.Dir(path), err)
		}
		dsn = fileURI(path) + "?_pragma=busy_timeout(5000)&_pragma=journal_mode(WAL)&_pragma=synchronous(FULL)"
	}
	sqlDB, err := sql.Open("sqlite", dsn)
	if err != nil {
		return nil, fmt.Errorf("marker store: open: %w", err)
	}
	sqlDB.SetMaxOpenConns(1)
	for _, ddl := range markerSchema {
		if _, err := sqlDB.Exec(ddl); err != nil {
			_ = sqlDB.Close()
			return nil, fmt.Errorf("marker store: schema: %w", err)
		}
	}
	if err := addMarkerSweepID(sqlDB); err != nil {
		_ = sqlDB.Close()
		return nil, err
	}
	if err := bindMarkerKey(sqlDB, source, markerKeyFingerprint(key), path == source); err != nil {
		_ = sqlDB.Close()
		return nil, err
	}
	return &MarkerStore{sqlDB: sqlDB, key: append([]byte(nil), key...), path: path}, nil
}

// addMarkerSweepID gives a marker file written before sweeps were named its
// sweep_id column, every marker starting with none.
func addMarkerSweepID(sqlDB *sql.DB) error {
	var has int
	if err := sqlDB.QueryRow(`SELECT COUNT(*) FROM pragma_table_info('deletion_markers') WHERE name = 'sweep_id'`).Scan(&has); err != nil {
		return fmt.Errorf("marker store: reading the marker columns: %w", err)
	}
	if has > 0 {
		return nil
	}
	if _, err := sqlDB.Exec(`ALTER TABLE deletion_markers ADD COLUMN sweep_id TEXT NOT NULL DEFAULT ''`); err != nil {
		return fmt.Errorf("marker store: adding the sweep_id column: %w", err)
	}
	return nil
}

// markerFileEscapeHatch is the warning every refusal carries: deleting the file to get past it
// throws away more than the markers.
const markerFileEscapeHatch = "do not delete or move markers.sqlite to get past this: it also carries sequence_floors (without them an erased account's id is handed out again and its innocent new holder is erased by the old marker) and the account markers that keep the first-run setup gate closed against a restore of a pre-owner backup"

// bindMarkerKey holds the file to one erasure key: an empty file adopts it, a file
// with markers must prove it, one without a fingerprint is refused
// (ErrMarkerKeyUnverified). A file whose markers are being taken over and that has none returns
// errNoMarkersToAdopt instead of a logged refusal.
// The statement that overrides a refusal is offered only for the store itself, not for a file whose
// markers are being taken over: that can be the main database or another server's.
func bindMarkerKey(sqlDB *sql.DB, path, fp string, isStore bool) error {
	override := func(stmt string) string {
		if isStore {
			return stmt
		}
		return "not for this file: start with the key it was written under"
	}
	var stored string
	err := sqlDB.QueryRow(`SELECT value FROM marker_meta WHERE name = ?`, markerKeyFingerprintName).Scan(&stored)
	switch {
	case err == nil:
		if hmac.Equal([]byte(stored), []byte(fp)) {
			return nil
		}
		if !isStore {
			var markers int
			if err := sqlDB.QueryRow(`SELECT COUNT(*) FROM deletion_markers`).Scan(&markers); err != nil {
				return fmt.Errorf("marker store: counting markers under another key: %w", err)
			}
			if markers == 0 {
				return errNoMarkersToAdopt
			}
		}
		slog.Error("erasure markers: this marker file was created under a different erasure key, so every marker in it names a subject the running key cannot match; the start-up replay would erase nothing and a restored backup would leave its erased accounts serving. Start with the erasure key this file was written under — or, if the key really was rotated and this one is now the key of record, repoint the file at it with the statement below, run against the marker file (docs/security.md, \"Erasure marker key\")",
			"marker_file", path,
			"file_key_fingerprint", fingerprintPrefix(stored),
			"running_key_fingerprint", fingerprintPrefix(fp),
			"restore_the_original_key", "put the erasure.key whose fingerprint begins "+fingerprintPrefix(stored)+" back at <data-dir>/erasure.key, or point OWNCORD_ERASURE_KEY at it",
			"adopt_this_key_instead", override(fmt.Sprintf("UPDATE marker_meta SET value = '%s' WHERE name = '%s';  -- only if the original key is gone for good: the markers become unmatchable, so a restore can resurrect the accounts they guard", fp, markerKeyFingerprintName)),
			"warning", markerFileEscapeHatch)
		return fmt.Errorf("%w: %s", ErrMarkerKeyMismatch, path)
	case errors.Is(err, sql.ErrNoRows):
		var markers int
		if err := sqlDB.QueryRow(`SELECT COUNT(*) FROM deletion_markers`).Scan(&markers); err != nil {
			return fmt.Errorf("marker store: counting markers for the key fingerprint: %w", err)
		}
		if markers > 0 {
			slog.Error("erasure markers: this marker file holds markers but records no erasure key — it was written before the key was bound to the file — and the running key cannot be proven to be the one those markers were computed under. Adopting it unchecked is the failure this check exists to stop: a key regenerated since would silently become the file's key of record, and every marker would stop matching the account it guards. Confirm this is the original erasure key, then bless the file with the statement below, run against the marker file (docs/security.md, \"Erasure marker key\")",
				"marker_file", path,
				"markers", markers,
				"running_key_fingerprint", fingerprintPrefix(fp),
				"acknowledge", override(fmt.Sprintf("INSERT INTO marker_meta (name, value) VALUES ('%s', '%s');", markerKeyFingerprintName, fp)),
				"warning", markerFileEscapeHatch)
			return fmt.Errorf("%w: %s", ErrMarkerKeyUnverified, path)
		}
		if _, err := sqlDB.Exec(`INSERT INTO marker_meta (name, value) VALUES (?, ?)`, markerKeyFingerprintName, fp); err != nil {
			return fmt.Errorf("marker store: recording the key fingerprint: %w", err)
		}
		return nil
	default:
		return fmt.Errorf("marker store: reading the key fingerprint: %w", err)
	}
}

// Close releases the file.
func (m *MarkerStore) Close() error {
	if m == nil || m.sqlDB == nil {
		return nil
	}
	return m.sqlDB.Close()
}

// Path returns where the markers live.
func (m *MarkerStore) Path() string { return m.path }

// SubjectToken is the unlinkable account name: hex HMAC-SHA256(key, "account:" || user
// id), also audit_log.subject_token.
func (m *MarkerStore) SubjectToken(userID int64) string {
	mac := hmac.New(sha256.New, m.key)
	mac.Write([]byte("account:"))
	mac.Write([]byte(strconv.FormatInt(userID, 10)))
	return hex.EncodeToString(mac.Sum(nil))
}

// RecordPendingAccount writes a pending marker for userID before the erasure
// transaction, with the users sequence floor taken while the subject is still present.
// It returns the token and whether this call created the marker (false for a replay or
// crash retry).
func (m *MarkerStore) RecordPendingAccount(ctx context.Context, userID int64, usersSeq int64) (string, bool, error) {
	token := m.SubjectToken(userID)
	tx, err := m.sqlDB.BeginTx(ctx, nil)
	if err != nil {
		return "", false, fmt.Errorf("marker store: record pending: %w", err)
	}
	defer tx.Rollback()
	res, err := tx.ExecContext(ctx,
		`INSERT OR IGNORE INTO deletion_markers (subject_token, scope, state) VALUES (?, 'account', 'pending')`, token)
	if err != nil {
		return "", false, fmt.Errorf("marker store: record pending: %w", err)
	}
	n, err := res.RowsAffected()
	if err != nil {
		return "", false, fmt.Errorf("marker store: record pending rows: %w", err)
	}
	if err := raiseSequenceFloor(ctx, tx, SequenceFloorUsers, usersSeq); err != nil {
		return "", false, err
	}
	if err := tx.Commit(); err != nil {
		return "", false, fmt.Errorf("marker store: record pending commit: %w", err)
	}
	return token, n == 1, nil
}

// RaiseSequenceFloor records that table's AUTOINCREMENT counter stood at seq when a
// marker was written. A restore rolls sqlite_sequence back, so the next row could take
// an id a marker still names; every open re-applies floors (DB.RaiseSequences) before
// replay. A floor only moves up.
func (m *MarkerStore) RaiseSequenceFloor(ctx context.Context, table string, seq int64) error {
	return raiseSequenceFloor(ctx, m.sqlDB, table, seq)
}

type markerExecer interface {
	ExecContext(ctx context.Context, query string, args ...any) (sql.Result, error)
}

func raiseSequenceFloor(ctx context.Context, x markerExecer, table string, seq int64) error {
	if _, err := x.ExecContext(ctx,
		`INSERT INTO sequence_floors (name, seq) VALUES (?, ?)
		 ON CONFLICT(name) DO UPDATE SET seq = MAX(seq, excluded.seq)`, table, seq); err != nil {
		return fmt.Errorf("marker store: sequence floor %s: %w", table, err)
	}
	return nil
}

// SequenceFloors returns every recorded floor by table name.
func (m *MarkerStore) SequenceFloors(ctx context.Context) (map[string]int64, error) {
	rows, err := m.sqlDB.QueryContext(ctx, `SELECT name, seq FROM sequence_floors`)
	if err != nil {
		return nil, fmt.Errorf("marker store: sequence floors: %w", err)
	}
	defer rows.Close()
	floors := make(map[string]int64)
	for rows.Next() {
		var name string
		var seq int64
		if err := rows.Scan(&name, &seq); err != nil {
			return nil, fmt.Errorf("marker store: scan sequence floor: %w", err)
		}
		floors[name] = seq
	}
	return floors, rows.Err()
}

// SequenceFloorProbeCeiling bounds LocateSequenceFloor's search. Markers name subjects
// by one-way token, so recovery hashes candidates; a marker beyond it is reported, not
// left with a floor that only looks safe.
const SequenceFloorProbeCeiling = 1 << 24

// LocateSequenceFloor recovers the floor a pre-sequence_floors marker file
// never recorded: the highest id its markers name, found by hashing
// candidates (the live counter can be rolled back by a restore). complete is
// false when the probe hit the ceiling, so the floor is only a lower bound.
// table is SequenceFloorUsers (SubjectToken) or SequenceFloorChannels (MessagesToken).
func (m *MarkerStore) LocateSequenceFloor(ctx context.Context, table string, ceiling int64) (highest int64, complete bool, err error) {
	var scope string
	var token func(int64) string
	switch table {
	case SequenceFloorUsers:
		scope, token = MarkerScopeAccount, m.SubjectToken
	case SequenceFloorChannels:
		scope, token = MarkerScopeMessages, m.MessagesToken
	default:
		return 0, false, fmt.Errorf("marker store: no marker scope for sequence floor %q", table)
	}
	markers, err := m.Markers(ctx)
	if err != nil {
		return 0, false, err
	}
	wanted := make(map[string]struct{})
	for _, mk := range markers {
		if mk.Scope == scope {
			wanted[mk.SubjectToken] = struct{}{}
		}
	}
	if len(wanted) == 0 {
		return 0, true, nil
	}
	for id := int64(1); id <= ceiling; id++ {
		if _, ok := wanted[token(id)]; !ok {
			continue
		}
		highest = id
		delete(wanted, token(id))
		if len(wanted) == 0 {
			return highest, true, nil
		}
	}
	return highest, false, nil
}

// FloorProbed reports whether this table's floor is settled: a complete probe
// established it, or an operator acknowledged one (docs/security.md, "Erasure marker
// sequence floors"). A floor row alone is not evidence: a later erasure may have
// written it while an older marker names a higher id.
func (m *MarkerStore) FloorProbed(ctx context.Context, table string) (bool, error) {
	var one int
	err := m.sqlDB.QueryRowContext(ctx, `SELECT 1 FROM floor_probes WHERE name = ?`, table).Scan(&one)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf("marker store: floor probe %s: %w", table, err)
	}
	return true, nil
}

// MarkFloorProbed records that a complete probe established this table's floor.
func (m *MarkerStore) MarkFloorProbed(ctx context.Context, table string) error {
	if _, err := m.sqlDB.ExecContext(ctx,
		`INSERT OR IGNORE INTO floor_probes (name) VALUES (?)`, table); err != nil {
		return fmt.Errorf("marker store: record floor probe %s: %w", table, err)
	}
	return nil
}

// ConfirmAccount marks the subject's marker recorded: the erasure committed.
func (m *MarkerStore) ConfirmAccount(ctx context.Context, token string) error {
	if _, err := m.sqlDB.ExecContext(ctx,
		`UPDATE deletion_markers SET state = 'recorded', erased_at = datetime('now') WHERE subject_token = ? AND state = 'pending'`, token); err != nil {
		return fmt.Errorf("marker store: confirm: %w", err)
	}
	return nil
}

// DiscardPending removes a pending marker whose erasure was refused; never called by a replay.
func (m *MarkerStore) DiscardPending(ctx context.Context, token string) error {
	if _, err := m.sqlDB.ExecContext(ctx,
		`DELETE FROM deletion_markers WHERE subject_token = ? AND state = 'pending'`, token); err != nil {
		return fmt.Errorf("marker store: discard pending: %w", err)
	}
	return nil
}

// UserIDLister lists every users.id; *DB satisfies it.
type UserIDLister interface {
	ListUserIDs(ctx context.Context) ([]int64, error)
}

// ListUserIDs returns every user id, ascending.
func (d *DB) ListUserIDs(ctx context.Context) ([]int64, error) {
	rows, err := d.reader.QueryContext(ctx, `SELECT id FROM users ORDER BY id`)
	if err != nil {
		return nil, fmt.Errorf("ListUserIDs: %w", err)
	}
	defer rows.Close()
	var ids []int64
	for rows.Next() {
		var id int64
		if err := rows.Scan(&id); err != nil {
			return nil, fmt.Errorf("ListUserIDs scan: %w", err)
		}
		ids = append(ids, id)
	}
	return ids, rows.Err()
}

// ErrMarkerKeyMissing is returned by callers that need a marker store and have none.
var ErrMarkerKeyMissing = errors.New("erasure markers unavailable")
