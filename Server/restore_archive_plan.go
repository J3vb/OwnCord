package main

import (
	"archive/zip"
	"bytes"
	"fmt"
	"io"
	"os"
	"path"
	"path/filepath"
	"strings"

	"github.com/J3vb/OwnCord/Server/admin"
)

// maxArchiveConfigBytes bounds the archive's config.yaml read for comparison.
const maxArchiveConfigBytes = 1 << 20

// archivePlan is what checkArchive found.
type archivePlan struct {
	files      int
	bytes      uint64
	dbEntry    string // the database's entry name
	config     *zip.File
	needByRoot map[string]uint64
	extraRoots []string
}

func (p *archivePlan) extraRootsNote(l *restoreLayout) string {
	parts := make([]string, 0, len(p.extraRoots))
	for _, key := range p.extraRoots {
		parts = append(parts, l.root(key).dir)
	}
	if len(parts) == 0 {
		return ""
	}
	return " (and " + strings.Join(parts, ", ") + ")"
}

func (p *archivePlan) configNote(l *restoreLayout) string {
	switch {
	case p.config == nil:
		return "The archive holds no config.yaml."
	case l.withConfig:
		return "config.yaml is replaced by the archive's (--with-config)."
	default:
		return "config.yaml is left as it is; add --with-config to replace it too."
	}
}

// checkArchive validates the archive's layout before anything is unpacked: only data/ and config.yaml, no
// path that climbs out or names the restore's own working files, only plain files and folders, no name
// twice, and the database present.
func checkArchive(zr *zip.Reader, l *restoreLayout) (*archivePlan, error) {
	plan := &archivePlan{needByRoot: map[string]uint64{}}
	seen := map[string]bool{}
	hasDB := map[string]bool{}
	for _, f := range zr.File {
		name, isDir, err := checkEntryName(f)
		if err != nil {
			return nil, err
		}
		lower := strings.ToLower(name)
		if seen[lower] {
			return nil, fmt.Errorf("the entry %q appears twice", f.Name)
		}
		seen[lower] = true
		switch {
		case name == "config.yaml" && !isDir:
			plan.config = f
			continue
		case name == "data" && isDir:
			continue
		case !strings.HasPrefix(name, "data/"):
			return nil, fmt.Errorf("the entry %q is outside data/ and config.yaml; this is not an archive the server wrote", f.Name)
		}
		rel := strings.TrimPrefix(name, "data/")
		if admin.IsRestoreWorkName(strings.SplitN(rel, "/", 2)[0]) {
			return nil, fmt.Errorf("the entry %q uses a name the restore keeps for its own working files", f.Name)
		}
		if isDir {
			continue
		}
		hasDB[rel] = true
		plan.files++
		plan.bytes += f.UncompressedSize64
	}
	if err := plan.place(zr, l, hasDB); err != nil {
		return nil, err
	}
	return plan, nil
}

// checkEntryName refuses an entry whose name is not a clean relative path or that is neither a plain
// file nor a folder.
func checkEntryName(f *zip.File) (name string, isDir bool, err error) {
	name = strings.TrimSuffix(f.Name, "/")
	isDir = strings.HasSuffix(f.Name, "/") || f.FileInfo().IsDir()
	if name == "" || strings.ContainsAny(name, "\\:\x00") || path.IsAbs(name) || path.Clean(name) != name {
		return "", false, fmt.Errorf("the entry %q is not a plain relative path; this is not an archive the server wrote", f.Name)
	}
	for el := range strings.SplitSeq(name, "/") {
		if el == ".." || el == "." {
			return "", false, fmt.Errorf("the entry %q climbs out of the archive", f.Name)
		}
	}
	if !isDir && !f.Mode().IsRegular() {
		return "", false, fmt.Errorf("the entry %q is not a plain file (links and devices are never restored)", f.Name)
	}
	return name, isDir, nil
}

// place picks the database entry and sizes what each root receives.
func (p *archivePlan) place(zr *zip.Reader, l *restoreLayout, hasDB map[string]bool) error {
	for _, candidate := range archiveDBCandidates(l) {
		if hasDB[candidate] {
			p.dbEntry = candidate
			break
		}
	}
	if p.dbEntry == "" {
		return fmt.Errorf("the archive has no database (data/%s); this is not a full archive the server wrote", archiveDBCandidates(l)[0])
	}
	for _, f := range zr.File {
		if key, ok := l.targetRoot(f.Name, p.dbEntry); ok && !strings.HasSuffix(f.Name, "/") {
			p.needByRoot[key] += f.UncompressedSize64
		}
	}
	for _, r := range l.roots[1:] {
		if r.key == "database" || r.key == "uploads" {
			p.extraRoots = append(p.extraRoots, r.key)
		}
	}
	return nil
}

// archiveDBCandidates are the entries under data/ that hold the database, most specific first.
func archiveDBCandidates(l *restoreLayout) []string {
	conventional := strings.TrimPrefix(admin.ArchiveDatabaseEntry, "data/")
	if l.root("database") != nil {
		return []string{conventional}
	}
	if base := filepath.Base(l.dbPath); base != conventional {
		return []string{base, conventional}
	}
	return []string{conventional}
}

// targetRoot names the root an archive entry unpacks into; false for one that is not unpacked.
func (l *restoreLayout) targetRoot(name, dbEntry string) (string, bool) {
	dst, root := l.target(name, dbEntry)
	return root, dst != ""
}

// target maps an archive entry to where it is unpacked: under the staging folder of the root it belongs
// to. The database and its floor sidecars go beside each other in the database's root; its -wal and
// -shm never (a snapshot has none). config.yaml is unpacked only with --with-config. "" skips the entry.
func (l *restoreLayout) target(name, dbEntry string) (dst, root string) {
	name = strings.TrimSuffix(name, "/")
	if name == "config.yaml" {
		if !l.withConfig {
			return "", ""
		}
		r := l.root("config")
		return filepath.Join(r.staging(), r.names[0]), r.key
	}
	rel, ok := strings.CutPrefix(name, "data/")
	if !ok {
		return "", ""
	}
	dbRoot := l.dbRoot()
	dbBase := filepath.Base(l.dbPath)
	switch {
	case rel == dbEntry:
		return filepath.Join(dbRoot.staging(), dbBase), dbRoot.key
	case strings.HasPrefix(rel, dbEntry+"-"):
		return "", ""
	case strings.HasPrefix(rel, dbEntry+"."):
		return filepath.Join(dbRoot.staging(), filepath.Base(dbBase+strings.TrimPrefix(rel, dbEntry))), dbRoot.key
	}
	if up := l.root("uploads"); up != nil {
		if rest, ok := strings.CutPrefix(rel, "uploads"); ok && (rest == "" || rest[0] == '/') {
			return filepath.Join(up.staging(), entryPath(strings.TrimPrefix(rest, "/"))), up.key
		}
	}
	data := l.root("data")
	return filepath.Join(data.staging(), entryPath(rel)), data.key
}

// entryPath turns a checked slash-separated entry name into a relative path, element by element, so no
// element can carry a separator (checkArchive has already refused "..", "." and absolute names).
func entryPath(rel string) string {
	if rel == "" {
		return ""
	}
	parts := strings.Split(rel, "/")
	for i, el := range parts {
		parts[i] = filepath.Base(el)
	}
	return filepath.Join(parts...)
}

// unpack writes every entry the restore uses into its root's staging folder, each file synced, owner-only,
// with the archive's modification time.
func (l *restoreLayout) unpack(zr *zip.Reader, plan *archivePlan) error {
	for _, r := range l.roots {
		if r.key == "config" && !l.withConfig {
			continue
		}
		if err := os.MkdirAll(r.staging(), 0o700); err != nil {
			return fmt.Errorf("creating %s: %w", r.staging(), err)
		}
	}
	for _, f := range zr.File {
		// checkArchive refused any name that climbs; these keep every write inside its staging folder
		// whatever a later change to it or to target does.
		name := f.Name
		if !filepath.IsLocal(name) {
			return fmt.Errorf("the entry %q is not a local path", name)
		}
		dst, key := l.target(name, plan.dbEntry)
		if dst == "" {
			continue
		}
		staging := filepath.Clean(l.root(key).staging())
		if dst = filepath.Clean(dst); dst != staging && !strings.HasPrefix(dst, staging+string(filepath.Separator)) {
			return fmt.Errorf("the entry %q would be written outside %s", f.Name, staging)
		}
		if strings.HasSuffix(f.Name, "/") || f.FileInfo().IsDir() {
			if err := os.MkdirAll(dst, 0o700); err != nil {
				return fmt.Errorf("creating %s: %w", dst, err)
			}
			continue
		}
		if err := unpackFile(f, dst); err != nil {
			return err
		}
	}
	return nil
}

func unpackFile(f *zip.File, dst string) error {
	if err := os.MkdirAll(filepath.Dir(dst), 0o700); err != nil {
		return fmt.Errorf("creating %s: %w", filepath.Dir(dst), err)
	}
	in, err := f.Open()
	if err != nil {
		return fmt.Errorf("reading %s: %w", f.Name, err)
	}
	defer in.Close()                                                       //nolint:errcheck
	out, err := os.OpenFile(dst, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600) //nolint:gosec // G304: a path under the restore's own staging folder
	if err != nil {
		return fmt.Errorf("creating %s: %w", dst, err)
	}
	n, err := io.Copy(out, io.LimitReader(in, int64(f.UncompressedSize64)+1)) //nolint:gosec // G115: a zip size fits an int64
	if err == nil && uint64(n) != f.UncompressedSize64 {                      //nolint:gosec // G115: n is never negative
		err = fmt.Errorf("its size does not match the archive's record (%d bytes, %d recorded)", n, f.UncompressedSize64)
	}
	if err == nil {
		err = out.Sync()
	}
	if closeErr := out.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return fmt.Errorf("unpacking %s: %w", f.Name, err)
	}
	if mod := f.Modified; !mod.IsZero() {
		_ = os.Chtimes(dst, mod, mod)
	}
	return nil
}

// configDiffers reports whether the archive's config.yaml differs from the live one.
func configDiffers(f *zip.File, cfgPath string) (bool, error) {
	in, err := f.Open()
	if err != nil {
		return false, err
	}
	defer in.Close() //nolint:errcheck
	archived, err := io.ReadAll(io.LimitReader(in, maxArchiveConfigBytes))
	if err != nil {
		return false, err
	}
	live, err := os.ReadFile(cfgPath) //nolint:gosec // G304: the configured config.yaml
	if err != nil {
		return true, nil //nolint:nilerr // an unreadable live config differs from any archived one
	}
	return !bytes.Equal(archived, live), nil
}
