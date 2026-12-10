package main

import (
	"context"
	"fmt"
	"sync"
	"time"

	"github.com/livekit/protocol/livekit"
	lksdk "github.com/livekit/server-sdk-go/v2"
	"github.com/pion/webrtc/v4"
	"github.com/pion/webrtc/v4/pkg/media"
)

type probeConfig struct {
	url         string
	room        string
	apiKey      string
	apiSecret   string
	duration    time.Duration
	joinTimeout time.Duration
}

// drainGrace is how long the listener keeps reading after the last packet is
// sent, so the tail of the run is not counted as lost.
const drainGrace = time.Second

// run joins the listener first, then the talker, waits until the listener is
// subscribed, sends for cfg.duration and summarizes what came back.
func run(ctx context.Context, cfg probeConfig) (res result, err error) {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()

	// Sized for every packet of the run, so the reader never blocks on a
	// slow collector and a full buffer cannot become measured delay.
	expected := int(cfg.duration/packetInterval) + 1
	delays := make(chan time.Duration, expected+64)
	subscribed := make(chan struct{})
	// The SDK may deliver callbacks on more than one goroutine.
	var once sync.Once

	cb := &lksdk.RoomCallback{ParticipantCallback: lksdk.ParticipantCallback{
		OnTrackSubscribed: func(track *webrtc.TrackRemote, _ *lksdk.RemoteTrackPublication, rp *lksdk.RemoteParticipant) {
			if rp.Identity() != talkerIdentity {
				return
			}
			once.Do(func() {
				go readDelays(ctx, track, delays)
				close(subscribed)
			})
		},
	}}

	info := func(identity string) lksdk.ConnectInfo {
		return lksdk.ConnectInfo{APIKey: cfg.apiKey, APISecret: cfg.apiSecret, RoomName: cfg.room, ParticipantIdentity: identity}
	}
	listener, err := lksdk.ConnectToRoom(cfg.url, info(listenerIdentity), cb)
	if err != nil {
		return res, fmt.Errorf("listener join: %w", err)
	}
	defer listener.Disconnect()
	talker, err := lksdk.ConnectToRoom(cfg.url, info(talkerIdentity), &lksdk.RoomCallback{})
	if err != nil {
		return res, fmt.Errorf("talker join: %w", err)
	}
	defer talker.Disconnect()

	track, err := lksdk.NewLocalSampleTrack(webrtc.RTPCodecCapability{MimeType: webrtc.MimeTypeOpus, ClockRate: 48000, Channels: 2})
	if err != nil {
		return res, fmt.Errorf("creating the probe track: %w", err)
	}
	if _, err = talker.LocalParticipant.PublishTrack(track, &lksdk.TrackPublicationOptions{
		Name:   "voiceprobe",
		Source: livekit.TrackSource_MICROPHONE,
	}); err != nil {
		return res, fmt.Errorf("publishing the probe track: %w", err)
	}

	select {
	case <-subscribed:
	case <-time.After(cfg.joinTimeout):
		return res, fmt.Errorf("%w within %s", errNoSubscription, cfg.joinTimeout)
	case <-ctx.Done():
		return res, fmt.Errorf("waiting for the subscription: %w", ctx.Err())
	}

	sent, err := send(ctx, track, cfg.duration)
	if err != nil {
		return res, err
	}

	collected := make([]time.Duration, 0, sent)
	grace := time.After(drainGrace)
	for {
		select {
		case d := <-delays:
			collected = append(collected, d)
		case <-grace:
			res, err = summarize(sent, collected)
			return res, err
		}
	}
}

// send writes one stamped packet every packetInterval for d and returns how
// many it wrote.
func send(ctx context.Context, track *lksdk.LocalTrack, d time.Duration) (sent int, err error) {
	buf := make([]byte, payloadBytes)
	tick := time.NewTicker(packetInterval)
	defer tick.Stop()
	end := time.Now().Add(d)
	for time.Now().Before(end) {
		select {
		case <-ctx.Done():
			return sent, fmt.Errorf("sending: %w", ctx.Err())
		case <-tick.C:
		}
		stampPayload(buf, time.Now())
		if err = track.WriteSample(media.Sample{Data: buf, Duration: packetInterval}, nil); err != nil {
			return sent, fmt.Errorf("writing packet %d: %w", sent+1, err)
		}
		sent++
	}
	return sent, nil
}

// readDelays reads the subscribed track until the room closes it or ctx ends,
// and reports each packet's relay delay. A full channel drops the sample
// rather than block the RTP reader.
func readDelays(ctx context.Context, track *webrtc.TrackRemote, out chan<- time.Duration) {
	for ctx.Err() == nil {
		pkt, _, err := track.ReadRTP()
		if err != nil {
			return
		}
		sent, ok := readStamp(pkt.Payload)
		if !ok {
			continue
		}
		select {
		case out <- time.Since(sent):
		default:
		}
	}
}
