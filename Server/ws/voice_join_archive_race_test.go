package ws

import (
	"context"
	"encoding/json"
	"slices"
	"sync/atomic"
	"testing"
	"time"

	"github.com/J3vb/OwnCord/Server/db"
)

// snapshotSignalStore reports the first ChannelStates read made after arm, with what it returned.
type snapshotSignalStore struct {
	VoiceStore
	armed atomic.Bool
	taken chan []db.VoiceState
}

func (s *snapshotSignalStore) ChannelStates(ctx context.Context, channelID int64) ([]db.VoiceState, error) {
	states, err := s.VoiceStore.ChannelStates(ctx, channelID)
	if s.armed.CompareAndSwap(true, false) {
		s.taken <- states
	}
	return states, err
}

// TestVoiceJoin_ArchivedAfterPrecheckIsRolledBack: the channel is archived after the join's
// precheck passed, and the archive's voice cleanup snapshots the join's committed row but then
// waits on the member lock the join holds. The join must undo itself instead of handing out a
// token for a dead room, and the cleanup must find nothing left to do.
//
//nolint:paralleltest // sets voiceJoinPostCommitRaceHook
func TestVoiceJoin_ArchivedAfterPrecheckIsRolledBack(t *testing.T) {
	store := &snapshotSignalStore{taken: make(chan []db.VoiceState, 1)}
	h := newVMHarnessWithVoice(t, 2, func(real VoiceStore) VoiceStore {
		store.VoiceStore = real
		return store
	})
	joiner, bystander := h.members[0], h.members[1]
	chID := h.chanOf("archive-race")
	h.connect(bystander)
	h.connect(joiner)
	send := make(chan []byte, 512)
	joiner.c.send, joiner.c.sendHigh, joiner.c.sendLow = send, send, send

	cleanupDone := make(chan struct{})
	var snapshot []db.VoiceState
	voiceJoinPostCommitRaceHook = func(c *Client) {
		if c != joiner.c {
			return
		}
		if _, err := h.db.ExecContext(context.Background(), `UPDATE channels SET archived = 1 WHERE id = ?`, chID); err != nil {
			t.Errorf("archive: %v", err)
		}
		// The archive's cleanup runs beside the join: it reads the rows now, then blocks on
		// the member lock this join holds until the join finishes.
		store.armed.Store(true)
		go func() {
			defer close(cleanupDone)
			h.hub.CleanupVoiceForChannel(chID)
		}()
		snapshot = <-store.taken
	}
	t.Cleanup(func() { voiceJoinPostCommitRaceHook = nil })

	h.hub.handleMessage(joiner.c, voiceFrame(t, "voice_join", "join-archived", map[string]any{"channel_id": chID}))
	select {
	case <-cleanupDone:
	case <-time.After(5 * time.Second):
		t.Fatal("the archive cleanup never finished")
	}
	if !slices.ContainsFunc(snapshot, func(vs db.VoiceState) bool { return vs.UserID == joiner.userID }) {
		t.Fatalf("the cleanup snapshot %+v did not see the join's row", snapshot)
	}

	if row, err := h.db.GetVoiceState(context.Background(), joiner.userID); err != nil || row != nil {
		t.Errorf("voice_states row = %+v (%v), want none", row, err)
	}
	if got := joiner.c.voice.channel(); got != 0 {
		t.Errorf("slot channel = %d, want 0", got)
	}
	if h.hub.IsVoiceKeyHolder(chID, joiner.userID) {
		t.Error("the joiner was elected key holder of an archived channel")
	}
	var sawToken, sawRefusal bool
	for _, m := range drainChan(send, 100*time.Millisecond) {
		var env struct {
			Type    string `json:"type"`
			Payload struct {
				Code string `json:"code"`
			} `json:"payload"`
		}
		if json.Unmarshal(m, &env) != nil {
			continue
		}
		switch env.Type {
		case MsgTypeVoiceToken:
			sawToken = true
		case MsgTypeError:
			sawRefusal = sawRefusal || env.Payload.Code == ErrCodeBadRequest
		}
	}
	if sawToken {
		t.Error("a voice_token was sent for an archived channel")
	}
	if !sawRefusal {
		t.Error("the joiner got no refusal")
	}
}
