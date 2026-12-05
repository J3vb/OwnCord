-- Second-factor state (migration 032, B4-3). ASCII only in this file: sqlc
-- v1.30.0 miscounts multi-byte characters and truncates the next query.

-- name: UpsertPartialAuthChallenge :exec
INSERT INTO partial_auth_challenges (token_hash, user_id, device, ip_address, failures, expires_at)
VALUES (?, ?, ?, ?, ?, ?)
ON CONFLICT(token_hash) DO UPDATE SET
    user_id    = excluded.user_id,
    device     = excluded.device,
    ip_address = excluded.ip_address,
    failures   = excluded.failures,
    expires_at = excluded.expires_at;

-- name: InsertPartialAuthChallengeForCredentials :execrows
-- A new challenge from a password sign-in, written only while the account
-- still holds the password hash and second-factor secret the sign-in checked.
-- Zero rows otherwise.
INSERT INTO partial_auth_challenges (token_hash, user_id, device, ip_address, failures, expires_at)
SELECT CAST(sqlc.arg(token_hash) AS TEXT), users.id,
       CAST(sqlc.arg(device) AS TEXT), CAST(sqlc.arg(ip_address) AS TEXT),
       0, CAST(sqlc.arg(expires_at) AS TEXT)
FROM users
WHERE users.id = sqlc.arg(user_id)
  AND users.password = CAST(sqlc.arg(password_hash) AS TEXT)
  AND users.totp_secret IS sqlc.narg(totp_secret);

-- name: GetPartialAuthChallenge :one
SELECT user_id, device, ip_address, failures, expires_at
FROM partial_auth_challenges
WHERE token_hash = ?;

-- name: IncrementPartialAuthFailures :one
UPDATE partial_auth_challenges SET failures = failures + 1
WHERE token_hash = ? AND expires_at > ?
RETURNING failures;

-- name: DeletePartialAuthChallenge :execresult
DELETE FROM partial_auth_challenges WHERE token_hash = ?;

-- name: DeleteUserPartialAuthChallenges :exec
DELETE FROM partial_auth_challenges WHERE user_id = ?;

-- name: CleanupExpiredPartialAuthChallenges :exec
DELETE FROM partial_auth_challenges WHERE expires_at <= ?;

-- name: UpsertPendingTOTPEnrollment :exec
INSERT INTO pending_totp_enrollments (user_id, secret_enc, expires_at)
VALUES (?, ?, ?)
ON CONFLICT(user_id) DO UPDATE SET
    secret_enc = excluded.secret_enc,
    expires_at = excluded.expires_at;

-- name: GetPendingTOTPEnrollment :one
SELECT secret_enc, expires_at
FROM pending_totp_enrollments
WHERE user_id = ?;

-- name: DeletePendingTOTPEnrollment :exec
DELETE FROM pending_totp_enrollments WHERE user_id = ?;

-- name: CleanupExpiredPendingTOTPEnrollments :exec
DELETE FROM pending_totp_enrollments WHERE expires_at <= ?;

-- name: InsertUsedTOTPCode :execresult
INSERT OR IGNORE INTO totp_used_codes (user_id, code_hash, expires_at)
VALUES (?, ?, ?);

-- name: DeleteUsedTOTPCode :exec
DELETE FROM totp_used_codes WHERE user_id = ? AND code_hash = ?;

-- name: CleanupExpiredUsedTOTPCodes :exec
DELETE FROM totp_used_codes WHERE expires_at <= ?;

-- name: InsertRecoveryCode :exec
INSERT INTO totp_recovery_codes (user_id, code_hash, created_at)
VALUES (?, ?, ?);

-- name: ListUnusedRecoveryCodes :many
SELECT id, code_hash
FROM totp_recovery_codes
WHERE user_id = ? AND used_at IS NULL
ORDER BY id ASC;

-- name: MarkRecoveryCodeUsed :execresult
UPDATE totp_recovery_codes SET used_at = ? WHERE id = ? AND used_at IS NULL;

-- name: CountUnusedRecoveryCodes :one
SELECT COUNT(*) FROM totp_recovery_codes WHERE user_id = ? AND used_at IS NULL;

-- name: DeleteRecoveryCodes :exec
DELETE FROM totp_recovery_codes WHERE user_id = ?;
