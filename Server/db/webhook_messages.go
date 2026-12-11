package db

import (
	"context"
	"database/sql"
	"errors"
	"fmt"

	"github.com/J3vb/OwnCord/Server/db/dbgen"
)

// WebhookMessage is a live message a webhook posted, as the webhook's own message routes show it.
type WebhookMessage struct {
	ID               int64
	ChannelID        int64
	WebhookID        int64
	Name             string
	AvatarID         *string
	Content          string
	Timestamp        string
	EditedAt         *string
	MentionsEveryone bool
}

// webhookMessageSelect reads a live message by id that the given webhook posted; no row when it is another
// author's, deleted, or the webhook's byline was cleared.
const webhookMessageSelect = `SELECT m.id, m.channel_id, a.webhook_id, a.name, a.avatar_id, m.content, m.timestamp,
        m.edited_at, m.mentions_everyone
 FROM messages m JOIN message_webhook_authors a ON a.message_id = m.id
 WHERE m.id = ? AND a.webhook_id = ? AND m.deleted = 0`

func webhookMessageTx(ctx context.Context, tx *sql.Tx, webhookID, msgID int64) (*WebhookMessage, error) {
	var m WebhookMessage
	var everyone int64
	err := tx.QueryRowContext(ctx, webhookMessageSelect, msgID, webhookID).Scan(
		&m.ID, &m.ChannelID, &m.WebhookID, &m.Name, &m.AvatarID, &m.Content, &m.Timestamp, &m.EditedAt, &everyone)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, fmt.Errorf("webhook message lookup: %w", err)
	}
	m.MentionsEveryone = everyone != 0
	return &m, nil
}

// GetWebhookMessage checks the token and returns a live message the webhook posted. ErrNotFound for an unknown
// webhook, a wrong token, and a message that is missing, deleted or not this webhook's alike.
func (d *DB) GetWebhookMessage(ctx context.Context, webhookID int64, tokenHash []byte, msgID int64) (*WebhookMessage, error) {
	tx, err := d.reader.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return nil, fmt.Errorf("GetWebhookMessage begin: %w", err)
	}
	defer tx.Rollback() //nolint:errcheck // read-only
	if _, err := webhookTargetTx(ctx, tx, webhookID, tokenHash); err != nil {
		return nil, err
	}
	return webhookMessageTx(ctx, tx, webhookID, msgID)
}

// WebhookEditParams is one edit of a webhook message. The mentions replace the stored ones.
type WebhookEditParams struct {
	WebhookID        int64
	TokenHash        []byte
	MessageID        int64
	Content          string
	MentionedUserIDs []int64
	MentionedRoleIDs []int64
	// MentionsEveryone is what the content asked for; the transaction keeps it only while the webhook allows it.
	MentionsEveryone bool
}

// EditWebhookMessage checks the token and that the webhook posted the message, then rewrites its text and
// mentions in one writer transaction, so a webhook deleted or rotated first, or a message deleted first,
// changes nothing. ErrNotFound for all of those.
func (d *DB) EditWebhookMessage(ctx context.Context, p WebhookEditParams) (*WebhookMessage, error) {
	tx, err := d.writer.BeginTx(ctx, nil)
	if err != nil {
		return nil, fmt.Errorf("EditWebhookMessage begin: %w", err)
	}
	defer tx.Rollback() //nolint:errcheck // a no-op after Commit
	target, err := webhookTargetTx(ctx, tx, p.WebhookID, p.TokenHash)
	if err != nil {
		return nil, err
	}
	if _, err := webhookMessageTx(ctx, tx, p.WebhookID, p.MessageID); err != nil {
		return nil, err
	}
	q := d.q.WithTx(tx)
	if _, err := q.EditMessageContent(ctx, dbgen.EditMessageContentParams{Content: p.Content, ID: p.MessageID}); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, ErrNotFound
		}
		return nil, fmt.Errorf("EditWebhookMessage update: %w", err)
	}
	everyone := p.MentionsEveryone && target.AllowEveryone
	if _, err := tx.ExecContext(ctx, `DELETE FROM message_mentions WHERE message_id = ?`, p.MessageID); err != nil {
		return nil, fmt.Errorf("EditWebhookMessage mentions: %w", err)
	}
	if _, err := tx.ExecContext(ctx,
		`UPDATE messages SET mentions_everyone = ? WHERE id = ? AND mentions_everyone != ?`,
		b2i64(everyone), p.MessageID, b2i64(everyone)); err != nil {
		return nil, fmt.Errorf("EditWebhookMessage everyone: %w", err)
	}
	if err := insertAllMentionRows(ctx, tx, p.MessageID, p.MentionedUserIDs, 0, p.MentionedRoleIDs, true); err != nil {
		return nil, err
	}
	m, err := webhookMessageTx(ctx, tx, p.WebhookID, p.MessageID)
	if err != nil {
		return nil, err
	}
	if err := tx.Commit(); err != nil {
		return nil, fmt.Errorf("EditWebhookMessage commit: %w", err)
	}
	return m, nil
}

// DeleteWebhookMessage checks the token and that the webhook posted the message, then soft-deletes it in one
// writer transaction. ErrNotFound when any of that fails or the message is already gone.
func (d *DB) DeleteWebhookMessage(ctx context.Context, webhookID int64, tokenHash []byte, msgID int64) error {
	tx, err := d.writer.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("DeleteWebhookMessage begin: %w", err)
	}
	defer tx.Rollback() //nolint:errcheck // a no-op after Commit
	if _, err := webhookTargetTx(ctx, tx, webhookID, tokenHash); err != nil {
		return err
	}
	if _, err := webhookMessageTx(ctx, tx, webhookID, msgID); err != nil {
		return err
	}
	res, err := d.q.WithTx(tx).SoftDeleteMessage(ctx, msgID)
	if err != nil {
		return fmt.Errorf("DeleteWebhookMessage: %w", err)
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrNotFound
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("DeleteWebhookMessage commit: %w", err)
	}
	return nil
}
