package db

import (
	"context"
	"database/sql"
	"errors"
	"fmt"

	"github.com/J3vb/OwnCord/Server/permissions"
)

// erasureHeir is the account that takes over the subject's server assets: the oldest
// admin-class account, else the oldest account, never a hidden one (import, webhook).
// sql.ErrNoRows when nobody else is left.
func erasureHeir(ctx context.Context, tx *sql.Tx, userID int64) (int64, error) {
	var heir int64
	err := tx.QueryRowContext(ctx,
		`SELECT u.id FROM users u
		  WHERE u.id != ? AND u.registration_status NOT IN ('system', 'webhook')
		  ORDER BY CASE WHEN EXISTS (
		      SELECT 1 FROM user_roles ur JOIN roles r ON r.id = ur.role_id
		       WHERE ur.user_id = u.id AND (r.id IN (?, ?) OR (r.permissions & ?) != 0)) THEN 0 ELSE 1 END, u.id
		  LIMIT 1`,
		userID, permissions.OwnerRoleID, permissions.AdminRoleID, permissions.Administrator,
	).Scan(&heir)
	if err != nil {
		return 0, fmt.Errorf("EraseAccount asset heir: %w", err)
	}
	return heir, nil
}

// erasureKeepWebhookPictures hands the subject's uploads that are webhook pictures (on a webhook
// or on a message a webhook posted) to the heir, so the attachment deletes leave them: like
// emoji, they are server assets, not the subject's own content. With nobody left they go.
func erasureKeepWebhookPictures(ctx context.Context, tx *sql.Tx, userID int64) error {
	heir, err := erasureHeir(ctx, tx, userID)
	switch {
	case errors.Is(err, sql.ErrNoRows):
		return nil
	case err != nil:
		return err
	}
	if _, err := tx.ExecContext(ctx,
		`UPDATE attachments SET uploader_id = ?1
		  WHERE uploader_id = ?2 AND message_id IS NULL
		    AND (id IN (SELECT avatar_id FROM webhooks WHERE avatar_id IS NOT NULL)
		      OR id IN (SELECT avatar_id FROM message_webhook_authors WHERE avatar_id IS NOT NULL))`,
		heir, userID); err != nil {
		return fmt.Errorf("EraseAccount keep webhook pictures: %w", err)
	}
	return nil
}
