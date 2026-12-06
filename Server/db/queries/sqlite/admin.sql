-- name: UserCount :one
-- The hidden import and webhook accounts (registration_status 'system' and 'webhook') are not members: they must
-- not make a fresh server look set up, nor count in the member totals.
SELECT COUNT(*) FROM users WHERE registration_status NOT IN ('system', 'webhook');

-- name: CountActiveMessages :one
SELECT COUNT(*) FROM messages WHERE deleted = 0;

-- name: CountChannels :one
SELECT COUNT(*) FROM channels WHERE import_pending = 0;

-- name: CountActiveInvites :one
SELECT COUNT(*) FROM invites WHERE revoked = 0;

-- name: ListAllUsers :many
-- The admin Members page. query is a case-insensitive substring of the username
-- or the nickname (instr, so no wildcard escaping; empty matches everyone). role_id 0 means any
-- role; otherwise it keeps every member who HOLDS that role (user_roles), not
-- only those whose top role it is. banned_only 1 keeps only effective bans:
-- the negation of db.notBannedClause, so a lapsed temporary ban is not listed as banned.
SELECT u.id, u.username, u.display_name, u.avatar, u.role_id,
       u.status, u.created_at, u.last_seen, u.banned, u.ban_reason, u.ban_expires,
       COALESCE(r.name, '') AS role_name, COALESCE(r.position, 0) AS role_position
FROM users u
LEFT JOIN roles r ON r.id = u.role_id
WHERE u.registration_status = 'active'
  AND (instr(lower(u.username), lower(sqlc.arg(query))) > 0
       OR instr(lower(COALESCE(u.display_name, '')), lower(sqlc.arg(query))) > 0)
  AND (CAST(sqlc.arg(role_id) AS INTEGER) = 0
       OR EXISTS (SELECT 1 FROM user_roles ur
                  WHERE ur.user_id = u.id AND ur.role_id = sqlc.arg(role_id)))
  AND (CAST(sqlc.arg(banned_only) AS INTEGER) = 0
       OR (u.banned != 0 AND (u.ban_expires IS NULL
           OR replace(u.ban_expires, ' ', 'T') > strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))))
ORDER BY u.id ASC
LIMIT sqlc.arg(limit) OFFSET sqlc.arg(offset);

-- name: ForceLogoutUser :exec
DELETE FROM sessions WHERE user_id = ?;

-- name: GetUserSessions :many
SELECT id, user_id, token, device, ip_address, created_at, last_used, expires_at, unseen
FROM sessions WHERE user_id = ?
ORDER BY created_at DESC;

-- name: LogAudit :exec
INSERT INTO audit_log (actor_id, action, target_type, target_id, detail)
VALUES (?, ?, ?, ?, ?);

-- name: LogAuditEntry :exec
INSERT INTO audit_log (actor_id, action, target_type, target_id, detail, subject_token, actor_token)
VALUES (?, ?, ?, ?, ?, ?, ?);

-- name: GetAuditLog :many
-- An empty action or query matches every row. action is an exact match;
-- query is a case-insensitive (ASCII) substring of the actor name, action,
-- target type or detail. instr, not LIKE, so the caller's text carries no
-- wildcards to escape. A non-zero hide_signins drops the sign-in and
-- connection rows (user_login, ws_connect) that dominate a quiet server's log.
-- target_name is the target's current name for the kinds that have one, read
-- by primary key, and empty when the target is gone or has no name (an
-- invite's code is never shown here).
SELECT a.id, a.actor_id, COALESCE(u.username, '') AS actor_name, a.action,
       a.target_type, a.target_id,
       CAST(COALESCE(CASE a.target_type
         WHEN 'user' THEN (SELECT tu.username FROM users tu WHERE tu.id = a.target_id)
         WHEN 'role' THEN (SELECT tr.name FROM roles tr WHERE tr.id = a.target_id)
         WHEN 'channel' THEN (SELECT tc.name FROM channels tc WHERE tc.id = a.target_id)
         WHEN 'category' THEN (SELECT tk.name FROM channel_categories tk WHERE tk.id = a.target_id)
       END, '') AS TEXT) AS target_name,
       a.detail, COALESCE(a.subject_token, '') AS subject_token,
       COALESCE(a.actor_token, '') AS actor_token, a.created_at
FROM audit_log a
LEFT JOIN users u ON u.id = a.actor_id
WHERE (CAST(sqlc.arg(action) AS TEXT) = '' OR a.action = sqlc.arg(action))
  AND (CAST(sqlc.arg(hide_signins) AS INTEGER) = 0 OR a.action NOT IN ('user_login', 'ws_connect'))
  AND (CAST(sqlc.arg(query) AS TEXT) = ''
       OR instr(lower(COALESCE(u.username, '')), lower(sqlc.arg(query))) > 0
       OR instr(lower(a.action), lower(sqlc.arg(query))) > 0
       OR instr(lower(a.target_type), lower(sqlc.arg(query))) > 0
       OR instr(lower(a.detail), lower(sqlc.arg(query))) > 0)
ORDER BY a.id DESC
LIMIT sqlc.arg(row_limit) OFFSET sqlc.arg(row_offset);

-- name: ListAuditActions :many
-- Every distinct action in the whole log, for the panel's action filter.
SELECT DISTINCT action FROM audit_log ORDER BY action LIMIT ?;

-- name: GetSetting :one
SELECT value FROM settings WHERE key = ?;

-- name: SetSetting :exec
INSERT INTO settings (key, value) VALUES (?, ?)
ON CONFLICT(key) DO UPDATE SET value = excluded.value;

-- name: GetAllSettings :many
SELECT key, value FROM settings;
