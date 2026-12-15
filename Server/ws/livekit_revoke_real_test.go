package ws

import (
	"context"
	"net/http"
	"testing"
)

// rtcValidate asks the media server whether it would accept a join with token, without joining: a
// refused join through the SDK leaves SDK goroutines behind.
func rtcValidate(t *testing.T, token string) int {
	t.Helper()
	req, err := http.NewRequestWithContext(t.Context(), http.MethodGet, "http://127.0.0.1:7880/rtc/validate", nil)
	if err != nil {
		t.Fatalf("validate request: %v", err)
	}
	req.Header.Set("Authorization", "Bearer "+token)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("validate: %v", err)
	}
	_ = resp.Body.Close()
	return resp.StatusCode
}

// The real-SFU proof for token revocation on the bundled media server (livekitproc writes
// token_revocation into its config): a removed join cannot connect again on a token issued before
// the removal, while a fresh join of the same member, and a credential issued after a grant change
// (what the signalling proxy dials with), still connect. Skipped unless OWNCORD_LIVEKIT_TEST_BINARY
// is set, like the other real-SFU proofs in this package.
//
//nolint:paralleltest // starts a LiveKit server on its fixed ports (7880, 7881)
func TestRealLiveKit_RemovedJoinTokenRefused(t *testing.T) {
	cfg := startDataProofSFU(t)
	client := dataProofClient(t, cfg, false)
	const userID = int64(41)
	url := cfg.LiveKitURL

	kicked := dataProofToken(t, client, userID, "join-kicked", true)
	refresh := dataProofToken(t, client, userID, "join-kicked", true)
	first := dataProofJoin(t, url, kicked)
	identity := participantIdentity(userID, "join-kicked")
	dataProofEventually(t, "the member to be in the room", func() bool {
		return first.room.LocalParticipant.Identity() == identity
	})

	if err := client.RemoveParticipant(context.Background(), dataProofChannel, userID, "join-kicked"); err != nil {
		t.Fatalf("RemoveParticipant: %v", err)
	}
	for name, token := range map[string]string{"join token": kicked, "token issued for the same join": refresh} {
		if status := rtcValidate(t, token); status != http.StatusUnauthorized {
			t.Fatalf("the removed join's %s got %d from the media server, want 401", name, status)
		}
	}

	// A new join is a new identity and is untouched by the removal.
	freshToken := dataProofToken(t, client, userID, "join-fresh", true)
	if status := rtcValidate(t, freshToken); status != http.StatusOK {
		t.Fatalf("a fresh join's token got %d from the media server, want 200", status)
	}
	fresh := dataProofJoin(t, url, freshToken)
	if fresh.room.LocalParticipant.Identity() != participantIdentity(userID, "join-fresh") {
		t.Fatalf("fresh join identity = %q", fresh.room.LocalParticipant.Identity())
	}

	// A grant change revokes that identity's older tokens on the media server; a credential issued
	// afterwards, as the signalling proxy issues one for every connection, still connects.
	if err := client.updateParticipantPublishing(context.Background(), dataProofChannel, userID, "join-fresh", false, false, false); err != nil {
		t.Fatalf("updateParticipantPublishing: %v", err)
	}
	fresh.room.Disconnect()
	again := dataProofJoin(t, url, dataProofToken(t, client, userID, "join-fresh", true))
	if again.room.LocalParticipant.Identity() != participantIdentity(userID, "join-fresh") {
		t.Fatalf("rejoin identity = %q", again.room.LocalParticipant.Identity())
	}
}
