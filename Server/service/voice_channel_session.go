package service

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"github.com/J3vb/OwnCord/Server/db"
)

// MaxVoiceChannelStatusLen bounds a voice channel's status line: same cap as a custom status.
const MaxVoiceChannelStatusLen = MaxCustomStatusLen

// ErrNotInVoiceChannel is SetChannelStatus's refusal for a user with no voice row in the channel.
var ErrNotInVoiceChannel = errors.New("not in that voice channel")

// SetChannelStatus writes channelID's status line for userID, who must be in that channel at the moment of
// the write. raw is cleaned by the custom status rules; empty clears the line. The caller checks the channel
// is a server voice channel and that the user may post text (not timed out).
func (s *VoiceService) SetChannelStatus(ctx context.Context, userID, channelID int64, raw string) (*db.VoiceChannelSession, error) {
	text := strings.TrimSpace(raw)
	if text != "" {
		var err error
		if text, err = cleanVisibleBounded(text, MaxVoiceChannelStatusLen, "status"); err != nil {
			return nil, fmt.Errorf("SetChannelStatus: %w", err)
		}
	}
	sess, err := s.st.SetVoiceChannelStatus(ctx, userID, channelID, text)
	if errors.Is(err, db.ErrNotInVoiceChannel) {
		return nil, fmt.Errorf("SetChannelStatus: %w", ErrNotInVoiceChannel)
	}
	if err != nil {
		return nil, fmt.Errorf("SetChannelStatus: %w", err)
	}
	return sess, nil
}

// ChannelSession returns channelID's session row, or nil when it has none.
func (s *VoiceService) ChannelSession(ctx context.Context, channelID int64) (*db.VoiceChannelSession, error) {
	sess, err := s.st.GetVoiceChannelSession(ctx, channelID)
	if err != nil {
		return nil, fmt.Errorf("ChannelSession: %w", err)
	}
	return sess, nil
}
