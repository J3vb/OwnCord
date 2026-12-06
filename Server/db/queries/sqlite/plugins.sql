-- name: InstallPlugin :execresult
INSERT INTO plugins (name, version, manifest_json) VALUES (?, ?, ?)
ON CONFLICT(name) DO UPDATE SET version = excluded.version, manifest_json = excluded.manifest_json;

-- name: EnablePlugin :exec
UPDATE plugins SET enabled = 1 WHERE id = ?;

-- name: DisablePlugin :exec
UPDATE plugins SET enabled = 0 WHERE id = ?;

-- name: UninstallPlugin :exec
DELETE FROM plugins WHERE id = ?;

-- name: ListPlugins :many
SELECT id, name, version, enabled, manifest_json, installed_at FROM plugins ORDER BY name;
