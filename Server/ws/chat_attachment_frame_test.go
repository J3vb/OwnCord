package ws_test

import (
	"context"
	"encoding/json"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
)

// upload stores one of alice's files, with whichever optional metadata is given.
func (h *forwardHarness) upload(t *testing.T, name, mime string, width, height, durationMs *int, waveform *string) string {
	t.Helper()
	id := uuid.NewString()
	size, err := h.files.Save(id, strings.NewReader("DATA-"+name))
	if err != nil {
		t.Fatal(err)
	}
	if err := h.database.CreateAttachmentVoice(context.Background(), id, h.alice.ID, name, id, mime, size, width, height, durationMs, waveform); err != nil {
		t.Fatal(err)
	}
	return id
}

func (h *forwardHarness) sendFrame(t *testing.T, typ string, payload map[string]any) {
	t.Helper()
	payload["client_message_id"] = forwardCMID()
	raw, err := json.Marshal(map[string]any{"type": typ, "id": "req", "payload": payload})
	if err != nil {
		t.Fatal(err)
	}
	h.hub.HandleMessageForTest(h.aliceCl, raw)
}

type attachmentFrame struct {
	Type    string `json:"type"`
	Payload struct {
		ID          int64            `json:"id"`
		ChannelID   int64            `json:"channel_id"`
		Attachments []map[string]any `json:"attachments"`
	} `json:"payload"`
}

// lastChatMessage is the last chat_message among frames that carries files.
func lastChatMessage(t *testing.T, frames [][]byte) *attachmentFrame {
	t.Helper()
	var last *attachmentFrame
	for _, raw := range frames {
		var f attachmentFrame
		if err := json.Unmarshal(raw, &f); err != nil {
			t.Fatal(err)
		}
		if f.Type == "chat_message" && len(f.Payload.Attachments) > 0 {
			last = &f
		}
	}
	return last
}

func byFilename(files []map[string]any) map[string]map[string]any {
	out := make(map[string]map[string]any, len(files))
	for _, f := range files {
		name, _ := f["filename"].(string)
		out[name] = f
	}
	return out
}

// checkFiles compares a frame's files with what a history read of the same
// message returns, then the optional fields against the uploaded values.
func (h *forwardHarness) checkFiles(t *testing.T, where string, frame *attachmentFrame) {
	t.Helper()
	if frame == nil {
		t.Fatalf("%s: no chat_message with files", where)
	}
	stored, err := h.database.GetAttachmentsByMessageIDs(context.Background(), []int64{frame.Payload.ID})
	if err != nil {
		t.Fatal(err)
	}
	raw, err := json.Marshal(stored[frame.Payload.ID])
	if err != nil {
		t.Fatal(err)
	}
	var history []map[string]any
	if err := json.Unmarshal(raw, &history); err != nil {
		t.Fatal(err)
	}
	got := byFilename(frame.Payload.Attachments)
	if want := byFilename(history); !reflect.DeepEqual(got, want) {
		t.Errorf("%s: files = %v, want the history shape %v", where, got, want)
	}
	optional := map[string]map[string]any{
		"clip.webm": {"duration_ms": 4200.0, "waveform": "AECA_w"},
		"pic.png":   {"width": 640.0, "height": 480.0},
		"notes.txt": {},
	}
	for name, want := range optional {
		file, ok := got[name]
		if !ok {
			t.Errorf("%s: %s is missing", where, name)
			continue
		}
		for _, key := range []string{"width", "height", "duration_ms", "waveform"} {
			value, present := file[key]
			if wantValue, wanted := want[key]; present != wanted || value != wantValue {
				t.Errorf("%s: %s %s = %v (present %t), want %v (present %t)", where, name, key, value, present, wantValue, wanted)
			}
		}
	}
}

// A live chat_message describes its files exactly as history does, on every path
// that posts a message with files, and so does the copy kept for replay.
func TestChatMessage_LiveFilesMatchHistory(t *testing.T) {
	t.Parallel()
	h := newForwardHarness(t)
	width, height, duration, waveform := 640, 480, 4200, "AECA_w"
	uploads := func() []string {
		return []string{
			h.upload(t, "clip.webm", "audio/webm", nil, nil, &duration, &waveform),
			h.upload(t, "pic.png", "image/png", &width, &height, nil, nil),
			h.upload(t, "notes.txt", "text/plain", nil, nil, nil, nil),
		}
	}
	check := func(where string) int64 {
		t.Helper()
		live := lastChatMessage(t, drainChanTimeout(h.bobFr, 200*time.Millisecond))
		h.checkFiles(t, where, live)
		replayed := lastChatMessage(t, h.hub.ReplayBuffer().AllFramesForTest())
		h.checkFiles(t, where+" replay", replayed)
		if replayed.Payload.ID != live.Payload.ID {
			t.Errorf("%s: replay holds message %d, want %d", where, replayed.Payload.ID, live.Payload.ID)
		}
		return live.Payload.ID
	}

	h.sendFrame(t, "chat_send", map[string]any{"channel_id": h.dstChan, "content": "files", "attachments": uploads()})
	sent := check("channel send")

	h.sendFrame(t, "chat_send", map[string]any{"channel_id": h.dstChan, "content": "", "reply_to": sent, "attachments": uploads()})
	check("reply")

	h.sendFrame(t, "chat_send", map[string]any{"channel_id": h.dmChan, "content": "", "attachments": uploads()})
	check("DM send")

	h.sendFrame(t, "chat_forward", map[string]any{"channel_id": h.dstChan, "message_id": sent})
	check("channel forward")

	h.sendFrame(t, "chat_forward", map[string]any{"channel_id": h.dmChan, "message_id": sent})
	check("DM forward")

	forum, err := h.database.CreateChannel(context.Background(), "fwd-forum", "forum", "", "", 5)
	if err != nil {
		t.Fatal(err)
	}
	h.sendFrame(t, "forum_post_create", map[string]any{"channel_id": forum, "name": "Post", "content": "files", "attachments": uploads()})
	// The post is a new thread nobody has open yet, so only the replay copy is read.
	drainChanTimeout(h.aliceFrames, 200*time.Millisecond)
	post := lastChatMessage(t, h.hub.ReplayBuffer().AllFramesForTest())
	h.checkFiles(t, "forum post", post)
	if post.Payload.ChannelID == h.dmChan {
		t.Error("the forum post's opening message is not in the replay buffer")
	}
}
