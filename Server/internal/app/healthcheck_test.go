package app

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"fmt"
	"math/big"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"testing"
	"time"

	"github.com/J3vb/OwnCord/Server/config"
)

// The Docker HEALTHCHECK peeks at config.yaml and the environment. It must also
// read the panel's overrides file, or a port or scheme changed from the panel
// leaves the probe hitting the old address.
func TestHealthcheckProbeReadsOverridesFile(t *testing.T) {
	dir := t.TempDir()
	cfgPath := filepath.Join(dir, "config.yaml")
	mustDo(t, "write config.yaml", os.WriteFile(cfgPath, []byte("server:\n  data_dir: \""+filepath.ToSlash(dir)+"\"\n  port: 8443\n"), 0o600))
	mustDo(t, "write overrides", os.WriteFile(config.OverridesPath(dir), []byte(`{"server.port": 9443, "tls.mode": "off"}`), 0o600))

	p := resolveHealthcheckProbe(cfgPath)
	if p.port != 9443 {
		t.Errorf("port = %d, want the panel override 9443", p.port)
	}
	if p.scheme != "http" {
		t.Errorf("scheme = %q, want http (tls.mode off from the panel)", p.scheme)
	}

	// The environment still wins over the panel.
	t.Setenv("OWNCORD_SERVER_PORT", "9999")
	if p := resolveHealthcheckProbe(cfgPath); p.port != 9999 {
		t.Errorf("port = %d, want the environment's 9999", p.port)
	}
}

// clearHealthcheckEnv blanks every variable the probe reads, so a value set
// in the developer's or CI's shell cannot leak into a test.
func clearHealthcheckEnv(t *testing.T) {
	t.Helper()
	for _, name := range []string{"OWNCORD_SERVER_PORT", "OWNCORD_SERVER_BIND_ADDRESS", "OWNCORD_SERVER_DATA_DIR", "OWNCORD_TLS_MODE", "OWNCORD_TLS_CERT_FILE", "OWNCORD_TLS_DOMAIN"} {
		t.Setenv(name, "")
	}
}

func writeHealthcheckConfig(t *testing.T, path, body string) {
	t.Helper()
	mustDo(t, "write config.yaml", os.WriteFile(path, []byte(body), 0o600))
}

// Each source overrides the one before it, key by key: config.yaml, then the
// panel's overrides file in the data dir, then the OWNCORD_* environment.
func TestHealthcheckProbe_ConfigThenOverridesThenEnvironment(t *testing.T) {
	clearHealthcheckEnv(t)
	dir := t.TempDir()
	cfgDir := filepath.Join(dir, "cfg-data")
	envDir := filepath.Join(dir, "env-data")
	mustDo(t, "mkdir cfg data dir", os.MkdirAll(cfgDir, 0o700))
	mustDo(t, "mkdir env data dir", os.MkdirAll(envDir, 0o700))
	cfgPath := filepath.Join(dir, "config.yaml")
	writeHealthcheckConfig(t, cfgPath, fmt.Sprintf(`server:
  port: 7001
  data_dir: %q
tls:
  mode: self_signed
  cert_file: config-cert.pem
  domain: config.example.com
`, filepath.ToSlash(cfgDir)))

	type want struct {
		port                       int
		scheme, mode, cert, domain string
	}
	check := func(stage string, w want) {
		t.Helper()
		p := resolveHealthcheckProbe(cfgPath)
		got := want{p.port, p.scheme, p.tlsMode, p.certFile, p.acmeDomain}
		if got != w {
			t.Errorf("%s: probe = %+v, want %+v", stage, got, w)
		}
	}

	check("config.yaml only", want{7001, "https", "self_signed", "config-cert.pem", "config.example.com"})

	mustDo(t, "write overrides", os.WriteFile(config.OverridesPath(cfgDir),
		[]byte(`{"server.port": 7002, "tls.mode": "manual", "tls.cert_file": "panel-cert.pem", "tls.domain": "panel.example.com"}`), 0o600))
	check("with the panel's overrides", want{7002, "https", "manual", "panel-cert.pem", "panel.example.com"})

	// The data dir from the environment decides which overrides file is read.
	mustDo(t, "write env overrides", os.WriteFile(config.OverridesPath(envDir),
		[]byte(`{"server.port": 7003, "tls.mode": "acme"}`), 0o600))
	t.Setenv("OWNCORD_SERVER_DATA_DIR", envDir)
	check("with the environment's data dir", want{7003, "https", "acme", "config-cert.pem", "config.example.com"})

	t.Setenv("OWNCORD_SERVER_PORT", "7004")
	t.Setenv("OWNCORD_TLS_MODE", "off")
	t.Setenv("OWNCORD_TLS_CERT_FILE", "env-cert.pem")
	t.Setenv("OWNCORD_TLS_DOMAIN", "env.example.com")
	check("with the environment", want{7004, "http", "off", "env-cert.pem", "env.example.com"})
}

// A port outside 1..65535 from any source falls back to 8443; a non-positive
// or unparsable environment port is ignored.
func TestHealthcheckProbe_ClampsOutOfRangePorts(t *testing.T) {
	clearHealthcheckEnv(t)
	dir := t.TempDir()
	cfgPath := filepath.Join(dir, "config.yaml")
	body := func(port int) string {
		return fmt.Sprintf("server:\n  port: %d\n  data_dir: %q\n", port, filepath.ToSlash(dir))
	}

	for _, port := range []int{65536, 70000} {
		writeHealthcheckConfig(t, cfgPath, body(port))
		if p := resolveHealthcheckProbe(cfgPath); p.port != 8443 {
			t.Errorf("config port %d: probe port = %d, want 8443", port, p.port)
		}
	}
	writeHealthcheckConfig(t, cfgPath, body(-1))
	if p := resolveHealthcheckProbe(cfgPath); p.port != 8443 {
		t.Errorf("config port -1: probe port = %d, want 8443", p.port)
	}

	writeHealthcheckConfig(t, cfgPath, body(7010))
	for env, want := range map[string]int{"65536": 8443, "0": 7010, "-5": 7010, "not-a-port": 7010, "65535": 65535, "1": 1} {
		t.Setenv("OWNCORD_SERVER_PORT", env)
		if p := resolveHealthcheckProbe(cfgPath); p.port != want {
			t.Errorf("OWNCORD_SERVER_PORT=%q: probe port = %d, want %d", env, p.port, want)
		}
	}
}

// Only tls.mode "off" probes over http; every other mode, and no mode, is https.
func TestHealthcheckProbe_SchemeFollowsTLSMode(t *testing.T) {
	clearHealthcheckEnv(t)
	dir := t.TempDir()
	cfgPath := filepath.Join(dir, "config.yaml")
	for mode, want := range map[string]string{"off": "http", "self_signed": "https", "manual": "https", "acme": "https", "": "https"} {
		writeHealthcheckConfig(t, cfgPath, fmt.Sprintf("server:\n  data_dir: %q\ntls:\n  mode: %q\n", filepath.ToSlash(dir), mode))
		if p := resolveHealthcheckProbe(cfgPath); p.scheme != want {
			t.Errorf("tls.mode %q: scheme = %q, want %q", mode, p.scheme, want)
		}
	}
}

// With no config.yaml the probe uses the compiled defaults and writes nothing:
// unlike config.Load, it must not create a default config file or data dir.
func TestHealthcheckProbe_MissingConfigUsesDefaultsAndCreatesNothing(t *testing.T) {
	clearHealthcheckEnv(t)
	dir := t.TempDir()
	t.Chdir(dir)

	p := resolveHealthcheckProbe(config.DefaultPath)
	if p.port != 8443 || p.scheme != "https" || p.tlsMode != "" || p.certFile != "data/cert.pem" || p.acmeDomain != "" {
		t.Errorf("probe = %+v, want the defaults (8443, https, data/cert.pem)", p)
	}
	entries, err := os.ReadDir(dir)
	mustDo(t, "read working dir", err)
	if len(entries) != 0 {
		names := make([]string, 0, len(entries))
		for _, e := range entries {
			names = append(names, e.Name())
		}
		t.Errorf("probe created %v in the working directory, want nothing", names)
	}
}

// selfSignedLeaf returns a certificate for no IP address and no host name,
// like the server's self_signed mode, and its PEM encoding.
func selfSignedLeaf(t *testing.T) (tls.Certificate, []byte) {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	mustDo(t, "generate key", err)
	serial, err := rand.Int(rand.Reader, big.NewInt(1<<62))
	mustDo(t, "serial", err)
	tmpl := &x509.Certificate{
		SerialNumber: serial,
		Subject:      pkix.Name{CommonName: "owncord-healthcheck-test"},
		NotBefore:    time.Now().Add(-time.Hour),
		NotAfter:     time.Now().Add(time.Hour),
		KeyUsage:     x509.KeyUsageDigitalSignature,
		ExtKeyUsage:  []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &key.PublicKey, key)
	mustDo(t, "create certificate", err)
	return tls.Certificate{Certificate: [][]byte{der}, PrivateKey: key}, pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der})
}

// newPinnedTLSServer starts a loopback TLS server presenting leaf and
// answering /health with status.
func newPinnedTLSServer(t *testing.T, leaf tls.Certificate, status int) *httptest.Server {
	t.Helper()
	srv := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(status)
	}))
	srv.TLS = &tls.Config{MinVersion: tls.VersionTLS12, Certificates: []tls.Certificate{leaf}}
	srv.StartTLS()
	t.Cleanup(srv.Close)
	return srv
}

func probeWith(cfg *tls.Config, url string) error {
	client := &http.Client{Timeout: 5 * time.Second, Transport: &http.Transport{TLSClientConfig: cfg}}
	defer client.CloseIdleConnections()
	resp, err := client.Get(url)
	if err != nil {
		return fmt.Errorf("probe %s: %w", url, err)
	}
	return resp.Body.Close()
}

// In self_signed mode the probe dials 127.0.0.1, which the certificate does
// not name, so it pins the exact leaf instead: the handshake passes with the
// local cert file and fails against any other certificate, or when the file
// holds no certificate at all (that falls back to WebPKI, which rejects it).
func TestHealthcheckTLSConfig_PinsTheLocalSelfSignedLeaf(t *testing.T) {
	leaf, leafPEM := selfSignedLeaf(t)
	srv := newPinnedTLSServer(t, leaf, http.StatusOK)
	dir := t.TempDir()

	pinned := filepath.Join(dir, "cert.pem")
	mustDo(t, "write cert", os.WriteFile(pinned, leafPEM, 0o600))
	if err := probeWith(healthcheckTLSConfig("self_signed", pinned, ""), srv.URL+"/health"); err != nil {
		t.Errorf("pinned to the server's own leaf: %v, want a handshake", err)
	}
	if err := probeWith(healthcheckTLSConfig("manual", pinned, ""), srv.URL+"/health"); err != nil {
		t.Errorf("manual mode pinned to the server's own leaf: %v, want a handshake", err)
	}

	_, otherPEM := selfSignedLeaf(t)
	other := filepath.Join(dir, "other.pem")
	mustDo(t, "write other cert", os.WriteFile(other, otherPEM, 0o600))
	if err := probeWith(healthcheckTLSConfig("self_signed", other, ""), srv.URL+"/health"); err == nil {
		t.Error("pinned to a different certificate: handshake succeeded, want a refusal")
	}

	notCert := filepath.Join(dir, "key.pem")
	mustDo(t, "write non-certificate PEM", os.WriteFile(notCert, pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: []byte("not a certificate")}), 0o600))
	cfg := healthcheckTLSConfig("self_signed", notCert, "")
	if cfg.InsecureSkipVerify || cfg.VerifyConnection != nil {
		t.Errorf("non-certificate PEM: InsecureSkipVerify=%v VerifyConnection set=%v, want plain WebPKI", cfg.InsecureSkipVerify, cfg.VerifyConnection != nil)
	}
	if err := probeWith(cfg, srv.URL+"/health"); err == nil {
		t.Error("non-certificate PEM: handshake succeeded, want WebPKI to reject the self-signed leaf")
	}
}

// In acme mode a stale pre-ACME self-signed cert may still sit in cert_file;
// the probe must not pin it, and must verify the CA-issued leaf against the
// domain rather than the loopback address it dials.
func TestHealthcheckTLSConfig_ACMEIgnoresStaleCertAndUsesDomain(t *testing.T) {
	_, stalePEM := selfSignedLeaf(t)
	certFile := filepath.Join(t.TempDir(), "cert.pem")
	mustDo(t, "write stale cert", os.WriteFile(certFile, stalePEM, 0o600))

	cfg := healthcheckTLSConfig("acme", certFile, "chat.example.com")
	if cfg.ServerName != "chat.example.com" {
		t.Errorf("ServerName = %q, want chat.example.com", cfg.ServerName)
	}
	if cfg.InsecureSkipVerify {
		t.Error("InsecureSkipVerify = true, want WebPKI verification")
	}
	if cfg.VerifyConnection != nil {
		t.Error("VerifyConnection is set, want no pin on the stale cert")
	}
}

// useHealthcheckConfig points RunHealthcheckCLI at a config.yaml in a temp
// dir for the length of the test.
func useHealthcheckConfig(t *testing.T, body string) {
	t.Helper()
	path := filepath.Join(t.TempDir(), "config.yaml")
	writeHealthcheckConfig(t, path, body)
	prev := healthcheckConfigPath
	healthcheckConfigPath = path
	t.Cleanup(func() { healthcheckConfigPath = prev })
}

func loopbackPort(t *testing.T, rawURL string) int {
	t.Helper()
	_, portStr, err := net.SplitHostPort(rawURL)
	mustDo(t, "split host port", err)
	port, err := strconv.Atoi(portStr)
	mustDo(t, "parse port", err)
	return port
}

// The CLI exits 0 only for a 200 from /health; a degraded answer or nothing
// listening exits 1.
func TestRunHealthcheckCLI_ExitCodes(t *testing.T) {
	clearHealthcheckEnv(t)
	dataDir := filepath.ToSlash(t.TempDir())
	plain := func(port int) string {
		return fmt.Sprintf("server:\n  port: %d\n  data_dir: %q\ntls:\n  mode: \"off\"\n", port, dataDir)
	}
	serve := func(status int) int {
		var gotPath string
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			gotPath = r.URL.Path
			w.WriteHeader(status)
		}))
		t.Cleanup(srv.Close)
		t.Cleanup(func() {
			if gotPath != "/health" {
				t.Errorf("probe asked for %q, want /health", gotPath)
			}
		})
		return loopbackPort(t, srv.Listener.Addr().String())
	}

	useHealthcheckConfig(t, plain(serve(http.StatusOK)))
	if code := RunHealthcheckCLI(); code != 0 {
		t.Errorf("200 from /health: exit %d, want 0", code)
	}

	useHealthcheckConfig(t, plain(serve(http.StatusServiceUnavailable)))
	if code := RunHealthcheckCLI(); code != 1 {
		t.Errorf("503 from /health: exit %d, want 1", code)
	}

	ln, err := net.Listen("tcp", "127.0.0.1:0")
	mustDo(t, "reserve a port", err)
	unbound := loopbackPort(t, ln.Addr().String())
	mustDo(t, "release the port", ln.Close())
	useHealthcheckConfig(t, plain(unbound))
	if code := RunHealthcheckCLI(); code != 1 {
		t.Errorf("nothing listening: exit %d, want 1", code)
	}

	// The self_signed path end to end: the pinned leaf from cert_file.
	leaf, leafPEM := selfSignedLeaf(t)
	srv := newPinnedTLSServer(t, leaf, http.StatusOK)
	certFile := filepath.Join(t.TempDir(), "cert.pem")
	mustDo(t, "write cert", os.WriteFile(certFile, leafPEM, 0o600))
	useHealthcheckConfig(t, fmt.Sprintf("server:\n  port: %d\n  data_dir: %q\ntls:\n  mode: self_signed\n  cert_file: %q\n",
		loopbackPort(t, srv.Listener.Addr().String()), dataDir, filepath.ToSlash(certFile)))
	if code := RunHealthcheckCLI(); code != 0 {
		t.Errorf("self_signed server with the pinned leaf: exit %d, want 0", code)
	}
}

// A server bound to one address answers only there, so the probe dials it; an
// every-interface bind, or an unreadable value, keeps 127.0.0.1.
func TestHealthcheckProbe_DialsTheBindAddress(t *testing.T) {
	clearHealthcheckEnv(t)
	dir := t.TempDir()
	cfgPath := filepath.Join(dir, "config.yaml")
	for bind, want := range map[string]string{"": "127.0.0.1", "0.0.0.0": "127.0.0.1", "::": "127.0.0.1", "::1": "::1", "192.168.1.10": "192.168.1.10", "localhost": "127.0.0.1"} {
		writeHealthcheckConfig(t, cfgPath, fmt.Sprintf("server:\n  data_dir: %q\n  bind_address: %q\n", filepath.ToSlash(dir), bind))
		if p := resolveHealthcheckProbe(cfgPath); p.host != want {
			t.Errorf("bind_address %q: host = %q, want %q", bind, p.host, want)
		}
	}
	t.Setenv("OWNCORD_SERVER_BIND_ADDRESS", "127.0.0.2")
	if p := resolveHealthcheckProbe(cfgPath); p.host != "127.0.0.2" {
		t.Errorf("OWNCORD_SERVER_BIND_ADDRESS: host = %q, want 127.0.0.2", p.host)
	}
}

func TestRunHealthcheckCLI_ReachesAnIPv6LoopbackBind(t *testing.T) {
	clearHealthcheckEnv(t)
	ln, err := net.Listen("tcp", "[::1]:0")
	if err != nil {
		t.Skip("no IPv6 loopback on this host")
	}
	srv := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusOK) }))
	srv.Listener = ln
	srv.Start()
	t.Cleanup(srv.Close)
	useHealthcheckConfig(t, fmt.Sprintf("server:\n  port: %d\n  bind_address: \"::1\"\n  data_dir: %q\ntls:\n  mode: \"off\"\n",
		ln.Addr().(*net.TCPAddr).Port, filepath.ToSlash(t.TempDir())))
	if code := RunHealthcheckCLI(); code != 0 {
		t.Errorf("server bound to ::1: exit %d, want 0", code)
	}
}
