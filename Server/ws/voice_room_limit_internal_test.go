package ws

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/J3vb/OwnCord/Server/db"
	"github.com/J3vb/OwnCord/Server/service"
)

type roomLimitSettingsStub struct {
	stored string
	err    error
}

func (s roomLimitSettingsStub) Setting(context.Context, string) (string, error) {
	return s.stored, s.err
}

// An unreadable or damaged setting holds rooms to the measured default, never to no limit.
func TestVoiceRoomMaxUsers_FailsToTheDefault(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	for _, tc := range []struct {
		name string
		r    SettingsReader
		want int
	}{
		{"no reader", nil, service.VoiceRoomMaxUsersDefault},
		{"read fails", roomLimitSettingsStub{err: errors.New("disk gone")}, service.VoiceRoomMaxUsersDefault},
		{"missing row", roomLimitSettingsStub{err: db.ErrNotFound}, service.VoiceRoomMaxUsersDefault},
		{"damaged row", roomLimitSettingsStub{stored: "-7"}, service.VoiceRoomMaxUsersDefault},
		{"no limit", roomLimitSettingsStub{stored: "0"}, 0},
		{"stored", roomLimitSettingsStub{stored: "300"}, 300},
	} {
		if got := voiceRoomMaxUsers(ctx, tc.r); got != tc.want {
			t.Errorf("%s: got %d, want %d", tc.name, got, tc.want)
		}
	}
}

func TestVoiceRoomWarnAt(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct{ roomMax, want int }{
		{0, 160}, {200, 160}, {5, 4}, {2, 2}, {1000, 800}, {7, 6},
	} {
		if got := voiceRoomWarnAt(tc.roomMax); got != tc.want {
			t.Errorf("voiceRoomWarnAt(%d) = %d, want %d", tc.roomMax, got, tc.want)
		}
	}
}

func TestVoiceRoomWarnings_ClaimCooldown(t *testing.T) {
	t.Parallel()
	var w voiceRoomWarnings
	t0 := time.Unix(1_000_000, 0)
	if !w.claim(1, t0) {
		t.Fatal("first claim refused")
	}
	if w.claim(1, t0.Add(voiceRoomWarnCooldown-time.Second)) {
		t.Error("claim inside the cooldown allowed")
	}
	if !w.claim(2, t0) {
		t.Error("another room's claim refused")
	}
	if !w.claim(1, t0.Add(voiceRoomWarnCooldown)) {
		t.Error("claim after the cooldown refused")
	}
}
