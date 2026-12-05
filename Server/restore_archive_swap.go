package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"time"

	"github.com/J3vb/OwnCord/Server/admin"
)

// restoreJournal is written to the data folder before the first live entry moves and removed once the
// swap is complete; while it exists the server refuses to start and the next restore run puts every
// entry back. Each root records its folder, so the undo never depends on the config.yaml then on disk.
type restoreJournal struct {
	Archive   string               `json:"archive"`
	StartedAt time.Time            `json:"started_at"`
	Roots     []restoreJournalRoot `json:"roots"`
}

// restoreJournalRoot lists a root's entries moved aside (Out) and moved in from staging (In).
type restoreJournalRoot struct {
	Root string   `json:"root"`
	Dir  string   `json:"dir"`
	Out  []string `json:"out"`
	In   []string `json:"in"`
}

func (j *restoreJournal) hasLiveFiles() bool {
	return slices.ContainsFunc(j.Roots, func(r restoreJournalRoot) bool { return len(r.Out) > 0 })
}

// archiveSwapStepHook runs before each rename of the swap; tests use it to fail or stop one part way.
var archiveSwapStepHook = func(string) error { return nil }

// planSwap lists, per root, the live entries to move aside and the staged entries to move in.
func (l *restoreLayout) planSwap(archive string) (*restoreJournal, error) {
	j := &restoreJournal{Archive: archive, StartedAt: time.Now().UTC()}
	for _, r := range l.roots {
		if r.key == "config" && !l.withConfig {
			continue
		}
		var out, in []string
		if r.whole {
			var err error
			if out, err = entryNames(r.dir, r); err != nil {
				return nil, err
			}
			if in, err = entryNames(r.staging(), r); err != nil {
				return nil, err
			}
		} else {
			for _, name := range r.names {
				if !exists(filepath.Join(r.staging(), name)) {
					continue
				}
				for _, n := range []string{name, name + "-wal", name + "-shm", name + "-journal"} {
					if r.key == "config" && n != name {
						continue
					}
					if exists(filepath.Join(r.dir, n)) {
						out = append(out, n)
					}
				}
				in = append(in, name)
			}
		}
		if len(out) > 0 || len(in) > 0 {
			j.Roots = append(j.Roots, restoreJournalRoot{Root: r.key, Dir: r.dir, Out: out, In: in})
		}
	}
	return j, nil
}

// entryNames lists dir's entries the root does not keep; a missing dir lists none.
func entryNames(dir string, r *restoreRoot) ([]string, error) {
	entries, err := os.ReadDir(dir)
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("listing %s: %w", dir, err)
	}
	var names []string
	for _, e := range entries {
		if !r.kept(e.Name()) {
			names = append(names, e.Name())
		}
	}
	return names, nil
}

func exists(p string) bool {
	_, err := os.Lstat(p)
	return err == nil
}

// swap writes the journal, moves every live entry aside and every staged entry in. A failure puts every
// entry back before it returns, leaving the live files as they were.
func (l *restoreLayout) swap(j *restoreJournal) error {
	if err := writeRestoreJournal(l.dataDir, j); err != nil {
		return fmt.Errorf("could not write the restore journal — nothing was changed: %w", err)
	}
	err := l.moveAll(j)
	if err == nil {
		for _, jr := range j.Roots {
			r := l.root(jr.Root)
			syncFolder(r.dir)
			syncFolder(r.aside())
		}
		return nil
	}
	if rbErr := l.rollback(j); rbErr != nil {
		return fmt.Errorf("the swap failed (%w) and putting the previous files back failed too (%w); run the same command again to retry putting them back", err, rbErr)
	}
	return fmt.Errorf("the swap failed and the previous files were put back: %w", err)
}

func (l *restoreLayout) moveAll(j *restoreJournal) error {
	for _, jr := range j.Roots {
		r := l.root(jr.Root)
		if len(jr.Out) > 0 {
			if err := os.MkdirAll(r.aside(), 0o700); err != nil {
				return fmt.Errorf("creating %s: %w", r.aside(), err)
			}
		}
		for _, name := range jr.Out {
			if err := archiveSwapStepHook("out " + jr.Root + "/" + name); err != nil {
				return err
			}
			if r.key == "config" {
				// Copied, not moved: config.yaml names the data folder, so it is never missing, and the
				// archive's copy replaces it in one rename.
				if err := copyAside(filepath.Join(r.dir, name), filepath.Join(r.aside(), name)); err != nil {
					return err
				}
				continue
			}
			if err := os.Rename(filepath.Join(r.dir, name), filepath.Join(r.aside(), name)); err != nil {
				return fmt.Errorf("moving %s aside (a separately mounted folder cannot be moved; restore by hand then): %w", filepath.Join(r.dir, name), err)
			}
		}
	}
	for _, jr := range j.Roots {
		r := l.root(jr.Root)
		for _, name := range jr.In {
			if err := archiveSwapStepHook("in " + jr.Root + "/" + name); err != nil {
				return err
			}
			if err := os.Rename(filepath.Join(r.staging(), name), filepath.Join(r.dir, name)); err != nil {
				if r.key == "config" {
					return fmt.Errorf("replacing %s with the archive's (a config.yaml mounted on its own, as in Docker, cannot be replaced: leave out --with-config): %w", filepath.Join(r.dir, name), err)
				}
				return fmt.Errorf("moving the restored %s into place: %w", name, err)
			}
		}
	}
	return nil
}

// journalRoots resolves each journal root to the folder it recorded, and checks every one is there
// before anything moves.
func (l *restoreLayout) journalRoots(j *restoreJournal) ([]*restoreRoot, error) {
	roots := make([]*restoreRoot, 0, len(j.Roots))
	for _, jr := range j.Roots {
		r := &restoreRoot{key: jr.Root, dir: jr.Dir}
		if jr.Root == "data" && jr.Dir != l.dataDir {
			return nil, fmt.Errorf("the journal's data folder %s is not %s; put the files back by hand from the %s folders", jr.Dir, l.dataDir, admin.RestoreAsideDirName)
		}
		if info, err := os.Stat(r.dir); err != nil || !info.IsDir() {
			return nil, fmt.Errorf("the journal names the folder %s, which is not there (%w); put the files back by hand from the %s folders", r.dir, errors.Join(err, fs.ErrNotExist), admin.RestoreAsideDirName)
		}
		roots = append(roots, r)
	}
	return roots, nil
}

// rollback puts a journal's roots back as they were before the swap, from any point of it: a moved-in
// entry goes back to staging, then each moved-aside entry returns. An entry back in place and also still
// aside cannot come from an interrupted swap, so it stops there and touches nothing more. It removes the
// journal last.
func (l *restoreLayout) rollback(j *restoreJournal) error {
	roots, err := l.journalRoots(j)
	if err != nil {
		return err
	}
	for i, jr := range j.Roots {
		r := roots[i]
		for _, name := range jr.In {
			if r.key == "config" {
				continue // its aside copy replaces it below in one rename
			}
			live, staged := filepath.Join(r.dir, name), filepath.Join(r.staging(), name)
			if exists(live) && !exists(staged) {
				if err := os.MkdirAll(r.staging(), 0o700); err != nil {
					return fmt.Errorf("creating %s: %w", r.staging(), err)
				}
				if err := os.Rename(live, staged); err != nil {
					return fmt.Errorf("taking the restored %s back out: %w", live, err)
				}
			}
		}
		for _, name := range jr.Out {
			live, aside := filepath.Join(r.dir, name), filepath.Join(r.aside(), name)
			if !exists(aside) {
				continue
			}
			if r.key == "config" && sameBytes(live, aside) {
				// Never replaced (a config.yaml mounted on its own cannot be): renaming over it would fail
				// the same way, and it already holds what the copy does.
				if err := os.Remove(aside); err != nil {
					return fmt.Errorf("removing the copy of %s: %w", live, err)
				}
				continue
			}
			if exists(live) && r.key != "config" {
				return fmt.Errorf("%s is both in place and in %s; compare them and keep one by hand, then delete %s", live, r.aside(), filepath.Join(l.dataDir, admin.RestoreJournalName))
			}
			if err := os.Rename(aside, live); err != nil {
				return fmt.Errorf("putting %s back: %w", live, err)
			}
		}
	}
	if err := removeRestoreJournal(l.dataDir); err != nil {
		return err
	}
	clearWorkFolders(roots)
	l.clearLeftovers()
	return nil
}

// sameBytes reports whether a and b both exist with the same contents.
func sameBytes(a, b string) bool {
	da, errA := os.ReadFile(a) //nolint:gosec // G304: config.yaml, from the restore's layout
	db, errB := os.ReadFile(b) //nolint:gosec // G304: its copy in the restore's aside folder
	return errA == nil && errB == nil && bytes.Equal(da, db)
}

// copyAside copies src to dst through a temporary file, synced, so dst exists only once it is whole.
func copyAside(src, dst string) error {
	data, err := os.ReadFile(src) //nolint:gosec // G304: config.yaml, from the restore's layout
	if err != nil {
		return fmt.Errorf("copying %s aside: %w", src, err)
	}
	tmp := dst + ".tmp"
	f, err := os.OpenFile(tmp, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0o600) //nolint:gosec // G304: the restore's own aside folder
	if err != nil {
		return fmt.Errorf("copying %s aside: %w", src, err)
	}
	_, err = f.Write(data)
	if err == nil {
		err = f.Sync()
	}
	if closeErr := f.Close(); err == nil {
		err = closeErr
	}
	if err == nil {
		err = os.Rename(tmp, dst)
	}
	if err != nil {
		_ = os.Remove(tmp)
		return fmt.Errorf("copying %s aside: %w", src, err)
	}
	return nil
}

func writeRestoreJournal(dataDir string, j *restoreJournal) error {
	data, err := json.Marshal(j)
	if err != nil {
		return fmt.Errorf("encoding the restore journal: %w", err)
	}
	target := filepath.Join(dataDir, admin.RestoreJournalName)
	tmp := target + ".tmp"
	f, err := os.OpenFile(tmp, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0o600) //nolint:gosec // G304: the journal path in the data folder
	if err != nil {
		return fmt.Errorf("creating the restore journal: %w", err)
	}
	_, err = f.Write(data)
	if err == nil {
		err = f.Sync()
	}
	if closeErr := f.Close(); err == nil {
		err = closeErr
	}
	if err == nil {
		err = os.Rename(tmp, target)
	}
	if err != nil {
		_ = os.Remove(tmp)
		return fmt.Errorf("writing the restore journal: %w", err)
	}
	syncFolder(dataDir)
	return nil
}

func readRestoreJournal(dataDir string) (*restoreJournal, error) {
	target := filepath.Join(dataDir, admin.RestoreJournalName)
	data, err := os.ReadFile(target) //nolint:gosec // G304: the journal path in the data folder
	if err != nil {
		return nil, fmt.Errorf("reading the restore journal %s: %w", target, err)
	}
	var j restoreJournal
	if err := json.Unmarshal(data, &j); err != nil {
		return nil, fmt.Errorf("the restore journal %s is damaged (%w); put the files back by hand from the %s folders, then delete it", target, err, admin.RestoreAsideDirName)
	}
	for _, r := range j.Roots {
		if !filepath.IsAbs(r.Dir) || filepath.Clean(r.Dir) != r.Dir {
			return nil, fmt.Errorf("the restore journal %s names the folder %q, which is not one it could have recorded; put the files back by hand, then delete it", target, r.Dir)
		}
		for _, name := range slices.Concat(r.Out, r.In) {
			if name == "" || name == "." || name == ".." || filepath.Base(name) != name || admin.IsRestoreWorkName(name) {
				return nil, fmt.Errorf("the restore journal %s names %q, which is not an entry it could have moved; put the files back by hand, then delete it", target, name)
			}
		}
	}
	return &j, nil
}

func removeRestoreJournal(dataDir string) error {
	target := filepath.Join(dataDir, admin.RestoreJournalName)
	if err := os.Remove(target); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return fmt.Errorf("could not remove the restore journal %s: %w", target, err)
	}
	syncFolder(dataDir)
	return nil
}

// syncFolder flushes a folder's renames to disk. Best effort: some systems (Windows) cannot sync a folder.
func syncFolder(dir string) {
	d, err := os.Open(dir) //nolint:gosec // G304: a folder of the restore's own layout
	if err != nil {
		return
	}
	_ = d.Sync()
	_ = d.Close()
}
