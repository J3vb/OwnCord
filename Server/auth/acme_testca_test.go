package auth

import (
	"bytes"
	"crypto"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/asn1"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"math/big"
	"net"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

// testCA is an in-process ACME CA (RFC 8555) for the built-in ACME mode's
// tests: directory, nonces, accounts, orders, authorizations, the http-01 and
// tls-alpn-01 challenges, finalize and certificate download. It checks what a
// real CA checks on the client: every POST is a JWS signed by the account key
// (or the new key, for newAccount) over a nonce it issued and the URL it was
// sent to; a challenge passes only when the server under test answers with the
// right key authorization; the CSR names only the ordered identifier.
//
// Like Let's Encrypt it offers http-01 before tls-alpn-01 and validates
// tls-alpn-01 on the "port 443" address it is given (none = connection refused,
// as for a server on 8443). Unlike Let's Encrypt, which reuses a valid
// authorization for a while, it never does, so every renewal proves control
// again: the stricter case. It validates synchronously and never answers 429,
// so the client's polling and rate-limit back-off are not exercised.
type testCA struct {
	t      *testing.T
	srv    *httptest.Server
	root   *x509.Certificate
	rootDE []byte
	key    *ecdsa.PrivateKey

	mu         sync.Mutex
	nonces     map[string]bool
	nonceSeq   int
	accounts   []*ecdsa.PublicKey
	orders     []*caOrder
	authzs     []*caAuthz
	http01Addr string // host:port the CA fetches http-01 tokens from (the :80 listener)
	alpnAddr   string // host:port the CA dials for tls-alpn-01 (the :443 listener); "" refuses
	// afterALPN, when set, runs right after a tls-alpn-01 validation handshake, before the client
	// learns the result.
	afterALPN func()
	// lifetime returns the validity of the n-th certificate (1-based).
	lifetime func(n int) (notBefore, notAfter time.Time)
	// refuseOrder, when set, refuses the n-th newOrder (1-based) with 403.
	refuseOrder func(n int) bool
	issued      int
	validations []string // "<type>:<ok|fail>" in order
	events      chan string
}

type caOrder struct {
	id      int
	domain  string
	authz   int
	status  string
	certDER []byte
}

type caAuthz struct {
	id     int
	domain string
	token  string
	status string
	chal   map[string]string // type -> status
}

func newTestCA(t *testing.T) *testCA {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	tmpl := &x509.Certificate{
		SerialNumber:          big.NewInt(1),
		Subject:               pkix.Name{CommonName: "OwnCord test ACME root"},
		NotBefore:             time.Now().Add(-time.Hour),
		NotAfter:              time.Now().Add(365 * 24 * time.Hour),
		KeyUsage:              x509.KeyUsageCertSign | x509.KeyUsageDigitalSignature,
		BasicConstraintsValid: true,
		IsCA:                  true,
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &key.PublicKey, key)
	if err != nil {
		t.Fatal(err)
	}
	root, err := x509.ParseCertificate(der)
	if err != nil {
		t.Fatal(err)
	}
	ca := &testCA{
		t: t, root: root, rootDE: der, key: key,
		nonces: map[string]bool{},
		lifetime: func(int) (time.Time, time.Time) {
			return time.Now().Add(-time.Minute), time.Now().Add(90 * 24 * time.Hour)
		},
		events: make(chan string, 64),
	}
	ca.srv = httptest.NewTLSServer(http.HandlerFunc(ca.handle))
	t.Cleanup(ca.srv.Close)
	return ca
}

func (ca *testCA) directoryURL() string { return ca.srv.URL + "/directory" }

// roots is the pool a client of the server under test trusts.
func (ca *testCA) roots() *x509.CertPool {
	p := x509.NewCertPool()
	p.AddCert(ca.root)
	return p
}

func (ca *testCA) set(fn func(ca *testCA)) {
	ca.mu.Lock()
	defer ca.mu.Unlock()
	fn(ca)
}

func (ca *testCA) snapshot() (issued, orders, accounts int, validations []string) {
	ca.mu.Lock()
	defer ca.mu.Unlock()
	return ca.issued, len(ca.orders), len(ca.accounts), append([]string(nil), ca.validations...)
}

// waitEvent waits for the CA to report want ("issued", "refused"), failing
// the test after timeout. Events the test does not wait for are skipped.
func (ca *testCA) waitEvent(want string, timeout time.Duration) {
	ca.t.Helper()
	deadline := time.After(timeout)
	for {
		select {
		case ev := <-ca.events:
			if ev == want {
				return
			}
		case <-deadline:
			ca.t.Fatalf("CA: no %q within %v", want, timeout)
		}
	}
}

func (ca *testCA) emit(ev string) {
	select {
	case ca.events <- ev:
	default:
	}
}

func (ca *testCA) url(format string, a ...any) string { return ca.srv.URL + fmt.Sprintf(format, a...) }

func (ca *testCA) newNonce() string {
	ca.mu.Lock()
	defer ca.mu.Unlock()
	ca.nonceSeq++
	n := base64.RawURLEncoding.EncodeToString([]byte("nonce-" + strconv.Itoa(ca.nonceSeq)))
	ca.nonces[n] = true
	return n
}

func (ca *testCA) problem(w http.ResponseWriter, status int, typ, detail string) {
	w.Header().Set("Content-Type", "application/problem+json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]any{"type": "urn:ietf:params:acme:error:" + typ, "detail": detail})
}

func (ca *testCA) handle(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Replay-Nonce", ca.newNonce())
	switch {
	case r.URL.Path == "/directory":
		_ = json.NewEncoder(w).Encode(map[string]any{
			"newNonce": ca.url("/new-nonce"), "newAccount": ca.url("/new-account"),
			"newOrder": ca.url("/new-order"), "revokeCert": ca.url("/revoke"), "keyChange": ca.url("/key-change"),
			"meta": map[string]any{"termsOfService": ca.url("/terms")},
		})
		return
	case r.URL.Path == "/new-nonce":
		w.WriteHeader(http.StatusOK)
		return
	case r.Method != http.MethodPost:
		ca.problem(w, http.StatusMethodNotAllowed, "malformed", "POST only")
		return
	}

	payload, acct, jwkKey, perr := ca.verifyJWS(r)
	if perr != nil {
		ca.problem(w, perr.status, perr.typ, perr.detail)
		return
	}
	ca.mu.Lock()
	defer ca.mu.Unlock()
	switch {
	case r.URL.Path == "/new-account":
		ca.newAccount(w, jwkKey)
	case acct == nil:
		ca.problem(w, http.StatusUnauthorized, "accountDoesNotExist", "request must be signed by a registered account")
	case strings.HasPrefix(r.URL.Path, "/acct/"):
		_ = json.NewEncoder(w).Encode(map[string]any{"status": "valid", "orders": ca.url("/acct/orders")})
	case r.URL.Path == "/new-order":
		ca.newOrder(w, payload)
	case strings.HasPrefix(r.URL.Path, "/order/"):
		if o := ca.lookupOrder(w, strings.TrimPrefix(r.URL.Path, "/order/")); o != nil {
			_ = json.NewEncoder(w).Encode(ca.orderJSON(o))
		}
	case strings.HasPrefix(r.URL.Path, "/authz/"):
		if z := ca.lookupAuthz(w, strings.TrimPrefix(r.URL.Path, "/authz/")); z != nil {
			var req struct{ Status string }
			_ = json.Unmarshal(payload, &req)
			if req.Status == "deactivated" {
				z.status = "deactivated"
			}
			_ = json.NewEncoder(w).Encode(ca.authzJSON(z))
		}
	case strings.HasPrefix(r.URL.Path, "/chal/"):
		ca.challenge(w, strings.TrimPrefix(r.URL.Path, "/chal/"), acct)
	case strings.HasPrefix(r.URL.Path, "/finalize/"):
		ca.finalize(w, strings.TrimPrefix(r.URL.Path, "/finalize/"), payload)
	case strings.HasPrefix(r.URL.Path, "/cert/"):
		o := ca.lookupOrder(w, strings.TrimPrefix(r.URL.Path, "/cert/"))
		if o == nil {
			return
		}
		if o.certDER == nil {
			ca.problem(w, http.StatusNotFound, "malformed", "no certificate")
			return
		}
		w.Header().Set("Content-Type", "application/pem-certificate-chain")
		_ = pem.Encode(w, &pem.Block{Type: "CERTIFICATE", Bytes: o.certDER})
		_ = pem.Encode(w, &pem.Block{Type: "CERTIFICATE", Bytes: ca.rootDE})
	default:
		ca.problem(w, http.StatusNotFound, "malformed", "unknown resource "+r.URL.Path)
	}
}

type caProblem struct {
	status      int
	typ, detail string
}

// verifyJWS checks the flattened JWS: issued, unused nonce; url matching the
// request; ES256 signature by the embedded jwk (newAccount) or the kid's account.
func (ca *testCA) verifyJWS(r *http.Request) (payload []byte, acct, jwkKey *ecdsa.PublicKey, prob *caProblem) {
	bad := func(typ, detail string) *caProblem { return &caProblem{http.StatusBadRequest, typ, detail} }
	var body struct{ Protected, Payload, Signature string }
	if err := json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(&body); err != nil {
		return nil, nil, nil, bad("malformed", "not a JWS: "+err.Error())
	}
	rawProt, err := base64.RawURLEncoding.DecodeString(body.Protected)
	if err != nil {
		return nil, nil, nil, bad("malformed", "protected header")
	}
	var prot struct {
		Alg, Nonce, URL, Kid string
		JWK                  *struct{ Kty, Crv, X, Y string } `json:"jwk"`
	}
	if err := json.Unmarshal(rawProt, &prot); err != nil {
		return nil, nil, nil, bad("malformed", "protected header")
	}
	ca.mu.Lock()
	fresh := ca.nonces[prot.Nonce]
	delete(ca.nonces, prot.Nonce)
	ca.mu.Unlock()
	if !fresh {
		return nil, nil, nil, bad("badNonce", "nonce not issued or already used")
	}
	if prot.URL != ca.srv.URL+r.URL.Path {
		return nil, nil, nil, &caProblem{http.StatusUnauthorized, "unauthorized", "url header does not match the request"}
	}
	if prot.Alg != "ES256" {
		return nil, nil, nil, bad("badSignatureAlgorithm", "ES256 only")
	}
	var signer *ecdsa.PublicKey
	switch {
	case prot.JWK != nil && prot.Kid == "":
		x, errX := base64.RawURLEncoding.DecodeString(prot.JWK.X)
		y, errY := base64.RawURLEncoding.DecodeString(prot.JWK.Y)
		if prot.JWK.Kty != "EC" || prot.JWK.Crv != "P-256" || errX != nil || errY != nil {
			return nil, nil, nil, bad("badPublicKey", "P-256 jwk only")
		}
		signer = &ecdsa.PublicKey{Curve: elliptic.P256(), X: new(big.Int).SetBytes(x), Y: new(big.Int).SetBytes(y)}
		jwkKey = signer
	case prot.Kid != "" && prot.JWK == nil:
		idx, err := strconv.Atoi(strings.TrimPrefix(prot.Kid, ca.srv.URL+"/acct/"))
		ca.mu.Lock()
		if err == nil && idx >= 1 && idx <= len(ca.accounts) {
			signer = ca.accounts[idx-1]
		}
		ca.mu.Unlock()
		if signer == nil {
			return nil, nil, nil, &caProblem{http.StatusUnauthorized, "accountDoesNotExist", "unknown kid"}
		}
		acct = signer
	default:
		return nil, nil, nil, bad("malformed", "exactly one of jwk and kid")
	}
	sig, err := base64.RawURLEncoding.DecodeString(body.Signature)
	if err != nil || len(sig) != 64 {
		return nil, nil, nil, bad("malformed", "signature")
	}
	digest := sha256.Sum256([]byte(body.Protected + "." + body.Payload))
	if !ecdsa.Verify(signer, digest[:], new(big.Int).SetBytes(sig[:32]), new(big.Int).SetBytes(sig[32:])) {
		return nil, nil, nil, &caProblem{http.StatusUnauthorized, "unauthorized", "bad signature"}
	}
	if payload, err = base64.RawURLEncoding.DecodeString(body.Payload); err != nil {
		return nil, nil, nil, bad("malformed", "payload")
	}
	return payload, acct, jwkKey, nil
}

func (ca *testCA) newAccount(w http.ResponseWriter, key *ecdsa.PublicKey) {
	if key == nil {
		ca.problem(w, http.StatusBadRequest, "malformed", "newAccount needs a jwk")
		return
	}
	for i, k := range ca.accounts {
		if k.Equal(key) {
			w.Header().Set("Location", ca.url("/acct/%d", i+1))
			_ = json.NewEncoder(w).Encode(map[string]any{"status": "valid"})
			return
		}
	}
	ca.accounts = append(ca.accounts, key)
	w.Header().Set("Location", ca.url("/acct/%d", len(ca.accounts)))
	w.WriteHeader(http.StatusCreated)
	_ = json.NewEncoder(w).Encode(map[string]any{"status": "valid"})
}

func (ca *testCA) newOrder(w http.ResponseWriter, payload []byte) {
	var req struct {
		Identifiers []struct{ Type, Value string }
	}
	if err := json.Unmarshal(payload, &req); err != nil || len(req.Identifiers) != 1 || req.Identifiers[0].Type != "dns" {
		ca.problem(w, http.StatusBadRequest, "malformed", "one dns identifier")
		return
	}
	if ca.refuseOrder != nil && ca.refuseOrder(len(ca.orders)+1) {
		ca.orders = append(ca.orders, &caOrder{id: len(ca.orders), status: "invalid"})
		ca.emit("refused")
		ca.problem(w, http.StatusForbidden, "unauthorized", "test CA refuses this order")
		return
	}
	domain := req.Identifiers[0].Value
	tok := make([]byte, 16)
	_, _ = rand.Read(tok)
	z := &caAuthz{
		id: len(ca.authzs), domain: domain, token: base64.RawURLEncoding.EncodeToString(tok),
		status: "pending", chal: map[string]string{"http-01": "pending", "tls-alpn-01": "pending"},
	}
	ca.authzs = append(ca.authzs, z)
	o := &caOrder{id: len(ca.orders), domain: domain, authz: z.id, status: "pending"}
	ca.orders = append(ca.orders, o)
	w.Header().Set("Location", ca.url("/order/%d", o.id))
	w.WriteHeader(http.StatusCreated)
	_ = json.NewEncoder(w).Encode(ca.orderJSON(o))
}

func (ca *testCA) orderJSON(o *caOrder) map[string]any {
	out := map[string]any{
		"status":         o.status,
		"identifiers":    []map[string]string{{"type": "dns", "value": o.domain}},
		"authorizations": []string{ca.url("/authz/%d", o.authz)},
		"finalize":       ca.url("/finalize/%d", o.id),
	}
	if o.certDER != nil {
		out["certificate"] = ca.url("/cert/%d", o.id)
	}
	return out
}

func (ca *testCA) authzJSON(z *caAuthz) map[string]any {
	chals := make([]map[string]any, 0, 2)
	for _, typ := range []string{"http-01", "tls-alpn-01"} {
		chals = append(chals, map[string]any{
			"type": typ, "url": ca.url("/chal/%d/%s", z.id, typ), "token": z.token, "status": z.chal[typ],
		})
	}
	return map[string]any{
		"status":     z.status,
		"identifier": map[string]string{"type": "dns", "value": z.domain},
		"challenges": chals,
	}
}

func (ca *testCA) lookupOrder(w http.ResponseWriter, id string) *caOrder {
	i, err := strconv.Atoi(id)
	if err != nil || i < 0 || i >= len(ca.orders) {
		ca.problem(w, http.StatusNotFound, "malformed", "no such order")
		return nil
	}
	return ca.orders[i]
}

func (ca *testCA) lookupAuthz(w http.ResponseWriter, id string) *caAuthz {
	i, err := strconv.Atoi(id)
	if err != nil || i < 0 || i >= len(ca.authzs) {
		ca.problem(w, http.StatusNotFound, "malformed", "no such authorization")
		return nil
	}
	return ca.authzs[i]
}

// challenge validates synchronously, so the authorization is final by the
// client's first poll. A failed challenge invalidates the authorization and
// its order, as RFC 8555 section 7.1.6 requires.
func (ca *testCA) challenge(w http.ResponseWriter, path string, acct *ecdsa.PublicKey) {
	id, typ, _ := strings.Cut(path, "/")
	z := ca.lookupAuthz(w, id)
	if z == nil {
		return
	}
	if _, ok := z.chal[typ]; !ok {
		ca.problem(w, http.StatusBadRequest, "malformed", "unknown challenge type")
		return
	}
	if z.status == "pending" {
		keyAuth := z.token + "." + jwkThumbprint(acct)
		var err error
		switch typ {
		case "http-01":
			err = ca.checkHTTP01(z, keyAuth)
		case "tls-alpn-01":
			err = ca.checkTLSALPN01(z, keyAuth)
			if ca.afterALPN != nil {
				ca.afterALPN()
			}
		}
		if err != nil {
			z.chal[typ], z.status = "invalid", "invalid"
			ca.validations = append(ca.validations, typ+":fail")
			ca.t.Logf("test CA: %s for %s failed: %v", typ, z.domain, err)
		} else {
			z.chal[typ], z.status = "valid", "valid"
			ca.validations = append(ca.validations, typ+":ok")
		}
		for _, o := range ca.orders {
			if o.authz == z.id && o.status == "pending" {
				o.status = map[string]string{"valid": "ready", "invalid": "invalid"}[z.status]
			}
		}
	}
	_ = json.NewEncoder(w).Encode(map[string]any{
		"type": typ, "url": ca.url("/chal/%s", path), "token": z.token, "status": z.chal[typ],
	})
}

func (ca *testCA) checkHTTP01(z *caAuthz, keyAuth string) error {
	if ca.http01Addr == "" {
		return errors.New("nothing listens on port 80")
	}
	req, err := http.NewRequest(http.MethodGet, "http://"+ca.http01Addr+"/.well-known/acme-challenge/"+z.token, nil)
	if err != nil {
		return err
	}
	req.Host = z.domain
	client := &http.Client{
		Timeout:       5 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
	resp, err := client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
	if resp.StatusCode != http.StatusOK || strings.TrimSpace(string(body)) != keyAuth {
		return fmt.Errorf("http-01 answered %d %q", resp.StatusCode, body)
	}
	return nil
}

// idPeACMEIdentifier is RFC 8737's id-pe-acmeIdentifier.
var idPeACMEIdentifier = asn1.ObjectIdentifier{1, 3, 6, 1, 5, 5, 7, 1, 31}

func (ca *testCA) checkTLSALPN01(z *caAuthz, keyAuth string) error {
	if ca.alpnAddr == "" {
		return errors.New("nothing listens on port 443")
	}
	conn, err := tls.DialWithDialer(&net.Dialer{Timeout: 5 * time.Second}, "tcp", ca.alpnAddr, &tls.Config{
		ServerName:         z.domain,
		NextProtos:         []string{"acme-tls/1"},
		InsecureSkipVerify: true, //nolint:gosec // G402: RFC 8737 validation checks the self-signed challenge certificate below
		MinVersion:         tls.VersionTLS12,
	})
	if err != nil {
		return err
	}
	defer conn.Close()
	st := conn.ConnectionState()
	if st.NegotiatedProtocol != "acme-tls/1" || len(st.PeerCertificates) == 0 {
		return errors.New("acme-tls/1 not negotiated")
	}
	leaf := st.PeerCertificates[0]
	if len(leaf.DNSNames) != 1 || leaf.DNSNames[0] != z.domain {
		return fmt.Errorf("challenge certificate names %v", leaf.DNSNames)
	}
	want := sha256.Sum256([]byte(keyAuth))
	for _, ext := range leaf.Extensions {
		if !ext.Id.Equal(idPeACMEIdentifier) {
			continue
		}
		var got []byte
		if _, err := asn1.Unmarshal(ext.Value, &got); err != nil || !ext.Critical || !bytes.Equal(got, want[:]) {
			return errors.New("acmeIdentifier extension does not carry the key authorization")
		}
		return nil
	}
	return errors.New("no acmeIdentifier extension")
}

func (ca *testCA) finalize(w http.ResponseWriter, id string, payload []byte) {
	o := ca.lookupOrder(w, id)
	if o == nil {
		return
	}
	if o.status != "ready" {
		ca.problem(w, http.StatusForbidden, "orderNotReady", "order is "+o.status)
		return
	}
	var req struct{ CSR string }
	_ = json.Unmarshal(payload, &req)
	der, err := base64.RawURLEncoding.DecodeString(req.CSR)
	if err != nil {
		ca.problem(w, http.StatusBadRequest, "badCSR", "csr encoding")
		return
	}
	csr, err := x509.ParseCertificateRequest(der)
	if err != nil || csr.CheckSignature() != nil {
		ca.problem(w, http.StatusBadRequest, "badCSR", "csr signature")
		return
	}
	names := csr.DNSNames
	if len(names) == 0 && csr.Subject.CommonName != "" {
		names = []string{csr.Subject.CommonName}
	}
	if len(names) != 1 || names[0] != o.domain {
		ca.problem(w, http.StatusBadRequest, "badCSR", fmt.Sprintf("csr names %v, order is for %s", names, o.domain))
		return
	}
	ca.issued++
	notBefore, notAfter := ca.lifetime(ca.issued)
	leaf := &x509.Certificate{
		SerialNumber: big.NewInt(int64(1000 + ca.issued)),
		Subject:      pkix.Name{CommonName: o.domain},
		DNSNames:     []string{o.domain},
		NotBefore:    notBefore,
		NotAfter:     notAfter,
		KeyUsage:     x509.KeyUsageDigitalSignature,
		ExtKeyUsage:  []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
	}
	if o.certDER, err = x509.CreateCertificate(rand.Reader, leaf, ca.root, csr.PublicKey, ca.key); err != nil {
		ca.problem(w, http.StatusInternalServerError, "serverInternal", err.Error())
		return
	}
	o.status = "valid"
	ca.emit("issued")
	_ = json.NewEncoder(w).Encode(ca.orderJSON(o))
}

// sign issues a certificate for key outside the ACME flow, for a test that
// seeds the manager's cache.
func (ca *testCA) sign(t *testing.T, domain string, pub crypto.PublicKey, notBefore, notAfter time.Time) []byte {
	t.Helper()
	der, err := x509.CreateCertificate(rand.Reader, &x509.Certificate{
		SerialNumber: big.NewInt(time.Now().UnixNano()),
		Subject:      pkix.Name{CommonName: domain},
		DNSNames:     []string{domain},
		NotBefore:    notBefore,
		NotAfter:     notAfter,
		KeyUsage:     x509.KeyUsageDigitalSignature,
		ExtKeyUsage:  []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
	}, ca.root, pub, ca.key)
	if err != nil {
		t.Fatal(err)
	}
	return der
}

// jwkThumbprint is RFC 7638's thumbprint of a P-256 key.
func jwkThumbprint(k *ecdsa.PublicKey) string {
	b64 := func(n *big.Int) string {
		buf := make([]byte, 32)
		return base64.RawURLEncoding.EncodeToString(n.FillBytes(buf))
	}
	canon := `{"crv":"P-256","kty":"EC","x":"` + b64(k.X) + `","y":"` + b64(k.Y) + `"}`
	sum := sha256.Sum256([]byte(canon))
	return base64.RawURLEncoding.EncodeToString(sum[:])
}
