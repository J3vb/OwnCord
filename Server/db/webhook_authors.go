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
	ids := make([]int64, len(msgs))
	for i := range msgs {
		ids[i] = msgs[i].ID
	}
	authors, err := d.webhookAuthors(ctx, ids)
	if err != nil {
		return err
	}
	for i := range msgs {
		msgs[i].WebhookAuthor = authors[msgs[i].ID]
	}
	return nil
}

func (d *DB) attachSearchWebhookAuthors(ctx context.Context, results []MessageSearchResult) ([]MessageSearchResult, error) {
	ids := make([]int64, len(results))
	for i := range results {
		ids[i] = results[i].MessageID
	}
	authors, err := d.webhookAuthors(ctx, ids)
	if err != nil {
		return nil, err
	}
	for i := range results {
		results[i].WebhookAuthor = authors[results[i].MessageID]
	}
	return results, nil
}

func (d *DB) attachReferencedWebhookAuthors(ctx context.Context, refs map[int64]*ReferencedMessage) error {
	ids := make([]int64, 0, len(refs))
	for id, r := range refs {
		if !r.Deleted {
			ids = append(ids, id)
		}
	}
	authors, err := d.webhookAuthors(ctx, ids)
	if err != nil {
		return err
	}
	for id, a := range authors {
		refs[id].WebhookAuthor = a
	}
	return nil
}
