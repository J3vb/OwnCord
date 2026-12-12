package ws

import (
	"context"
	"net/http/httptest"
	"slices"
	"testing"
	"time"

	"github.com/coder/websocket"
	lkproto "github.com/livekit/protocol/livekit"

	"github.com/J3vb/OwnCord/Server/auth"
	"github.com/J3vb/OwnCord/Server/db"
	"github.com/J3vb/OwnCord/Server/permissions"
	"github.com/J3vb/OwnCord/Server/service"
)

// timeOut gives userID an hour-long timeout issued by a fresh Owner-role actor and returns the actor.
func timeOut(t *testing.T, database *db.DB, userID int64) (actorID int64) {
	t.Helper()
	ctx := context.Background()
	actorID, err := database.CreateUser(ctx, "timeout-actor", "hash", 1)
	if err != nil {
		t.Fatalf("CreateUser actor: %v", err)
	}
	if _, _, err := database.TimeoutUser(ctx, userID, actorID, nil, "cool off", time.Now().Add(time.Hour)); err != nil {
		t.Fatalf("TimeoutUser: %v", err)
	}
	return actorID
}

func liftTimeout(t *testing.T, database *db.DB, userID, actorID int64) {
	t.Helper()
	if _, err := database.LiftTimeout(context.Background(), userID, actorID); err != nil {
		t.Fatalf("LiftTimeout: %v", err)
	}
}

// A timed-out member already in voice cannot turn a camera or a screen share on.
func TestVoiceStreamEnable_TimedOutRefused(t *testing.T) {
	t.Parallel()
	for _, tc := range streamEnableCases() {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			ctx := context.Background()
			database := newOC0023VideoLimitDB(t)
			chID := mustCreateVideoCappedChannel(t, database, "timeout-room", 0)
			userID := seedOC0023VideoLimitUser(t, database, "timed-out-"+tc.name)
			mustJoinVoice(t, database, userID, chID)
			actorID := timeOut(t, database, userID)

			d := VoiceDeps{Voice: service.NewVoiceService(database), Reader: database, Permissions: permissions.NewChecker(database)}
			info := ClientInfo{UserID: userID, VoiceChannelID: chID}
			vs := requireRefusedQuietly(t, database, tc.run(ctx, userID, info, d), ErrCodeTimedOut, userID)
			if tc.flag(vs) {
				t.Errorf("%s flag set while timed out", tc.name)
			}

			liftTimeout(t, database, userID, actorID)
			if res := tc.run(ctx, userID, info, d); res.Error != nil {
				t.Fatalf("enable after the timeout ended: %+v", res.Error)
			}
		})
	}
}

// recordingTokenGen records the publish grants of the last minted token.
type recordingTokenGen struct {
	mic, video, screen bool
}

func (r *recordingTokenGen) GenerateToken(_ int64, _ string, _ int64, _ string, mic, video, screen bool) (string, error) {
	r.mic, r.video, r.screen = mic, video, screen
	return "tok", nil
}

func (r *recordingTokenGen) URL() string { return "ws://lk" }

// A token refresh during a timeout withholds camera and screen share; they come back once it ends.
func TestVoiceTokenRefresh_TimedOutWithholdsVideo(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	database := newOC0023VideoLimitDB(t)
	chID := mustCreateVideoCappedChannel(t, database, "refresh-room", 0)
	userID := seedOC0023VideoLimitUser(t, database, "refresh-timed-out")
	mustJoinVoice(t, database, userID, chID)
	actorID := timeOut(t, database, userID)

	gen := &recordingTokenGen{}
	d := VoiceDeps{Voice: service.NewVoiceService(database), Reader: database, Permissions: permissions.NewChecker(database), TokenGen: gen}
	info := ClientInfo{UserID: userID, VoiceChannelID: chID, VoiceJoinToken: "join"}
	refresh := func() {
		t.Helper()
		if res := handleVoiceTokenRefreshV2(ctx, VoiceTokenRefreshCmd{}, info, d); res.Error != nil {
			t.Fatalf("refresh: %+v", res.Error)
		}
	}

	refresh()
	if gen.video || gen.screen {
		t.Errorf("timed-out token grants video=%v screen=%v, want neither", gen.video, gen.screen)
	}
	if !gen.mic {
		t.Error("the microphone grant follows the server mute, not the timeout itself")
	}

	liftTimeout(t, database, userID, actorID)
	refresh()
	if !gen.video || !gen.screen {
		t.Errorf("after the timeout video=%v screen=%v, want both", gen.video, gen.screen)
	}
}

// The grant reconcile (SFU updates, session admission) withholds video during a timeout.
func TestVoiceGrants_TimedOutWithholdsVideo(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	database := newOC0023VideoLimitDB(t)
	chID := mustCreateVideoCappedChannel(t, database, "grants-room", 0)
	userID := seedOC0023VideoLimitUser(t, database, "grants-timed-out")
	mustJoinVoice(t, database, userID, chID)
	vs, err := database.GetVoiceState(ctx, userID)
	if err != nil || vs == nil {
		t.Fatalf("GetVoiceState: %v", err)
	}
	h := newTestHub(t, database, nil, nil)
	actorID := timeOut(t, database, userID)

	grants, live, err := h.currentVoiceGrants(ctx, userID, chID, vs.JoinedAt)
	if err != nil || !live {
		t.Fatalf("currentVoiceGrants: live=%v err=%v", live, err)
	}
	if grants.camera || grants.screenshare {
		t.Errorf("timed-out grants = %+v, want no camera or screen share", grants)
	}

	liftTimeout(t, database, userID, actorID)
	if grants, _, _ = h.currentVoiceGrants(ctx, userID, chID, vs.JoinedAt); !grants.camera || !grants.screenshare {
		t.Errorf("grants after the timeout = %+v, want camera and screen share", grants)
	}
}

func hasSource(u *lkproto.UpdateParticipantRequest, src lkproto.TrackSource) bool {
	return slices.Contains(u.GetPermission().GetCanPublishSources(), src)
}

// Applying a timeout turns a live camera off (flag and SFU grant), as the timeout's mic mute does;
// ending it hands the grant back.
func TestTimeoutNotice_TurnsVideoOffAndBack(t *testing.T) {
	t.Parallel()
	h := newVMHarness(t, 1)
	m := h.members[0]
	chID := h.chanOf("timeout-video")
	h.connect(m)
	if !h.join(m, chID) {
		t.Fatal("join did not complete")
	}
	ctx := context.Background()
	if err := h.hub.voice.SetCamera(ctx, m.userID, true); err != nil {
		t.Fatalf("SetCamera: %v", err)
	}
	_, token := m.c.voice.state()
	identity := participantIdentity(m.userID, token)

	actorID := timeOut(t, h.db, m.userID)
	expires := time.Now().Add(time.Hour)
	h.hub.NotifyModAction(m.userID, 1, "timeout", "cool off", &expires)

	vs, err := h.db.GetVoiceState(ctx, m.userID)
	if err != nil || vs == nil {
		t.Fatalf("GetVoiceState: %v", err)
	}
	if vs.Camera {
		t.Error("camera flag still on after the timeout was applied")
	}
	ups := h.sfu.updatesFor(identity)
	if len(ups) == 0 || hasSource(ups[len(ups)-1], lkproto.TrackSource_CAMERA) {
		t.Fatalf("SFU updates = %v, want the last one without CAMERA", ups)
	}

	liftTimeout(t, h.db, m.userID, actorID)
	h.hub.NotifyModAction(m.userID, 0, "timeout", "", nil)
	ups = h.sfu.updatesFor(identity)
	if !hasSource(ups[len(ups)-1], lkproto.TrackSource_CAMERA) {
		t.Errorf("SFU updates = %v, want CAMERA granted again once the timeout ended", ups)
	}
}

// videoHarness joins one member with the camera on and returns the harness, member and SFU identity.
func videoHarness(t *testing.T, name string) (*vmHarness, *vmMember, string) {
	t.Helper()
	h, m, identity, _ := videoHarnessOn(t, name, false)
	return h, m, identity
}

// videoHarnessOn is videoHarness; with session the member connects under a seeded session,
// whose token it returns for a later real handshake.
func videoHarnessOn(t *testing.T, name string, session bool) (h *vmHarness, m *vmMember, identity, token string) {
	t.Helper()
	h = newVMHarness(t, 1)
	m = h.members[0]
	tokenHash := ""
	if session {
		token = seedSessionToken(t, h.db, m.userID)
		tokenHash = auth.HashToken(token)
	}
	h.connectSession(m, tokenHash)
	if !h.join(m, h.chanOf(name)) {
		t.Fatal("join did not complete")
	}
	if err := h.hub.voice.SetCamera(context.Background(), m.userID, true); err != nil {
		t.Fatalf("SetCamera: %v", err)
	}
	_, lkToken := m.c.voice.state()
	return h, m, participantIdentity(m.userID, lkToken), token
}

// timeOutWithdrawn times m out, notifies the hub and checks the camera grant was withdrawn;
// it returns the timeout's actor.
func timeOutWithdrawn(t *testing.T, h *vmHarness, m *vmMember, identity string) (actorID int64) {
	t.Helper()
	actorID = timeOut(t, h.db, m.userID)
	expires := time.Now().Add(time.Hour)
	h.hub.NotifyModAction(m.userID, 1, "timeout", "cool off", &expires)
	if lastGrantHasCamera(t, h, identity) {
		t.Fatal("precondition: the timeout did not withdraw the camera grant")
	}
	return actorID
}

func lastGrantHasCamera(t *testing.T, h *vmHarness, identity string) bool {
	t.Helper()
	ups := h.sfu.updatesFor(identity)
	if len(ups) == 0 {
		t.Fatal("no SFU permission update was sent")
	}
	return hasSource(ups[len(ups)-1], lkproto.TrackSource_CAMERA)
}

// The expiry timer hands the camera grant back once the timeout ran out on its own.
func TestTimeoutExpiry_RestoresVideoGrant(t *testing.T) {
	t.Parallel()
	h, m, identity := videoHarness(t, "timeout-expiry-video")
	actorID := timeOutWithdrawn(t, h, m, identity)

	liftTimeout(t, h.db, m.userID, actorID) // stands in for the clock passing expires_at
	h.hub.onTimeoutExpiry(m.userID)
	if !lastGrantHasCamera(t, h, identity) {
		t.Error("the expiry left the camera grant withdrawn")
	}
}

// A call parked in the reconnect grace when the timeout changes is brought in line when a
// resume inherits it, both when the timeout starts and when it ends.
func TestTimeoutWhileParked_ResumeAppliesVideoGrants(t *testing.T) {
	t.Parallel()
	t.Run("timeout starts while parked", func(t *testing.T) {
		t.Parallel()
		h, m, identity := videoHarness(t, "timeout-parked-start")
		h.disconnect(m, true)
		timeOut(t, h.db, m.userID)
		expires := time.Now().Add(time.Hour)
		h.hub.NotifyModAction(m.userID, 1, "timeout", "cool off", &expires)

		h.resume(m)
		vs, err := h.db.GetVoiceState(context.Background(), m.userID)
		if err != nil || vs == nil {
			t.Fatalf("GetVoiceState: %v", err)
		}
		if vs.Camera {
			t.Error("camera flag still on after the resume")
		}
		if lastGrantHasCamera(t, h, identity) {
			t.Error("camera grant still held after the resume")
		}
	})
	t.Run("timeout ends while parked", func(t *testing.T) {
		t.Parallel()
		h, m, identity := videoHarness(t, "timeout-parked-end")
		actorID := timeOut(t, h.db, m.userID)
		expires := time.Now().Add(time.Hour)
		h.hub.NotifyModAction(m.userID, 1, "timeout", "cool off", &expires)
		h.disconnect(m, true)
		liftTimeout(t, h.db, m.userID, actorID)
		h.hub.NotifyModAction(m.userID, 0, "timeout", "", nil)

		h.resume(m)
		if !lastGrantHasCamera(t, h, identity) {
			t.Error("camera grant not handed back after the resume")
		}
	})
}

// A resume that falls back to the full ready (here the visibility watermark moved during the
// handshake) also inherits the parked call, so it re-applies the grants as the replay path does.
//
//nolint:paralleltest // sets handleReconnectPreRegisterRaceHook
func TestTimeoutEndsWhileParked_FullReadyResumeRestoresVideoGrant(t *testing.T) {
	h, m, identity, token := videoHarnessOn(t, "timeout-parked-full-ready", true)
	chID := h.chanIDs[0]
	actorID := timeOutWithdrawn(t, h, m, identity)
	h.disconnect(m, true)
	liftTimeout(t, h.db, m.userID, actorID)
	h.hub.NotifyModAction(m.userID, 0, "timeout", "", nil)

	srv := httptest.NewServer(ServeWS(h.hub, []string{"*"}, 0))
	t.Cleanup(srv.Close)
	pushReplayWindow(h.hub, chID)
	h.hub.SeedSeq(100)
	handleReconnectPreRegisterRaceHook = func() { h.hub.bumpVisibilityWatermark() }
	defer func() { handleReconnectPreRegisterRaceHook = nil }()

	ctx := context.Background()
	conn := dialAndAuth(t, ctx, srv.URL, token, 99, chID)
	t.Cleanup(func() { _ = conn.Close(websocket.StatusNormalClosure, "") })
	for _, want := range []string{MsgTypeAuthOK, MsgTypeReady} {
		if typ, _ := readFrameType(t, ctx, conn); typ != want {
			t.Fatalf("handshake frame = %q, want %q", typ, want)
		}
	}
	if !lastGrantHasCamera(t, h, identity) {
		t.Error("camera grant not handed back after the full-ready resume")
	}
}
