-- sidebar_pins holds the channels a user keeps at the top of their own sidebar,
-- and sidebar_pin_revs the per-user change counter (migration 098).
-- Keep this file ASCII-only: sqlc v1.30 truncates the next query by the
-- byte/rune difference of any multi-byte character.

-- name: InsertSidebarPin :execrows
INSERT OR IGNORE INTO sidebar_pins (user_id, channel_id)
VALUES (sqlc.arg(user_id), sqlc.arg(channel_id));

-- name: DeleteSidebarPin :execrows
DELETE FROM sidebar_pins WHERE user_id = sqlc.arg(user_id) AND channel_id = sqlc.arg(channel_id);

-- name: CountSidebarPins :one
SELECT COUNT(*) FROM sidebar_pins WHERE user_id = sqlc.arg(user_id);

-- name: ListSidebarPinChannelIDs :many
SELECT channel_id FROM sidebar_pins WHERE user_id = sqlc.arg(user_id) ORDER BY created_at, rowid;

-- name: BumpSidebarPinRev :one
INSERT INTO sidebar_pin_revs (user_id, rev) VALUES (sqlc.arg(user_id), 1)
ON CONFLICT (user_id) DO UPDATE SET rev = sidebar_pin_revs.rev + 1
RETURNING rev;

-- name: GetSidebarPinRev :one
SELECT COALESCE((SELECT rev FROM sidebar_pin_revs WHERE user_id = sqlc.arg(user_id)), 0) AS rev;

-- name: ListSidebarPinUsers :many
SELECT user_id FROM sidebar_pins WHERE channel_id = sqlc.arg(channel_id) ORDER BY user_id;
