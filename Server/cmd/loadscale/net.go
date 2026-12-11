package main

import (
	"bytes"
	"context"
	"crypto/tls"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"time"

	"github.com/coder/websocket"
)

// Every outbound call this driver makes goes to the server under test, which
// the workflow booted on loopback moments earlier.

const (
	// k6's default request timeout, so a slow login is a measurement rather
	// than a transport error.
	httpTimeout = 60 * time.Second
	dialTimeout = 60 * time.Second
	// The ready frame carries the member list and grows with the population.
	readLimit = 64 << 20
	maxBody   = 1 << 20
)

type clients struct {
	http *http.Client
	ws   *http.Client
}

// newClients builds the HTTP and WebSocket clients. insecureSkipTLSVerify is
// k6's --insecure-skip-tls-verify, and off unless the invoker asks: the load
// workflow's server serves a self-signed certificate.
func newClients(insecureSkipTLSVerify bool) *clients {
	tlsConf := &tls.Config{InsecureSkipVerify: insecureSkipTLSVerify} // #nosec G402 -- opt-in, for a self-signed server under test
	dialer := &net.Dialer{Timeout: 30 * time.Second, KeepAlive: 30 * time.Second}
	return &clients{
		http: &http.Client{
			Timeout: httpTimeout,
			Transport: &http.Transport{
				TLSClientConfig: tlsConf, DialContext: dialer.DialContext,
				MaxIdleConns: 1024, MaxIdleConnsPerHost: 1024, IdleConnTimeout: 90 * time.Second,
			},
		},
		// A WebSocket dial is a fresh connection and TLS handshake each time,
		// as a returning client's is.
		ws: &http.Client{
			Transport: &http.Transport{TLSClientConfig: tlsConf, DialContext: dialer.DialContext, DisableKeepAlives: true},
		},
	}
}

func (c *clients) dialWS(ctx context.Context, url, forwardedFor string) (*websocket.Conn, error) {
	dctx, cancel := context.WithTimeout(ctx, dialTimeout)
	defer cancel()
	conn, resp, err := websocket.Dial(dctx, url, &websocket.DialOptions{
		HTTPClient: c.ws,
		HTTPHeader: http.Header{"X-Forwarded-For": []string{forwardedFor}},
	})
	if resp != nil && resp.Body != nil {
		_ = resp.Body.Close()
	}
	if err != nil {
		return nil, fmt.Errorf("dial %s: %w", url, err)
	}
	conn.SetReadLimit(readLimit)
	return conn, nil
}

// httpReply is what a caller needs of an answer: status 0 is a transport
// failure, as k6 reports one.
type httpReply struct {
	status     int
	body       []byte
	retryAfter string
}

func (c *clients) do(ctx context.Context, method, url, forwardedFor string, body any, headers ...[2]string) httpReply {
	var reader io.Reader
	if body != nil {
		raw, err := json.Marshal(body)
		if err != nil {
			return httpReply{}
		}
		reader = bytes.NewReader(raw)
	}
	req, err := http.NewRequestWithContext(ctx, method, url, reader)
	if err != nil {
		return httpReply{}
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if forwardedFor != "" {
		req.Header.Set("X-Forwarded-For", forwardedFor)
	}
	for _, h := range headers {
		req.Header.Set(h[0], h[1])
	}
	resp, err := c.http.Do(req)
	if err != nil {
		return httpReply{}
	}
	defer func() { _ = resp.Body.Close() }()
	data, err := io.ReadAll(io.LimitReader(resp.Body, maxBody))
	if err != nil {
		return httpReply{}
	}
	return httpReply{status: resp.StatusCode, body: data, retryAfter: resp.Header.Get("Retry-After")}
}
