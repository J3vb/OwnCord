package livekitproc_test

import (
	"context"
	"net"
	"os"
	"testing"
	"time"

	"github.com/livekit/protocol/auth"
	lksdk "github.com/livekit/server-sdk-go/v2"
	"github.com/pion/webrtc/v4"
	"github.com/pion/webrtc/v4/pkg/media"

	"github.com/J3vb/OwnCord/Server/config"
	"github.com/J3vb/OwnCord/Server/livekitproc"
)

// This is the real-SFU proof for single-port UDP (O1): OwnCord's *generated*
// livekit.yaml is handed to a real livekit-server binary, a real WebRTC client
// joins, publishes audio, and a second client receives RTP over it — once with
// the shipped 50000-60000 range and once with voice.udp_port. Single-port mode
// is untested upstream, and a YAML-only assertion cannot tell whether LiveKit
// accepts the result, so this is the only test that proves the mode carries
// media.
//
// It is skipped unless OWNCORD_LIVEKIT_TEST_BINARY names a real livekit-server,
// the same skip-not-pass convention as the smoke drill: CI's Server Build & Test
// (ubuntu) leg installs the pinned binary and sets it, and a local run without
// it reports skipped rather than a false pass.
//
// The binary binds the ports in the generated config (HTTP 7880, TCP 7881, and
// the UDP port), so the test is designed for the dedicated CI runner, not for a
// machine already running LiveKit.
const livekitEnv = "OWNCORD_LIVEKIT_TEST_BINARY"

func realLiveKitBinary(t *testing.T) string {
	t.Helper()
	bin := os.Getenv(livekitEnv)
	if bin == "" {
		t.Skipf("set %s to a real livekit-server binary to run this proof", livekitEnv)
	}
	// Set but unusable is a failure, not a skip: CI sets it on the leg that
	// installed the binary, and a bad path there must not read as a pass.
	if _, err := os.Stat(bin); err != nil {
		t.Fatalf("%s=%q is not a usable file: %v", livekitEnv, bin, err)
	}
	return bin
}

func freeUDPPort(t *testing.T) int {
	t.Helper()
	conn, err := net.ListenPacket("udp4", "127.0.0.1:0")
	mustDo(t, "reserving a UDP port", err)
	port := conn.LocalAddr().(*net.UDPAddr).Port
	_ = conn.Close()
	return port
}

// runVoiceOverGeneratedConfig generates OwnCord's config for cfg, starts the
// real binary on it, and returns once media published by one client reaches
// another. It fails the test if no RTP arrives.
func runVoiceOverGeneratedConfig(t *testing.T, cfg *config.VoiceConfig, binary string) {
	t.Helper()

	dataDir := t.TempDir()
	cfg.LiveKitBinaryPath = binary
	cfg.LiveKitURL = "ws://127.0.0.1:7880"
	proc := livekitproc.New(cfg, dataDir)

	mustDo(t, "starting livekit", proc.Start())
	t.Cleanup(proc.Stop)

	ctx := context.Background()
	waited := time.Now()
	for {
		ok, herr := proc.HealthCheck(ctx)
		if ok {
			break
		}
		if time.Since(waited) > 20*time.Second {
			t.Fatalf("livekit did not become healthy: %v", herr)
		}
		time.Sleep(250 * time.Millisecond)
	}

	const (
		key    = "testkey"
		secret = "testsecret-at-least-32-characters-long"
	)
	token := func(identity string) string {
		at := auth.NewAccessToken(key, secret)
		at.SetVideoGrant(&auth.VideoGrant{RoomJoin: true, Room: "single-port-proof"})
		at.SetIdentity(identity)
		s, err := at.ToJWT()
		mustDo(t, "minting token", err)
		return s
	}

	received := make(chan struct{}, 1)
	subscribed := make(chan *lksdk.RemoteTrackPublication, 1)
	sub, err := lksdk.ConnectToRoomWithToken(cfg.LiveKitURL, token("subscriber"), &lksdk.RoomCallback{
		OnTrackSubscribed: func(track *webrtc.TrackRemote, remote *lksdk.RemoteTrackPublication, _ *lksdk.RemoteParticipant) {
			select {
			case subscribed <- remote:
			default:
			}
			go func() {
				for {
					if _, _, rerr := track.ReadRTP(); rerr != nil {
						return
					}
					select {
					case received <- struct{}{}:
					default:
					}
				}
			}()
		},
	})
	if err != nil {
		t.Fatalf("subscriber join: %v", err)
	}
	defer sub.Disconnect()

	pub, err := lksdk.ConnectToRoomWithToken(cfg.LiveKitURL, token("publisher"), &lksdk.RoomCallback{})
	mustDo(t, "publisher join", err)
	defer pub.Disconnect()

	track, err := lksdk.NewLocalTrack(webrtc.RTPCodecCapability{MimeType: webrtc.MimeTypeOpus})
	mustDo(t, "local track", err)
	if _, err := pub.LocalParticipant.PublishTrack(track, &lksdk.TrackPublicationOptions{Name: "audio"}); err != nil {
		t.Fatalf("publish: %v", err)
	}
	stop := make(chan struct{})
	defer close(stop)
	go func() {
		tick := time.NewTicker(20 * time.Millisecond)
		defer tick.Stop()
		for {
			select {
			case <-stop:
				return
			case <-tick.C:
				_ = track.WriteSample(media.Sample{Data: []byte{0xf8, 0xff, 0xfe}, Duration: 20 * time.Millisecond}, nil)
			}
		}
	}()

	select {
	case <-received:
	case <-time.After(20 * time.Second):
		t.Fatal("no RTP received — the generated config does not carry media")
	}

	// RTP arriving is not enough: it must have come over the configured UDP
	// port (or range), not a fallback such as the TCP 7881 candidate.
	remote := <-subscribed
	var pair *webrtc.ICECandidatePair
	for deadline := time.Now().Add(5 * time.Second); pair == nil; time.Sleep(100 * time.Millisecond) {
		pair, err = remote.Receiver().Transport().ICETransport().GetSelectedCandidatePair()
		mustDo(t, "selected candidate pair", err)
		if pair == nil && time.Now().After(deadline) {
			t.Fatal("no selected ICE candidate pair on the subscriber")
		}
	}
	if pair.Remote.Protocol != webrtc.ICEProtocolUDP {
		t.Fatalf("media travelled over %s, want UDP (pair %s)", pair.Remote.Protocol, pair)
	}
	assertSFUPort(t, cfg, pair, sub.LocalParticipant.GetSubscriberPeerConnection())
}

// assertSFUPort checks the SFU's side of the selected pair against the
// configured port or range. A peer-reflexive address is the source the packets
// showed on arrival, which the kernel's NAT may have rewritten, so it does not
// name the SFU's socket. The ports the SFU offered do: each one is a socket it
// opened, so all of them must be configured ones.
func assertSFUPort(t *testing.T, cfg *config.VoiceConfig, pair *webrtc.ICECandidatePair, pc *webrtc.PeerConnection) {
	t.Helper()
	low, high := 50000, 60000
	if cfg.UDPPort > 0 {
		low, high = cfg.UDPPort, cfg.UDPPort
	}
	ports := []int{int(pair.Remote.Port)}
	if pair.Remote.Typ == webrtc.ICECandidateTypePrflx {
		ports = offeredUDPPorts(pc)
		if len(ports) == 0 {
			t.Fatalf("the SFU offered no UDP port (pair %s)", pair)
		}
	}
	for _, port := range ports {
		if port < low || port > high {
			t.Fatalf("the SFU uses UDP port %d, want one in %d-%d (pair %s)", port, low, high, pair)
		}
	}
}

func offeredUDPPorts(pc *webrtc.PeerConnection) []int {
	var ports []int
	for _, stat := range pc.GetStats() {
		c, ok := stat.(webrtc.ICECandidateStats)
		if ok && c.Type == webrtc.StatsTypeRemoteCandidate && c.Protocol == "udp" &&
			c.CandidateType != webrtc.ICECandidateTypePrflx {
			ports = append(ports, int(c.Port))
		}
	}
	return ports
}

// Single-port mode carries real media.
func TestRealLiveKit_SinglePortUDPCarriesMedia(t *testing.T) {
	binary := realLiveKitBinary(t)
	runVoiceOverGeneratedConfig(t, &config.VoiceConfig{
		LiveKitAPIKey:    "testkey",
		LiveKitAPISecret: "testsecret-at-least-32-characters-long",
		NodeIP:           "127.0.0.1",
		UDPPort:          freeUDPPort(t),
	}, binary)
}

// The shipped range mode still carries media, so the new option does not
// regress the default.
func TestRealLiveKit_PortRangeCarriesMedia(t *testing.T) {
	binary := realLiveKitBinary(t)
	runVoiceOverGeneratedConfig(t, &config.VoiceConfig{
		LiveKitAPIKey:    "testkey",
		LiveKitAPISecret: "testsecret-at-least-32-characters-long",
		NodeIP:           "127.0.0.1",
		UDPPort:          0,
	}, binary)
}
