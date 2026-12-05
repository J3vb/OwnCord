package main

import (
	"fmt"
	"os"
	"path/filepath"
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
	// keepPrefix keeps every name starting with it (the database's lock and floor sidecars).
	keepPrefix string
}

func (r *restoreRoot) staging() string { return filepath.Join(r.dir, admin.RestoreStagingDirName) }
func (r *restoreRoot) aside() string   { return filepath.Join(r.dir, admin.RestoreAsideDirName) }

func (r *restoreRoot) kept(name string) bool {
	return r.keep[name] || admin.IsRestoreWorkName(name) || restoreKeptNames[name] ||
		(r.keepPrefix != "" && strings.HasPrefix(name, r.keepPrefix))
}

func absResolved(p string) (string, error) {
	abs, err := filepath.Abs(p)
	if err != nil {
		return "", err
	}
	if real, err := filepath.EvalSymlinks(abs); err == nil {
		return real, nil
	}
	return abs, nil
}

func within(p, root string) bool {
	return p == root || strings.HasPrefix(p, root+string(filepath.Separator))
}

func newRestoreLayout(cfg *config.Config, cfgPath, dbPath string, withConfig bool) (*restoreLayout, error) {
	dataDir := cfg.Server.DataDir
	if dataDir == "" {
		dataDir = "data"
	}
	if err := os.MkdirAll(dataDir, 0o700); err != nil {
		return nil, fmt.Errorf("creating the data folder %s: %w", dataDir, err)
	}
	uploads := cfg.Upload.StorageDir
	if uploads == "" {
		uploads = filepath.Join(dataDir, "uploads")
	}
	l := &restoreLayout{cfg: cfg, cfgPath: cfgPath, withConfig: withConfig}
	var err error
	for _, p := range []struct {
		dst *string
		src string
	}{{&l.dataDir, dataDir}, {&l.dbPath, dbPath}, {&l.uploadsDir, uploads}, {&l.backupDir, admin.ResolveBackupDir(cfg.Backup.Dir)}} {
		if *p.dst, err = absResolved(p.src); err != nil {
			return nil, fmt.Errorf("resolving %s: %w", p.src, err)
		}
	}

	data := &restoreRoot{key: "data", dir: l.dataDir, whole: true, keep: map[string]bool{}}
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
		data.keepPrefix = dbBase + "."
	case within(dbDir, l.dataDir):
		return nil, fmt.Errorf("the database %s is in a sub-folder of the data folder; restore the archive by hand, or keep the database directly in the data folder", l.dbPath)
	default:
		l.roots = append(l.roots, &restoreRoot{key: "database", dir: dbDir, names: []string{dbBase}, keepPrefix: dbBase + "."})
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
	return l, nil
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

// recoverInterrupted undoes a swap a previous run left part way, putting every moved entry back.
func (l *restoreLayout) recoverInterrupted() error {
	if admin.ArchiveRestoreInterrupted(l.dataDir) == nil {
		return nil
	}
	j, err := readRestoreJournal(l.dataDir)
	if err != nil {
		return err
	}
	if err := l.rollback(j); err != nil {
		return fmt.Errorf("putting back the files of the interrupted restore of %s: %w; nothing else was changed", j.Archive, err)
	}
	fmt.Fprintf(os.Stderr, "the interrupted restore of %s was undone: the files from before it are back\n", j.Archive)
	return nil
}

// clearLeftovers removes working folders a finished or abandoned run left; with no journal they hold
// nothing the server needs (a pre-restore archive was taken before any live file moved).
func (l *restoreLayout) clearLeftovers() {
	for _, r := range l.roots {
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
