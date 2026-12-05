package ws

import (
	"bytes"
	"context"
	"fmt"
	"maps"
	"math/rand/v2"
	"reflect"
	"slices"
	"testing"
	"time"
	"unsafe"

	"github.com/J3vb/OwnCord/Server/db"
	"github.com/J3vb/OwnCord/Server/permissions"
)

// activityFramesPerReader is the send step encoding every connection's list on its
// own, the reference the shared frames must match byte for byte. A connection that
// is sent nothing is absent.
func activityFramesPerReader(h *Hub, perUser map[int64][]channelActivityEntry, focus activityFocus, reads map[readKey]readMark) map[*Client][]byte {
	out := make(map[*Client][]byte)
	for uid, list := range perUser {
		entries := slices.DeleteFunc(slices.Clone(list), func(e channelActivityEntry) bool {
			return e.MessageID <= reads[readKey{uid, e.ChannelID}].msgID
		})
		if len(entries) == 0 {
			continue
		}
		for _, c := range h.clientsOf(uid) {
			shown := slices.DeleteFunc(slices.Clone(entries), func(e channelActivityEntry) bool {
				return focus[e.ChannelID][c] || (e.forum && lacksForums(c))
			})
			if len(shown) == 0 {
				continue
			}
			out[c] = buildJSON(wsMsg{Type: MsgTypeChannelActivity, Payload: channelActivityPayload{Channels: shown}})
		}
	}
	return out
}

func clonePerUser(perUser map[int64][]channelActivityEntry) map[int64][]channelActivityEntry {
	out := make(map[int64][]channelActivityEntry, len(perUser))
	for uid, list := range perUser {
		out[uid] = slices.Clone(list)
	}
	return out
}

// checkSharedFrames compares what each connection was sent with want, and checks
// that equal frames are one shared buffer. sent holds each connection's
// channel_activity frames.
func checkSharedFrames(t *testing.T, conns []*Client, sent map[*Client][][]byte, want map[*Client][]byte) {
	t.Helper()
	buffers := make(map[string]*byte)
	shared := 0
	for i, c := range conns {
		got := sent[c]
		w, wantFrame := want[c]
		switch {
		case !wantFrame && len(got) != 0:
			t.Errorf("connection %d (user %d) was sent %q, want nothing", i, c.userID, got)
		case !wantFrame:
		case len(got) != 1:
			t.Errorf("connection %d (user %d) was sent %d frames, want one", i, c.userID, len(got))
		case !bytes.Equal(got[0], w):
			t.Errorf("connection %d (user %d) frame differs from its own encoding:\n got %s\nwant %s", i, c.userID, got[0], w)
		default:
			if first, seen := buffers[string(w)]; !seen {
				buffers[string(w)] = unsafe.SliceData(got[0])
			} else if first != unsafe.SliceData(got[0]) {
				t.Errorf("connection %d (user %d): an equal frame was encoded again, not shared", i, c.userID)
			} else {
				shared++
			}
		}
	}
	if shared == 0 {
		t.Fatal("no two connections shared a frame: the case set no longer exercises sharing")
	}
}

// Lists that differ in any encoded field, including an author withheld against an
// author id of 0, get their own frame; equal lists share one. A user's connection
// without forums gets the list with forum entries removed, or nothing when no
// entry is left.
func TestSendChannelActivity_MatchesPerReaderEncoding(t *testing.T) {
	zero, five := int64(0), int64(5)
	ptr := func(v int64) *int64 { return &v }
	fixed := [][]channelActivityEntry{
		{{ChannelID: 1, MessageID: 10}},
		{{ChannelID: 1, MessageID: 10, AuthorID: &zero}},
		{{ChannelID: 1, MessageID: 10, AuthorID: ptr(0)}},
		{{ChannelID: 1, MessageID: 10, AuthorID: &zero, MentionsYou: true}},
		{{ChannelID: 1, MessageID: 10, AuthorID: &zero, MentionsEveryone: true}},
		{{ChannelID: 1, MessageID: 10, AuthorID: &zero, MentionsYou: true, MentionsEveryone: true}},
		{{ChannelID: 1, MessageID: 11, AuthorID: &zero}},
		{{ChannelID: 2, MessageID: 10, AuthorID: &zero}},
		{{ChannelID: 1, MessageID: 10, AuthorID: &five}},
		{{ChannelID: 1, MessageID: 10, AuthorID: &zero}, {ChannelID: 2, MessageID: 10}},
		{{ChannelID: 1, MessageID: 10, AuthorID: &zero}, {ChannelID: 2, MessageID: 10, AuthorID: &zero}},
		{{ChannelID: 1, MessageID: 10}, {ChannelID: 5, MessageID: 10, forum: true}},
		{{ChannelID: 5, MessageID: 10, forum: true}},
		{{ChannelID: -1, MessageID: 1 << 62, AuthorID: ptr(-1)}},
		// Without the author's presence in the key these two would run together.
		{{ChannelID: 1, MessageID: 10}, {ChannelID: 2, MessageID: 10, AuthorID: &zero, MentionsEveryone: true}},
		{{ChannelID: 1, MessageID: 10, AuthorID: ptr(2)}, {ChannelID: 10, MessageID: 1}},
	}
	for _, seed := range []uint64{1, 2, 3} {
		t.Run(fmt.Sprintf("seed=%d", seed), func(t *testing.T) {
			rng := rand.New(rand.NewPCG(seed, 0))
			h := &Hub{clients: map[int64][]*Client{}}
			perUser := make(map[int64][]channelActivityEntry)
			reads := make(map[readKey]readMark)
			focus := make(activityFocus)
			authors := []*int64{nil, &zero, &five, ptr(6)}
			var conns []*Client
			for uid := int64(1); uid <= 400; uid++ {
				var list []channelActivityEntry
				if i := int(uid) - 1; i < len(fixed) {
					list = slices.Clone(fixed[i])
				} else {
					for ch := int64(1); ch <= 6; ch++ {
						if rng.IntN(10) < 4 {
							continue
						}
						e := channelActivityEntry{
							ChannelID: ch, MessageID: 10 + rng.Int64N(3), AuthorID: authors[rng.IntN(len(authors))],
							MentionsYou: rng.IntN(6) == 0, MentionsEveryone: rng.IntN(6) == 0, forum: ch >= 5,
						}
						if e.MentionsYou || e.MentionsEveryone {
							latest := e
							latest.MessageID, latest.MentionsYou, latest.MentionsEveryone = 13, false, false
							list = append(list, e, latest)
						} else {
							list = append(list, e)
						}
						if rng.IntN(8) == 0 {
							reads[readKey{uid, ch}] = readMark{msgID: 10 + rng.Int64N(2)}
						}
					}
				}
				perUser[uid] = list
				if uid%17 == 0 {
					continue // offline: no connection to send to
				}
				// Every fixed user has a connection with forums and one without.
				forums := []bool{true, false}
				if int(uid) > len(fixed) {
					forums = forums[:1+rng.IntN(2)]
					rng.Shuffle(len(forums), func(i, j int) { forums[i], forums[j] = forums[j], forums[i] })
				}
				for _, withForums := range forums {
					c := &Client{userID: uid, sendLow: make(chan []byte, 4)}
					c.features.forums = withForums
					h.clients[uid] = append(h.clients[uid], c)
					conns = append(conns, c)
					// Some connections focus a channel: it leaves their frame only.
					if rng.IntN(5) == 0 {
						ch := 1 + rng.Int64N(6)
						if focus[ch] == nil {
							focus[ch] = make(map[*Client]bool)
						}
						focus[ch][c] = true
					}
				}
			}

			want := activityFramesPerReader(h, clonePerUser(perUser), focus, maps.Clone(reads))
			h.sendChannelActivity(perUser, focus, reads)
			sent := make(map[*Client][][]byte, len(conns))
			for _, c := range conns {
				for len(c.sendLow) > 0 {
					sent[c] = append(sent[c], <-c.sendLow)
				}
			}
			checkSharedFrames(t, conns, sent, want)
			if distinct := len(slices.Compact(slices.Sorted(maps.Values(stringsOf(want))))); distinct < 20 {
				t.Fatalf("only %d distinct frames: the case set no longer exercises distinct lists", distinct)
			}
		})
	}
}

func stringsOf(frames map[*Client][]byte) map[*Client]string {
	out := make(map[*Client]string, len(frames))
	for c, f := range frames {
		out[c] = string(f)
	}
	return out
}

// A full flush over real channels and readers in differing states (focus, read
// access, NSFW acknowledgement, direct, @here and @everyone mentions, a blocked
// author, a read mark in the window) sends each reader the bytes it would get
// from its own encoding.
func TestChannelActivity_FlushMatchesPerReaderEncoding(t *testing.T) {
	f := newActivityFixture(t)
	ctx := context.Background()
	second := mustCreateChannel(t, f.db, "second", "text")
	nsfw := mustCreateChannel(t, f.db, "nsfw", "text")
	if _, err := f.db.ExecContext(ctx, `UPDATE channels SET nsfw = 1 WHERE id = ?`, nsfw); err != nil {
		t.Fatalf("label channel: %v", err)
	}
	if _, err := f.db.AcknowledgeNSFW(ctx, f.author.ID, nsfw); err != nil {
		t.Fatalf("AcknowledgeNSFW: %v", err)
	}

	const readers = 30
	users := make([]*db.User, readers)
	for i := range readers {
		u := f.user(t, fmt.Sprintf("r%02d", i), permissions.MemberRoleID)
		users[i] = u
		if i%2 == 0 {
			if _, err := f.db.AcknowledgeNSFW(ctx, u.ID, nsfw); err != nil {
				t.Fatalf("AcknowledgeNSFW: %v", err)
			}
		}
		if i%7 == 3 {
			if err := f.db.UpsertChannelUserOverride(ctx, second, u.ID, 0, permissions.ReadMessages); err != nil {
				t.Fatalf("UpsertChannelUserOverride: %v", err)
			}
		}
		if i == 9 {
			if err := f.db.BlockUser(ctx, u.ID, f.author.ID); err != nil {
				t.Fatalf("BlockUser: %v", err)
			}
		}
	}
	f.svc.Permissions.InvalidateAll()
	for i, u := range users {
		f.connect(u, []int64{0, f.textID, second}[i%3])
		if i%4 < 2 {
			f.hub.ClientForTest(u.ID).setLivePresence("online", nil, "")
		}
	}

	f.send(t, f.author, f.textID, "@r01 @r04 @r09 hello")
	f.send(t, f.author, second, "@here look")
	f.send(t, f.author, nsfw, "@everyone @r02 over here")
	_, last := f.send(t, f.author, f.textID, "later")
	f.hub.NoteChannelActivityForTest(second, last+1, f.author.ID)
	for i, u := range users {
		if i%5 == 0 {
			f.markReadVia(t, u, nsfw)
		}
	}

	batch := f.hub.activity.take(time.Now())
	refPerUser, refFocus := f.hub.channelActivityEntries(ctx, batch)
	want := activityFramesPerReader(f.hub, refPerUser, refFocus, f.hub.activity.readMarks())
	f.hub.activity.mu.Lock()
	f.hub.activity.pending = batch
	f.hub.activity.mu.Unlock()
	f.flush()

	conns := make([]*Client, readers)
	sent := make(map[*Client][][]byte, readers)
	for i, u := range users {
		c := f.hub.ClientForTest(u.ID)
		conns[i] = c
		for _, m := range drainChan(c.sendLow, 20*time.Millisecond) {
			if payloadType(m) == MsgTypeChannelActivity {
				sent[c] = append(sent[c], m)
			}
		}
	}
	checkSharedFrames(t, conns, sent, want)
	if distinct := len(slices.Compact(slices.Sorted(maps.Values(stringsOf(want))))); distinct < 6 || len(want) == readers {
		t.Fatalf("%d distinct frames for %d of %d readers: the states no longer differ enough", distinct, len(want), readers)
	}
}

func TestChannelActivityEntry_FieldsMatchFrameKey(t *testing.T) {
	want := []string{"ChannelID", "MessageID", "AuthorID", "MentionsYou", "MentionsEveryone", "forum"}
	typ := reflect.TypeFor[channelActivityEntry]()
	got := make([]string, 0, typ.NumField())
	for f := range typ.Fields() {
		got = append(got, f.Name)
	}
	if !slices.Equal(got, want) {
		t.Fatalf("channelActivityEntry fields = %v, want %v: add the new field to activityFrameKey and to this list", got, want)
	}
}
