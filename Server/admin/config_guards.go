package admin

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/J3vb/OwnCord/Server/clientip"
	"github.com/J3vb/OwnCord/Server/config"
	"github.com/J3vb/OwnCord/Server/httperr"
	"github.com/J3vb/OwnCord/Server/updater"
)

// guardContext is the state the host guards judge: the request (real client address), running options, the
// config the next boot would run with, and the keys the PATCH names.
type guardContext struct {
	r       *http.Request
	opts    SetupOptions
	next    *config.Config
	changes map[string]any
}

func (g guardContext) has(key string) bool {
	_, ok := g.changes[key]
	return ok
}

func (g guardContext) anyOf(keys ...string) bool {
	return slices.ContainsFunc(keys, g.has)
}

// runConfigGuards checks the PATCH's keys against host state the config package cannot see, writing the
// refusal and returning false when a change must not be saved. The lock-out guard runs first (409 LOCKOUT);
// other refusals are 400 naming the key. Guards judge the next-boot configuration, so a null reset falling
// back to a narrower config.yaml value is caught too.
func runConfigGuards(ctx context.Context, w http.ResponseWriter, r *http.Request, opts SetupOptions, next *config.Config, changes map[string]any) bool {
	g := guardContext{r: r, opts: opts, next: next, changes: changes}
	return guardPerimeter(w, g) &&
		guardPort(w, g) &&
		guardTLS(w, g) &&
		guardDataPaths(ctx, w, g) &&
		guardLiveKitBinary(w, g)
}

// guardPerimeter refuses a change that would exclude the caller's own address from the panel. An empty
// allowlist is allowed: it switches the perimeter off.
func guardPerimeter(w http.ResponseWriter, g guardContext) bool {
	if !g.anyOf("server.admin_allowed_cidrs", "server.trusted_proxies") {
		return true
	}
	proxies := clientip.ParseCIDRList(g.next.Server.TrustedProxies)
	ip := clientip.Resolve(g.r, proxies)
	if len(g.next.Server.AdminAllowedCIDRs) > 0 &&
		!clientip.InNets(ip, clientip.ParseCIDRList(g.next.Server.AdminAllowedCIDRs)) {
		writeErr(w, http.StatusConflict, httperr.CodeLockout,
			"this change would exclude your address from the admin panel and lock you out; refusing to save it")
		return false
	}
	return true
}

// guardPort refuses a listen-port change that cannot bind on server.bind_address. In a container the
// published port mapping fixes the port, so any change is refused.
func guardPort(w http.ResponseWriter, g guardContext) bool {
	if !g.has("server.port") || g.next.Server.Port == g.opts.RunningCfg.Server.Port {
		return true
	}
	// A port-only change must still catch the acme/port-80 conflict: guardTLS
	// does not run when the PATCH names no tls.* key.
	if g.next.TLS.Mode == "acme" && g.next.Server.Port == 80 {
		writeErr(w, http.StatusBadRequest, httperr.CodeBadRequest,
			"server.port 80 conflicts with tls.mode acme; the HTTPS listener would occupy the port the ACME challenge needs")
		return false
	}
	if updater.RunningInContainer() {
		writeErr(w, http.StatusBadRequest, httperr.CodeBadRequest,
			"server.port cannot be changed from the panel in a container; the published port mapping fixes it")
		return false
	}
	ln, err := net.Listen("tcp", g.next.Server.ListenAddr(g.next.Server.Port))
	if err != nil {
		writeErr(w, http.StatusBadRequest, httperr.CodeBadRequest,
			"server.port "+strconv.Itoa(g.next.Server.Port)+" is not available on this host")
		return false
	}
	_ = ln.Close()
	return true
}

// guardTLS refuses a TLS change leaving the server unable to serve TLS: the pair, the acme domain and port
// 80.
func guardTLS(w http.ResponseWriter, g guardContext) bool {
	if !g.anyOf("tls.mode", "tls.domain", "tls.cert_file", "tls.key_file") {
		return true
	}
	switch g.next.TLS.Mode {
	case "manual":
		return guardManualTLS(w, g)
	case "acme":
		return guardAcmeTLS(w, g)
	case "self_signed":
		return guardSelfSignedTLS(w, g)
	default:
		return true
	}
}

func guardManualTLS(w http.ResponseWriter, g guardContext) bool {
	if err := manualTLSPairError(g.next.TLS.CertFile, g.next.TLS.KeyFile); err != nil {
		writeErr(w, http.StatusBadRequest, httperr.CodeBadRequest, err.Error())
		return false
	}
	return true
}

var (
	errManualPairNoLoad  = errors.New("tls.cert_file/tls.key_file: the pair does not load")
	errManualPairNoCert  = errors.New("tls.cert_file does not hold a certificate")
	errManualPairExpired = errors.New("tls.cert_file: the certificate is unreadable or expired")
)

// manualTLSPairError reports why a manual-mode pair could not serve TLS at the next boot, or nil.
func manualTLSPairError(certFile, keyFile string) error {
	cert, err := tls.LoadX509KeyPair(certFile, keyFile)
	if err != nil {
		return errManualPairNoLoad
	}
	if len(cert.Certificate) == 0 {
		return errManualPairNoCert
	}
	leaf, err := x509.ParseCertificate(cert.Certificate[0])
	if err != nil || time.Now().After(leaf.NotAfter) {
		return errManualPairExpired
	}
	return nil
}

func guardAcmeTLS(w http.ResponseWriter, g guardContext) bool {
	if g.next.TLS.Domain == "" {
		writeErr(w, http.StatusBadRequest, httperr.CodeBadRequest, "tls.domain must be set for acme mode")
		return false
	}
	if g.next.Server.Port == 80 {
		writeErr(w, http.StatusBadRequest, httperr.CodeBadRequest,
			"server.port must not be 80 in acme mode; the HTTPS listener would occupy the port the ACME challenge needs")
		return false
	}
	// The ACME challenge answers on port 80; probe only when not already in acme mode.
	if g.opts.RunningCfg.TLS.Mode == "acme" {
		return true
	}
	ln, err := net.Listen("tcp", g.next.Server.ListenAddr(80)) //nolint:gosec // G102: probes whether the ACME challenge port is free on the bind address; the listener is closed immediately
	if err != nil {
		writeErr(w, http.StatusBadRequest, httperr.CodeBadRequest, "tls.mode acme needs port 80 free for the ACME challenge")
		return false
	}
	_ = ln.Close()
	return true
}

func guardSelfSignedTLS(w http.ResponseWriter, g guardContext) bool {
	// The boot writes a missing half, so in a container both live under data_dir.
	if containerOutsideDataDir(g, g.next.TLS.CertFile, "tls.cert_file", w) ||
		containerOutsideDataDir(g, g.next.TLS.KeyFile, "tls.key_file", w) {
		return false
	}
	if sameFile(g.next.TLS.CertFile, g.next.TLS.KeyFile) {
		writeErr(w, http.StatusBadRequest, httperr.CodeBadRequest, "tls.cert_file and tls.key_file must be different paths")
		return false
	}
	certInfo, certErr := os.Stat(g.next.TLS.CertFile)
	keyInfo, keyErr := os.Stat(g.next.TLS.KeyFile)
	if certErr == nil && !certInfo.Mode().IsRegular() {
		writeErr(w, http.StatusBadRequest, httperr.CodeBadRequest, "tls.cert_file exists but is not a regular file")
		return false
	}
	if keyErr == nil && !keyInfo.Mode().IsRegular() {
		writeErr(w, http.StatusBadRequest, httperr.CodeBadRequest, "tls.key_file exists but is not a regular file")
		return false
	}
	// When only one half exists, GenerateSelfSigned truncates it in place on
	// the next boot, so that file must be writable now.
	if (certErr == nil) != (keyErr == nil) {
		existing, key := g.next.TLS.CertFile, "tls.cert_file"
		if certErr != nil {
			existing, key = g.next.TLS.KeyFile, "tls.key_file"
		}
		if !fileWritable(existing) {
			writeErr(w, http.StatusBadRequest, httperr.CodeBadRequest, key+": the existing half of the pair is not writable and cannot be regenerated")
			return false
		}
	}
	if certErr == nil && keyErr == nil {
		cert, err := tls.LoadX509KeyPair(g.next.TLS.CertFile, g.next.TLS.KeyFile)
		if err != nil {
			writeErr(w, http.StatusBadRequest, httperr.CodeBadRequest, "tls.cert_file/tls.key_file: the existing pair does not load")
			return false
		}
		if len(cert.Certificate) == 0 {
			writeErr(w, http.StatusBadRequest, httperr.CodeBadRequest, "tls.cert_file does not hold a certificate")
			return false
		}
		leaf, err := x509.ParseCertificate(cert.Certificate[0])
		if err != nil || time.Now().After(leaf.NotAfter) {
			writeErr(w, http.StatusBadRequest, httperr.CodeBadRequest, "tls.cert_file: the certificate is unreadable or expired")
			return false
		}
		return true
	}
	if !dirWritable(filepath.Dir(g.next.TLS.CertFile)) {
		writeErr(w, http.StatusBadRequest, httperr.CodeBadRequest, "tls.cert_file: the certificate directory is not writable")
		return false
	}
	if !dirWritable(filepath.Dir(g.next.TLS.KeyFile)) {
		writeErr(w, http.StatusBadRequest, httperr.CodeBadRequest, "tls.key_file: the key directory is not writable")
		return false
	}
	return true
}

// guardDataPaths checks the host paths a PATCH moves: the database must be an intact OwnCord database,
// directories must exist and be writable, and in a container every written path must live under data_dir.
func guardDataPaths(ctx context.Context, w http.ResponseWriter, g guardContext) bool {
	return guardDatabasePath(ctx, w, g) &&
		guardBackupDir(w, g) &&
		guardStorageDir(w, g) &&
		guardPluginsDir(w, g) &&
		guardPluginsOverlap(w, g) &&
		guardAcmeCacheDir(w, g)
}

func guardBackupDir(w http.ResponseWriter, g guardContext) bool {
	if !g.has("backup.dir") {
		return true
	}
	dir := g.next.Backup.Dir
	if containerOutsideDataDir(g, dir, "backup.dir", w) {
		return false
	}
	if !dirExists(dir) || !dirWritable(dir) {
		writeErr(w, http.StatusBadRequest, httperr.CodeBadRequest, "backup.dir must be an existing writable directory")
		return false
	}
	if sameDirectory(dir, filepath.Dir(nextDatabaseFile(g))) {
		writeErr(w, http.StatusBadRequest, httperr.CodeBadRequest, "backup.dir must not be the folder that holds the database; choose a separate folder")
		return false
	}
	if pathWithin(dir, g.next.Upload.StorageDir) || pathWithin(dir, g.next.Plugins.Directory) {
		writeErr(w, http.StatusBadRequest, httperr.CodeBadRequest, "backup.dir must not live inside the uploads or plugins directory")
		return false
	}
	return true
}

func guardStorageDir(w http.ResponseWriter, g guardContext) bool {
	if !g.has("upload.storage_dir") {
		return true
	}
	dir := g.next.Upload.StorageDir
	if containerOutsideDataDir(g, dir, "upload.storage_dir", w) {
		return false
	}
	if !dirExists(dir) || !dirWritable(dir) {
		writeErr(w, http.StatusBadRequest, httperr.CodeBadRequest, "upload.storage_dir must be an existing writable directory")
		return false
	}
	if !storageDirApartFromServerFiles(w, g, dir) {
		return false
	}
	if dirEmpty(dir) && !dirEmpty(g.opts.RunningCfg.Upload.StorageDir) {
		writeErr(w, http.StatusBadRequest, httperr.CodeBadRequest,
			"upload.storage_dir is empty while the current directory holds files; copy the files first or every attachment returns 404")
		return false
	}
	return true
}

// nextDatabaseFile is the database file the next boot opens: the PATCHed path, else the running one, else
// the default.
func nextDatabaseFile(g guardContext) string {
	dbFile := g.opts.RunningCfg.Database.Path
	if g.has("database.path") {
		dbFile = g.next.Database.Path
	}
	if dbFile == "" {
		dbFile = defaultDatabaseFile()
	}
	return dbFile
}

// storageDirApartFromServerFiles refuses an upload directory that is, or sits above, a folder holding the
// server's own files: the data directory (keys, saved settings), the database's folder and the backup folder.
// The storage page's leftover clean-up deletes unreferenced regular files directly in the upload directory,
// so it must never be one of those folders.
func storageDirApartFromServerFiles(w http.ResponseWriter, g guardContext, dir string) bool {
	holders := []struct{ path, name string }{
		{g.next.Server.DataDir, "server.data_dir"},
		{filepath.Dir(nextDatabaseFile(g)), "the folder that holds the database"},
		{ResolveBackupDir(g.next.Backup.Dir), "backup.dir"},
	}
	for _, h := range holders {
		if h.path == "" {
			continue
		}
		if sameDirectory(dir, h.path) || pathWithin(h.path, dir) {
			writeErr(w, http.StatusBadRequest, httperr.CodeBadRequest,
				"upload.storage_dir must not be "+h.name+" or a folder above it; choose a separate folder, such as uploads inside the data directory")
			return false
		}
	}
	return true
}

func guardPluginsDir(w http.ResponseWriter, g guardContext) bool {
	if !g.has("plugins.directory") {
		return true
	}
	dir := g.next.Plugins.Directory
	if containerOutsideDataDir(g, dir, "plugins.directory", w) {
		return false
	}
	if !dirExists(dir) {
		writeErr(w, http.StatusBadRequest, httperr.CodeBadRequest, "plugins.directory must be an existing directory")
		return false
	}
	return true
}

// guardPluginsOverlap keeps the plugins directory apart from server data. A plugin install replaces
// <plugins.directory>/<name> wholesale, so it must not live inside uploads nor be or hold data_dir, uploads
// or backups.
func guardPluginsOverlap(w http.ResponseWriter, g guardContext) bool {
	if !g.anyOf("plugins.directory", "upload.storage_dir", "backup.dir") {
		return true
	}
	dir := g.next.Plugins.Directory
	if pathWithin(dir, g.next.Upload.StorageDir) {
		writeErr(w, http.StatusBadRequest, httperr.CodeBadRequest, "plugins.directory must not live inside the uploads directory")
		return false
	}
	if pathWithin(g.next.Server.DataDir, dir) || pathWithin(g.next.Upload.StorageDir, dir) || pathWithin(g.next.Backup.Dir, dir) {
		writeErr(w, http.StatusBadRequest, httperr.CodeBadRequest,
			"plugins.directory must not be or contain server.data_dir, upload.storage_dir or backup.dir")
		return false
	}
	return true
}

func guardAcmeCacheDir(w http.ResponseWriter, g guardContext) bool {
	if !g.has("tls.acme_cache_dir") {
		return true
	}
	dir := g.next.TLS.AcmeCacheDir
	if containerOutsideDataDir(g, dir, "tls.acme_cache_dir", w) {
		return false
	}
	if info, err := os.Stat(dir); err == nil {
		if !info.IsDir() {
			writeErr(w, http.StatusBadRequest, httperr.CodeBadRequest, "tls.acme_cache_dir exists but is not a directory")
			return false
		}
		if dirWritable(dir) {
			return true
		}
		writeErr(w, http.StatusBadRequest, httperr.CodeBadRequest, "tls.acme_cache_dir is not writable")
		return false
	}
	if dirWritable(filepath.Dir(dir)) {
		return true
	}
	writeErr(w, http.StatusBadRequest, httperr.CodeBadRequest, "tls.acme_cache_dir does not exist and its parent is not writable")
	return false
}

// guardLiveKitBinary refuses a binary the server could have written itself (upload, plugin, backup):
// voice.livekit_binary is executed, so a stolen owner session must not plant one and run it.
func guardLiveKitBinary(w http.ResponseWriter, g guardContext) bool {
	if !g.has("voice.livekit_binary") {
		return true
	}
	path := g.next.Voice.LiveKitBinaryPath
	if path == "" {
		return true
	}
	info, err := os.Stat(path)
	if err != nil || !info.Mode().IsRegular() {
		writeErr(w, http.StatusBadRequest, httperr.CodeBadRequest, "voice.livekit_binary must name an existing regular file")
		return false
	}
	if !binaryExecutable(info) {
		writeErr(w, http.StatusBadRequest, httperr.CodeBadRequest, "voice.livekit_binary is not executable")
		return false
	}
	if pathWithin(path, g.next.Server.DataDir) || pathWithin(path, g.next.Upload.StorageDir) ||
		pathWithin(path, g.next.Backup.Dir) || pathWithin(path, g.next.Plugins.Directory) {
		writeErr(w, http.StatusBadRequest, httperr.CodeBadRequest, "voice.livekit_binary must not live under the data, uploads, backups or plugins directory")
		return false
	}
	if !binarySafeFromServerUser(path, info) {
		writeErr(w, http.StatusBadRequest, httperr.CodeBadRequest, "voice.livekit_binary must not be owned or writable by the server's own user")
		return false
	}
	return true
}

// containerOutsideDataDir refuses a written path outside data_dir in a container: only data_dir is a volume,
// so the path would vanish when the container is recreated.
func containerOutsideDataDir(g guardContext, path, key string, w http.ResponseWriter) bool {
	if updater.RunningInContainer() && !pathWithin(path, g.next.Server.DataDir) {
		writeErr(w, http.StatusBadRequest, httperr.CodeBadRequest,
			key+": in a container only server.data_dir is a persistent volume; a path outside it would vanish when the container is recreated")
		return true
	}
	return false
}

func dirExists(path string) bool {
	info, err := os.Stat(path)
	return err == nil && info.IsDir()
}

func dirEmpty(path string) bool {
	entries, err := os.ReadDir(path)
	return err == nil && len(entries) == 0
}

// fileWritable reports whether the server's user can open path for writing (what a truncate-in-place
// regeneration needs).
func fileWritable(path string) bool {
	f, err := os.OpenFile(path, os.O_WRONLY, 0) //nolint:gosec // G304: a config path the guard is judging
	if err != nil {
		return false
	}
	_ = f.Close()
	return true
}

// dirWritable probes by creating and removing a temp file, reporting what the server's user can really do.
func dirWritable(dir string) bool {
	f, err := os.CreateTemp(dir, ".owncord-probe-*")
	if err != nil {
		return false
	}
	name := f.Name()
	_ = f.Close()
	_ = os.Remove(name)
	return true
}

// sameFile reports whether two paths name the same file: existing paths compare by identity (catching symlink
// and hardlink aliases); non-existent ones compare case-insensitively on Windows.
func sameFile(a, b string) bool {
	ai, aerr := os.Stat(a)
	bi, berr := os.Stat(b)
	if aerr == nil && berr == nil {
		return os.SameFile(ai, bi)
	}
	if runtime.GOOS == "windows" {
		return strings.EqualFold(filepath.Clean(a), filepath.Clean(b))
	}
	return samePath(a, b)
}

func samePath(a, b string) bool {
	return filepath.Clean(a) == filepath.Clean(b)
}

func pathWithin(child, parent string) bool {
	if child == "" || parent == "" {
		return false
	}
	c, err1 := resolvePath(child)
	p, err2 := resolvePath(parent)
	if err1 != nil || err2 != nil {
		return false
	}
	rel, err := filepath.Rel(p, c)
	if err != nil {
		return false
	}
	return rel == "." || (rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator)))
}
