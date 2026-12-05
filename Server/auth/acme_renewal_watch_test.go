package auth

import (
	"bytes"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"log/slog"
	"math/big"
	"strings"
	"testing"
	"time"

	"golang.org/x/crypto/acme/autocert"
)

const renewalFailingMsg = "Let's Encrypt certificate renewal is failing"

// memCache is an autocert.Cache in memory.
type memCache map[string][]byte

func (c memCache) Get(_ context.Context, key string) ([]byte, error) {
	if data, ok := c[key]; ok {
		return data, nil
	}
	return nil, autocert.ErrCacheMiss
}

func (c memCache) Put(_ context.Context, key string, data []byte) error {
	c[key] = data
	return nil
}

func (c memCache) Delete(_ context.Context, key string) error {
	delete(c, key)
	return nil
}

// cacheEntry is a key and leaf for the domain in autocert's cache layout.
func cacheEntry(t *testing.T, notBefore, notAfter time.Time) ([]byte, *tls.Certificate) {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	tmpl := &x509.Certificate{
		SerialNumber: big.NewInt(1),
		Subject:      pkix.Name{CommonName: acmeTestDomain},
		DNSNames:     []string{acmeTestDomain},
		NotBefore:    notBefore,
		NotAfter:     notAfter,
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &key.PublicKey, key)
	if err != nil {
		t.Fatal(err)
	}
	keyDER, err := x509.MarshalECPrivateKey(key)
	if err != nil {
		t.Fatal(err)
	}
	var buf bytes.Buffer
	_ = pem.Encode(&buf, &pem.Block{Type: "EC PRIVATE KEY", Bytes: keyDER})
	_ = pem.Encode(&buf, &pem.Block{Type: "CERTIFICATE", Bytes: der})
	return buf.Bytes(), &tls.Certificate{Certificate: [][]byte{der}}
}

type watchFixture struct {
	w   *acmeRenewalWatch
	log *slog.Logger
	buf *syncBuffer
	now time.Time
}

// newWatchFixture caches a certificate valid from notBefore to notAfter and,
// when handshaken, records it as served.
func newWatchFixture(t *testing.T, now, notBefore, notAfter time.Time, handshaken bool) *watchFixture {
	t.Helper()
	entry, cert := cacheEntry(t, notBefore, notAfter)
	served := &CertTracker{}
	if handshaken {
		served.record(cert)
	}
	f := &watchFixture{buf: &syncBuffer{}, now: now}
	f.log = slog.New(slog.NewTextHandler(f.buf, nil))
	f.w = &acmeRenewalWatch{
		cache:  memCache{acmeTestDomain: entry},
		domain: acmeTestDomain,
		served: served,
		now:    func() time.Time { return f.now },
		every:  time.Hour,
	}
	return f
}

func (f *watchFixture) checkAt(at time.Time) int {
	f.now = at
	f.w.check(context.Background(), f.log)
	return strings.Count(f.buf.String(), renewalFailingMsg)
}

// A 90-day certificate renews 30 days before expiry, at most an hour later
// for jitter; the watch allows one attempt on top of that.
func TestACMERenewalDue_FollowsAutocertsSchedule(t *testing.T) {
	notBefore := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	notAfter := notBefore.Add(90 * 24 * time.Hour)
	want := notAfter.Add(-30*24*time.Hour + time.Hour + acmeRenewalGrace)
	if got := acmeRenewalDue(notBefore, notAfter); !got.Equal(want) {
		t.Errorf("due = %v, want %v", got, want)
	}
	// A 6-day certificate renews 2 days before expiry, jitter capped at an hour.
	short := notBefore.Add(6 * 24 * time.Hour)
	if got, want := acmeRenewalDue(notBefore, short), short.Add(-48*time.Hour+time.Hour+acmeRenewalGrace); !got.Equal(want) {
		t.Errorf("short-lived due = %v, want %v", got, want)
	}
}

func TestACMERenewalWatch_WarnsOncePastDueThenEverySixHours(t *testing.T) {
	notBefore := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	notAfter := notBefore.Add(90 * 24 * time.Hour)
	due := acmeRenewalDue(notBefore, notAfter)
	f := newWatchFixture(t, due, notBefore, notAfter, true)

	if n := f.checkAt(due.Add(-time.Hour)); n != 0 {
		t.Fatalf("warned %d times an hour before due, want 0", n)
	}
	if n := f.checkAt(due); n != 0 {
		t.Fatalf("warned %d times at the due time itself, want 0", n)
	}
	if n := f.checkAt(due.Add(time.Second)); n != 1 {
		t.Fatalf("warned %d times just past due, want 1:\n%s", n, f.buf)
	}
	for _, want := range []string{"level=WARN", "configured_domain=" + acmeTestDomain, "expires=" + notAfter.Format(time.RFC3339), "expired=false", "port 80"} {
		if !strings.Contains(f.buf.String(), want) {
			t.Errorf("warning lacks %q:\n%s", want, f.buf)
		}
	}
	if n := f.checkAt(due.Add(acmeRenewalWarnEvery)); n != 1 {
		t.Errorf("warned %d times within six hours, want still 1", n)
	}
	if n := f.checkAt(due.Add(time.Second + acmeRenewalWarnEvery)); n != 2 {
		t.Errorf("warned %d times after six hours, want 2", n)
	}
}

// A server that was off when renewal fell due renews on its first handshake;
// the watch gives that renewal one attempt's time before calling it failing.
func TestACMERenewalWatch_GivesTheFirstRenewalAfterARestartItsTime(t *testing.T) {
	now := time.Date(2026, 3, 1, 0, 0, 0, 0, time.UTC)
	f := newWatchFixture(t, now, now.Add(-85*24*time.Hour), now.Add(-time.Hour), true)
	if n := f.checkAt(now); n != 0 {
		t.Fatalf("warned %d times on the first check after a restart, want 0", n)
	}
	if n := f.checkAt(now.Add(acmeRenewalGrace)); n != 0 {
		t.Fatalf("warned %d times within one attempt's time, want 0", n)
	}
	if n := f.checkAt(now.Add(acmeRenewalGrace + time.Second)); n != 1 {
		t.Fatalf("warned %d times once the attempt's time ran out, want 1", n)
	}
	if !strings.Contains(f.buf.String(), "expired=true") {
		t.Errorf("warning about an expired certificate lacks expired=true:\n%s", f.buf)
	}
}

// autocert caches under the host as it normalises a server name, so a
// tls.domain written with capitals or a trailing dot still finds it.
func TestACMECacheKey_MatchesAutocert(t *testing.T) {
	for in, want := range map[string]string{
		"chat.owncord.test":   "chat.owncord.test",
		"Chat.OwnCord.TEST":   "chat.owncord.test",
		"chat.owncord.test.":  "chat.owncord.test",
		"bücher.example.test": "xn--bcher-kva.example.test",
	} {
		if got := acmeCacheKey(in); got != want {
			t.Errorf("acmeCacheKey(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestACMERenewalWatch_QuietWhenRenewalIsNotDue(t *testing.T) {
	now := time.Date(2026, 3, 1, 0, 0, 0, 0, time.UTC)
	f := newWatchFixture(t, now, now.Add(-10*24*time.Hour), now.Add(80*24*time.Hour), true)
	if n := f.checkAt(now); n != 0 {
		t.Errorf("warned %d times for a certificate 80 days from expiry:\n%s", n, f.buf)
	}
}

// Until a handshake since start-up autocert has scheduled no renewal, and the
// first handshake renews a due certificate, so nothing has failed yet.
func TestACMERenewalWatch_QuietBeforeTheFirstHandshake(t *testing.T) {
	now := time.Date(2026, 3, 1, 0, 0, 0, 0, time.UTC)
	f := newWatchFixture(t, now, now.Add(-80*24*time.Hour), now.Add(10*24*time.Hour), false)
	if n := f.checkAt(now); n != 0 {
		t.Errorf("warned %d times before any handshake:\n%s", n, f.buf)
	}
}

func TestACMERenewalWatch_QuietWithoutAReadableCachedCertificate(t *testing.T) {
	now := time.Date(2026, 3, 1, 0, 0, 0, 0, time.UTC)
	f := newWatchFixture(t, now, now.Add(-80*24*time.Hour), now.Add(10*24*time.Hour), true)
	f.w.cache = memCache{}
	if n := f.checkAt(now); n != 0 {
		t.Errorf("warned %d times with nothing cached", n)
	}
	f.w.cache = memCache{acmeTestDomain: []byte("not pem")}
	if n := f.checkAt(now); n != 0 {
		t.Errorf("warned %d times for an unreadable cache entry", n)
	}
}

func TestACMERenewalWatch_StopsWithItsContext(t *testing.T) {
	now := time.Now()
	f := newWatchFixture(t, now, now.Add(-80*24*time.Hour), now.Add(10*24*time.Hour), true)
	f.w.now = time.Now
	f.w.every = time.Millisecond
	f.w.armedAt = now.Add(-time.Hour)
	ctx, cancel := context.WithCancel(context.Background())
	done := (&TLSResult{renewal: f.w}).StartRenewalWatch(ctx, f.log)
	deadline := time.Now().Add(5 * time.Second)
	for !strings.Contains(f.buf.String(), renewalFailingMsg) {
		if time.Now().After(deadline) {
			cancel()
			t.Fatal("the running watch never warned about an overdue certificate")
		}
		time.Sleep(5 * time.Millisecond)
	}
	cancel()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("the watch did not stop with its context")
	}
}

func TestACMERenewalWatch_NothingToWatchOutsideACME(t *testing.T) {
	for _, res := range []*TLSResult{nil, {}} {
		select {
		case <-res.StartRenewalWatch(context.Background(), slog.Default()):
		default:
			t.Error("StartRenewalWatch without acme returned an open channel")
		}
	}
}

// End to end: the CA refuses the renewal, and the watch over the real
// manager's cache reports it.
func TestACME_FailedRenewalIsLogged(t *testing.T) {
	ca := newTestCA(t)
	ca.set(func(ca *testCA) {
		ca.lifetime = func(int) (time.Time, time.Time) { return expiringSoon() }
		ca.refuseOrder = func(n int) bool { return n > 2 }
	})
	s := startACMEStack(t, ca, t.TempDir())
	s.mustConnect()
	ca.waitEvent("refused", 30*time.Second)

	var buf syncBuffer
	log := slog.New(slog.NewTextHandler(&buf, nil))
	w := s.res.renewal
	w.check(context.Background(), log) // the first check after a handshake only arms the watch
	w.now = func() time.Time { return time.Now().Add(acmeRenewalGrace + time.Minute) }
	w.check(context.Background(), log)
	if !strings.Contains(buf.String(), renewalFailingMsg) || !strings.Contains(buf.String(), "configured_domain="+acmeTestDomain) {
		t.Errorf("a refused renewal was not logged:\n%s", buf.String())
	}
}
