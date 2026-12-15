package ws

import (
	"context"
	"testing"
	"time"

	"github.com/J3vb/OwnCord/Server/db"
	"github.com/J3vb/OwnCord/Server/service"
)

// teardownRevokeFixture is one account in a voice call over a socket whose session was revoked.
type teardownRevokeFixture struct {
	h        *Hub
	database *db.DB
	uid      int64
	c        *Client
}

// newTeardownRevokeFixture builds the hub with auth (nil for the default authenticator), joins
// the account's call, and deletes the socket's session.
func newTeardownRevokeFixture(t *testing.T, name string, auth func(*db.DB) SocketAuthenticator) *teardownRevokeFixture {
	t.Helper()
	withGraceWindow(t, 15*time.Second)
	ctx := context.Background()
	database := newHarvestVoiceDB(t)
	uid := seedHarvestVoiceUser(t, database, name)
	chID := mustCreateVoiceChannel(t, database, name+"-vc")
	tok := "hash-" + name
	if _, err := database.CreateSession(ctx, uid, tok, "desktop", "10.0.0.3"); err != nil {
		t.Fatalf("CreateSession: %v", err)
	}
	mustJoinVoice(t, database, uid, chID)
	vs, err := database.GetVoiceState(ctx, uid)
	if err != nil || vs == nil {
		t.Fatalf("GetVoiceState: %v", err)
	}

	opts := HubOptions{DB: database}
	if auth != nil {
		opts.Auth = auth(database)
	}
	h := newTestHubWith(t, opts)
	c := newClient(h, nil, &db.User{ID: uid, Username: name}, tok, 0, ctx)
	c.voice.setState(chID, vs.JoinedAt)
	if !c.voice.markCompletedIfMatch(chID, vs.JoinedAt) {
		t.Fatal("markCompletedIfMatch failed")
	}
	t.Cleanup(func() { h.voiceHub.reg.voiceGrace.take(uid) })
	if err := database.DeleteSession(ctx, tok); err != nil {
		t.Fatalf("DeleteSession: %v", err)
	}
	return &teardownRevokeFixture{h: h, database: database, uid: uid, c: c}
}

// park runs the socket's teardown: it leaves h.clients and parks its call.
func (f *teardownRevokeFixture) park() {
	f.h.mu.Lock()
	delete(f.h.clients, f.uid)
	f.h.mu.Unlock()
	txn := f.h.begin(f.uid)
	f.h.disconnectVoice(context.Background(), txn, f.c, voiceLeaveReasonDisconnect)
	txn.end()
}

func (f *teardownRevokeFixture) assertParkedCallEvicted(t *testing.T) {
	t.Helper()
	if e := f.h.voiceHub.reg.voiceGrace.get(f.uid); e != nil {
		t.Fatalf("the revoked session's call stayed parked in channel %d", e.snap.chID)
	}
	if row, err := f.database.GetVoiceState(context.Background(), f.uid); err != nil || row != nil {
		t.Fatalf("voice_states row after the revoked session's park = %+v, err=%v; want deleted", row, err)
	}
}

// A revocation that runs while the revoked session's socket is still parking its call (its
// teardown holds the member lock, and the socket has already left h.clients) waits for the park
// and evicts the parked call, instead of reading the grace window before the entry lands.
//
//nolint:paralleltest // sets voiceGraceWindow
func TestVoiceGrace_RevocationDuringTeardownEvictsParkedCall(t *testing.T) {
	f := newTeardownRevokeFixture(t, "grace-teardown-revoke", nil)

	// The socket's teardown has taken the member lock but not parked yet.
	txn := f.h.begin(f.uid)
	revoked := make(chan struct{})
	go func() {
		defer close(revoked)
		f.h.DisconnectIfSessionRevoked(f.uid)
	}()
	// Give the revocation time to reach the member lock before the park lands.
	select {
	case <-revoked:
	case <-time.After(100 * time.Millisecond):
	}
	f.h.disconnectVoice(context.Background(), txn, f.c, voiceLeaveReasonDisconnect)
	txn.end()
	select {
	case <-revoked:
	case <-time.After(10 * time.Second):
		t.Fatal("DisconnectIfSessionRevoked did not return")
	}
	f.assertParkedCallEvicted(t)
}

// parkDuringLookupAuthn runs during before the real session lookup answers.
type parkDuringLookupAuthn struct {
	SocketAuthenticator
	during func()
}

func (a *parkDuringLookupAuthn) SweepSessions(ctx context.Context, hashes []string) (map[string]service.SessionVerdict, error) {
	if a.during != nil {
		a.during()
	}
	verdicts, err := a.SocketAuthenticator.SweepSessions(ctx, hashes)
	return verdicts, err
}

// A socket sampled live that tears down and parks its call while the session lookup runs still
// has that call evicted once the lookup says its session is gone.
//
//nolint:paralleltest // sets voiceGraceWindow
func TestVoiceGrace_RevocationEvictsCallParkedDuringLookup(t *testing.T) {
	var fake *parkDuringLookupAuthn
	f := newTeardownRevokeFixture(t, "grace-lookup-revoke", func(database *db.DB) SocketAuthenticator {
		fake = &parkDuringLookupAuthn{SocketAuthenticator: service.NewSessionService(database)}
		return fake
	})
	f.h.mu.Lock()
	f.h.clients[f.uid] = []*Client{f.c}
	f.h.mu.Unlock()
	fake.during = f.park

	f.h.DisconnectIfSessionRevoked(f.uid)
	f.assertParkedCallEvicted(t)
}

// The periodic session sweep evicts a call parked under a session that is gone, and leaves one
// parked under a live session alone.
//
//nolint:paralleltest // sets voiceGraceWindow
func TestSweepRevokedSessions_EvictsParkedCallOfRevokedSessionOnly(t *testing.T) {
	t.Run("revoked", func(t *testing.T) {
		f := newTeardownRevokeFixture(t, "grace-sweep-revoked", nil)
		f.park()
		if f.h.voiceHub.reg.voiceGrace.get(f.uid) == nil {
			t.Fatal("precondition: the call was not parked")
		}
		f.h.sweepRevokedSessions(context.Background())
		f.assertParkedCallEvicted(t)
	})
	t.Run("live", func(t *testing.T) {
		f := newTeardownRevokeFixture(t, "grace-sweep-live", nil)
		if _, err := f.database.CreateSession(context.Background(), f.uid, f.c.tokenHash, "desktop", "10.0.0.3"); err != nil {
			t.Fatalf("CreateSession: %v", err)
		}
		f.park()
		f.h.sweepRevokedSessions(context.Background())
		if f.h.voiceHub.reg.voiceGrace.get(f.uid) == nil {
			t.Fatal("the sweep evicted a call parked under a live session")
		}
	})
}
