package db

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"io"
	"os"
)

// MarkerMergeOutcome says what MergeMarkerFilesForRestore took from its inputs.
type MarkerMergeOutcome struct {
	// Wrote is true when out was written; false when neither input exists.
	Wrote bool
	// SkippedLive and SkippedArchived name an input that was bound to another erasure key but held no
	// markers, so it carried nothing a restore must keep (a freshly installed server, for one).
	SkippedLive, SkippedArchived bool
}

// MergeMarkerFilesForRestore writes out, the marker file a full-archive restore installs: every
// deletion marker, sequence floor and settled floor probe of the live file and of the archived one. A
// rollback to an older archive therefore keeps every erasure and retention sweep recorded since it was
// taken, and an archive restored onto a server that lost its file brings its own back.
//
// Both inputs are read through copies, so live is never written. Each must be bound to key (a file with
// no markers and no key on record adopts it); one under another key, or holding markers with no key
// on record, refuses with ErrMarkerKeyMismatch or ErrMarkerKeyUnverified unless it holds no markers.
// Either path may be missing. out must not exist; it is written without a -wal beside it.
func MergeMarkerFilesForRestore(ctx context.Context, live, archived, out string, key []byte) (MarkerMergeOutcome, error) {
	var outcome MarkerMergeOutcome
	liveStore, skipped, err := openMergeInput(live, out+".live", key)
	if err != nil {
		return outcome, fmt.Errorf("the live marker file %s: %w", live, err)
	}
	outcome.SkippedLive = skipped
	archivedStore, skipped, err := openMergeInput(archived, out+".archived", key)
	if err != nil {
		closeMergeInput(liveStore)
		return outcome, fmt.Errorf("the archive's marker file: %w", err)
	}
	outcome.SkippedArchived = skipped
	defer closeMergeInput(archivedStore)

	base, other := liveStore, archivedStore
	if base == nil {
		base, other = archivedStore, nil
	}
	if base == nil {
		return outcome, nil
	}
	err = mergeMarkerInto(ctx, base, other)
	if err == nil {
		_, err = base.sqlDB.ExecContext(ctx, `PRAGMA journal_mode=DELETE`)
	}
	if closeErr := base.Close(); err == nil && closeErr != nil {
		err = fmt.Errorf("marker merge: closing: %w", closeErr)
	}
	if err == nil {
		err = os.Rename(base.path, out)
	}
	if base == liveStore {
		_ = removeIfPresent(liveStore.path, liveStore.path+"-wal", liveStore.path+"-shm")
	}
	if err != nil {
		return outcome, fmt.Errorf("marker merge: %w", err)
	}
	outcome.Wrote = true
	return outcome, nil
}

// openMergeInput copies src (and its -wal) to tmp and opens the copy as a marker store. A missing src
// yields nil; a copy bound to another key that holds no markers is dropped and reported as skipped.
func openMergeInput(src, tmp string, key []byte) (*MarkerStore, bool, error) {
	if src == "" || !fileExists(src) {
		return nil, false, nil
	}
	if err := removeIfPresent(tmp, tmp+"-wal", tmp+"-shm"); err != nil {
		return nil, false, err
	}
	for _, suffix := range []string{"", "-wal"} {
		if err := copyMarkerFile(src+suffix, tmp+suffix); err != nil {
			_ = removeIfPresent(tmp, tmp+"-wal")
			return nil, false, err
		}
	}
	ms, err := OpenMarkerStore(tmp, key)
	if err == nil {
		return ms, false, nil
	}
	defer func() { _ = removeIfPresent(tmp, tmp+"-wal", tmp+"-shm") }()
	if !errors.Is(err, ErrMarkerKeyMismatch) && !errors.Is(err, ErrMarkerKeyUnverified) {
		return nil, false, err
	}
	if n, countErr := countRawMarkers(tmp); countErr == nil && n == 0 {
		return nil, true, nil
	}
	return nil, false, err
}

func closeMergeInput(ms *MarkerStore) {
	if ms == nil {
		return
	}
	_ = ms.Close()
	_ = removeIfPresent(ms.path, ms.path+"-wal", ms.path+"-shm")
}

// copyMarkerFile copies src to dst; a missing src copies nothing.
func copyMarkerFile(src, dst string) error {
	in, err := os.Open(src) //nolint:gosec // G304: a marker file the restore names
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("marker merge: opening %s: %w", src, err)
	}
	defer in.Close()                                                           //nolint:errcheck
	outFile, err := os.OpenFile(dst, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600) //nolint:gosec // G304: the restore's own work file
	if err != nil {
		return fmt.Errorf("marker merge: creating %s: %w", dst, err)
	}
	if _, err := io.Copy(outFile, in); err != nil {
		_ = outFile.Close()
		return fmt.Errorf("marker merge: copying %s: %w", src, err)
	}
	if err := outFile.Close(); err != nil {
		return fmt.Errorf("marker merge: closing %s: %w", dst, err)
	}
	return nil
}

func countRawMarkers(path string) (int, error) {
	conn, err := sql.Open("sqlite", "file:"+path)
	if err != nil {
		return 0, fmt.Errorf("marker merge: opening %s: %w", path, err)
	}
	defer conn.Close() //nolint:errcheck
	var n int
	if err := conn.QueryRow(`SELECT COUNT(*) FROM deletion_markers`).Scan(&n); err != nil {
		return 0, fmt.Errorf("marker merge: counting markers: %w", err)
	}
	return n, nil
}

// floorProbeScopes pairs each sequence floor with the marker scope whose ids it covers.
var floorProbeScopes = [...]struct{ table, scope string }{
	{SequenceFloorUsers, MarkerScopeAccount},
	{SequenceFloorChannels, MarkerScopeMessages},
}

// mergeMarkerInto folds other's rows into base. A marker in both keeps "recorded" if either has it and
// the later retention cutoff with its sweep id; floors keep the larger. A floor stays settled only when
// every input holding markers of its scope had settled it, since an unsettled input may name ids above
// the other's floor.
func mergeMarkerInto(ctx context.Context, base, other *MarkerStore) error {
	if other == nil {
		return nil
	}
	otherPath := other.path
	if err := other.Close(); err != nil {
		return fmt.Errorf("marker merge: closing the archive's copy: %w", err)
	}
	conn, err := base.sqlDB.Conn(ctx)
	if err != nil {
		return fmt.Errorf("marker merge: %w", err)
	}
	defer conn.Close() //nolint:errcheck
	if _, err := conn.ExecContext(ctx, `ATTACH DATABASE ? AS other`, otherPath); err != nil {
		return fmt.Errorf("marker merge: attaching the archive's copy: %w", err)
	}
	defer func() { _, _ = conn.ExecContext(context.WithoutCancel(ctx), `DETACH DATABASE other`) }()

	settled := make(map[string]bool, len(floorProbeScopes))
	for _, fp := range floorProbeScopes {
		s, err := probeSettledAfterMerge(ctx, conn, fp.table, fp.scope)
		if err != nil {
			return err
		}
		settled[fp.table] = s
	}

	tx, err := conn.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("marker merge: %w", err)
	}
	defer tx.Rollback() //nolint:errcheck
	stmts := []string{
		`INSERT INTO main.deletion_markers (subject_token, scope, channel_id, cutoff, state, erased_at, replays, last_replay, sweep_id)
		 SELECT subject_token, scope, channel_id, cutoff, state, erased_at, replays, last_replay, sweep_id FROM other.deletion_markers WHERE true
		 ON CONFLICT(subject_token) DO UPDATE SET
		   state = CASE WHEN deletion_markers.state = 'recorded' OR excluded.state = 'recorded' THEN 'recorded' ELSE 'pending' END,
		   sweep_id = CASE WHEN COALESCE(excluded.cutoff, '') > COALESCE(deletion_markers.cutoff, '') THEN excluded.sweep_id ELSE deletion_markers.sweep_id END,
		   cutoff = CASE WHEN COALESCE(excluded.cutoff, '') > COALESCE(deletion_markers.cutoff, '') THEN excluded.cutoff ELSE deletion_markers.cutoff END`,
		`INSERT INTO main.sequence_floors (name, seq) SELECT name, seq FROM other.sequence_floors WHERE true
		 ON CONFLICT(name) DO UPDATE SET seq = MAX(sequence_floors.seq, excluded.seq)`,
		`INSERT OR IGNORE INTO main.marker_meta (name, value) SELECT name, value FROM other.marker_meta`,
	}
	for _, stmt := range stmts {
		if _, err := tx.ExecContext(ctx, stmt); err != nil {
			return fmt.Errorf("marker merge: %w", err)
		}
	}
	for _, fp := range floorProbeScopes {
		q := `DELETE FROM main.floor_probes WHERE name = ?`
		if settled[fp.table] {
			q = `INSERT OR IGNORE INTO main.floor_probes (name) VALUES (?)`
		}
		if _, err := tx.ExecContext(ctx, q, fp.table); err != nil {
			return fmt.Errorf("marker merge: floor probe %s: %w", fp.table, err)
		}
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("marker merge: %w", err)
	}
	return nil
}

func probeSettledAfterMerge(ctx context.Context, conn *sql.Conn, table, scope string) (bool, error) {
	var mainHas, otherHas, mainProbe, otherProbe bool
	err := conn.QueryRowContext(ctx, `SELECT
		EXISTS (SELECT 1 FROM main.deletion_markers WHERE scope = ?1),
		EXISTS (SELECT 1 FROM other.deletion_markers WHERE scope = ?1),
		EXISTS (SELECT 1 FROM main.floor_probes WHERE name = ?2),
		EXISTS (SELECT 1 FROM other.floor_probes WHERE name = ?2)`, scope, table).
		Scan(&mainHas, &otherHas, &mainProbe, &otherProbe)
	if err != nil {
		return false, fmt.Errorf("marker merge: reading floor probes: %w", err)
	}
	settled := (mainProbe || otherProbe) && (mainProbe || !mainHas) && (otherProbe || !otherHas)
	return settled, nil
}
