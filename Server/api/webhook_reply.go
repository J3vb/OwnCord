package api

import "github.com/J3vb/OwnCord/Server/service"

// webhookInfoReply is the GET answer for a webhook's own address, in Discord's webhook shape (type 1 is an
// incoming webhook), for tools that check the address before posting.
type webhookInfoReply struct {
	ID            int64   `json:"id"`
	Type          int     `json:"type"`
	Name          string  `json:"name"`
	ChannelID     int64   `json:"channel_id"`
	Avatar        *string `json:"avatar"`
	Token         string  `json:"token"`
	ApplicationID *int64  `json:"application_id"`
}

// webhookReplyAuthor is the message author in Discord's shape: the webhook itself, marked as a bot.
type webhookReplyAuthor struct {
	ID            int64   `json:"id"`
	Username      string  `json:"username"`
	Avatar        *string `json:"avatar"`
	Discriminator string  `json:"discriminator"`
	Bot           bool    `json:"bot"`
}

// webhookMessageReply is a webhook message as the ?wait=true post, the message GET and the edit answer it:
// OwnCord's fields (username, avatar_id) and Discord's message fields, so Discord client libraries can read it.
// Embeds and files are always empty because embeds become the message text.
type webhookMessageReply struct {
	ID              int64              `json:"id"`
	Type            int                `json:"type"`
	ChannelID       int64              `json:"channel_id"`
	WebhookID       int64              `json:"webhook_id"`
	Username        string             `json:"username"`
	AvatarID        *string            `json:"avatar_id"`
	Author          webhookReplyAuthor `json:"author"`
	Content         string             `json:"content"`
	Timestamp       string             `json:"timestamp"`
	EditedTimestamp *string            `json:"edited_timestamp"`
	TTS             bool               `json:"tts"`
	MentionEveryone bool               `json:"mention_everyone"`
	Mentions        []struct{}         `json:"mentions"`
	MentionRoles    []string           `json:"mention_roles"`
	Attachments     []struct{}         `json:"attachments"`
	Embeds          []struct{}         `json:"embeds"`
	Pinned          bool               `json:"pinned"`
	Flags           int                `json:"flags"`
}

func newWebhookMessageReply(m *service.WebhookMessage) webhookMessageReply {
	return webhookMessageReply{
		ID: m.ID, ChannelID: m.ChannelID, WebhookID: m.WebhookID, Username: m.Name, AvatarID: m.AvatarID,
		Author:  webhookReplyAuthor{ID: m.WebhookID, Username: m.Name, Avatar: m.AvatarID, Discriminator: "0000", Bot: true},
		Content: m.Content, Timestamp: m.Timestamp, EditedTimestamp: m.EditedAt, MentionEveryone: m.MentionsEveryone,
		Mentions: []struct{}{}, MentionRoles: []string{}, Attachments: []struct{}{}, Embeds: []struct{}{},
	}
}
