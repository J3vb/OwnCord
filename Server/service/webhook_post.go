package service

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/J3vb/OwnCord/Server/auth"
	"github.com/J3vb/OwnCord/Server/db"
)

// WebhookPostInput is what a caller of a webhook URL sent. Username overrides the display name for this one
// message; picture URLs are not part of it because they are ignored. AllowedMentions, when set, can only take
// pings away.
type WebhookPostInput struct {
	Content         string
	Username        string
	Embeds          []WebhookEmbed
	AllowedMentions *WebhookAllowedMentions
}

// text is the post's message text, cleaned like imported text; "" when nothing is left.
func (in WebhookPostInput) text() string {
	return SanitizeImportedContent(webhookText(in.Content, in.Embeds))
}

// WebhookPostResult is a committed webhook message and what its delivery needs.
type WebhookPostResult struct {
	MessageID        int64
	ChannelID        int64
	WebhookID        int64
	Name             string
	AvatarID         *string
	AccountID        int64
	Content          string
	Timestamp        string
	Mentions         []int64
	MentionRoles     []int64
	RoleUserIDs      []int64
	MentionsEveryone bool
	MentionsHere     bool
}

// WebhookNotifier delivers a committed webhook message to the readers of its channel (*ws.Hub). Called after
// the row committed.
type WebhookNotifier interface {
	WebhookMessage(ctx context.Context, res *WebhookPostResult)
}

// RateLimitedError is ErrRateLimited with the wait until the caller may post again.
type RateLimitedError struct{ RetryAfter time.Duration }

func (e *RateLimitedError) Error() string {
	return fmt.Sprintf("rate limited: try again in %d seconds", int(e.RetryAfter.Seconds())+1)
}

// Unwrap lets errors.Is match ErrRateLimited.
func (e *RateLimitedError) Unwrap() error { return ErrRateLimited }

// webhookDisplayName is the per-message name override cleaned like a display name, "" when it is empty or not
// fit to show (the webhook's own name is used then). Too long a name is cut, not refused.
func webhookDisplayName(raw string) string {
	if raw == "" || len(raw) > MaxWebhookNameLen*16 {
		return ""
	}
	text, err := SanitizeText(raw)
	if err != nil {
		return ""
	}
	name := strings.Join(strings.Fields(text), " ")
	if utf8.RuneCountInString(name) > MaxWebhookNameLen {
		name = strings.TrimSpace(string([]rune(name)[:MaxWebhookNameLen]))
	}
	if name == "" || auth.ValidateVisibleText(name) != nil {
		return ""
	}
	return name
}

func (s *WebhookService) accountID(ctx context.Context) (int64, error) {
	if id := s.account.Load(); id != 0 {
		return id, nil
	}
	id, err := s.st.EnsureWebhookAccount(ctx)
	if err != nil {
		return 0, fmt.Errorf("%w: webhook account: %w", ErrInternal, err)
	}
	s.account.Store(id)
	return id, nil
}

// ErrWebhookBusy means the webhook kept changing channel while a post was being written. The post was not
// stored and the sender may repeat it; the API answers 503 with Retry-After.
var ErrWebhookBusy = errors.New("webhook busy")

// Post checks the token and posts a message into the webhook's channel. An unknown webhook and a wrong token
// are the same ErrNotFound. The token and the channel are checked again in the transaction that writes, so a
// webhook deleted or rotated meanwhile posts nothing, and one moved meanwhile is authenticated again once.
func (s *WebhookService) Post(ctx context.Context, id int64, token string, in WebhookPostInput) (*WebhookPostResult, error) {
	hash := HashWebhookToken(token)
	var (
		post     *db.WebhookPost
		mentions mentionSet
		content  string
		account  int64
	)
	// A webhook moved between channels after it was authenticated posts nothing; the sender authenticates
	// again once, so a move made in the same instant does not cost it the message.
	for attempt := 0; ; attempt++ {
		target, err := s.st.AuthenticateWebhook(ctx, id, hash)
		if err != nil {
			if errors.Is(err, db.ErrNotFound) {
				return nil, fmt.Errorf("%w: webhook not found", ErrNotFound)
			}
			return nil, fmt.Errorf("%w: webhook lookup: %w", ErrInternal, err)
		}
		if attempt == 0 {
			if ok, wait := s.limits.allow(id); !ok {
				return nil, &RateLimitedError{RetryAfter: wait}
			}
		}
		content = in.text()
		if strings.TrimSpace(content) == "" {
			return nil, fmt.Errorf("%w: the message is empty", ErrBadRequest)
		}
		account, err = s.accountID(ctx)
		if err != nil {
			return nil, err
		}
		mentions = s.resolveWebhookMentions(ctx, content, account, target.ChannelID, target.AllowEveryone, in.AllowedMentions)

		post, err = s.st.CreateWebhookMessage(ctx, db.WebhookPostParams{
			WebhookID: id, TokenHash: hash, ChannelID: target.ChannelID, Name: webhookDisplayName(in.Username), Content: content,
			MentionedUserIDs: mentions.UserIDs, MentionedRoleIDs: mentions.RoleIDs, MentionsEveryone: mentions.Everyone,
		})
		switch {
		case errors.Is(err, db.ErrWebhookMoved) && attempt == 0:
			continue
		case errors.Is(err, db.ErrWebhookMoved):
			return nil, fmt.Errorf("%w: the webhook is being moved", ErrWebhookBusy)
		case errors.Is(err, db.ErrNotFound):
			return nil, fmt.Errorf("%w: webhook not found", ErrNotFound)
		case errors.Is(err, db.ErrWebhookChannel):
			return nil, fmt.Errorf("%w: the channel cannot receive webhook messages", ErrBadRequest)
		case err != nil:
			return nil, fmt.Errorf("%w: post webhook message: %w", ErrInternal, err)
		}
		break
	}
	if !post.MentionsEveryone {
		mentions.Everyone, mentions.HereOnly = false, false
	}
	res := &WebhookPostResult{
		MessageID: post.Message.ID, ChannelID: post.Message.ChannelID, WebhookID: id, Name: post.AuthorName,
		AvatarID: post.Target.AvatarID, AccountID: account, Content: content, Timestamp: post.Message.Timestamp,
		Mentions: mentions.UserIDs, MentionRoles: mentions.RoleIDs, RoleUserIDs: mentions.RoleUserIDs,
		MentionsEveryone: mentions.Everyone, MentionsHere: mentions.HereOnly,
	}
	s.afterPost(context.WithoutCancel(ctx), res, mentions)
	return res, nil
}

// resolveWebhookMentions resolves user and role mentions as for any author; @everyone and @here count only
// when the webhook allows them. allowed, when set, then drops what the caller did not allow.
func (s *WebhookService) resolveWebhookMentions(ctx context.Context, content string, account, channelID int64, allowEveryone bool, allowed *WebhookAllowedMentions) mentionSet {
	set := s.msgs.resolveMentions(ctx, content, account, channelID, false)
	set.Everyone, set.HereOnly = false, false
	if allowEveryone {
		if parsed := parseMentionTokens(content); parsed.Everyone || parsed.Here {
			set.Everyone = true
			set.HereOnly = parsed.Here && !parsed.Everyone
		}
	}
	set = allowed.narrow(set)
	return s.msgs.loadRoleHolders(ctx, set.withReplyPing(0), channelID)
}

// afterPost runs what follows a committed post: mention badges, Web Push and the live delivery. The message
// is stored, so none of it can fail the post.
func (s *WebhookService) afterPost(ctx context.Context, res *WebhookPostResult, mentions mentionSet) {
	m := s.msgs
	channelID, msgID, authorID := res.ChannelID, res.MessageID, res.AccountID
	if mentions.pings() {
		m.dispatchMentionBadges(ctx, mentionJob{
			enqueueAt: time.Now(), channelID: channelID, msgID: msgID,
			apply: func(ctx context.Context) []db.MentionBatchEntry {
				return m.mentionEntries(ctx, channelID, msgID, authorID, mentions, false, nil)
			},
		})
	}
	if m.pushNotifier != nil {
		candidates := mentions.reachIDs()
		m.runBackground(ctx, "push dispatch", func(ctx context.Context) {
			ctx, cancel := context.WithTimeout(ctx, backgroundJobTimeout)
			defer cancel()
			m.pushNotifier.Notify(ctx, channelID, authorID, candidates)
		})
	}
	if s.notifier != nil {
		s.notifier.WebhookMessage(ctx, res)
	} else {
		slog.Debug("webhook message stored without a live notifier", "msg_id", msgID)
	}
	// After the live delivery, as for an ordinary message, so a card that is ready at once is sequenced
	// behind the message.
	m.QueueLinkPreviews(newLinkJob(msgID, channelID, authorID, res.Content, res.Timestamp, false))
}
