// Command voiceprobe measures how long LiveKit takes to relay a voice packet
// while a load test fills the room around it.
//
// It joins one room as two extra participants: a talker that publishes an Opus
// track and stamps the send time into every 20 ms packet, and a listener that
// subscribes to that track and reads the stamp back on arrival. Both run in
// this process, so they share one clock and the difference is the relay's
// own delay: signalling, SFU forwarding and the loopback hop. It is NOT
// mouth-to-ear: no sound card, encoder, jitter buffer or internet is in the
// path, and E2EE is off because the SFU never decrypts frames anyway.
//
// The payload is not real Opus. The SFU forwards RTP without decoding it, so a
// stamp in place of audio costs it the same as speech does.
//
// Usage (Server/scripts/voice-load.sh runs it beside `lk load-test`):
//
//	LIVEKIT_API_KEY=... LIVEKIT_API_SECRET=... \
//	  go run ./cmd/voiceprobe -url ws://127.0.0.1:7880 -room capacity-1 -duration 60s
//
// It prints one line, `voiceprobe: sent=N received=N lost_pct=X p50_ms=X
// p95_ms=X p99_ms=X max_ms=X`, and exits 1 when it could not measure: no
// subscription inside -join-timeout, or fewer than half the packets back.
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"os"
	"os/signal"
	"time"
)

const (
	talkerIdentity   = "voiceprobe-talker"
	listenerIdentity = "voiceprobe-listener"
	packetInterval   = 20 * time.Millisecond
	// The size of a 20 ms Opus voice frame at OwnCord's voice bitrate, so a
	// probe packet weighs on the SFU what a spoken one does.
	payloadBytes = 80
	// Below this share of packets back the delay figure describes a broken
	// path rather than a loaded one.
	minReceivedShare = 0.5
)

var (
	errNoSubscription = errors.New("the listener never received the talker's track")
	errTooFewPackets  = errors.New("too few packets came back to measure")
)

func main() {
	os.Exit(realMain())
}

// realMain returns the exit code, so every deferred cleanup runs first.
func realMain() int {
	url := flag.String("url", "ws://127.0.0.1:7880", "LiveKit signalling URL")
	room := flag.String("room", "", "room to join (the load test's room)")
	duration := flag.Duration("duration", 60*time.Second, "how long to send once the listener is subscribed")
	joinTimeout := flag.Duration("join-timeout", 60*time.Second, "how long to wait for the listener's subscription")
	flag.Parse()

	if *room == "" {
		fmt.Fprintln(os.Stderr, "voiceprobe: -room is required")
		return 2
	}
	key, secret := os.Getenv("LIVEKIT_API_KEY"), os.Getenv("LIVEKIT_API_SECRET")
	if key == "" || secret == "" {
		fmt.Fprintln(os.Stderr, "voiceprobe: LIVEKIT_API_KEY and LIVEKIT_API_SECRET must be set")
		return 2
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt)
	defer stop()

	res, err := run(ctx, probeConfig{
		url:         *url,
		room:        *room,
		apiKey:      key,
		apiSecret:   secret,
		duration:    *duration,
		joinTimeout: *joinTimeout,
	})
	if err != nil {
		fmt.Fprintf(os.Stderr, "voiceprobe: %v\n", err)
		return 1
	}
	fmt.Println(res.String())
	return 0
}
