package auth

import (
	"context"
	"crypto/x509"
	"encoding/pem"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"time"

	"golang.org/x/crypto/acme/autocert"
	"golang.org/x/net/idna"
)

// autocert renews in the background and reports a failed renewal to nobody,
// so the watch compares the cached certificate against the time autocert
// would have renewed it: a certificate still cached past that time means
// every renewal since has failed.
const (
	acmeRenewalCheckEvery = 30 * time.Minute
	// acmeRenewalGrace covers one renewal attempt, which autocert bounds at
	// 10 minutes, after the latest moment autocert starts it.
	acmeRenewalGrace = 15 * time.Minute
	// acmeRenewalWarnEvery spaces repeated warnings while renewal keeps failing.
	acmeRenewalWarnEvery = 6 * time.Hour
)

type acmeRenewalWatch struct {
	cache  autocert.Cache
	domain string
	served *CertTracker
	now    func() time.Time
	every  time.Duration

	// Only the watch's own goroutine touches these.
	armedAt    time.Time // when the watch first saw a handshake
	lastWarned time.Time
}

// StartRenewalWatch logs a warning while the ACME certificate is past its
// renewal time and still not renewed, until ctx ends. The returned channel
// closes once the watch has stopped; it is closed at once when TLS is not in
// acme mode.
func (r *TLSResult) StartRenewalWatch(ctx context.Context, log *slog.Logger) <-chan struct{} {
	done := make(chan struct{})
	if r == nil || r.renewal == nil {
		close(done)
		return done
	}
	go func() {
		defer close(done)
		r.renewal.run(ctx, log)
	}()
	return done
}

func (w *acmeRenewalWatch) run(ctx context.Context, log *slog.Logger) {
	ticker := time.NewTicker(w.every)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			w.check(ctx, log)
		}
	}
}

// check warns when the cached certificate is overdue for renewal. Before the
// first handshake since start-up autocert has not scheduled a renewal (that
// handshake renews a due certificate), so nothing has failed yet; after it,
// the watch gives that first renewal one attempt's time before warning.
func (w *acmeRenewalWatch) check(ctx context.Context, log *slog.Logger) {
	now := w.now()
	if w.armedAt.IsZero() {
		if w.served.Current().NotAfter.IsZero() {
			return
		}
		w.armedAt = now
	}
	leaf, err := cachedACMELeaf(ctx, w.cache, w.domain)
	if err != nil {
		log.Debug("acme renewal watch could not read the cached certificate", "error", err)
		return
	}
	due := acmeRenewalDue(leaf.NotBefore, leaf.NotAfter)
	if !now.After(due) || !now.After(w.armedAt.Add(acmeRenewalGrace)) {
		return
	}
	if !w.lastWarned.IsZero() && now.Sub(w.lastWarned) < acmeRenewalWarnEvery {
		return
	}
	w.lastWarned = now
	log.Warn("Let's Encrypt certificate renewal is failing — the current certificate stays in use until it expires",
		"configured_domain", w.domain,
		"expires", leaf.NotAfter.UTC().Format(time.RFC3339),
		"expired", now.After(leaf.NotAfter),
		"renewal_due", due.UTC().Format(time.RFC3339),
		"likely_cause", "renewal validates over port 80 like the first certificate. If this repeats, check that "+
			"inbound TCP :80 reaches this server from the internet and that the domain's DNS points here. The "+
			"server retries every 30 to 60 minutes; a restart retries at once. See docs/hosting/tls-and-proxy.md")
}

// acmeRenewalDue is the latest time autocert would have finished renewing a
// certificate valid from notBefore to notAfter: it starts min(lifetime/3,
// 30 days) before expiry, up to min(that/10, 1 hour) later for jitter. This
// is autocert's default schedule, which holds while Manager.RenewBefore is unset.
func acmeRenewalDue(notBefore, notAfter time.Time) time.Time {
	threshold := min(notAfter.Sub(notBefore)/3, 30*24*time.Hour)
	maxJitter := min(threshold/10, time.Hour)
	return notAfter.Add(-threshold + maxJitter + acmeRenewalGrace)
}

// cachedACMELeaf reads the leaf of the ECDSA certificate autocert caches under
// the bare domain: the private key's PEM block, then the chain.
func cachedACMELeaf(ctx context.Context, cache autocert.Cache, domain string) (*x509.Certificate, error) {
	data, err := cache.Get(ctx, domain)
	if err != nil {
		return nil, fmt.Errorf("reading the cached acme certificate: %w", err)
	}
	for rest := data; ; {
		var block *pem.Block
		block, rest = pem.Decode(rest)
		if block == nil {
			return nil, errors.New("acme cache entry has no certificate")
		}
		if block.Type == "CERTIFICATE" {
			leaf, err := x509.ParseCertificate(block.Bytes)
			if err != nil {
				return nil, fmt.Errorf("parsing the cached acme certificate: %w", err)
			}
			return leaf, nil
		}
	}
}

// acmeCacheKey is the name autocert caches the domain's certificate under: the
// host as autocert normalises a server name, so "Chat.Example.com" in
// tls.domain finds "chat.example.com".
func acmeCacheKey(domain string) string {
	name, err := idna.Lookup.ToASCII(domain)
	if err != nil {
		name = strings.ToLower(domain)
	}
	return strings.TrimSuffix(name, ".")
}
