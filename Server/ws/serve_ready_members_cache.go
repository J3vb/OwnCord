package ws

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"strconv"
	"time"

	"golang.org/x/sync/singleflight"

	"github.com/J3vb/OwnCord/Server/db"
	"github.com/J3vb/OwnCord/Server/dbtime"
	"github.com/J3vb/OwnCord/Server/syncutil"
)

// readyMembersBeforeFlightHook runs between readyMembers' cache miss and its flight, so a
// test can finish another caller's flight in that gap. Nil outside tests.
var readyMembersBeforeFlightHook func()

// memberCache is the ready payload's shared member-list read: a restart herd builds
// hundreds of ready payloads at once, each would otherwise run its own ListMembers. The list
// is tagged with the member generation it was read at (bumped by SQLite triggers in the same
// commit as every write that can change ListMembers' result) and reused only while the
// generation has not moved and no temporary ban it hides has lapsed. Never a TTL: a client
// registering after a join's broadcast would miss the join for as long as a TTL served an
// older list. users.status is outside the generation (every connect writes it, so a herd
// would never share a read); presentableMembers overlays each connected member's live
// status, so a cached row's status never shows.
type memberCache struct {
	mu      syncutil.Ranked[lockRankLeaf]
	filled  bool
	gen     int64
	lapseAt string        // NextMemberBanLapse at the read; "" = none pending
	roster  *memberRoster // shared by every caller: read-only
	flight  singleflight.Group
}

// memberRoster is one generation's member list with each member's JSON encoded once, so a ready does not
// re-encode the roster per viewer.
type memberRoster struct {
	members []db.MemberSummary
	enc     []memberJSON // enc[i] encodes members[i]
}

// memberJSON is one member's encoding split around the two fields presentableMembers
// decides per viewer: head, the status, mid, the custom_status (last), then "}".
type memberJSON struct {
	head   []byte // `{"id":…,"status":`
	mid    []byte // `,"role":…,"custom_status":`
	custom []byte // the encoded custom_status; nil when unset
}

var (
	emptyStatusField = []byte(`"status":""`)
	nullCustomTail   = []byte(`"custom_status":null}`)
)

// encodeRoster encodes every member once. Split points are found in json.Marshal's own
// output so the verbatim parts follow MemberSummary's tags; a string value cannot hold
// emptyStatusField (its quotes would be escaped).
func encodeRoster(members []db.MemberSummary) (*memberRoster, error) {
	enc := make([]memberJSON, len(members))
	for i, m := range members {
		custom := m.CustomStatus
		m.Status, m.CustomStatus = "", nil
		b, err := json.Marshal(m)
		if err != nil {
			return nil, fmt.Errorf("encodeRoster: %w", err)
		}
		at := bytes.Index(b, emptyStatusField)
		if at < 0 || !bytes.HasSuffix(b, nullCustomTail) {
			return nil, fmt.Errorf("encodeRoster: member %d: status or custom_status is not where the splice expects", m.ID)
		}
		enc[i].head = b[:at+len(emptyStatusField)-len(`""`)]
		enc[i].mid = b[at+len(emptyStatusField) : len(b)-len("null}")]
		if custom != nil {
			if enc[i].custom, err = json.Marshal(*custom); err != nil {
				return nil, fmt.Errorf("encodeRoster: %w", err)
			}
		}
	}
	return &memberRoster{members: members, enc: enc}, nil
}

// sqliteNow renders the current instant as ListMembers' ban-lapse comparison renders
// SQLite's clock, so a lapse ends the cached list on the same second a fresh read would include it.
func sqliteNow() string {
	return time.Now().UTC().Format(dbtime.ISOLayout)
}

// lookup returns the cached roster when at least as new as gen and no ban it hides has lapsed.
func (c *memberCache) lookup(gen int64) (*memberRoster, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if !c.filled || c.gen < gen || (c.lapseAt != "" && sqliteNow() >= c.lapseAt) {
		return nil, false
	}
	return c.roster, true
}

// store keeps roster unless a read at a newer generation already landed: a slow read that
// started before a write must not replace the list read after it.
func (c *memberCache) store(gen int64, lapseAt string, roster *memberRoster) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.filled && c.gen > gen {
		return
	}
	c.filled, c.gen, c.lapseAt, c.roster = true, gen, lapseAt, roster
}

// readyMembers returns the roster for one ready, shared with every concurrent and later
// ready at the same generation; callers copy before changing an element. The generation is
// read before the list, so the list is never older than its tag (a write in between costs
// one extra read, never a stale one). Callers that read the same generation share one
// flight: a caller that read generation g started after every write up to g committed. A
// caller that reaches the flight after another one for its generation finished reuses that
// flight's stored list instead of reading again.
func (h *Hub) readyMembers(ctx context.Context, database ReadySnapshotReader) (*memberRoster, error) {
	gen, err := database.MemberGeneration(ctx)
	if err != nil {
		return nil, err
	}
	if roster, ok := h.members.lookup(gen); ok {
		return roster, nil
	}
	if readyMembersBeforeFlightHook != nil {
		readyMembersBeforeFlightHook()
	}
	v, err, _ := h.members.flight.Do(strconv.FormatInt(gen, 10), func() (any, error) {
		// A flight for this generation may have stored its list after the lookup above missed and
		// before this flight began: singleflight only joins calls that overlap.
		if roster, ok := h.members.lookup(gen); ok {
			return roster, nil
		}
		// Detached from the first caller's handshake: that client giving up must not fail every other ready
		// waiting on this read.
		readCtx := context.WithoutCancel(ctx)
		// Before the list, so a ban lapsing between the two reads ends the cached list early rather than
		// never.
		lapseAt, err := database.NextMemberBanLapse(readCtx)
		if err != nil {
			return nil, err
		}
		members, err := database.ListMembers(readCtx)
		if err != nil {
			return nil, err
		}
		roster, err := encodeRoster(members)
		if err != nil {
			return nil, err
		}
		h.members.store(gen, lapseAt, roster)
		return roster, nil
	})
	if err != nil {
		return nil, err
	}
	roster, ok := v.(*memberRoster)
	if !ok {
		return nil, fmt.Errorf("readyMembers: unexpected flight result %T", v)
	}
	return roster, nil
}
