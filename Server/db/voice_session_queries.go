package db

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"

	"github.com/J3vb/OwnCord/Server/db/dbgen"
)

// VoiceChannelSession is a voice channel's running session: since when it has been occupied and the status
// line people in it set. StartedAt is the join token of the join that found the channel empty (see
// VoiceJoinTime); Rev rises on every write.
type VoiceChannelSession struct {
	ChannelID int64
	StartedAt string
	Status    string
	StatusBy  *int64
	Rev       int64
	// StartedAtMS is StartedAt's time in unix milliseconds, 0 when the token carries none.
	StartedAtMS int64
}

// voiceJoinTokenTimeLayout is the time part newVoiceJoinToken writes before the "-<seq>" suffix.
const voiceJoinTokenTimeLayout = "2006-01-02T15:04:05.000000000Z"

// VoiceJoinTime is the moment a join token was minted; false for a token that does not start with one.
func VoiceJoinTime(token string) (time.Time, bool) {
	if len(token) < len(voiceJoinTokenTimeLayout) {
		return time.Time{}, false
	}
	t, err := time.Parse(voiceJoinTokenTimeLayout, token[:len(voiceJoinTokenTimeLayout)])
	if err != nil {
		return time.Time{}, false
	}
	return t, true
}

func startVoiceChannelSessionIfEmpty(ctx context.Context, q *dbgen.Queries, channelID int64, token string) error {
	if err := q.StartVoiceChannelSessionIfEmpty(ctx, dbgen.StartVoiceChannelSessionIfEmptyParams{
		ChannelID: channelID,
		StartedAt: token,
	}); err != nil {
		return fmt.Errorf("start voice channel session: %w", err)
	}
	return nil
}

// ErrNotInVoiceChannel is returned by SetVoiceChannelStatus when the user has no voice row in the channel.
var ErrNotInVoiceChannel = errors.New("not in that voice channel")

// SetVoiceChannelStatus writes the channel's status line, only while userID is in channelID (checked in
// the same statement), and returns the session as written.
func (d *DB) SetVoiceChannelStatus(ctx context.Context, userID, channelID int64, status string) (*VoiceChannelSession, error) {
	r, err := d.q.SetVoiceChannelStatus(ctx, dbgen.SetVoiceChannelStatusParams{
		Status:    status,
		UserID:    userID,
		ChannelID: channelID,
	})
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotInVoiceChannel
	}
	if err != nil {
		return nil, fmt.Errorf("SetVoiceChannelStatus: %w", err)
	}
	s := voiceChannelSessionFrom(r)
	return &s, nil
}

// GetVoiceChannelSession returns the channel's session row, or nil when it has none.
func (d *DB) GetVoiceChannelSession(ctx context.Context, channelID int64) (*VoiceChannelSession, error) {
	r, err := d.q.GetVoiceChannelSession(ctx, channelID)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("GetVoiceChannelSession: %w", err)
	}
	s := voiceChannelSessionFrom(r)
	return &s, nil
}

// GetOccupiedVoiceChannelSessions returns the sessions of every channel someone is in.
func (d *DB) GetOccupiedVoiceChannelSessions(ctx context.Context) ([]VoiceChannelSession, error) {
	rows, err := d.q.GetOccupiedVoiceChannelSessions(ctx)
	if err != nil {
		return nil, fmt.Errorf("GetOccupiedVoiceChannelSessions: %w", err)
	}
	out := make([]VoiceChannelSession, 0, len(rows))
	for _, r := range rows {
		out = append(out, voiceChannelSessionFrom(r))
	}
	return out, nil
}

func voiceChannelSessionFrom(r dbgen.VoiceChannelSession) VoiceChannelSession {
	var startedMS int64
	if t, ok := VoiceJoinTime(r.StartedAt); ok {
		startedMS = t.UnixMilli()
	}
	return VoiceChannelSession{
		StartedAtMS: startedMS,
		ChannelID:   r.ChannelID,
		StartedAt:   r.StartedAt,
		Status:      r.Status,
		StatusBy:    r.StatusBy,
		Rev:         r.Rev,
	}
}
