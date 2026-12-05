package livekitproc

import (
	"bytes"
	"log/slog"
	"strings"
	"testing"
)

// LiveKit 1.13.11's API lines, as the companion prints them.
const (
	lkListRoomsOK        = "2026-12-05T07:19:56.594Z\tINFO\tlivekit.api\tservice/twirp.go:153\tAPI RoomService.ListRooms\t{\"service\": \"RoomService\", \"apiKey\": \"p5-key\", \"method\": \"ListRooms\", \"room\": [], \"duration\": \"667.983µs\", \"status\": \"200\"}"
	lkListParticipantsOK = "2026-12-05T07:19:56.606Z\tINFO\tlivekit.api\tservice/twirp.go:153\tAPI RoomService.ListParticipants\t{\"service\": \"RoomService\", \"apiKey\": \"p5-key\", \"method\": \"ListParticipants\", \"room\": \"nope\", \"duration\": \"127.509µs\", \"status\": \"200\"}"
	lkListRoomsDenied    = "2026-12-05T07:19:56.638Z\tINFO\tlivekit.api\tservice/twirp.go:153\tAPI RoomService.ListRooms\t{\"service\": \"RoomService\", \"method\": \"ListRooms\", \"room\": [], \"duration\": \"57.289µs\", \"status\": \"401\", \"error\": \"permissions denied\", \"code\": \"unauthenticated\"}"
	lkGetParticipant404  = "2026-12-05T07:19:56.617Z\tINFO\tlivekit.api\tservice/twirp.go:153\tAPI RoomService.GetParticipant\t{\"service\": \"RoomService\", \"apiKey\": \"p5-key\", \"method\": \"GetParticipant\", \"room\": \"nope\", \"participant\": \"x\", \"duration\": \"193.469µs\", \"status\": \"404\", \"error\": \"participant does not exist\", \"code\": \"not_found\"}"
	lkRemoveParticipant  = "2026-12-05T07:19:56.651Z\tINFO\tlivekit.api\tservice/twirp.go:153\tAPI RoomService.RemoveParticipant\t{\"service\": \"RoomService\", \"apiKey\": \"p5-key\", \"method\": \"RemoveParticipant\", \"room\": \"r\", \"participant\": \"x\", \"duration\": \"50.01µs\", \"status\": \"200\"}"
)

// The sampler's and voice reconcile's successful reads are relayed at DEBUG; a failed read, a write, any
// other component and a line that only looks like one keep the level LiveKit gave them.
func TestLiveKitLogWriter_RoutineReadsAreDebug(t *testing.T) {
	cases := []struct {
		name, line, level string
	}{
		{"list rooms ok", lkListRoomsOK, "DEBUG"},
		{"list participants ok", lkListParticipantsOK, "DEBUG"},
		{"list rooms 401", lkListRoomsDenied, "INFO"},
		{"list rooms 200 with an error field", strings.Replace(lkListRoomsOK, `"status": "200"`, `"status": "200", "error": "x"`, 1), "INFO"},
		{"list rooms 5xx", strings.Replace(lkListRoomsOK, `"status": "200"`, `"status": "503"`, 1), "INFO"},
		{"list rooms without a status", strings.Replace(lkListRoomsOK, `, "status": "200"`, "", 1), "INFO"},
		{"room name holding a status", strings.Replace(strings.Replace(lkListParticipantsOK, `"status": "200"`, `"status": "500"`, 1), `"room": "nope"`, `"room": "x\", \"status\": \"200"`, 1), "INFO"},
		{"get participant 404", lkGetParticipant404, "INFO"},
		{"remove participant ok", lkRemoveParticipant, "INFO"},
		{"warn list rooms", strings.Replace(lkListRoomsOK, "\tINFO\t", "\tWARN\t", 1), "WARN"},
		{"other component", strings.Replace(lkListRoomsOK, "\tlivekit.api\t", "\tlivekit\t", 1), "INFO"},
		{"truncated fields", lkListRoomsOK[:len(lkListRoomsOK)-10], "INFO"},
		{"plain text", "2024-01-01 INFO API RoomService.ListRooms status 200", "INFO"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			var buf bytes.Buffer
			prev := slog.Default()
			slog.SetDefault(slog.New(slog.NewTextHandler(&buf, &slog.HandlerOptions{Level: slog.LevelDebug})))
			t.Cleanup(func() { slog.SetDefault(prev) })

			w := &liveKitLogWriter{}
			if _, err := w.Write([]byte(tc.line + "\n")); err != nil {
				t.Fatal(err)
			}
			if want := "level=" + tc.level + ` msg="livekit companion output"`; !strings.Contains(buf.String(), want) {
				t.Fatalf("got %q, want %s", buf.String(), want)
			}
		})
	}
}

// At the default INFO level the sampler's line every 10 s reaches neither the log nor the admin ring.
func TestLiveKitLogWriter_SamplerReadsLeaveInfoLogEmpty(t *testing.T) {
	var buf bytes.Buffer
	prev := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&buf, nil)))
	t.Cleanup(func() { slog.SetDefault(prev) })

	w := &liveKitLogWriter{}
	for range 6 {
		if _, err := w.Write([]byte(lkListRoomsOK + "\n")); err != nil {
			t.Fatal(err)
		}
	}
	if buf.Len() != 0 {
		t.Fatalf("INFO log got %q", buf.String())
	}
	if _, err := w.Write([]byte(lkListRoomsDenied + "\n")); err != nil {
		t.Fatal(err)
	}
	if strings.Count(buf.String(), "\n") != 1 {
		t.Fatalf("a failed read must still log once at INFO, got %q", buf.String())
	}
}
