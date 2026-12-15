package ws

import (
	"context"
	"errors"
	"testing"

	"github.com/J3vb/OwnCord/Server/db"
	"github.com/J3vb/OwnCord/Server/permissions"
	"github.com/J3vb/OwnCord/Server/service"
)

// streamEnableCase is one stream an enable test turns on: run sends the enable, flag reads its
// voice-state column.
type streamEnableCase struct {
	name string
	run  func(ctx context.Context, userID int64, info ClientInfo, d VoiceDeps) Result
	flag func(vs *db.VoiceState) bool
}

func streamEnableCases() []streamEnableCase {
	return []streamEnableCase{
		{
			name: "camera",
			run: func(ctx context.Context, userID int64, info ClientInfo, d VoiceDeps) Result {
				return handleVoiceCameraV2(ctx, VoiceCameraCmd{userID: userID, Enabled: true}, info, d)
			},
			flag: func(vs *db.VoiceState) bool { return vs.Camera },
		},
		{
			name: "screenshare",
			run: func(ctx context.Context, userID int64, info ClientInfo, d VoiceDeps) Result {
				return handleVoiceScreenshareV2(ctx, VoiceScreenshareCmd{userID: userID, Enabled: true}, info, d)
			},
			flag: func(vs *db.VoiceState) bool { return vs.Screenshare },
		},
	}
}

// requireRefusedQuietly fails unless res is a ClientError with code and raised no events, and
// returns userID's voice row.
func requireRefusedQuietly(t *testing.T, database *db.DB, res Result, code string, userID int64) *db.VoiceState {
	t.Helper()
	var ce ClientError
	if !errors.As(res.Error, &ce) || ce.Code != code {
		t.Fatalf("error = %+v, want ClientError{Code: %q}", res.Error, code)
	}
	if len(res.Events) != 0 {
		t.Errorf("events = %+v, want none", res.Events)
	}
	vs, err := database.GetVoiceState(context.Background(), userID)
	if err != nil || vs == nil {
		t.Fatalf("GetVoiceState: %v", err)
	}
	return vs
}

// TestVoiceStreamEnable_UncappedWritesOnlyTheDecidedChannel: the handler decided against channel A
// (no video cap), but by the time it writes, the user's voice row names channel B. The enable must
// refuse and leave B's row untouched, for camera and screenshare alike.
func TestVoiceStreamEnable_UncappedWritesOnlyTheDecidedChannel(t *testing.T) {
	t.Parallel()
	for _, tc := range streamEnableCases() {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			ctx := context.Background()
			database := newOC0023VideoLimitDB(t)
			chA := mustCreateVideoCappedChannel(t, database, "uncapped-a", 0)
			chB := mustCreateVideoCappedChannel(t, database, "other-b", 0)
			userID := seedOC0023VideoLimitUser(t, database, "moved-"+tc.name)
			mustJoinVoice(t, database, userID, chB)

			d := VoiceDeps{Voice: service.NewVoiceService(database), Reader: database, Permissions: permissions.NewChecker(database)}
			res := tc.run(ctx, userID, ClientInfo{UserID: userID, VoiceChannelID: chA}, d)
			vs := requireRefusedQuietly(t, database, res, ErrCodeVoiceError, userID)
			if vs.ChannelID != chB {
				t.Fatalf("row channel = %d, want %d", vs.ChannelID, chB)
			}
			if tc.flag(vs) {
				t.Errorf("%s flag set on channel %d's row by an enable decided against channel %d", tc.name, chB, chA)
			}
		})
	}
}

// TestVoiceStreamEnable_UncappedSucceedsInOwnChannel keeps the ordinary path: no cap, row in the
// decided channel, the enable lands and is idempotent.
func TestVoiceStreamEnable_UncappedSucceedsInOwnChannel(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	database := newOC0023VideoLimitDB(t)
	chA := mustCreateVideoCappedChannel(t, database, "uncapped-own", 0)
	userID := seedOC0023VideoLimitUser(t, database, "own-channel")
	mustJoinVoice(t, database, userID, chA)

	d := VoiceDeps{Voice: service.NewVoiceService(database), Reader: database, Permissions: permissions.NewChecker(database)}
	info := ClientInfo{UserID: userID, VoiceChannelID: chA}
	for i := range 2 {
		if res := handleVoiceCameraV2(ctx, VoiceCameraCmd{userID: userID, Enabled: true}, info, d); res.Error != nil {
			t.Fatalf("camera enable #%d: %+v", i+1, res.Error)
		}
	}
	if res := handleVoiceScreenshareV2(ctx, VoiceScreenshareCmd{userID: userID, Enabled: true}, info, d); res.Error != nil {
		t.Fatalf("screenshare enable: %+v", res.Error)
	}
	vs, err := database.GetVoiceState(ctx, userID)
	if err != nil || vs == nil {
		t.Fatalf("GetVoiceState: %v", err)
	}
	if !vs.Camera || !vs.Screenshare {
		t.Errorf("camera=%v screenshare=%v, want both on", vs.Camera, vs.Screenshare)
	}
}
