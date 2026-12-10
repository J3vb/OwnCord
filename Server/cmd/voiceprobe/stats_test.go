package main

import (
	"errors"
	"strings"
	"testing"
	"time"
)

func TestStampRoundTrip(t *testing.T) {
	buf := make([]byte, payloadBytes)
	at := time.Unix(1_765_000_000, 123_456_789)
	stampPayload(buf, at)
	got, ok := readStamp(buf)
	if !ok || !got.Equal(at) {
		t.Fatalf("readStamp = %v, %v; want %v, true", got, ok, at)
	}
}

func TestReadStampRejectsForeignPayloads(t *testing.T) {
	cases := map[string][]byte{
		"too short":             make([]byte, stampLen-1),
		"SFU silence frame":     {0xf8, 0xff, 0xfe},
		"long, but not stamped": make([]byte, payloadBytes),
	}
	for name, payload := range cases {
		if _, ok := readStamp(payload); ok {
			t.Errorf("%s: readStamp accepted a payload the probe never sent", name)
		}
	}
}

func TestSummarizeQuantiles(t *testing.T) {
	delays := make([]time.Duration, 0, 100)
	// Reverse order, so the test also proves summarize sorts.
	for i := 100; i >= 1; i-- {
		delays = append(delays, time.Duration(i)*time.Millisecond)
	}
	res, err := summarize(100, delays)
	if err != nil {
		t.Fatalf("summarize: %v", err)
	}
	want := map[string][2]time.Duration{
		"p50": {res.p50, 50 * time.Millisecond},
		"p95": {res.p95, 95 * time.Millisecond},
		"p99": {res.p99, 99 * time.Millisecond},
		"max": {res.max, 100 * time.Millisecond},
	}
	for name, pair := range want {
		if pair[0] != pair[1] {
			t.Errorf("%s = %v, want %v", name, pair[0], pair[1])
		}
	}
	if delays[0] != 100*time.Millisecond {
		t.Error("summarize reordered the caller's slice")
	}
}

func TestSummarizeRefusesABrokenPath(t *testing.T) {
	cases := map[string]struct {
		sent   int
		delays []time.Duration
	}{
		"nothing back":     {sent: 100},
		"under half back":  {sent: 100, delays: make([]time.Duration, 49)},
		"nothing was sent": {sent: 0, delays: []time.Duration{time.Millisecond}},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			if _, err := summarize(tc.sent, tc.delays); !errors.Is(err, errTooFewPackets) {
				t.Fatalf("summarize error = %v, want errTooFewPackets", err)
			}
		})
	}
}

func TestResultLine(t *testing.T) {
	res, err := summarize(4, []time.Duration{time.Millisecond, 2 * time.Millisecond, 1500 * time.Microsecond})
	if err != nil {
		t.Fatalf("summarize: %v", err)
	}
	line := res.String()
	for _, part := range []string{"sent=4", "received=3", "lost_pct=25.00", "p50_ms=1.50", "max_ms=2.00"} {
		if !strings.Contains(line, part) {
			t.Errorf("%q lacks %q", line, part)
		}
	}
}
