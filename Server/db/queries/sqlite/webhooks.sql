-- Incoming webhooks (migration 100). See db/webhooks.go.

-- name: ListWebhooks :many
SELECT w.id, w.channel_id, COALESCE(c.name, '') AS channel_name, w.name, w.avatar_id,
       w.allow_everyone, w.created_by, w.created_at, w.last_used_at
FROM webhooks w
LEFT JOIN channels c ON c.id = w.channel_id
ORDER BY w.id ASC;

-- name: GetWebhook :one
SELECT w.id, w.channel_id, COALESCE(c.name, '') AS channel_name, w.name, w.avatar_id,
       w.allow_everyone, w.created_by, w.created_at, w.last_used_at
FROM webhooks w
LEFT JOIN channels c ON c.id = w.channel_id
WHERE w.id = ?;

-- name: CountWebhooks :one
SELECT COUNT(*) FROM webhooks;

-- name: InsertWebhook :one
INSERT INTO webhooks (channel_id, name, avatar_id, token_hash, allow_everyone, created_by)
VALUES (?, ?, ?, ?, ?, ?)
RETURNING id;

-- name: UpdateWebhook :execrows
UPDATE webhooks
SET channel_id = ?, name = ?, avatar_id = ?, allow_everyone = ?
WHERE id = ?;

-- name: RotateWebhookToken :execrows
UPDATE webhooks SET token_hash = ? WHERE id = ?;

-- name: DeleteWebhook :execrows
DELETE FROM webhooks WHERE id = ?;

-- name: GetWebhookAuthorsByMessageIDs :many
-- The name and picture a client shows for webhook messages. webhook_id is
-- NULL once the webhook is deleted.
SELECT message_id, webhook_id, name, avatar_id
FROM message_webhook_authors WHERE message_id IN (sqlc.slice('ids'));

-- name: GetWebhookAccountID :one
-- The hidden webhook account is the one users row whose registration_status is
-- 'webhook'. The partial unique index on that value keeps it to one row.
SELECT id FROM users WHERE registration_status = 'webhook';

-- name: CreateWebhookAccount :execresult
-- The password '!' is not a bcrypt hash, so no password check can ever match it.
-- It takes the default role only to satisfy the column, and the caller drops its
-- user_roles row so no role count, role mention or @everyone ever reaches it.
INSERT INTO users (username, password, role_id, registration_status)
VALUES (?, '!', (SELECT r.id FROM roles r WHERE r.is_default = 1 ORDER BY r.id ASC), 'webhook');

-- name: IsWebhookAvatarFile :one
-- Whether the attachment is the live picture of a webhook or the byline of a
-- webhook message, which lets an unlinked attachment be served to members.
SELECT EXISTS (SELECT 1 FROM webhooks w WHERE w.avatar_id = sqlc.arg(file_id))
    OR EXISTS (SELECT 1 FROM message_webhook_authors a WHERE a.avatar_id = sqlc.arg(file_id)) AS is_webhook_avatar;
