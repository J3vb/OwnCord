package ws

import (
	"context"
	"encoding/json"
	"strings"
	"testing"

	"github.com/J3vb/OwnCord/Server/db"
)

type rosterRow struct {
	username string
	about    string
	role     string
	roleIDs  int
}

// rosterAfter applies member frames the way a client does: member_join replaces the row, an update
// for an unknown member is skipped, member_ban deletes. joins counts the member_join frames.
func rosterAfter(t *testing.T, frames [][]byte) (roster map[int64]rosterRow, joins int) {
	t.Helper()
	text := func(s *string) string {
		if s == nil {
			return ""
		}
		return *s
	}
	roster = make(map[int64]rosterRow)
	for _, raw := range frames {
		var f struct {
			Type    string `json:"type"`
			Payload struct {
				UserID   int64                 `json:"user_id"`
				Username string                `json:"username"`
				About    *string               `json:"about"`
				Role     string                `json:"role"`
				RoleIDs  []int64               `json:"role_ids"`
				User     memberJoinUser        `json:"user"`
				Members  []memberUpdatePayload `json:"members"`
			} `json:"payload"`
		}
		if err := json.Unmarshal(raw, &f); err != nil {
			t.Fatalf("frame %s: %v", raw, err)
		}
		p := f.Payload
		setRole := func(uid int64, role string, ids []int64) {
			if row, ok := roster[uid]; ok {
				row.role, row.roleIDs = role, len(ids)
				roster[uid] = row
			}
		}
		switch f.Type {
		case MsgTypeMemberJoin:
			joins++
			roster[p.User.ID] = rosterRow{p.User.Username, text(p.User.About), p.User.Role, len(p.User.RoleIDs)}
		case MsgTypeUserUpdate:
			if row, ok := roster[p.UserID]; ok {
				row.username, row.about = p.Username, text(p.About)
				roster[p.UserID] = row
			}
		case MsgTypeMemberUpdate:
			setRole(p.UserID, p.Role, p.RoleIDs)
		case MsgTypeMemberUpdateBatch:
			for _, m := range p.Members {
				setRole(m.UserID, m.Role, m.RoleIDs)
			}
		case MsgTypeMemberBan:
			delete(roster, p.UserID)
		}
	}
	return roster, joins
}

// changeDuringRead runs change once, after the announce's reads and before its data is queued.
type changeDuringRead struct {
	MemberPayloadReader
	change func()
}

func (r *changeDuringRead) GetMemberRoles(ctx context.Context, userID int64) (*db.MemberRoles, error) {
	held, err := r.MemberPayloadReader.GetMemberRoles(ctx, userID)
	if change := r.change; change != nil {
		r.change = nil
		change()
	}
	return held, err
}

// A member changed while their first connect is being announced: other clients must end on the
// change, whichever side of the queued member_join it lands on.
func TestFirstConnect_ChangeAroundTheAnnounceWins(t *testing.T) {
	t.Parallel()
	rename := func(t *testing.T, h *Hub, database *db.DB, uid int64) {
		t.Helper()
		about := "new about"
		if err := database.UpdateUserProfile(context.Background(), uid, "renamed", nil, nil, &about, nil, nil); err != nil {
			t.Fatalf("UpdateUserProfile: %v", err)
		}
		h.BroadcastUserUpdate(UserUpdate{UserID: uid, Username: "renamed", About: &about})
	}
	promote := func(t *testing.T, h *Hub, database *db.DB, uid int64) {
		t.Helper()
		if err := database.UpdateUserRole(context.Background(), uid, 3); err != nil {
			t.Fatalf("UpdateUserRole: %v", err)
		}
		h.sendMemberUpdates(context.Background(), []int64{uid})
	}
	ban := func(t *testing.T, h *Hub, database *db.DB, uid int64) {
		t.Helper()
		if err := database.BanUser(context.Background(), uid, "", nil); err != nil {
			t.Fatalf("BanUser: %v", err)
		}
		h.BroadcastMemberBan(uid)
	}
	cases := []struct {
		name   string
		change func(*testing.T, *Hub, *db.DB, int64)
		check  func(row rosterRow, listed bool) bool
	}{
		{"profile", rename, func(r rosterRow, ok bool) bool {
			return ok && r.username == "renamed" && r.about == "new about"
		}},
		{"role", promote, func(r rosterRow, ok bool) bool { return ok && strings.EqualFold(r.role, "moderator") && r.roleIDs > 0 }},
		{"ban", ban, func(_ rosterRow, ok bool) bool { return !ok }},
	}
	for _, tc := range cases {
		for _, when := range []string{"before the announce", "during the announce's read", "while the join is queued"} {
			t.Run(tc.name+"/"+when, func(t *testing.T) {
				t.Parallel()
				h, database, connect := presenceBatchHub(t)
				observer := connect("observer", true)
				settle(t, h)
				drain(observer.send)

				newcomer := connect("newcomer", false)
				h.applyConnectStatus(context.Background(), newcomer)
				change := func() { tc.change(t, h, database, newcomer.userID) }
				switch when {
				case "before the announce":
					change()
				case "during the announce's read":
					h.readers.Members = &changeDuringRead{h.readers.Members, change}
				}
				h.announceFreshConnect(context.Background(), newcomer)
				if when == "while the join is queued" {
					change()
				}
				settle(t, h)

				roster, joins := rosterAfter(t, drain(observer.send))
				row, listed := roster[newcomer.userID]
				if !tc.check(row, listed) {
					t.Fatalf("other clients end on %+v (listed %v), want the change", row, listed)
				}
				if joins > 1 {
					t.Fatalf("the newcomer was announced %d times", joins)
				}
			})
		}
	}
}

// The account is deleted between the announce's two reads, with its member_ban already sent.
func TestFirstConnect_AccountDeletedDuringTheReadIsNotAnnounced(t *testing.T) {
	t.Parallel()
	h, _, connect := presenceBatchHub(t)
	observer := connect("observer", true)
	settle(t, h)
	drain(observer.send)

	newcomer := connect("newcomer", false)
	h.applyConnectStatus(context.Background(), newcomer)
	h.readers.Members = &rolesGone{h.readers.Members, func() { h.BroadcastMemberBan(newcomer.userID) }}
	h.announceFreshConnect(context.Background(), newcomer)
	settle(t, h)

	if roster, joins := rosterAfter(t, drain(observer.send)); joins != 0 {
		t.Fatalf("a deleted account was announced: %+v", roster)
	}
}

type rolesGone struct {
	MemberPayloadReader
	deleted func()
}

func (r *rolesGone) GetMemberRoles(context.Context, int64) (*db.MemberRoles, error) {
	if r.deleted != nil {
		r.deleted()
		r.deleted = nil
	}
	return nil, nil
}

// A full dispatch queue refuses the owed member_join: the change must not go out without it, and
// the join must survive for the next attempt.
func TestMemberChange_FullQueueKeepsTheOwedJoinFirst(t *testing.T) {
	t.Parallel()
	h := &Hub{broadcast: make(chan broadcastMsg, 2)}
	h.queuePresenceNoTimer(9, pendingPresence{status: db.StatusOnline, member: &memberJoinUser{ID: 9, Username: "newcomer"}})
	h.broadcast <- broadcastMsg{}
	h.broadcast <- broadcastMsg{}
	change := broadcastMsg{msg: buildMemberUpdate(9, "moderator", []int64{3})}

	if h.enqueueMemberChange(change, "member_update", 9) {
		t.Fatal("a refused join reported the change as sent")
	}
	if got := h.stats.BroadcastDrops.Load(); got != 2 {
		t.Fatalf("recorded %d drops, want the join and the change", got)
	}
	<-h.broadcast
	<-h.broadcast
	if !h.enqueueMemberChange(change, "member_update", 9) {
		t.Fatal("the retry was refused with room in the queue")
	}
	roster, joins := rosterAfter(t, [][]byte{(<-h.broadcast).msg, (<-h.broadcast).msg})
	if joins != 1 || roster[9].role != "moderator" {
		t.Fatalf("after the retry clients hold %+v (%d joins), want the join then the change", roster, joins)
	}
}
