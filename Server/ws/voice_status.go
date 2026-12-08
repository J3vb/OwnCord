package ws

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"time"

	"github.com/J3vb/OwnCord/Server/auth"
	"github.com/J3vb/OwnCord/Server/service"
)

const (
	voiceStatusRateLimit = 5
	voiceStatusWindow    = 10 * time.Second
)

// handleVoiceStatusSetV2 sets or clears the status line of the server voice channel this connection is in.
// Anyone in the channel may change it; a timed-out member may only clear it. The write itself checks
// membership again, so a leave that lands after this handler read ClientInfo makes it a no-op refusal.
func handleVoiceStatusSetV2(ctx context.Context, cmd Command, info ClientInfo, deps any) Result {
	d := deps.(VoiceDeps)
	c := cmd.(VoiceStatusSetCmd)

	if d.Limiter != nil && !d.Limiter.Allow(auth.Key("voice_status", info.UserID), voiceStatusRateLimit, voiceStatusWindow) {
		return Result{Error: ClientError{Code: ErrCodeRateLimited, Message: "too many voice status changes"}}
	}
	if info.VoiceChannelID == 0 || info.VoiceChannelID != c.ChannelID {
		return Result{Error: ClientError{Code: ErrCodeVoiceError, Message: "not in that voice channel"}}
	}
	if d.Reader == nil || d.Voice == nil {
		return Result{Error: ClientError{Code: ErrCodeInternal, Message: "internal error"}}
	}
	ch, err := d.Reader.GetChannel(ctx, c.ChannelID)
	if err != nil {
		slog.Error("ws handleVoiceStatusSetV2 GetChannel", "err", err, "channel_id", c.ChannelID)
		return Result{Error: ClientError{Code: ErrCodeInternal, Message: "failed to set voice status"}}
	}
	if ch == nil || ch.Type != "voice" {
		return Result{Error: ClientError{Code: ErrCodeBadRequest, Message: "not a voice channel"}}
	}
	if strings.TrimSpace(c.Status) != "" {
		sub, err := subjectFor(ctx, d.Reader, d.Permissions, d.PermSvc, info.UserID, c.ChannelID)
		if err != nil {
			slog.Error("ws handleVoiceStatusSetV2 subject", "err", err, "user_id", info.UserID)
			return Result{Error: ClientError{Code: ErrCodeInternal, Message: "failed to set voice status"}}
		}
		if sub.TimedOut {
			return Result{Error: ClientError{Code: ErrCodeTimedOut, Message: "you are timed out"}}
		}
	}

	sess, err := d.Voice.SetChannelStatus(ctx, info.UserID, c.ChannelID, c.Status)
	switch {
	case errors.Is(err, service.ErrBadRequest):
		return Result{Error: ClientError{Code: ErrCodeBadRequest, Message: fmt.Sprintf("status must be at most %d characters of plain text", service.MaxVoiceChannelStatusLen)}}
	case errors.Is(err, service.ErrNotInVoiceChannel):
		return Result{Error: ClientError{Code: ErrCodeVoiceError, Message: "not in that voice channel"}}
	case err != nil:
		slog.Error("ws handleVoiceStatusSetV2 SetChannelStatus", "err", err, "user_id", info.UserID, "channel_id", c.ChannelID)
		return Result{Error: ClientError{Code: ErrCodeInternal, Message: "failed to set voice status"}}
	}
	return Result{Events: []Event{VoiceChannelSessionEvent{
		voiceChannelID: c.ChannelID,
		userID:         info.UserID,
		payload:        buildVoiceChannelSession(*sess),
	}}}
}
