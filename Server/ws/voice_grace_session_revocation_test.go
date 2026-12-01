package ws

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	lkproto "github.com/livekit/protocol/livekit"
	"google.golang.org/protobuf/proto"

	"github.com/J3vb/OwnCord/Server/auth"
	"github.com/J3vb/OwnCord/Server/config"
	"github.com/J3vb/OwnCord/Server/db"
	"github.com/J3vb/OwnCord/Server/service"
)

type removeCall struct {
	room     string
	identity string
}

type recordingLiveKit struct {
	client *LiveKitClient
	mu     sync.Mutex
	calls  []removeCall
}

func newRecordingLiveKit(t *testing.T) *recordingLiveKit {
	t.Helper()
	rec := &recordingLiveKit{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		if strings.HasSuffix(r.URL.Path, "/RemoveParticipant") {
			var req lkproto.RoomParticipantIdentity
			if proto.Unmarshal(body, &req) == nil {
				rec.mu.Lock()
				rec.calls = append(rec.calls, removeCall{room: req.Room, identity: req.Identity})
				rec.mu.Unlock()
			}
			out, _ := proto.Marshal(&lkproto.RemoveParticipantResponse{})
			_, _ = w.Write(out)
			return
		}
		w.WriteHeader(http.StatusOK)
	}))
	t.Cleanup(srv.Close)
	cli, err := NewLiveKitClient(&config.VoiceConfig{
		LiveKitAPIKey:    "testkeytestkeytest",
		LiveKitAPISecret: "testsecrettestsecrettestsecret",
		LiveKitURL:       "ws://" + srv.Listener.Addr().String(),
	})
	if err != nil {
		t.Fatalf("NewLiveKitClient: %v", err)
	}
	rec.client = cli
	return rec
}

func (r *recordingLiveKit) removeCalls() []removeCall {
	r.mu.Lock()
	defer r.mu.Unlock()
	out := make([]removeCall, len(r.calls))
	copy(out, r.calls)
	return out
}

type failingSweepAuthn struct{}

func (failingSweepAuthn) ResolveSocketPrincipal(context.Context, string) (*db.User, error) {
	return nil, errors.New("not used")
}

func (failingSweepAuthn) SweepSessions(context.Context, []string) (map[string]service.SessionVerdict, error) {
	return nil, errors.New("sqlite busy")
}

func (failingSweepAuthn) RecordSocketConnect(context.Context, int64, string) {}
func (failingSweepAuthn) TouchSession(context.Context, string) error         { return nil }
func (failingSweepAuthn) RecordSessionIdentityKey(context.Context, string, string) error {
	return nil
}

func TestVoiceGrace_SessionRevocationAndLogoutIsolation(t *testing.T) {
	withGraceWindow(t, 15*time.Second)
	ctx := context.Background()
	database := newHarvestVoiceDB(t)
	uid := seedHarvestVoiceUser(t, database, "grace-session-evict")
	chID := mustCreateVoiceChannel(t, database, "grace-session-evict-vc")

	tokA := "hash-device-a"
	tokB := "hash-device-b"
	if _, err := database.CreateSession(ctx, uid, tokA, "desktop", "10.0.0.1"); err != nil {
		t.Fatalf("CreateSession A: %v", err)
	}
	if _, err := database.CreateSession(ctx, uid, tokB, "phone", "10.0.0.2"); err != nil {
		t.Fatalf("CreateSession B: %v", err)
	}

	lk := newRecordingLiveKit(t)
	h := newTestHubWith(t, HubOptions{DB: database, LiveKit: lk.client})

	// Device A joins voice and drops into the 15s voiceGrace window.
	mustJoinVoice(t, database, uid, chID)
	vs, err := database.GetVoiceState(ctx, uid)
	if err != nil || vs == nil {
		t.Fatalf("GetVoiceState: %v", err)
	}
	clientA := newClient(h, nil, &db.User{ID: uid, Username: "grace-session-evict"}, tokA, 0, ctx)
	clientA.voice.setState(chID, vs.JoinedAt)
	if !clientA.voice.markCompletedIfMatch(chID, vs.JoinedAt) {
		t.Fatal("markCompletedIfMatch clientA failed")
	}

	txn := h.begin(uid)
	h.disconnectVoice(ctx, txn, clientA, voiceLeaveReasonDisconnect)
	txn.end()
	if !h.voiceHub.reg.voiceGrace.has(uid, chID) {
		t.Fatal("precondition: Device A should be parked in voiceGrace")
	}

	// Device B logs out / is revoked while connected: Device A's parked call survives.
	clientB := newClient(h, nil, &db.User{ID: uid, Username: "grace-session-evict"}, tokB, 0, ctx)
	h.mu.Lock()
	h.clients[uid] = []*Client{clientB}
	h.mu.Unlock()
	if err := database.DeleteSession(ctx, tokB); err != nil {
		t.Fatalf("DeleteSession B: %v", err)
	}
	h.DisconnectIfSessionRevoked(uid)

	if !clientB.isSendClosed() {
		t.Fatal("revoked Device B socket remained open")
	}
	if !h.voiceHub.reg.voiceGrace.has(uid, chID) {
		t.Fatal("revoking Device B evicted Device A's parked call")
	}
	if got := lk.removeCalls(); len(got) != 0 {
		t.Fatalf("LiveKit RemoveParticipant called prematurely when only Device B revoked: %+v", got)
	}

	// Now Device A logs out / is revoked while parked in voiceGrace: instant teardown + LiveKit removal.
	if err := database.DeleteSession(ctx, tokA); err != nil {
		t.Fatalf("DeleteSession A: %v", err)
	}
	h.DisconnectIfSessionRevoked(uid)

	if h.voiceHub.reg.voiceGrace.get(uid) != nil {
		t.Fatal("revoked Device A remained parked in voiceGrace")
	}
	rowAfter, err := database.GetVoiceState(ctx, uid)
	if err != nil || rowAfter != nil {
		t.Fatalf("voice_states row after parked session revoke = %+v, err=%v; want deleted", rowAfter, err)
	}
	deadline := time.Now().Add(2 * time.Second)
	for len(lk.removeCalls()) == 0 && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	if got := lk.removeCalls(); len(got) != 1 || got[0].room != RoomName(chID) || got[0].identity != participantIdentity(uid, vs.JoinedAt) {
		t.Fatalf("LiveKit RemoveParticipant calls = %+v, want 1 call for room=%s identity=%s", got, RoomName(chID), participantIdentity(uid, vs.JoinedAt))
	}
}

func TestVoiceGrace_TransientSessionSweepErrorFailsOpen(t *testing.T) {
	withGraceWindow(t, 15*time.Second)
	ctx := context.Background()
	database := newHarvestVoiceDB(t)
	uid := seedHarvestVoiceUser(t, database, "grace-transient-authn")
	chID := mustCreateVoiceChannel(t, database, "grace-transient-authn-vc")

	mustJoinVoice(t, database, uid, chID)
	vs, err := database.GetVoiceState(ctx, uid)
	if err != nil || vs == nil {
		t.Fatalf("GetVoiceState: %v", err)
	}

	lk := newRecordingLiveKit(t)
	h := newTestHubWith(t, HubOptions{DB: database, Auth: failingSweepAuthn{}, LiveKit: lk.client})
	c := newClient(h, nil, &db.User{ID: uid, Username: "grace-transient-authn"}, "hash-transient", 0, ctx)
	c.voice.setState(chID, vs.JoinedAt)
	if !c.voice.markCompletedIfMatch(chID, vs.JoinedAt) {
		t.Fatal("markCompletedIfMatch failed")
	}

	txn := h.begin(uid)
	h.disconnectVoice(ctx, txn, c, voiceLeaveReasonDisconnect)
	txn.end()
	t.Cleanup(func() { h.voiceHub.reg.voiceGrace.take(uid) })

	h.DisconnectIfSessionRevoked(uid)
	h.sweepRevokedSessions(ctx)

	if !h.voiceHub.reg.voiceGrace.has(uid, chID) {
		t.Fatal("transient SweepSessions error evicted a parked voiceGrace call")
	}
	if row, _ := database.GetVoiceState(ctx, uid); row == nil {
		t.Fatal("transient SweepSessions error deleted the voice_states row")
	}
	if got := lk.removeCalls(); len(got) != 0 {
		t.Fatalf("LiveKit RemoveParticipant called on transient error: %+v", got)
	}
	_ = auth.HashToken("keep-import-used")
}
