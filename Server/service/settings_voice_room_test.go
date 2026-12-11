package service

import (
	"context"
	"errors"
	"testing"

	"github.com/J3vb/OwnCord/Server/db"
)

func TestSettings_PatchVoiceRoomMaxUsers(t *testing.T) {
	t.Parallel()
	svc, database := newSettingsService(t)
	ctx := context.Background()
	for _, tc := range []struct{ in, stored string }{
		{"0", "0"},
		{"2", "2"},
		{" 200 ", "200"},
		{"1000", "1000"},
	} {
		if _, err := svc.Patch(ctx, 0, map[string]string{VoiceRoomMaxUsersKey: tc.in}); err != nil {
			t.Fatalf("Patch %q: %v", tc.in, err)
		}
		if got, err := database.GetSetting(ctx, VoiceRoomMaxUsersKey); err != nil || got != tc.stored {
			t.Errorf("stored after %q = %q, %v; want %q", tc.in, got, err, tc.stored)
		}
	}
	for _, bad := range []string{"", "-1", "1", "1001", "200 people", "1.5"} {
		_, err := svc.Patch(ctx, 0, map[string]string{VoiceRoomMaxUsersKey: bad})
		if !errors.Is(err, ErrBadRequest) {
			t.Errorf("Patch %q err = %v, want ErrBadRequest", bad, err)
		}
	}
	if got, _ := database.GetSetting(ctx, VoiceRoomMaxUsersKey); got != "1000" {
		t.Errorf("a refused value changed the row to %q", got)
	}
}

func TestVoiceRoomMaxUsersFromRead(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name   string
		stored string
		err    error
		want   int
		wantOK bool
	}{
		{"missing row is the default", "", db.ErrNotFound, VoiceRoomMaxUsersDefault, true},
		{"failed read is the default, flagged", "", errors.New("disk gone"), VoiceRoomMaxUsersDefault, false},
		{"no limit", "0", nil, 0, true},
		{"stored value", "350", nil, 350, true},
		{"damaged row never lifts the limit", "lots", nil, VoiceRoomMaxUsersDefault, false},
		{"hand-edited past the ceiling", "5000", nil, VoiceRoomMaxUsersDefault, false},
	} {
		got, ok := VoiceRoomMaxUsersFromRead(tc.stored, tc.err)
		if got != tc.want || ok != tc.wantOK {
			t.Errorf("%s: got (%d, %v), want (%d, %v)", tc.name, got, ok, tc.want, tc.wantOK)
		}
	}
}

func TestEffectiveVoiceMaxUsers(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct{ channel, room, want int }{
		{0, 0, 0},
		{0, 200, 200},
		{25, 0, 25},
		{25, 200, 25},
		{500, 200, 200},
		{-3, 200, 200},
		{0, -1, 0},
	} {
		if got := EffectiveVoiceMaxUsers(tc.channel, tc.room); got != tc.want {
			t.Errorf("EffectiveVoiceMaxUsers(%d, %d) = %d, want %d", tc.channel, tc.room, got, tc.want)
		}
	}
}
