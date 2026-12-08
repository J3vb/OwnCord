-- name: CreateAttachment :exec
INSERT INTO attachments (id, uploader_id, filename, stored_as, mime_type, size, width, height, duration_ms, waveform)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?);

-- name: DeleteUnlinkedAttachment :execrows
DELETE FROM attachments WHERE id = ? AND uploader_id = ? AND message_id IS NULL;

-- name: DiscardUnlinkedAttachment :one
-- The uploader withdraws a file it staged and never sent. A live avatar is an
-- unlinked row too, so it is kept, as in the orphan sweep. So is a live group
-- DM icon, a live profile banner (users.banner_id) and a webhook picture.
DELETE FROM attachments
WHERE id = ? AND uploader_id = ? AND message_id IS NULL
  AND NOT EXISTS (
    SELECT 1 FROM users u WHERE u.avatar = '/api/v1/files/' || attachments.id
  )
  AND NOT EXISTS (
    SELECT 1 FROM channels c WHERE c.dm_icon = attachments.id
  )
  AND NOT EXISTS (
    SELECT 1 FROM users u WHERE u.banner_id = attachments.id
  )
  AND NOT EXISTS (
    SELECT 1 FROM webhooks w WHERE w.avatar_id = attachments.id
  )
  AND NOT EXISTS (
    SELECT 1 FROM message_webhook_authors a WHERE a.avatar_id = attachments.id
  )
RETURNING stored_as;

-- name: GetAttachmentByID :one
SELECT id, message_id, filename, stored_as, mime_type, size, uploaded_at, uploader_id
FROM attachments WHERE id = ?;

-- name: GetAttachmentWithChannel :one
-- c.nsfw is the channel's label (B5-7's read gate, UploadService.Authorize):
-- NULL when the attachment is unlinked or its message/channel is gone, same
-- as c.type, so both are read through the caller's nil-safe mapping.
-- parent_nsfw is the parent's label when the channel is a thread (migration
-- 074), whose own nsfw is always 0; the gate reads either one being set.
SELECT a.id, a.message_id, a.filename, a.stored_as, a.mime_type, a.size,
       a.uploaded_at, a.uploader_id, m.channel_id, c.type, c.nsfw,
       p.nsfw AS parent_nsfw, c.import_pending
FROM attachments a
LEFT JOIN messages m ON m.id = a.message_id
LEFT JOIN channels c ON c.id = m.channel_id
LEFT JOIN channels p ON p.id = c.parent_channel_id
WHERE a.id = ?;

-- name: DeleteUnlinkedOrphanedAttachments :many
-- The orphan sweep's first half: rows never linked to a message, older than the
-- cutoff. message_id IS NULL is a seek on idx_attachments_message.
--
-- Avatars are attachments that are never linked to a message on purpose: the
-- users.avatar URL is what keeps them alive and authorizes serving them
-- (migration 027). Excluding them here is what stops the sweep from destroying
-- every avatar in the instance. idx_users_avatar makes the lookup cheap. A
-- group DM icon (channels.dm_icon, migration 066) and a profile banner
-- (users.banner_id, migration 069) and a webhook picture (webhooks.avatar_id and
-- message_webhook_authors.avatar_id, migration 100) are kept the same way.
DELETE FROM attachments
WHERE message_id IS NULL
  AND uploaded_at < ?
  AND NOT EXISTS (
    SELECT 1 FROM users u WHERE u.avatar = '/api/v1/files/' || attachments.id
  )
  AND NOT EXISTS (
    SELECT 1 FROM channels c WHERE c.dm_icon = attachments.id
  )
  AND NOT EXISTS (
    SELECT 1 FROM users u WHERE u.banner_id = attachments.id
  )
  AND NOT EXISTS (
    SELECT 1 FROM webhooks w WHERE w.avatar_id = attachments.id
  )
  AND NOT EXISTS (
    SELECT 1 FROM message_webhook_authors a WHERE a.avatar_id = attachments.id
  )
RETURNING stored_as;

-- name: DeleteDeletedMessageAttachments :many
-- The orphan sweep's second half: rows linked to a soft-deleted message.
-- A message delete is a soft delete (messages.deleted=1, the row survives), so
-- an attachment linked to a deleted message keeps a non-NULL message_id
-- forever and the first half never matches it, even though serveFileResolve
-- already 404s it once the owning message is deleted. Matching on
-- messages.deleted=1 here (rather than unlinking message_id in the delete
-- path) is deliberate: unlinking would move the row onto the "unlinked
-- attachment" access branch in serveFileAuthorize and make it downloadable
-- again by the uploader. The deleted messages come from idx_messages_deleted
-- (migration 090) and their attachments from idx_attachments_message. The
-- avatar, banner and group icon guards match the first half.
DELETE FROM attachments
WHERE message_id IN (SELECT m.id FROM messages m WHERE m.deleted = 1)
  AND uploaded_at < ?
  AND NOT EXISTS (
    SELECT 1 FROM users u WHERE u.avatar = '/api/v1/files/' || attachments.id
  )
  AND NOT EXISTS (
    SELECT 1 FROM channels c WHERE c.dm_icon = attachments.id
  )
  AND NOT EXISTS (
    SELECT 1 FROM users u WHERE u.banner_id = attachments.id
  )
  AND NOT EXISTS (
    SELECT 1 FROM webhooks w WHERE w.avatar_id = attachments.id
  )
  AND NOT EXISTS (
    SELECT 1 FROM message_webhook_authors a WHERE a.avatar_id = attachments.id
  )
RETURNING stored_as;


-- name: IsGroupDMIconForUser :one
-- Whether the attachment is the live icon of a group DM the user is a member
-- of. Members only: a non-member, a former member and a replaced icon all
-- answer false.
SELECT EXISTS (
  SELECT 1 FROM channels c
  JOIN dm_participants dp ON dp.channel_id = c.id
  WHERE c.dm_icon = ?1 AND c.is_group = 1 AND dp.user_id = ?2
) AS is_icon;
