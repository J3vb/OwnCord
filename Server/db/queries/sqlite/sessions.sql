-- name: InsertSession :execresult
-- Sign-in is refused while an account deletion is being completed: no row is
-- written for a user with a queued erasure job (zero rows affected).
INSERT INTO sessions (user_id, token, device, ip_address, expires_at, unseen)
SELECT CAST(sqlc.arg(user_id) AS INTEGER), CAST(sqlc.arg(token) AS TEXT),
       sqlc.narg(device), sqlc.narg(ip_address),
       CAST(sqlc.arg(expires_at) AS TEXT), CAST(sqlc.arg(unseen) AS INTEGER)
WHERE NOT EXISTS (
    SELECT 1 FROM erasure_jobs
    WHERE erasure_jobs.user_id = ?1 AND erasure_jobs.state = 'queued'
);

-- name: InsertSessionForCredentials :execresult
-- InsertSession for a password sign-in: the row is written only while the
-- account still holds the password hash and second-factor secret the sign-in
-- checked, and no erasure is queued. Zero rows affected otherwise.
INSERT INTO sessions (user_id, token, device, ip_address, expires_at, unseen)
SELECT users.id, CAST(sqlc.arg(token) AS TEXT),
       sqlc.narg(device), sqlc.narg(ip_address),
       CAST(sqlc.arg(expires_at) AS TEXT), CAST(sqlc.arg(unseen) AS INTEGER)
FROM users
WHERE users.id = sqlc.arg(user_id)
  AND users.password = CAST(sqlc.arg(password_hash) AS TEXT)
  AND users.totp_secret IS sqlc.narg(totp_secret)
  AND NOT EXISTS (
      SELECT 1 FROM erasure_jobs
      WHERE erasure_jobs.user_id = users.id AND erasure_jobs.state = 'queued'
  );

-- name: InsertSessionForApprover :execresult
-- InsertSession for a device another signed-in device approved: the row is
-- written only while the approving session is live, the account still holds the
-- password hash and second-factor secret it held at the approval, it is not
-- banned (the arm mirrors auth.IsEffectivelyBanned) and no erasure is queued.
-- Zero rows affected otherwise.
INSERT INTO sessions (user_id, token, device, ip_address, expires_at, unseen)
SELECT users.id, CAST(sqlc.arg(token) AS TEXT),
       sqlc.narg(device), sqlc.narg(ip_address),
       CAST(sqlc.arg(expires_at) AS TEXT), 1
FROM users
JOIN sessions AS approver ON approver.user_id = users.id
WHERE users.id = sqlc.arg(user_id)
  AND approver.id = sqlc.arg(approver_session_id)
  AND approver.expires_at > CAST(sqlc.arg(now) AS TEXT)
  AND users.password = CAST(sqlc.arg(password_hash) AS TEXT)
  AND users.totp_secret IS sqlc.narg(totp_secret)
  AND (users.banned = 0 OR (users.ban_expires IS NOT NULL
       AND replace(users.ban_expires, ' ', 'T') <= strftime('%Y-%m-%dT%H:%M:%SZ', 'now')))
  AND NOT EXISTS (
      SELECT 1 FROM erasure_jobs
      WHERE erasure_jobs.user_id = users.id AND erasure_jobs.state = 'queued'
  );

-- name: EvictOldestSessionsExcept :exec
-- EvictOldestSessions run after an insert: it never evicts one named session,
-- which does not count toward the offset, and breaks a created_at tie by id.
DELETE FROM sessions WHERE id IN (
    SELECT s2.id FROM sessions AS s2
    WHERE s2.user_id = sqlc.arg(user_id) AND s2.id != sqlc.arg(keep_id)
    ORDER BY s2.created_at DESC, s2.id DESC
    LIMIT -1 OFFSET sqlc.arg(offset)
);

-- name: EvictOldestSessions :exec
DELETE FROM sessions WHERE id IN (
    SELECT s2.id FROM sessions AS s2 WHERE s2.user_id = ?
    ORDER BY s2.created_at DESC
    LIMIT -1 OFFSET ?
);

-- name: GetSessionByTokenHash :one
SELECT id, user_id, token,
       CAST(COALESCE(device, '') AS TEXT) AS device,
       CAST(COALESCE(ip_address, '') AS TEXT) AS ip_address,
       created_at, last_used, expires_at, unseen
FROM sessions WHERE token = ?;

-- name: GetSessionWithBanStatus :one
SELECT s.id, s.user_id, s.token, s.device, s.ip_address,
       s.created_at, s.last_used, s.expires_at,
       u.banned, u.ban_reason, u.ban_expires
FROM sessions s
JOIN users u ON s.user_id = u.id
WHERE s.token = ?;

-- name: DeleteSessionByToken :exec
DELETE FROM sessions WHERE token = ?;

-- name: DeleteSessionByID :execresult
DELETE FROM sessions WHERE id = ? AND user_id = ?;

-- name: DeleteOtherSessions :execresult
DELETE FROM sessions WHERE user_id = ? AND id != ?;

-- name: DeleteUserSessions :execresult
DELETE FROM sessions WHERE user_id = ?;

-- name: DeleteExpiredSessions :exec
-- Sargable text comparison against idx_sessions_expires_at (migration 031).
-- expires_at is stored as RFC3339 UTC ("2006-01-02T15:04:05Z") and the
-- migration normalized legacy rows, so the caller must pass the cutoff in
-- exactly that layout -- a space-separated cutoff would compare wrong.
DELETE FROM sessions WHERE expires_at < ?;

-- name: TouchSessions :exec
-- Slides the idle expiry (DP-05) of every named session: a used session
-- expires sessionTTL after its last touch, capped at created_at + 365 days,
-- the absolute lifetime from sign-in. expires_at > now keeps a lapsed row
-- lapsed, so a touch racing an expiry can never revive it. Both bounds use
-- dbtime.ISOLayout, which keeps the sweep's index comparison in
-- DeleteExpiredSessions valid. The hub batches its touches (P5-S07), so now is
-- the flush time, at most one flush interval after the use it records. The
-- slice stays last: sqlc numbers the named args (?1, ?2), and a slice expanded
-- ahead of one would shift the parameter it points at.
UPDATE sessions
SET last_used = datetime('now'),
    expires_at = MIN(CAST(sqlc.arg(expires_at) AS TEXT), strftime('%Y-%m-%dT%H:%M:%SZ', created_at, '+365 days'))
WHERE expires_at > sqlc.arg(now) AND token IN (sqlc.slice('tokens'));

-- name: ListUserSessions :many
SELECT id, user_id, token, device, ip_address, created_at, last_used, expires_at, unseen
FROM sessions
WHERE user_id = ?
ORDER BY created_at DESC;

-- name: MarkSessionsSeen :execresult
-- The new-login signal (B4-7): listing the account's sessions from one
-- device acknowledges every other session's login. The caller's own row is
-- left alone so a device never acknowledges itself.
UPDATE sessions SET unseen = 0 WHERE user_id = ? AND id != ? AND unseen = 1;

-- name: SetSessionIdentityKey :execresult
-- The device identity public key a WebSocket auth frame carried, stored on the
-- session it authenticated. Written on every connect, last write wins.
UPDATE sessions SET identity_public_key = sqlc.arg(identity_public_key) WHERE token = sqlc.arg(token);
