package service

import (
	"context"
	"errors"
	"fmt"
	"log/slog"

	"github.com/J3vb/OwnCord/Server/db"
)

// WebhookMessage is a live message a webhook posted, as its own message routes show it.
type WebhookMessage = db.WebhookMessage

// WebhookTarget is a webhook as its own address shows it to a caller holding the token.
type WebhookTarget = db.WebhookTarget

// WebhookMessageNotifier delivers an edit or delete of a webhook message to the readers of its channel
// (*ws.Hub). Called after the change committed.
type WebhookMessageNotifier interface {
	WebhookMessageEdited(ctx context.Context, res *EditMessageResult)
	WebhookMessageDeleted(ctx context.Context, res *DeleteMessageResult)
}

// webhookNotFound is the one refusal of a webhook message route: unknown webhook, wrong token, and a message
// that is missing, deleted or another author's look the same.
func webhookNotFound(err error) error {
	if errors.Is(err, db.ErrNotFound) {
		return fmt.Errorf("%w: unknown message", ErrNotFound)
	}
	return fmt.Errorf("%w: webhook message: %w", ErrInternal, err)
}

// authenticate checks the token and spends one of the webhook's posts, which edits and deletes share.
func (s *WebhookService) authenticate(ctx context.Context, id int64, hash []byte) (*db.WebhookTarget, error) {
	target, err := s.st.AuthenticateWebhook(ctx, id, hash)
	if err != nil {
		if errors.Is(err, db.ErrNotFound) {
			return nil, fmt.Errorf("%w: webhook not found", ErrNotFound)
		}
		return nil, fmt.Errorf("%w: webhook lookup: %w", ErrInternal, err)
	}
	if ok, wait := s.limits.allow(id); !ok {
		return nil, &RateLimitedError{RetryAfter: wait}
	}
	return target, nil
}

// Info returns the webhook a token opens, for a caller that checks its address before posting. ErrNotFound for
// an unknown webhook and a wrong token alike. It does not count against the post limit.
func (s *WebhookService) Info(ctx context.Context, id int64, token string) (*WebhookTarget, error) {
	target, err := s.st.AuthenticateWebhook(ctx, id, HashWebhookToken(token))
	if err != nil {
		if errors.Is(err, db.ErrNotFound) {
			return nil, fmt.Errorf("%w: webhook not found", ErrNotFound)
		}
		return nil, fmt.Errorf("%w: webhook lookup: %w", ErrInternal, err)
	}
	return target, nil
}

// GetMessage returns a live message the webhook posted.
func (s *WebhookService) GetMessage(ctx context.Context, id int64, token string, msgID int64) (*WebhookMessage, error) {
	m, err := s.st.GetWebhookMessage(ctx, id, HashWebhookToken(token), msgID)
	if err != nil {
		return nil, webhookNotFound(err)
	}
	return m, nil
}

// EditMessage replaces the whole text of a message the webhook posted with what in renders to, and its
// mentions with the new text's. As for any edit, no mention badge is raised.
func (s *WebhookService) EditMessage(ctx context.Context, id int64, token string, msgID int64, in WebhookPostInput) (*WebhookMessage, error) {
	hash := HashWebhookToken(token)
	target, err := s.authenticate(ctx, id, hash)
	if err != nil {
		return nil, err
	}
	cur, err := s.st.GetWebhookMessage(ctx, id, hash, msgID)
	if err != nil {
		return nil, webhookNotFound(err)
	}
	content := in.text()
	if content == "" {
		return nil, fmt.Errorf("%w: the message is empty", ErrBadRequest)
	}
	account, err := s.accountID(ctx)
	if err != nil {
		return nil, err
	}
	mentions := s.resolveWebhookMentions(ctx, content, account, cur.ChannelID, target.AllowEveryone, in.AllowedMentions)
	m, err := s.st.EditWebhookMessage(ctx, db.WebhookEditParams{
		WebhookID: id, TokenHash: hash, MessageID: msgID, Content: content,
		MentionedUserIDs: mentions.UserIDs, MentionedRoleIDs: mentions.RoleIDs, MentionsEveryone: mentions.Everyone,
	})
	if err != nil {
		return nil, webhookNotFound(err)
	}
	if !m.MentionsEveryone {
		mentions.Everyone, mentions.HereOnly = false, false
	}
	editedAt := ""
	if m.EditedAt != nil {
		editedAt = *m.EditedAt
	}
	detached := context.WithoutCancel(ctx)
	if n, ok := s.notifier.(WebhookMessageNotifier); ok {
		n.WebhookMessageEdited(detached, &EditMessageResult{
			MessageID: m.ID, ChannelID: m.ChannelID, Content: m.Content, EditedAt: editedAt,
			Mentions: mentions.UserIDs, MentionRoles: mentions.RoleIDs,
			MentionsEveryone: mentions.Everyone, MentionsHere: mentions.HereOnly,
		})
	}
	if editedAt != "" {
		s.msgs.QueueLinkPreviews(newLinkJob(m.ID, m.ChannelID, account, m.Content, editedAt, true))
	}
	return m, nil
}

// DeleteMessage deletes a message the webhook posted and takes back the mention badges it raised.
func (s *WebhookService) DeleteMessage(ctx context.Context, id int64, token string, msgID int64) error {
	hash := HashWebhookToken(token)
	if _, err := s.authenticate(ctx, id, hash); err != nil {
		return err
	}
	cur, err := s.st.GetWebhookMessage(ctx, id, hash, msgID)
	if err != nil {
		return webhookNotFound(err)
	}
	// As for any delete: queued increments land before the reversal, and the delete and the reversal run under
	// the channel's emit lock.
	s.msgs.FlushPendingMentionCounts(context.WithoutCancel(ctx), []int64{msgID})
	_, mcErr, err := s.msgs.removeAndReverseMentions(ctx, cur.ChannelID, func() ([]int64, error) {
		if err := s.st.DeleteWebhookMessage(ctx, id, hash, msgID); err != nil {
			return nil, webhookNotFound(err)
		}
		return []int64{msgID}, nil
	})
	if err != nil {
		return err
	}
	if mcErr != nil {
		slog.Error("WebhookService.DeleteMessage DecrementMentionCounts", "err", mcErr, "channel_id", cur.ChannelID, "msg_id", msgID)
	}
	detached := context.WithoutCancel(ctx)
	if account, aErr := s.accountID(detached); aErr == nil {
		db.WriteAudit(detached, s.st, account, "message_delete", "message", msgID,
			fmt.Sprintf("channel %d, webhook %d", cur.ChannelID, id))
	}
	if n, ok := s.notifier.(WebhookMessageNotifier); ok {
		n.WebhookMessageDeleted(detached, &DeleteMessageResult{MessageID: msgID, ChannelID: cur.ChannelID})
	}
	slog.Debug("webhook message deleted", "webhook_id", id, "msg_id", msgID, "channel_id", cur.ChannelID)
	return nil
}
