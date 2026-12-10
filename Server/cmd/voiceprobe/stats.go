package main

import (
	"encoding/binary"
	"fmt"
	"slices"
	"time"
)

// stampMagic opens every probe payload. The SFU also sends frames of its own
// down an audio track (silence while a track starts or resumes), and those
// must not be read as stamps.
var stampMagic = [4]byte{'O', 'C', 'V', 'P'}

const stampLen = len(stampMagic) + 8

// stampPayload writes the magic and the send time into the start of buf.
func stampPayload(buf []byte, sent time.Time) {
	copy(buf, stampMagic[:])
	binary.BigEndian.PutUint64(buf[len(stampMagic):], uint64(sent.UnixNano())) //nolint:gosec // a wall-clock nanosecond count is positive until 2262
}

// readStamp returns the send time stampPayload wrote, and false for any
// packet that is not a probe packet.
func readStamp(payload []byte) (sent time.Time, ok bool) {
	if len(payload) < stampLen || [4]byte(payload[:len(stampMagic)]) != stampMagic {
		return time.Time{}, false
	}
	return time.Unix(0, int64(binary.BigEndian.Uint64(payload[len(stampMagic):]))), true //nolint:gosec // the inverse of stampPayload
}

// result is one probe run's outcome.
type result struct {
	sent     int
	received int
	p50      time.Duration
	p95      time.Duration
	p99      time.Duration
	max      time.Duration
}

// summarize turns the per-packet delays into the published figures. Quantiles
// are nearest-rank on the sorted sample, so p99 of 100 samples is the 99th.
func summarize(sent int, delays []time.Duration) (res result, err error) {
	res = result{sent: sent, received: len(delays)}
	if len(delays) == 0 || sent <= 0 || float64(len(delays)) < minReceivedShare*float64(sent) {
		return res, fmt.Errorf("%w: %d of %d", errTooFewPackets, len(delays), sent)
	}
	sorted := slices.Clone(delays)
	slices.Sort(sorted)
	res.p50 = quantile(sorted, 0.50)
	res.p95 = quantile(sorted, 0.95)
	res.p99 = quantile(sorted, 0.99)
	res.max = sorted[len(sorted)-1]
	return res, nil
}

// quantile is the nearest-rank quantile of an ascending, non-empty slice.
func quantile(sorted []time.Duration, q float64) time.Duration {
	rank := int(q*float64(len(sorted)) + 0.999999)
	rank = max(rank, 1)
	rank = min(rank, len(sorted))
	return sorted[rank-1]
}

// lostPercent is the share of sent packets that never arrived. Late joins are
// excluded by construction: sending starts only once the listener is
// subscribed.
func (r result) lostPercent() float64 {
	if r.sent <= 0 {
		return 0
	}
	lost := max(r.sent-r.received, 0)
	return 100 * float64(lost) / float64(r.sent)
}

func (r result) String() string {
	ms := func(d time.Duration) string { return fmt.Sprintf("%.2f", float64(d)/float64(time.Millisecond)) }
	return fmt.Sprintf("voiceprobe: sent=%d received=%d lost_pct=%.2f p50_ms=%s p95_ms=%s p99_ms=%s max_ms=%s",
		r.sent, r.received, r.lostPercent(), ms(r.p50), ms(r.p95), ms(r.p99), ms(r.max))
}
