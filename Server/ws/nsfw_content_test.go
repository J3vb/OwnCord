package ws

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"
)

// TestNSFW_EveryServerFrameKindIsClassified guards the generated FrameFacts
// table against protocol/schema.json: every server->client wire name the schema
// registers has a fact and the table names nothing else, so a stale
// message_types.go (the generator not re-run) fails here as well as in
// `make protocol-verify`. The generator itself refuses a frame without a
// `content` fact, so a new frame has to choose between content and metadata.
//
// It reads the registry straight from protocol/schema.json (the same source
// api's TestAbsenceContract_NoFederationDirectoryOrListingWireTypes reads).
func TestNSFW_EveryServerFrameKindIsClassified(t *testing.T) {
	t.Parallel()
	raw, err := os.ReadFile(filepath.Join("..", "..", "protocol", "schema.json"))
	if err != nil {
		t.Fatalf("read protocol/schema.json: %v", err)
	}
	var schema struct {
		ServerToClient []struct {
			Wire    string `json:"wire"`
			Content *bool  `json:"content"`
		} `json:"server_to_client"`
	}
	if err := json.Unmarshal(raw, &schema); err != nil {
		t.Fatalf("parse protocol/schema.json: %v", err)
	}
	if len(schema.ServerToClient) < 30 {
		t.Fatalf("read only %d server->client kinds from the schema; expected the full protocol (>= 30)",
			len(schema.ServerToClient))
	}

	registered := make(map[string]bool, len(schema.ServerToClient))
	for _, m := range schema.ServerToClient {
		registered[m.Wire] = true
		fact, ok := FrameFacts[m.Wire]
		switch {
		case !ok:
			t.Errorf("server->client kind %q has no FrameFacts entry; run `go run ./cmd/genprotocol` from Server/", m.Wire)
		case m.Content == nil:
			t.Errorf("server->client kind %q declares no content fact in protocol/schema.json", m.Wire)
		case fact.Content != *m.Content:
			t.Errorf("FrameFacts[%q].Content = %v, schema says %v; run `go run ./cmd/genprotocol` from Server/",
				m.Wire, fact.Content, *m.Content)
		}
	}
	// The reverse direction: nothing in the table names a kind that is not
	// registered, so a renamed or removed type does not leave a stale entry.
	for kind := range FrameFacts {
		if !registered[kind] {
			t.Errorf("FrameFacts has %q, which is not a registered server->client kind", kind)
		}
	}
}

// TestDeliverBroadcast_NSFWGateStillRateLimited is P2-5: the B5-7 content gate
// must not bypass the channel's topic rate limiter — the limiter still runs
// first inside deliverBroadcast's default (topic-Publish) branch, ahead of the
// seq allocation, exactly like an unfiltered broadcast. Modelled on
// TestDeliverBroadcast_ShedFrameLeavesNoSeqGap.
//
// The gate used to be a caller-supplied contentFilter, which this test could
// hand a literal for. It is now a channel id resolved at dispatch time
// (OC-0449), so the test drives a real labelled channel and a recipient who
// actually holds an acknowledgement — the only shape that produces a non-nil
// filter, and therefore the only one that proves anything about it.
//
//nolint:paralleltest // sets topicRateWindow
func TestDeliverBroadcast_NSFWGateStillRateLimited(t *testing.T) {
	f := newNSFWGateFixture(t)
	send := registerEmitTestClient(f.hub, f.aliceID, f.labelledID)

	// The whole burst must land in one limiter window; a loaded -race runner
	// can take over a second to deliver 120 frames and refill the bucket.
	saved := topicRateWindow.Load()
	topicRateWindow.Store(int64(time.Hour))
	t.Cleanup(func() { topicRateWindow.Store(saved) })

	total := topicRateLimitPerSecond + 20
	for range total {
		f.hub.deliverBroadcast(broadcastMsg{
			channelID:     f.labelledID,
			msg:           []byte(`{"type":"chat_message"}`),
			nsfwChannelID: f.labelledID,
		})
	}

	delivered := 0
drain:
	for {
		select {
		case _, ok := <-send:
			if !ok {
				break drain
			}
			delivered++
		default:
			break drain
		}
	}

	if delivered != topicRateLimitPerSecond {
		t.Fatalf("delivered %d content-gated frames out of %d sent, want exactly %d (the topic limiter) — "+
			"the NSFW gate must not bypass deliverBroadcast's per-channel rate limit",
			delivered, total, topicRateLimitPerSecond)
	}
}
