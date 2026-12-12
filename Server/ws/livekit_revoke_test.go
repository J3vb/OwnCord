package ws_test

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/livekit/protocol/livekit"
	"google.golang.org/protobuf/proto"

	"github.com/J3vb/OwnCord/Server/config"
	"github.com/J3vb/OwnCord/Server/ws"
)

// removeRecorder is a room service that records each RemoveParticipant request and answers the
// first `refuse` of them with the given Twirp error code.
type removeRecorder struct {
	mu       sync.Mutex
	requests []*livekit.RoomParticipantIdentity
	refuse   int
	code     string
}

func (r *removeRecorder) seen() []*livekit.RoomParticipantIdentity {
	r.mu.Lock()
	defer r.mu.Unlock()
	return append([]*livekit.RoomParticipantIdentity(nil), r.requests...)
}

func removeRecorderClient(t *testing.T, rec *removeRecorder) *ws.LiveKitClient {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		if !strings.HasSuffix(req.URL.Path, "/RemoveParticipant") {
			http.Error(w, "unexpected rpc", http.StatusNotFound)
			return
		}
		body, err := io.ReadAll(req.Body)
		if err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		got := &livekit.RoomParticipantIdentity{}
		if err := proto.Unmarshal(body, got); err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		rec.mu.Lock()
		rec.requests = append(rec.requests, got)
		refuse := len(rec.requests) <= rec.refuse
		rec.mu.Unlock()
		if refuse {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusBadRequest)
			_, _ = w.Write([]byte(`{"code":"` + rec.code + `","msg":"refused"}`))
			return
		}
		out, _ := proto.Marshal(&livekit.RemoveParticipantResponse{})
		w.Header().Set("Content-Type", "application/protobuf")
		_, _ = w.Write(out)
	}))
	t.Cleanup(srv.Close)
	client, err := ws.NewLiveKitClient(&config.VoiceConfig{
		LiveKitAPIKey:    "testkeytestkeytest",
		LiveKitAPISecret: "testsecrettestsecrettestsecret",
		LiveKitURL:       "ws://" + srv.Listener.Addr().String(),
	})
	if err != nil {
		t.Fatalf("NewLiveKitClient: %v", err)
	}
	return client
}

// A removal carries a token cutoff inside the window the media server accepts (at most 60 s from
// its clock) and ahead of now, so every token issued for the join so far is refused.
func TestRemoveParticipant_RevokesTokensIssuedBeforeIt(t *testing.T) {
	t.Parallel()
	rec := &removeRecorder{}
	client := removeRecorderClient(t, rec)

	before := time.Now().Unix()
	if err := client.RemoveParticipant(context.Background(), 4, 9, "join-a"); err != nil {
		t.Fatalf("RemoveParticipant: %v", err)
	}
	after := time.Now().Unix()

	reqs := rec.seen()
	if len(reqs) != 1 {
		t.Fatalf("requests = %d, want 1", len(reqs))
	}
	cutoff := reqs[0].GetRevokeTokenTs()
	if cutoff <= after || cutoff > before+60 {
		t.Errorf("revoke_token_ts = %d, want after %d and within 60 s of %d", cutoff, after, before)
	}
	if reqs[0].GetIdentity() == "" || reqs[0].GetRoom() != ws.RoomName(4) {
		t.Errorf("request = %+v, want the join's identity in room %s", reqs[0], ws.RoomName(4))
	}
}

// A media server whose clock is too far off refuses the cutoff as out of range; the removal still
// happens, once more without it.
func TestRemoveParticipant_RefusedCutoffStillRemoves(t *testing.T) {
	t.Parallel()
	rec := &removeRecorder{refuse: 1, code: "invalid_argument"}
	client := removeRecorderClient(t, rec)

	if err := client.RemoveParticipantAfterOwnLeave(context.Background(), 4, 9, "join-a"); err != nil {
		t.Fatalf("RemoveParticipantAfterOwnLeave: %v", err)
	}
	reqs := rec.seen()
	if len(reqs) != 2 {
		t.Fatalf("requests = %d, want the refused one and a retry", len(reqs))
	}
	if reqs[1].GetRevokeTokenTs() != 0 || reqs[1].GetIdentity() != reqs[0].GetIdentity() {
		t.Errorf("retry = %+v, want the same identity without a cutoff", reqs[1])
	}
}

// Any other failure is reported as it is and not retried.
func TestRemoveParticipant_OtherFailureNotRetried(t *testing.T) {
	t.Parallel()
	rec := &removeRecorder{refuse: 1, code: "not_found"}
	client := removeRecorderClient(t, rec)

	if err := client.RemoveParticipant(context.Background(), 4, 9, "join-a"); err == nil {
		t.Fatal("RemoveParticipant succeeded, want the media server's not_found")
	}
	if n := len(rec.seen()); n != 1 {
		t.Errorf("requests = %d, want 1", n)
	}
}
