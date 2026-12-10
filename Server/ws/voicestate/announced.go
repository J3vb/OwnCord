package voicestate

import (
	"github.com/J3vb/OwnCord/Server/syncutil"
	"github.com/J3vb/OwnCord/Server/ws/lockrank"
)

// AnnouncedSessions is the channelID -> started_at map of the voice channel sessions a
// voice_channel_session already went out for. One entry per voice channel, replaced by the
// next session; it is empty after a restart, which costs at most one repeated frame.
type AnnouncedSessions struct {
	mu      syncutil.Ranked[lockrank.Leaf]
	entries map[int64]string
}

// Note records that channelID's session starting at startedAt was announced.
func (s *AnnouncedSessions) Note(channelID int64, startedAt string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.entries == nil {
		s.entries = map[int64]string{}
	}
	s.entries[channelID] = startedAt
}

// Claim records channelID's session starting at startedAt as announced and reports whether
// it was not already, in one step, so two callers never both announce it.
func (s *AnnouncedSessions) Claim(channelID int64, startedAt string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.entries[channelID] == startedAt {
		return false
	}
	if s.entries == nil {
		s.entries = map[int64]string{}
	}
	s.entries[channelID] = startedAt
	return true
}

// Forget drops channelID's entry.
func (s *AnnouncedSessions) Forget(channelID int64) {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.entries, channelID)
}
