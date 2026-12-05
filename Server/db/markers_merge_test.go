package db

import (
	"bytes"
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"
)

// markerFile opens a marker file at dir/markers.sqlite under key and lets fill write to it.
func markerFile(t *testing.T, dir string, key []byte, fill func(m *MarkerStore)) string {
	t.Helper()
	path := filepath.Join(dir, "markers.sqlite")
	m, err := OpenMarkerStore(path, key)
	if err != nil {
		t.Fatalf("OpenMarkerStore: %v", err)
	}
	if fill != nil {
		fill(m)
	}
	if err := m.Close(); err != nil {
		t.Fatal(err)
	}
	return path
}

func openMerged(t *testing.T, path string, key []byte) *MarkerStore {
	t.Helper()
	m, err := OpenMarkerStore(path, key)
	if err != nil {
		t.Fatalf("opening the merged file: %v", err)
	}
	t.Cleanup(func() { _ = m.Close() })
	return m
}

func recordErased(ctx context.Context, t *testing.T, m *MarkerStore, userID, seq int64) {
	t.Helper()
	tok, _, err := m.RecordPendingAccount(ctx, userID, seq)
	if err != nil {
		t.Fatal(err)
	}
	if err := m.ConfirmAccount(ctx, tok); err != nil {
		t.Fatal(err)
	}
}

func markerByToken(t *testing.T, m *MarkerStore, token string) (DeletionMarker, bool) {
	t.Helper()
	all, err := m.Markers(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	for _, mk := range all {
		if mk.SubjectToken == token {
			return mk, true
		}
	}
	return DeletionMarker{}, false
}

// A rollback to an older archive must keep every erasure the live server recorded since, and an
// archive's own markers must survive onto a server whose file lacks them: the merge is a union.
func TestMergeMarkerFiles_KeepsEveryMarkerAndTheHigherFloors(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	key := testMarkerKey(7)
	live := markerFile(t, t.TempDir(), key, func(m *MarkerStore) {
		recordErased(ctx, t, m, 5, 40)
		if err := m.RecordMessagesSweep(ctx, 3, "2026-11-01 00:00:00", 9); err != nil {
			t.Fatal(err)
		}
	})
	archived := markerFile(t, t.TempDir(), key, func(m *MarkerStore) {
		recordErased(ctx, t, m, 2, 12)
		if err := m.RecordMessagesSweep(ctx, 3, "2026-12-01 00:00:00", 30); err != nil {
			t.Fatal(err)
		}
	})
	liveBefore, err := os.ReadFile(live)
	if err != nil {
		t.Fatal(err)
	}

	out := filepath.Join(t.TempDir(), "merged.sqlite")
	got, err := MergeMarkerFilesForRestore(ctx, live, archived, out, key)
	if err != nil || !got.Wrote || got.SkippedLive || got.SkippedArchived {
		t.Fatalf("merge = %+v, %v; want written from both", got, err)
	}
	if after, _ := os.ReadFile(live); !bytes.Equal(after, liveBefore) {
		t.Error("the merge wrote to the live marker file; it must only read it")
	}
	if fileExists(out + "-wal") {
		t.Error("the merged file left a -wal beside it; the restore moves the main file alone")
	}

	m := openMerged(t, out, key)
	for _, id := range []int64{5, 2} {
		if mk, ok := markerByToken(t, m, m.SubjectToken(id)); !ok || mk.State != MarkerRecorded {
			t.Errorf("account %d: marker %+v present=%v, want a recorded marker", id, mk, ok)
		}
	}
	sweep, ok := markerByToken(t, m, m.MessagesToken(3))
	if !ok || sweep.Cutoff == nil || *sweep.Cutoff != "2026-12-01 00:00:00" {
		t.Errorf("channel 3 retention marker = %+v, want the later cutoff", sweep)
	}
	floors, err := m.SequenceFloors(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if floors[SequenceFloorUsers] != 40 || floors[SequenceFloorChannels] != 30 {
		t.Errorf("floors = %v, want the larger of each (users 40, channels 30)", floors)
	}
}

// A floor settled by a probe in one file is not settled after the merge when the other file holds
// markers of that scope it never probed: those may name ids above the settled floor.
func TestMergeMarkerFiles_FloorStaysSettledOnlyWhenEveryInputSettledIt(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	key := testMarkerKey(8)
	live := markerFile(t, t.TempDir(), key, func(m *MarkerStore) {
		recordErased(ctx, t, m, 5, 5)
		if err := m.MarkFloorProbed(ctx, SequenceFloorUsers); err != nil {
			t.Fatal(err)
		}
		if err := m.MarkFloorProbed(ctx, SequenceFloorChannels); err != nil {
			t.Fatal(err)
		}
	})
	archived := markerFile(t, t.TempDir(), key, func(m *MarkerStore) {
		recordErased(ctx, t, m, 9, 9)
	})
	out := filepath.Join(t.TempDir(), "merged.sqlite")
	if _, err := MergeMarkerFilesForRestore(ctx, live, archived, out, key); err != nil {
		t.Fatal(err)
	}
	m := openMerged(t, out, key)
	if probed, err := m.FloorProbed(ctx, SequenceFloorUsers); err != nil || probed {
		t.Errorf("users floor settled = %v (%v); the archive holds unprobed account markers", probed, err)
	}
	if probed, err := m.FloorProbed(ctx, SequenceFloorChannels); err != nil || !probed {
		t.Errorf("channels floor settled = %v (%v); no input holds an unprobed channel marker", probed, err)
	}
}

// A live file under another key that holds markers refuses; one that holds none (a server set up
// fresh before the restore) is left out, so the archive's own markers are what the server gets.
func TestMergeMarkerFiles_ForeignKey(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	key := testMarkerKey(1)
	archived := markerFile(t, t.TempDir(), key, func(m *MarkerStore) { recordErased(ctx, t, m, 2, 2) })

	foreignWithMarkers := markerFile(t, t.TempDir(), testMarkerKey(2), func(m *MarkerStore) { recordErased(ctx, t, m, 3, 3) })
	out := filepath.Join(t.TempDir(), "merged.sqlite")
	if _, err := MergeMarkerFilesForRestore(ctx, foreignWithMarkers, archived, out, key); !errors.Is(err, ErrMarkerKeyMismatch) {
		t.Fatalf("merge with a live file under another key = %v, want ErrMarkerKeyMismatch", err)
	}
	if fileExists(out) || fileExists(out+".live") || fileExists(out+".archived") {
		t.Error("a refused merge left files behind")
	}

	foreignEmpty := markerFile(t, t.TempDir(), testMarkerKey(2), nil)
	got, err := MergeMarkerFilesForRestore(ctx, foreignEmpty, archived, out, key)
	if err != nil || !got.Wrote || !got.SkippedLive {
		t.Fatalf("merge with an empty live file under another key = %+v, %v; want it skipped", got, err)
	}
	m := openMerged(t, out, key)
	if _, ok := markerByToken(t, m, m.SubjectToken(2)); !ok {
		t.Error("the archive's marker is missing after skipping the empty live file")
	}
}

func TestMergeMarkerFiles_OneOrNoInput(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	key := testMarkerKey(4)
	dir := t.TempDir()
	got, err := MergeMarkerFilesForRestore(ctx, filepath.Join(dir, "none"), "", filepath.Join(dir, "out"), key)
	if err != nil || got.Wrote {
		t.Fatalf("merge of nothing = %+v, %v; want nothing written", got, err)
	}
	live := markerFile(t, t.TempDir(), key, func(m *MarkerStore) { recordErased(ctx, t, m, 6, 6) })
	out := filepath.Join(dir, "merged.sqlite")
	if got, err := MergeMarkerFilesForRestore(ctx, live, filepath.Join(dir, "absent"), out, key); err != nil || !got.Wrote {
		t.Fatalf("merge of the live file alone = %+v, %v", got, err)
	}
	m := openMerged(t, out, key)
	if _, ok := markerByToken(t, m, m.SubjectToken(6)); !ok {
		t.Error("the live marker is missing when the archive has no marker file")
	}
}

func TestRaiseWSSeqFloorFromArchive(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	live := filepath.Join(dir, "chatserver.db")
	archived := filepath.Join(dir, "staged", "chatserver.db")
	if err := os.MkdirAll(filepath.Dir(archived), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := RaiseWSSeqFloorFromArchive(live, archived); err != nil {
		t.Fatalf("no archived floor: %v", err)
	}
	if _, ok, _ := readWSSeqFloorFile(live + wsSeqFloorSuffix); ok {
		t.Fatal("a floor was written although the archive recorded none")
	}
	if err := writeWSSeqFloorFile(archived+wsSeqFloorSuffix, 500); err != nil {
		t.Fatal(err)
	}
	if err := writeWSSeqFloorFile(live+wsSeqFloorSuffix, 900); err != nil {
		t.Fatal(err)
	}
	if err := RaiseWSSeqFloorFromArchive(live, archived); err != nil {
		t.Fatal(err)
	}
	if got, _, _ := readWSSeqFloorFile(live + wsSeqFloorSuffix); got != 900 {
		t.Errorf("live floor = %d, want the higher live 900 kept", got)
	}
	if err := writeWSSeqFloorFile(archived+wsSeqFloorSuffix, 1500); err != nil {
		t.Fatal(err)
	}
	if err := RaiseWSSeqFloorFromArchive(live, archived); err != nil {
		t.Fatal(err)
	}
	if got, _, _ := readWSSeqFloorFile(live + wsSeqFloorSuffix); got != 1500 {
		t.Errorf("live floor = %d, want it raised to the archive's 1500", got)
	}
}
