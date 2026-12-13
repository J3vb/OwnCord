package ws

import (
	"regexp"
	"strings"
	"testing"

	"github.com/J3vb/OwnCord/Server/db"
)

// Every frame type that carries or names a message's content must be removed from the
// persisted replay tier by a retention sweep and by an account erasure, or the content of
// a removed message stays replayable until the event pruner reaches it.
func TestMessageFamily_CoveredByPersistedCleanup(t *testing.T) {
	t.Parallel()
	retention, erasure := db.EventNamesMessagePredicate, db.EventNamesOwnMessagePredicate
	seen := 0
	for frameType, fact := range FrameFacts {
		if !fact.MessageFamily {
			continue
		}
		seen++
		quoted := "'" + frameType + "'"
		if !strings.Contains(retention, quoted) {
			t.Errorf("retention clean-up (db.EventNamesMessagePredicate) misses %s", frameType)
		}
		// Bulk deletes carry only ids, never content, so the erasure drain does not need them.
		if frameType == MsgTypeChatBulkDeleted {
			continue
		}
		if !strings.Contains(erasure, quoted) {
			t.Errorf("erasure clean-up (db.EventNamesOwnMessagePredicate) misses %s", frameType)
		}
	}
	if seen == 0 {
		t.Fatal("no frame declares message_family in protocol/schema.json")
	}
}

// The reverse direction: every frame type the retention sweep removes is declared message_family, so a
// schema edit that drops the fact cannot leave the sweep and the tombstone filter disagreeing.
func TestMessageFamily_PersistedCleanupNamesOnlyTheFamily(t *testing.T) {
	t.Parallel()
	inList := regexp.MustCompile(`IN \(([^)]*)\)`).FindStringSubmatch(db.EventNamesMessagePredicate)
	if inList == nil {
		t.Fatal("db.EventNamesMessagePredicate has no IN (...) list of frame types")
	}
	named := 0
	for quoted := range strings.SplitSeq(inList[1], ",") {
		frameType := strings.Trim(strings.TrimSpace(quoted), "'")
		named++
		if !FrameFacts[frameType].MessageFamily {
			t.Errorf("retention clean-up removes %s, which protocol/schema.json does not declare message_family", frameType)
		}
	}
	if named == 0 {
		t.Fatal("db.EventNamesMessagePredicate names no frame type")
	}
}
