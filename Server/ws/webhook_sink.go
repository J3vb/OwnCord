package ws

import (
	"context"

	"github.com/J3vb/OwnCord/Server/service"
)

// WebhookMessage delivers a webhook's committed message as a sequenced chat_message to the readers of its
// channel, with a channel_activity note carrying its mentions so readers elsewhere get an unread hint.
// WebhookService calls it after the row committed.
//
// It holds no lock of its own: EmitEvents takes the sequence lock itself. The row is persisted and replayed
// on reconnect like any message.
func (h *Hub) WebhookMessage(ctx context.Context, res *service.WebhookPostResult) {
	if res == nil {
		return
	}
	id := res.WebhookID
	payload := buildChatMessage(chatMessageArgs{
		MsgID:            res.MessageID,
		ChannelID:        res.ChannelID,
		UserID:           res.AccountID,
		Username:         service.WebhookAccountName,
		Content:          res.Content,
		Timestamp:        res.Timestamp,
		Mentions:         res.Mentions,
		MentionRoles:     res.MentionRoles,
		MentionsEveryone: res.MentionsEveryone,
		MentionsHere:     res.MentionsHere,
		WebhookAuthor:    &service.WebhookAuthor{WebhookID: &id, Name: res.Name, AvatarID: res.AvatarID},
	})
	h.EmitEvents(ctx, []Event{
		channelEvt{evType: MsgTypeChatMessage, channelID: res.ChannelID, payload: payload},
		channelActivityEvt{
			channelID: res.ChannelID, msgID: res.MessageID, authorID: res.AccountID,
			mentions: res.Mentions, roleUsers: res.RoleUserIDs, everyone: res.MentionsEveryone, hereOnly: res.MentionsHere,
		},
	})
}

var _ service.WebhookNotifier = (*Hub)(nil)
