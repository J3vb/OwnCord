package db

import (
	"context"
	"fmt"
)

// WebhookAuthor is who wrote a webhook message; the hidden webhook account owns every such message, so a
// client shows this instead. WebhookID is absent once the webhook is deleted.
type WebhookAuthor struct {
	WebhookID *int64  `json:"webhook_id,omitempty"`
	Name      string  `json:"name"`
	AvatarID  *string `json:"avatar_id,omitempty"`
}

// WebhookBy marks a message as posted by a webhook; embedded in message payloads, nil (omitted) for
// ordinary messages.
type WebhookBy struct {
	WebhookAuthor *WebhookAuthor `json:"webhook_author,omitempty"`
}

// webhookAuthors returns the author of each id that is a webhook message, in one batched read.
func (d *DB) webhookAuthors(ctx context.Context, ids []int64) (map[int64]*WebhookAuthor, error) {
	out := make(map[int64]*WebhookAuthor)
	if len(ids) == 0 {
		return out, nil
	}
	rows, err := d.q.GetWebhookAuthorsByMessageIDs(ctx, padIDs(ids))
	if err != nil {
		return nil, fmt.Errorf("webhook authors: %w", err)
	}
	for i := range rows {
		out[rows[i].MessageID] = &WebhookAuthor{WebhookID: rows[i].WebhookID, Name: rows[i].Name, AvatarID: rows[i].AvatarID}
	}
	return out, nil
}

func (d *DB) attachWebhookAuthors(ctx context.Context, msgs []MessageAPIResponse) error {
	return overlayMessages(ctx, msgs, d.webhookAuthors, func(m *MessageAPIResponse, a *WebhookAuthor) { m.WebhookAuthor = a })
}

func (d *DB) attachSearchWebhookAuthors(ctx context.Context, results []MessageSearchResult) ([]MessageSearchResult, error) {
	return overlaySearch(ctx, results, d.webhookAuthors, func(m *MessageSearchResult, a *WebhookAuthor) { m.WebhookAuthor = a })
}

func (d *DB) attachReferencedWebhookAuthors(ctx context.Context, refs map[int64]*ReferencedMessage) error {
	return overlayRefs(ctx, refs, d.webhookAuthors, func(m *ReferencedMessage, a *WebhookAuthor) { m.WebhookAuthor = a })
}

// attachAuthorOverlays sets the author a client shows in place of the owning account: the Discord author of an
// imported message, the name and picture of a webhook message.
func (d *DB) attachAuthorOverlays(ctx context.Context, msgs []MessageAPIResponse) error {
	if err := d.attachImportedAuthors(ctx, msgs); err != nil {
		return fmt.Errorf("imported authors: %w", err)
	}
	if err := d.attachWebhookAuthors(ctx, msgs); err != nil {
		return fmt.Errorf("webhook authors: %w", err)
	}
	return nil
}
