package main

import (
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"github.com/J3vb/OwnCord/Server/admin"
	"github.com/J3vb/OwnCord/Server/config"
)

// restoreKeptNames are entries a filesystem puts at a volume's root that the restore never moves.
var restoreKeptNames = map[string]bool{"lost+found": true, "System Volume Information": true, "$RECYCLE.BIN": true}

// restoreLayout is where the configured server keeps what a full archive replaces: the data folder,
// uploads and the database when either lives outside it, and config.yaml with --with-config.
type restoreLayout struct {
	cfg        *config.Config
	cfgPath    string
	dataDir    string
	dbPath     string // the real database file
	uploadsDir string
	backupDir  string
	withConfig bool
	roots      []*restoreRoot
}

// restoreRoot is one folder whose entries the swap replaces. A whole root swaps every entry it does not
// keep; a partial one only the names it lists (the database files beside other things, config.yaml).
type restoreRoot struct {
	key   string // its name in the journal
	dir   string
	whole bool
	names []string
	keep  map[string]bool
	// keepPrefixes keep every name starting with one of them (the database's lock and floor sidecars).
	keepPrefixes []string
}

func (r *restoreRoot) staging() string { return filepath.Join(r.dir, admin.RestoreStagingDirName) }
func (r *restoreRoot) aside() string   { return filepath.Join(r.dir, admin.RestoreAsideDirName) }

func (r *restoreRoot) kept(name string) bool {
	return r.keep[name] || admin.IsRestoreWorkName(name) || restoreKeptNames[name] ||
		slices.ContainsFunc(r.keepPrefixes, func(p string) bool { return strings.HasPrefix(name, p) })
}

func absResolved(p string) (string, error) {
	abs, err := filepath.Abs(p)
	if err != nil {
		return "", fmt.Errorf("resolving %s: %w", p, err)
	}
	// A path that does not exist yet resolves through its nearest existing parent, so it compares equal
	// with resolved paths beside it (links, and Windows short names such as RUNNER~1).
	missing := ""
	for cur := abs; ; {
		if real, err := filepath.EvalSymlinks(cur); err == nil {
			return filepath.Join(real, missing), nil
		}
		parent := filepath.Dir(cur)
		if parent == cur {
			return abs, nil
		}
		missing = filepath.Join(filepath.Base(cur), missing)
		cur = parent
	}
}

func within(p, root string) bool {
	return p == root || strings.HasPrefix(p, root+string(filepath.Separator))
}

// restorePaths resolves where cfg keeps the data folder, the database, uploads and backups, without
// creating anything.
func restorePaths(cfg *config.Config, dbPath string) (dataDir, realDB, uploadsDir, backupDir string, err error) {
	dataDir = cfg.Server.DataDir
	if dataDir == "" {
		dataDir = "data"
	}
	uploads := cfg.Upload.StorageDir
	if uploads == "" {
		uploads = filepath.Join(dataDir, "uploads")
	}
	out := [4]string{}
	for i, src := range [4]string{dataDir, dbPath, uploads, admin.ResolveBackupDir(cfg.Backup.Dir)} {
		if out[i], err = absResolved(src); err != nil {
			return "", "", "", "", fmt.Errorf("resolving %s: %w", src, err)
		}
	}
	return out[0], out[1], out[2], out[3], nil
}

// linkInData names the entry of dataDir through which p is reached when that entry is a link: the swap
// must keep the link and restore what it points at. A link further down is refused, since the swap would
// replace the folder holding it.
func linkInData(dataDir, p string) (string, error) {
	absData, err := filepath.Abs(dataDir)
	if err != nil {
		return "", fmt.Errorf("resolving %s: %w", dataDir, err)
	}
	absP, err := filepath.Abs(p)
	if err != nil {
		return "", fmt.Errorf("resolving %s: %w", p, err)
	}
	rel, err := filepath.Rel(absData, absP)
	if err != nil || rel == "." || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return "", nil //nolint:nilerr // not under the data folder: nothing of it to keep
	}
	cur := absData
	for i, part := range strings.Split(rel, string(filepath.Separator)) {
		cur = filepath.Join(cur, part)
		info, err := os.Lstat(cur)
		if err != nil {
			return "", nil //nolint:nilerr // not there yet: no link to keep
		}
		if info.Mode()&os.ModeSymlink == 0 {
			continue
		}
		if i == 0 {
			return part, nil
		}
		return "", fmt.Errorf("%s is reached through the link %s inside a data sub-folder; restore the archive by hand, or link the top-level folder instead", p, cur)
	}
	return "", nil
}

// dataRootKeepingLinks is the data folder's root, keeping each top-level link through which the
// configuration reaches the database, uploads or backups (and, for the database, its lock and floor
// sidecars beside the link).
func dataRootKeepingLinks(cfg *config.Config, realData, dataDir, dbPath string) (*restoreRoot, error) {
	data := &restoreRoot{key: "data", dir: realData, whole: true, keep: map[string]bool{}}
	uploads := cfg.Upload.StorageDir
	if uploads == "" {
		uploads = filepath.Join(dataDir, "uploads")
	}
	for i, p := range []string{dbPath, uploads, admin.ResolveBackupDir(cfg.Backup.Dir)} {
		name, err := linkInData(dataDir, p)
		if err != nil {
			return nil, err
		}
		if name == "" {
			continue
		}
		data.keep[name] = true
		if i == 0 {
			data.keepPrefixes = append(data.keepPrefixes, name+".")
		}
	}
	return data, nil
}

func newRestoreLayout(cfg *config.Config, cfgPath, dbPath string, withConfig bool) (*restoreLayout, error) {
	dataDir := cfg.Server.DataDir
	if dataDir == "" {
		dataDir = "data"
	}
	if err := os.MkdirAll(dataDir, 0o700); err != nil {
		return nil, fmt.Errorf("creating the data folder %s: %w", dataDir, err)
	}
	l := &restoreLayout{cfg: cfg, cfgPath: cfgPath, withConfig: withConfig}
	var err error
	if l.dataDir, l.dbPath, l.uploadsDir, l.backupDir, err = restorePaths(cfg, dbPath); err != nil {
		return nil, err
	}
	data, err := dataRootKeepingLinks(cfg, l.dataDir, dataDir, dbPath)
	if err != nil {
		return nil, err
	}
	l.roots = []*restoreRoot{data}
	switch {
	case l.backupDir == l.dataDir || within(l.dataDir, l.backupDir):
		return nil, fmt.Errorf("the backup folder %s holds the data folder; a full-archive restore needs them apart", l.backupDir)
	case filepath.Dir(l.backupDir) == l.dataDir:
		data.keep[filepath.Base(l.backupDir)] = true
	case within(l.backupDir, l.dataDir):
		return nil, fmt.Errorf("the backup folder %s is nested inside the data folder; restore the archive by hand, or move backup.dir to data/backups or outside the data folder", l.backupDir)
	}

	dbDir, dbBase := filepath.Dir(l.dbPath), filepath.Base(l.dbPath)
	switch {
	case dbDir == l.dataDir:
		data.keepPrefixes = append(data.keepPrefixes, dbBase+".")
	case within(dbDir, l.dataDir):
		return nil, fmt.Errorf("the database %s is in a sub-folder of the data folder; restore the archive by hand, or keep the database directly in the data folder", l.dbPath)
	default:
		l.roots = append(l.roots, &restoreRoot{key: "database", dir: dbDir, names: []string{dbBase}, keepPrefixes: []string{dbBase + "."}})
	}

	if !within(l.uploadsDir, l.dataDir) {
		if within(l.dataDir, l.uploadsDir) || within(l.backupDir, l.uploadsDir) || within(dbDir, l.uploadsDir) {
			return nil, fmt.Errorf("the uploads folder %s holds the data, database or backup folder; a full-archive restore needs them apart", l.uploadsDir)
		}
		l.roots = append(l.roots, &restoreRoot{key: "uploads", dir: l.uploadsDir, whole: true})
	}

	if err := l.addConfigRoot(data, cfgPath); err != nil {
		return nil, err
	}
	if lock, ok := baseLockFile(cfgPath); ok {
		if err := l.keepLockFile(lock); err != nil {
			return nil, err
		}
	}
	return l, nil
}

// keepLockFile keeps the base path's lock file where it is: when the panel moved the database, the restore
// also holds that file open through the swap (on Windows with no sharing, so it cannot be moved).
func (l *restoreLayout) keepLockFile(path string) error {
	lock, err := absResolved(path)
	if err != nil {
		return err
	}
	dir, name := filepath.Dir(lock), filepath.Base(lock)
	for _, r := range l.roots {
		if !r.whole {
			continue
		}
		if r.dir != dir {
			if within(dir, r.dir) && !r.kept(strings.SplitN(strings.TrimPrefix(dir, r.dir+string(filepath.Separator)), string(filepath.Separator), 2)[0]) {
				if _, err := os.Stat(dir); err == nil {
					return fmt.Errorf("the database's base path lock %s is in a sub-folder of %s; restore the archive by hand, or keep the base path directly in that folder", path, r.dir)
				}
			}
			continue
		}
		if r.keep == nil {
			r.keep = map[string]bool{}
		}
		r.keep[name] = true
	}
	return nil
}

// addConfigRoot adds config.yaml's folder. It is always known, so a later run without --with-config can
// still undo an interrupted one.
func (l *restoreLayout) addConfigRoot(data *restoreRoot, cfgPath string) error {
	cfgAbs, err := absResolved(cfgPath)
	if err != nil {
		return fmt.Errorf("resolving %s: %w", cfgPath, err)
	}
	cfgDir, cfgBase := filepath.Dir(cfgAbs), filepath.Base(cfgAbs)
	if cfgDir == l.dataDir {
		data.keep[cfgBase] = true
	} else if within(cfgDir, l.dataDir) || within(cfgDir, l.uploadsDir) {
		return fmt.Errorf("config.yaml %s is inside a folder the restore replaces; move it next to the data folder first", cfgAbs)
	}
	l.roots = append(l.roots, &restoreRoot{key: "config", dir: cfgDir, names: []string{cfgBase}})
	return nil
}

func (l *restoreLayout) root(key string) *restoreRoot {
	for _, r := range l.roots {
		if r.key == key {
			return r
		}
	}
	return nil
}

// dbRoot is the root holding the database file.
func (l *restoreLayout) dbRoot() *restoreRoot {
	if r := l.root("database"); r != nil {
		return r
	}
	return l.root("data")
}

// checkSource refuses an archive that lies among the files the restore moves away and deletes.
func (l *restoreLayout) checkSource(source string) error {
	real, err := absResolved(source)
	if err != nil {
		return fmt.Errorf("resolving %s: %w", source, err)
	}
	inBackups := within(real, l.backupDir)
	for _, r := range l.roots {
		if r.whole && within(real, r.dir) && !inBackups {
			return fmt.Errorf("%s is inside %s, which the restore replaces; move it to the backup folder or elsewhere first", source, r.dir)
		}
	}
	return nil
}

// recoverInterrupted undoes a swap a previous run left part way, putting every moved entry back. It
// reports whether config.yaml was among them: the configuration this run loaded is then stale.
func (l *restoreLayout) recoverInterrupted() (configBack bool, err error) {
	if admin.ArchiveRestoreInterrupted(l.dataDir) == nil {
		return false, nil
	}
	j, err := readRestoreJournal(l.dataDir)
	if err != nil {
		return false, err
	}
	if err := l.rollback(j); err != nil {
		return false, fmt.Errorf("putting back the files of the interrupted restore of %s: %w", j.Archive, err)
	}
	fmt.Fprintf(os.Stderr, "the interrupted restore of %s was undone: the files from before it are back\n", j.Archive)
	return slices.ContainsFunc(j.Roots, func(r restoreJournalRoot) bool { return r.Root == "config" }), nil
}

// checkNoStrayAside refuses when an aside folder holds files and no journal names them: they can only be
// files a person put back by hand part way, and clearing the working folders would delete them.
func (l *restoreLayout) checkNoStrayAside() error {
	for _, r := range l.roots {
		entries, err := os.ReadDir(r.aside())
		if err == nil && len(entries) > 0 {
			return fmt.Errorf("%s holds files from an earlier restore and no journal names them. If that restore finished (it printed \"restored ... from ...\"), they are the files from before it and the folder can be deleted; if you were putting files back by hand, finish that first. Then run this again", r.aside())
		}
	}
	return nil
}

// clearLeftovers removes working folders a finished or abandoned run left; with no journal they hold
// nothing the server needs (a pre-restore archive was taken before any live file moved).
func (l *restoreLayout) clearLeftovers() { clearWorkFolders(l.roots) }

func clearWorkFolders(roots []*restoreRoot) {
	for _, r := range roots {
		for _, dir := range []string{r.staging(), r.aside()} {
			if _, err := os.Lstat(dir); err == nil {
				if err := os.RemoveAll(dir); err != nil {
					fmt.Fprintf(os.Stderr, "warning: could not remove the leftover %s: %v\n", dir, err)
				}
			}
		}
	}
}

func (l *restoreLayout) discardStaging() {
	for _, r := range l.roots {
		_ = os.RemoveAll(r.staging())
	}
}
