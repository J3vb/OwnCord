package ws

import (
	"context"
	"encoding/json"
	"testing"
	"time"

	"github.com/coder/websocket"

	"github.com/J3vb/OwnCord/Server/db"
	"github.com/J3vb/OwnCord/Server/permissions"
	"github.com/J3vb/OwnCord/Server/service"
)

func seedVoiceMemberWithPerms(t *testing.T, database *db.DB, name string, perms int64) (uid, roleID int64) {
	t.Helper()
	ctx := context.Background()
	role, err := database.CreateRole(ctx, name+"-role", nil, perms, 1, false, false)
	if err != nil || role == nil {
		t.Fatalf("CreateRole: %v", err)
	}
	uid = mustCreateUser(t, database, name, int(role.ID))
	return uid, role.ID
}

func seedCompletedVoiceClient(t *testing.T, ctx context.Context, database *db.DB, h *Hub, uid, chID int64, username, tokenHash string) *Client {
	t.Helper()
	mustJoinVoice(t, database, uid, chID)
	vs, err := database.GetVoiceState(ctx, uid)
	if err != nil || vs == nil {
		t.Fatalf("GetVoiceState(%d): %v", uid, err)
	}
	c := newClient(h, nil, &db.User{ID: uid, Username: username}, tokenHash, 0, ctx)
	c.voice.setState(chID, vs.JoinedAt)
	if !c.voice.markCompletedIfMatch(chID, vs.JoinedAt) {
		t.Fatalf("markCompletedIfMatch(%s)", username)
	}
	return c
}

//nolint:paralleltest // sets voiceGraceWindow
func TestVoiceEviction_TimeoutPreservesWhileConnectVoiceRevokeEvictsLiveAndParked(t *testing.T) {
	withGraceWindow(t, 15*time.Second)
	ctx := context.Background()
	database := newHarvestVoiceDB(t)

	// Member keeps READ_MESSAGES + CONNECT_VOICE; role will lose CONNECT_VOICE while retaining READ_MESSAGES.
	keepReadAndVoice := permissions.ReadMessages | permissions.ConnectVoice
	uidA, roleA := seedVoiceMemberWithPerms(t, database, "voice-evict-live", keepReadAndVoice)
	uidB, roleB := seedVoiceMemberWithPerms(t, database, "voice-evict-parked", keepReadAndVoice)
	uidTimedOut, _ := seedVoiceMemberWithPerms(t, database, "voice-evict-timeout", keepReadAndVoice)
	ownerID := mustCreateUser(t, database, "voice-evict-owner", int(permissions.OwnerRoleID))
	chID := mustCreateVoiceChannel(t, database, "voice-perm-evict-vc")

	ch, err := database.GetChannel(ctx, chID)
	if err != nil || ch == nil {
		t.Fatalf("GetChannel: %v", err)
	}

	lk := newRecordingLiveKit(t)
	h := newTestHubWith(t, HubOptions{DB: database, LiveKit: lk.client})
	h.perms = service.NewPermissionService(database, permissions.NewChecker(database))

	cA := seedCompletedVoiceClient(t, ctx, database, h, uidA, chID, "voice-evict-live", "tok-live-a")
	cTO := seedCompletedVoiceClient(t, ctx, database, h, uidTimedOut, chID, "voice-evict-timeout", "tok-to")

	h.mu.Lock()
	h.clients[uidA] = []*Client{cA}
	h.clients[uidTimedOut] = []*Client{cTO}
	h.mu.Unlock()
	h.pubsub.Subscribe(cA, VoiceTopic(chID))
	h.pubsub.Subscribe(cTO, VoiceTopic(chID))

	cB := seedCompletedVoiceClient(t, ctx, database, h, uidB, chID, "voice-evict-parked", "tok-parked-b")
	txn := h.begin(uidB)
	h.disconnectVoice(ctx, txn, cB, voiceLeaveReasonDisconnect)
	txn.end()
	if !h.voiceHub.reg.voiceGrace.has(uidB, chID) {
		t.Fatal("precondition: participant B should be parked in voiceGrace")
	}

	// Timeout mid-call retains CanStayInVoice across role refresh / channel visibility refresh.
	until := time.Now().Add(time.Hour)
	if _, _, err := database.TimeoutUser(ctx, uidTimedOut, ownerID, nil, "rule", until); err != nil {
		t.Fatalf("TimeoutUser: %v", err)
	}
	h.perms.InvalidateUser(uidTimedOut)
	h.RefreshChannelVisibility(ch)
	if cTO.voice.channel() != chID {
		t.Fatalf("timed-out participant evicted from voice (ch=%d), want preserved in %d", cTO.voice.channel(), chID)
	}

	// Revoke CONNECT_VOICE via channel override on roleA (live) and roleB (parked) while READ_MESSAGES stays granted.
	overrideDeny := permissions.ConnectVoice
	if err := database.UpsertChannelOverride(ctx, chID, roleA, 0, overrideDeny); err != nil {
		t.Fatalf("UpsertChannelOverride roleA: %v", err)
	}
	if err := database.UpsertChannelOverride(ctx, chID, roleB, 0, overrideDeny); err != nil {
		t.Fatalf("UpsertChannelOverride roleB: %v", err)
	}
	h.perms.InvalidateAll()
	h.RefreshChannelVisibility(ch)

	if cA.voice.channel() != 0 {
		t.Fatalf("live participant A still in voice channel %d after CONNECT_VOICE revoked", cA.voice.channel())
	}
	if row, _ := database.GetVoiceState(ctx, uidA); row != nil {
		t.Fatalf("voice_states row for A survived eviction: %+v", row)
	}
	if h.voiceHub.reg.voiceGrace.get(uidB) != nil {
		t.Fatal("parked participant B survived CONNECT_VOICE revocation in voiceGrace")
	}
	if row, _ := database.GetVoiceState(ctx, uidB); row != nil {
		t.Fatalf("voice_states row for B survived parked eviction: %+v", row)
	}
	if cTO.voice.channel() != chID {
		t.Fatalf("timed-out participant lost channel %d on role/override refresh", chID)
	}

	// Revoke CONNECT_VOICE on timed-out user's role via role update + RevokeUnreadableChannels -> immediate eviction.
	if _, err := database.UpdateRole(ctx, uidTimedOutRole(t, database, uidTimedOut), "voice-evict-timeout-role", nil, permissions.ReadMessages, 1, false, false); err != nil {
		t.Fatalf("UpdateRole: %v", err)
	}
	h.perms.InvalidateUser(uidTimedOut)
	h.RevokeUnreadableChannels(uidTimedOut)
	if cTO.voice.channel() != 0 {
		t.Fatalf("participant still in voice after role CONNECT_VOICE removal: %d", cTO.voice.channel())
	}
}

func uidTimedOutRole(t *testing.T, database *db.DB, uid int64) int64 {
	t.Helper()
	u, err := database.GetUserByID(context.Background(), uid)
	if err != nil || u == nil {
		t.Fatalf("GetUserByID: %v", err)
	}
	return u.RoleID
}

//nolint:paralleltest // sets voiceGraceWindow
func TestVoiceReconnect_ParkedRevokedBeforeAndAtReconnectIsBlocked(t *testing.T) {
	withGraceWindow(t, 15*time.Second)
	ctx := context.Background()
	database := newHarvestVoiceDB(t)

	keepReadAndVoice := permissions.ReadMessages | permissions.ConnectVoice
	uid, roleID := seedVoiceMemberWithPerms(t, database, "grace-bypass-user", keepReadAndVoice)
	chID := mustCreateVoiceChannel(t, database, "grace-bypass-vc")
	peerID := mustCreateUser(t, database, "grace-bypass-peer", int(permissions.OwnerRoleID))

	token, tokenHash := seedRevocableSession(t, database, uid)
	rig := newServeRigOn(t, database, func(h *Hub) {
		h.perms = service.NewPermissionService(database, permissions.NewChecker(database))
	})
	hub := rig.hub

	peerClient := seedCompletedVoiceClient(t, ctx, database, hub, peerID, chID, "grace-bypass-peer", "peer-tok")
	peerClient.setE2EEAnnounce(e2eeAnnounce{key: "peer-secret-e2ee-key", sig: "peer-sig"})
	hub.mu.Lock()
	hub.clients[peerID] = []*Client{peerClient}
	hub.mu.Unlock()
	hub.pubsub.Subscribe(peerClient, VoiceTopic(chID))

	parked := seedCompletedVoiceClient(t, ctx, database, hub, uid, chID, "grace-bypass-user", tokenHash)
	parked.setE2EEAnnounce(e2eeAnnounce{key: "user-e2ee-key", sig: "user-sig"})
	txn := hub.begin(uid)
	hub.disconnectVoice(ctx, txn, parked, voiceLeaveReasonDisconnect)
	txn.end()
	if !hub.voiceHub.reg.voiceGrace.has(uid, chID) {
		t.Fatal("precondition: user parked in voiceGrace")
	}

	// Revoke CONNECT_VOICE while keeping READ_MESSAGES (even bypassing RevokeUnreadableChannels,
	// e.g. permission revoked while offline before sweep runs).
	if err := database.UpsertChannelOverride(ctx, chID, roleID, 0, permissions.ConnectVoice); err != nil {
		t.Fatalf("UpsertChannelOverride: %v", err)
	}
	hub.perms.InvalidateAll()

	// Seed replay window so reconnect walks through handleReconnect -> reconnectRegister.
	pushReplayWindow(hub, chID)
	hub.SeedSeq(100)

	conn := rig.dialAuth(t, ctx, token, 99, chID)
	// Drain handshake frames and make sure neither voice_e2ee_announce nor VoiceTopic subscription survives.
	readCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	typ, _ := readFrameType(t, readCtx, conn)
	if typ != MsgTypeAuthOK {
		t.Fatalf("first frame = %q, want %q", typ, MsgTypeAuthOK)
	}

	// Publish a sentinel onto VoiceTopic; a disallowed resuming user must NOT receive it or peer E2EE keys.
	hub.pubsub.Publish(VoiceTopic(chID), []byte(`{"type":"voice_e2ee_announce","payload":{"user_id":999,"public_key":"post-sentinel"}}`), 0)
	time.Sleep(50 * time.Millisecond)

	live := rig.newestClient(uid)
	if live == nil {
		t.Fatal("resumed client not registered")
	}
	if live.voice.channel() != 0 {
		t.Fatalf("disallowed resuming client inherited voice channel %d, want 0", live.voice.channel())
	}
	if hub.voiceHub.reg.voiceGrace.get(uid) != nil {
		t.Fatal("disallowed parked grace entry survived reconnect")
	}
	if row, _ := database.GetVoiceState(ctx, uid); row != nil {
		t.Fatalf("voice_states row survived disallowed reconnect: %+v", row)
	}
	for _, topic := range hub.pubsub.TopicsForClient(live) {
		if topic == VoiceTopic(chID) {
			t.Fatalf("disallowed resuming client subscribed to %s", topic)
		}
	}

	// Also verify no peer-secret-e2ee-key or post-sentinel frame reached conn before closing it.
	for {
		rctx, rcancel := context.WithTimeout(ctx, 100*time.Millisecond)
		_, msg, err := conn.Read(rctx)
		rcancel()
		if err != nil {
			break
		}
		var env struct {
			Type    string          `json:"type"`
			Payload json.RawMessage `json:"payload"`
		}
		if json.Unmarshal(msg, &env) == nil && (env.Type == MsgTypeVoiceE2EEAnnounce || env.Type == MsgTypeVoiceE2EEAnnounceBC) {
			t.Fatalf("disallowed resuming client received voice_e2ee_announce frame: %s", msg)
		}
	}
	_ = conn.Close(websocket.StatusNormalClosure, "")
}

func setupHandshakeBystanderAndParked(
	t *testing.T,
	ctx context.Context,
	database *db.DB,
	hub *Hub,
	chID, peerID, uid int64,
	tokenHash, peerJT, peerKey, resumerKey string,
) (*Client, chan []byte) {
	t.Helper()
	peerSend := make(chan []byte, 16)
	peer := newClient(hub, nil, &db.User{ID: peerID, Username: "g9-bystander"}, "peer-"+peerJT, 0, ctx)
	peer.send = peerSend
	peer.sendHigh = peerSend
	peer.sendLow = peerSend
	peer.voice.setState(chID, peerJT)
	if !peer.voice.markCompletedIfMatch(chID, peerJT) {
		t.Fatal("markCompletedIfMatch peer")
	}
	if peerKey != "" {
		peer.setE2EEAnnounce(e2eeAnnounce{key: peerKey, sig: "peer-sig"})
	}
	hub.mu.Lock()
	hub.clients[peerID] = []*Client{peer}
	hub.mu.Unlock()
	hub.pubsub.Subscribe(peer, VoiceTopic(chID))

	parked := seedCompletedVoiceClient(t, ctx, database, hub, uid, chID, "g9-resumer", tokenHash)
	parked.setE2EEAnnounce(e2eeAnnounce{key: resumerKey, sig: "resumer-sig"})
	txn := hub.begin(uid)
	hub.disconnectVoice(ctx, txn, parked, voiceLeaveReasonDisconnect)
	txn.end()
	return peer, peerSend
}

func deleteSessionOnceHook(t *testing.T, ctx context.Context, database *db.DB, tokenHash string, ran *bool) func() {
	return func() {
		if *ran {
			return
		}
		*ran = true
		if _, err := database.ExecContext(ctx, `DELETE FROM sessions WHERE token = ?`, tokenHash); err != nil {
			t.Fatalf("delete session: %v", err)
		}
	}
}

func assertVoiceLeaveWithoutE2EEAnnounce(t *testing.T, peerSend <-chan []byte) {
	t.Helper()
	deadline := time.Now().Add(2 * time.Second)
	sawVoiceLeave := false
	for time.Now().Before(deadline) {
		select {
		case msg := <-peerSend:
			var env struct {
				Type string `json:"type"`
			}
			if json.Unmarshal(msg, &env) == nil {
				if env.Type == MsgTypeVoiceE2EEAnnounce || env.Type == MsgTypeVoiceE2EEAnnounceBC {
					t.Fatalf("bystander received voice_e2ee_announce from aborted handshake: %s", msg)
				}
				if env.Type == MsgTypeVoiceLeaveBC {
					sawVoiceLeave = true
				}
			}
		case <-time.After(30 * time.Millisecond):
			if sawVoiceLeave {
				return
			}
		}
	}
	if !sawVoiceLeave {
		t.Fatal("bystander did not receive voice_leave from aborted handshake")
	}
}

//nolint:paralleltest // sets freshConnectPreRegisterRaceHook, handleReconnectPostCheckPreRegisterRaceHook, voiceGraceWindow
func TestHandshake_AbortedSessionSkipsE2EEFanoutAndCleanResumeSyncs(t *testing.T) {
	withGraceWindow(t, 15*time.Second)
	database := newHarvestVoiceDB(t)
	uid := seedHarvestVoiceUser(t, database, "g9-resumer")
	peerID := seedHarvestVoiceUser(t, database, "g9-bystander")
	chID := mustCreateVoiceChannel(t, database, "g9-voice-vc")

	t.Run("mid_handshake_revoke_relays_zero_e2ee_announces", func(t *testing.T) {
		subCtx := context.Background()
		token, tokenHash := seedRevocableSession(t, database, uid)
		rig := newServeRigOn(t, database, nil)
		hub := rig.hub
		_, peerSend := setupHandshakeBystanderAndParked(
			t, subCtx, database, hub, chID, peerID, uid, tokenHash, "peer-jt-1", "bystander-key", "resumer-e2ee-key",
		)

		pushReplayWindow(hub, chID)
		hub.SeedSeq(100)

		var hookRan bool
		handleReconnectPostCheckPreRegisterRaceHook = deleteSessionOnceHook(t, subCtx, database, tokenHash, &hookRan)
		defer func() { handleReconnectPostCheckPreRegisterRaceHook = nil }()

		conn := rig.dialAuth(t, subCtx, token, 99, chID)
		sawAuthOK := sawFrameBeforeClose(t, conn, MsgTypeAuthOK)
		if !hookRan || sawAuthOK {
			t.Fatalf("hookRan=%v sawAuthOK=%v; expected aborted reconnect", hookRan, sawAuthOK)
		}
		assertVoiceLeaveWithoutE2EEAnnounce(t, peerSend)
		_, _ = database.ExecContext(subCtx, `DELETE FROM voice_states WHERE user_id = ?`, uid)
	})

	t.Run("clean_resume_delivers_peer_keys_watching_and_reannounces", func(t *testing.T) {
		subCtx := context.Background()
		token, tokenHash := seedRevocableSession(t, database, uid)
		rig := newServeRigOn(t, database, nil)
		hub := rig.hub
		peer, peerSend := setupHandshakeBystanderAndParked(
			t, subCtx, database, hub, chID, peerID, uid, tokenHash, "peer-jt-2", "clean-bystander-key", "clean-resumer-key",
		)
		if !peer.voice.setWatchingIfChannel(chID, []int64{uid}, peerID) {
			t.Fatal("setWatchingIfChannel peer2")
		}

		pushReplayWindow(hub, chID)
		hub.SeedSeq(100)

		conn := rig.dialAuth(t, subCtx, token, 99, chID)
		if typ, _ := readFrameType(t, subCtx, conn); typ != MsgTypeAuthOK {
			t.Fatalf("first frame = %q, want auth_ok", typ)
		}

		sawPeerKey := false
		sawWatching := false
		deadline := time.Now().Add(2 * time.Second)
		for (!sawPeerKey || !sawWatching) && time.Now().Before(deadline) {
			rctx, rcancel := context.WithTimeout(subCtx, 500*time.Millisecond)
			_, msg, err := conn.Read(rctx)
			rcancel()
			if err != nil {
				break
			}
			var env struct {
				Type    string `json:"type"`
				Payload struct {
					UserID    int64   `json:"user_id"`
					PublicKey string  `json:"public_key"`
					UserIDs   []int64 `json:"user_ids"`
				} `json:"payload"`
			}
			if json.Unmarshal(msg, &env) != nil {
				continue
			}
			if (env.Type == MsgTypeVoiceE2EEAnnounce || env.Type == MsgTypeVoiceE2EEAnnounceBC) && env.Payload.UserID == peerID && env.Payload.PublicKey == "clean-bystander-key" {
				sawPeerKey = true
			}
			if env.Type == MsgTypeVoiceWatching && env.Payload.UserID == peerID {
				sawWatching = true
			}
		}
		if !sawPeerKey || !sawWatching {
			t.Fatalf("clean resume missing E2EE sync: sawPeerKey=%v sawWatching=%v", sawPeerKey, sawWatching)
		}
		hub.Stop()
		<-hub.Done()
		if !drainedE2EEAnnounce(t, peerSend, uid, "clean-resumer-key") {
			t.Fatal("bystander did not receive resuming client's stored voice_e2ee_announce")
		}
		_, _ = database.ExecContext(subCtx, `DELETE FROM voice_states WHERE user_id = ?`, uid)
	})

	t.Run("fresh_connect_fallback_mid_handshake_revoke_relays_zero_e2ee_announces", func(t *testing.T) {
		subCtx := context.Background()
		token, tokenHash := seedRevocableSession(t, database, uid)
		rig := newServeRigOn(t, database, nil)
		hub := rig.hub
		_, peerSend := setupHandshakeBystanderAndParked(
			t, subCtx, database, hub, chID, peerID, uid, tokenHash, "peer-jt-3", "", "fallback-resumer-key",
		)

		hub.SeedSeq(100)

		var hookRan bool
		freshConnectPreRegisterRaceHook = deleteSessionOnceHook(t, subCtx, database, tokenHash, &hookRan)
		defer func() { freshConnectPreRegisterRaceHook = nil }()

		conn := rig.dialAuth(t, subCtx, token, 99, chID)
		sawReady := sawFrameBeforeClose(t, conn, MsgTypeReady)
		if !hookRan || sawReady {
			t.Fatalf("hookRan=%v sawReady=%v; expected aborted fresh-connect fallback", hookRan, sawReady)
		}
		assertVoiceLeaveWithoutE2EEAnnounce(t, peerSend)
	})
}
