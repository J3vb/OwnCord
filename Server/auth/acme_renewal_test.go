package auth

import (
	"bufio"
	"bytes"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"encoding/pem"
	"io"
	"log"
	"log/slog"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/J3vb/OwnCord/Server/config"
)

// These tests run the built-in ACME mode end to end against testCA: the
// autocert manager loadACME builds, its port-80 handler on a real listener and
// the TLS config served through http.Server.ServeTLS exactly as internal/app
// serves it.

const acmeTestDomain = "chat.owncord.test"

type acmeStack struct {
	t        *testing.T
	ca       *testCA
	res      *TLSResult
	addr     string
	cacheDir string
}

// startACMEStack builds the ACME mode on cacheDir and serves it: the challenge
// handler where the CA looks for port 80, and HTTPS on a loopback listener.
func startACMEStack(t *testing.T, ca *testCA, cacheDir string) *acmeStack {
	t.Helper()
	res, err := loadACMEWith(config.TLSConfig{
		Mode: "acme", Domain: acmeTestDomain, AcmeCacheDir: cacheDir, HTTPSPort: 8443,
	}, acmeOptions{directoryURL: ca.directoryURL(), httpClient: ca.srv.Client()})
	if err != nil {
		t.Fatalf("loadACMEWith: %v", err)
	}
	challenge := httptest.NewServer(res.HTTPHandler)
	t.Cleanup(challenge.Close)
	ca.set(func(ca *testCA) { ca.http01Addr = challenge.Listener.Addr().String() })

	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	srv := &http.Server{
		Handler: http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			_, _ = io.WriteString(w, "ok")
		}),
		TLSConfig:         res.TLSConfig,
		ReadHeaderTimeout: 10 * time.Second,
		ErrorLog:          log.New(io.Discard, "", 0),
	}
	served := make(chan struct{})
	go func() {
		defer close(served)
		_ = srv.ServeTLS(ln, "", "")
	}()
	t.Cleanup(func() {
		_ = srv.Close()
		<-served
	})
	return &acmeStack{t: t, ca: ca, res: res, addr: ln.Addr().String(), cacheDir: cacheDir}
}

// member is one client connection that keeps its TLS session open.
type member struct {
	conn *tls.Conn
	r    *bufio.Reader
}

func (s *acmeStack) connect() (*member, error) {
	conn, err := tls.DialWithDialer(&net.Dialer{Timeout: 30 * time.Second}, "tcp", s.addr, &tls.Config{
		ServerName: acmeTestDomain,
		RootCAs:    s.ca.roots(),
		NextProtos: []string{"http/1.1"},
		MinVersion: tls.VersionTLS12,
	})
	if err != nil {
		return nil, err
	}
	s.t.Cleanup(func() { _ = conn.Close() })
	return &member{conn: conn, r: bufio.NewReader(conn)}, nil
}

func (s *acmeStack) mustConnect() *member {
	s.t.Helper()
	m, err := s.connect()
	if err != nil {
		s.t.Fatalf("handshake: %v", err)
	}
	return m
}

func (m *member) leaf() *x509.Certificate { return m.conn.ConnectionState().PeerCertificates[0] }

// get sends one request on the member's own connection.
func (m *member) get(t *testing.T) {
	t.Helper()
	_ = m.conn.SetDeadline(time.Now().Add(10 * time.Second))
	if _, err := io.WriteString(m.conn, "GET / HTTP/1.1\r\nHost: "+acmeTestDomain+"\r\n\r\n"); err != nil {
		t.Fatalf("write on the open connection: %v", err)
	}
	resp, err := http.ReadResponse(m.r, nil)
	if err != nil {
		t.Fatalf("read on the open connection: %v", err)
	}
	body, _ := io.ReadAll(resp.Body)
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK || string(body) != "ok" {
		t.Fatalf("open connection answered %d %q", resp.StatusCode, body)
	}
}

// waitForLeaf connects until a handshake serves a leaf other than old.
func (s *acmeStack) waitForLeaf(old *x509.Certificate, timeout time.Duration) *member {
	s.t.Helper()
	deadline := time.Now().Add(timeout)
	for {
		m := s.mustConnect()
		if !m.leaf().Equal(old) {
			return m
		}
		_ = m.conn.Close()
		if time.Now().After(deadline) {
			s.t.Fatalf("still served serial %v after %v", old.SerialNumber, timeout)
		}
		time.Sleep(20 * time.Millisecond)
	}
}

// expiringSoon is a lifetime autocert renews at once: renewal starts a third
// of the lifetime before expiry, which is already past.
func expiringSoon() (time.Time, time.Time) {
	return time.Now().Add(-59 * time.Minute), time.Now().Add(2 * time.Minute)
}

func TestACME_IssuesOnFirstHandshakeOverHTTP01(t *testing.T) {
	ca := newTestCA(t)
	s := startACMEStack(t, ca, t.TempDir())

	m := s.mustConnect()
	leaf := m.leaf()
	if err := leaf.VerifyHostname(acmeTestDomain); err != nil {
		t.Errorf("issued leaf: %v", err)
	}
	if _, err := leaf.Verify(x509.VerifyOptions{Roots: ca.roots(), DNSName: acmeTestDomain}); err != nil {
		t.Errorf("issued leaf does not chain to the CA: %v", err)
	}
	m.get(t)

	// The server listens on 8443, so the CA cannot reach tls-alpn-01 on 443:
	// autocert tries it first, then a fresh order passes over http-01.
	issued, _, accounts, validations := ca.snapshot()
	if issued != 1 || accounts != 1 {
		t.Errorf("issued %d certificates for %d accounts, want 1 and 1", issued, accounts)
	}
	if !slices.Equal(validations, []string{"tls-alpn-01:fail", "http-01:ok"}) {
		t.Errorf("validations = %v, want the port-443 attempt then http-01", validations)
	}
	if got := s.res.Served.Current(); got.Fingerprint != LeafFingerprint(tls.Certificate{Certificate: [][]byte{leaf.Raw}}) {
		t.Errorf("served tracker = %+v, want the issued leaf", got)
	}
	if _, err := os.Stat(filepath.Join(s.cacheDir, acmeTestDomain)); err != nil {
		t.Errorf("issued certificate not cached: %v", err)
	}
}

// With the HTTPS listener reachable where the CA validates tls-alpn-01 (the
// server on port 443), issuance needs no port-80 round trip.
func TestACME_IssuesOverTLSALPN01OnPort443(t *testing.T) {
	ca := newTestCA(t)
	s := startACMEStack(t, ca, t.TempDir())
	var duringChallenge ServedCert
	ca.set(func(ca *testCA) {
		ca.http01Addr, ca.alpnAddr = "", s.addr
		ca.afterALPN = func() { duringChallenge = s.res.Served.Current() }
	})

	m := s.mustConnect()
	m.get(t)
	if _, orders, _, validations := ca.snapshot(); orders != 1 || !slices.Equal(validations, []string{"tls-alpn-01:ok"}) {
		t.Errorf("orders %d, validations %v, want one order passed over tls-alpn-01", orders, validations)
	}
	// The challenge handshake is answered with a throwaway validation
	// certificate; the owner's fingerprint must never show it.
	if duringChallenge != (ServedCert{}) {
		t.Errorf("served tracker recorded the challenge certificate: %+v", duringChallenge)
	}
	if got := s.res.Served.Current(); got.Fingerprint != LeafFingerprint(tls.Certificate{Certificate: [][]byte{m.leaf().Raw}}) {
		t.Errorf("served tracker = %+v, want the member's leaf", got)
	}
}

// Many members connecting to a server with no certificate yet get one
// issuance between them, not one each.
func TestACME_ConcurrentFirstHandshakesShareOneIssuance(t *testing.T) {
	ca := newTestCA(t)
	s := startACMEStack(t, ca, t.TempDir())

	const n = 8
	leaves := make([]*x509.Certificate, n)
	errs := make([]error, n)
	var wg sync.WaitGroup
	for i := range n {
		wg.Go(func() {
			m, err := s.connect()
			if err == nil {
				leaves[i] = m.leaf()
			}
			errs[i] = err
		})
	}
	wg.Wait()
	for i := range n {
		if errs[i] != nil {
			t.Fatalf("member %d: %v", i, errs[i])
		}
		if !leaves[i].Equal(leaves[0]) {
			t.Errorf("member %d got serial %v, member 0 serial %v", i, leaves[i].SerialNumber, leaves[0].SerialNumber)
		}
	}
	if issued, _, _, _ := ca.snapshot(); issued != 1 {
		t.Errorf("issued %d certificates, want 1", issued)
	}
}

// The renewal runs in the background before expiry and is served to the next
// handshake with no restart, while an open connection keeps working on the
// certificate it started with.
func TestACME_RenewsBeforeExpiryAndServesItWithoutDroppingConnections(t *testing.T) {
	ca := newTestCA(t)
	ca.set(func(ca *testCA) {
		ca.lifetime = func(n int) (time.Time, time.Time) {
			if n == 1 {
				return expiringSoon()
			}
			return time.Now().Add(-time.Minute), time.Now().Add(90 * 24 * time.Hour)
		}
	})
	s := startACMEStack(t, ca, t.TempDir())

	early := s.mustConnect()
	first := early.leaf()
	early.get(t)
	ca.waitEvent("issued", 10*time.Second) // the first certificate
	ca.waitEvent("issued", 30*time.Second) // the renewal

	late := s.waitForLeaf(first, 30*time.Second)
	renewed := late.leaf()
	if !renewed.NotAfter.After(first.NotAfter) {
		t.Errorf("renewed leaf expires %v, not after the first's %v", renewed.NotAfter, first.NotAfter)
	}
	late.get(t)

	early.get(t)
	if !early.leaf().Equal(first) {
		t.Error("the open connection's certificate changed")
	}
	if got := s.res.Served.Current(); !got.NotAfter.Equal(renewed.NotAfter) {
		t.Errorf("served tracker NotAfter = %v, want the renewal's %v", got.NotAfter, renewed.NotAfter)
	}
	// The renewal reached the cache, so a restart serves it.
	if got := cachedLeaf(t, s.cacheDir); !got.Equal(renewed) {
		t.Errorf("cache holds serial %v, want the renewal's %v", got.SerialNumber, renewed.SerialNumber)
	}
	if _, _, accounts, validations := ca.snapshot(); accounts != 1 || !slices.Contains(validations[2:], "http-01:ok") {
		t.Errorf("accounts %d, validations %v: the renewal must reuse the account and prove control again", accounts, validations)
	}
}

// A refused renewal leaves the current certificate in service: members keep
// connecting, and nothing is cached over it.
func TestACME_FailedRenewalKeepsServingTheCurrentCertificate(t *testing.T) {
	ca := newTestCA(t)
	ca.set(func(ca *testCA) {
		ca.lifetime = func(int) (time.Time, time.Time) { return expiringSoon() }
		ca.refuseOrder = func(n int) bool { return n > 2 } // orders 1-2 are the first issuance
	})
	s := startACMEStack(t, ca, t.TempDir())

	early := s.mustConnect()
	first := early.leaf()
	ca.waitEvent("refused", 30*time.Second)

	late := s.mustConnect()
	if !late.leaf().Equal(first) {
		t.Errorf("after a refused renewal a new member got serial %v, want the current %v", late.leaf().SerialNumber, first.SerialNumber)
	}
	late.get(t)
	early.get(t)
	if got := cachedLeaf(t, s.cacheDir); !got.Equal(first) {
		t.Errorf("cache holds serial %v after a refused renewal, want %v", got.SerialNumber, first.SerialNumber)
	}
	if issued, _, _, _ := ca.snapshot(); issued != 1 {
		t.Errorf("issued %d certificates, want 1", issued)
	}

	// Once the CA accepts again, a restart renews on its first handshake. The
	// renewed certificate is long-lived, so no further renewal runs while the
	// test cleans up its cache directory.
	ca.set(func(ca *testCA) {
		ca.refuseOrder = nil
		ca.lifetime = func(int) (time.Time, time.Time) {
			return time.Now().Add(-time.Minute), time.Now().Add(90 * 24 * time.Hour)
		}
	})
	restarted := startACMEStack(t, ca, s.cacheDir)
	if !restarted.mustConnect().leaf().Equal(first) {
		t.Fatal("the restart must serve the cached certificate first")
	}
	ca.waitEvent("issued", 30*time.Second)
	restarted.waitForLeaf(first, 30*time.Second)
}

// A restart loads the cached certificate and account: nothing is issued again,
// which keeps restarts clear of the CA's rate limits.
func TestACME_RestartServesTheCachedCertificate(t *testing.T) {
	ca := newTestCA(t)
	cacheDir := t.TempDir()
	first := startACMEStack(t, ca, cacheDir).mustConnect().leaf()

	again := startACMEStack(t, ca, cacheDir).mustConnect()
	if !again.leaf().Equal(first) {
		t.Errorf("after a restart served serial %v, want the cached %v", again.leaf().SerialNumber, first.SerialNumber)
	}
	if issued, orders, _, _ := ca.snapshot(); issued != 1 || orders != 2 {
		t.Errorf("issued %d, orders %d after a restart, want 1 and 2", issued, orders)
	}

	// With the certificate gone but the account key cached, the next run
	// issues under the same account: no new account per restart.
	if err := os.Remove(filepath.Join(cacheDir, acmeTestDomain)); err != nil {
		t.Fatal(err)
	}
	if startACMEStack(t, ca, cacheDir).mustConnect().leaf().Equal(first) {
		t.Error("a run without a cached certificate served the old one")
	}
	if issued, _, accounts, _ := ca.snapshot(); issued != 2 || accounts != 1 {
		t.Errorf("issued %d for %d accounts, want 2 for 1", issued, accounts)
	}
}

// A certificate cached by an earlier run that is already due for renewal is
// renewed after the restart's first handshake, with no member waiting on it.
func TestACME_RestartRenewsACachedCertificateThatIsDue(t *testing.T) {
	ca := newTestCA(t)
	cacheDir := t.TempDir()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	notBefore, notAfter := expiringSoon()
	der := ca.sign(t, acmeTestDomain, &key.PublicKey, notBefore, notAfter)
	keyDER, err := x509.MarshalECPrivateKey(key)
	if err != nil {
		t.Fatal(err)
	}
	var cached bytes.Buffer
	_ = pem.Encode(&cached, &pem.Block{Type: "EC PRIVATE KEY", Bytes: keyDER})
	_ = pem.Encode(&cached, &pem.Block{Type: "CERTIFICATE", Bytes: der})
	if err := os.WriteFile(filepath.Join(cacheDir, acmeTestDomain), cached.Bytes(), 0o600); err != nil {
		t.Fatal(err)
	}

	s := startACMEStack(t, ca, cacheDir)
	m := s.mustConnect()
	if !bytes.Equal(m.leaf().Raw, der) {
		t.Fatal("the first handshake after a restart must be served from the cache")
	}
	ca.waitEvent("issued", 30*time.Second)
	renewed := s.waitForLeaf(m.leaf(), 30*time.Second).leaf()
	if !renewed.NotAfter.After(notAfter) {
		t.Errorf("renewed leaf expires %v, want after %v", renewed.NotAfter, notAfter)
	}
}

// While the CA refuses, a member's handshake fails and the failure is logged
// for the owner; the manager then holds off for a minute instead of sending
// every member's handshake to the CA.
func TestACME_IssuanceFailureIsLoggedAndNotRetriedPerHandshake(t *testing.T) {
	var logs syncBuffer
	prev := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&logs, nil)))
	t.Cleanup(func() { slog.SetDefault(prev) })

	ca := newTestCA(t)
	ca.set(func(ca *testCA) { ca.refuseOrder = func(int) bool { return true } })
	s := startACMEStack(t, ca, t.TempDir())

	if _, err := s.connect(); err == nil {
		t.Fatal("handshake succeeded although the CA refuses every order")
	}
	_, ordersAfterFirst, _, _ := ca.snapshot()
	for range 3 {
		if _, err := s.connect(); err == nil {
			t.Fatal("handshake succeeded although the CA refuses every order")
		}
	}
	if _, orders, _, _ := ca.snapshot(); orders != ordersAfterFirst {
		t.Errorf("orders went from %d to %d: each failed handshake reached the CA", ordersAfterFirst, orders)
	}
	if out := logs.String(); strings.Count(out, "TLS certificate issuance failed") != 1 || !strings.Contains(out, "configured_domain="+acmeTestDomain) {
		t.Errorf("want exactly one issuance-failure line naming the domain, got:\n%s", out)
	}
}

func cachedLeaf(t *testing.T, cacheDir string) *x509.Certificate {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join(cacheDir, acmeTestDomain))
	if err != nil {
		t.Fatalf("read cache: %v", err)
	}
	for {
		var block *pem.Block
		block, raw = pem.Decode(raw)
		if block == nil {
			t.Fatal("no certificate in the cache file")
		}
		if block.Type == "CERTIFICATE" {
			leaf, err := x509.ParseCertificate(block.Bytes)
			if err != nil {
				t.Fatal(err)
			}
			return leaf
		}
	}
}

type syncBuffer struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (b *syncBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.Write(p)
}

func (b *syncBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.String()
}
