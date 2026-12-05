-- Migration 097: a push subscription an API token made ends with that token.
--
-- A row written by a request authenticated with an API token names the
-- token. Revoking the token deletes the row (trigger below, since a revoke
-- only stamps revoked_at), deleting the token row cascades, and a row whose
-- token has expired is skipped by dispatch and removed by the sweep. A row
-- names at most one of session_id and api_token_id, except when a token
-- re-registers an endpoint a session holds: it then names both and ends with
-- either.
ALTER TABLE push_subscriptions
    ADD COLUMN api_token_id INTEGER REFERENCES api_tokens(id) ON DELETE CASCADE;

-- The cascade and the trigger look rows up by token.
CREATE INDEX IF NOT EXISTS idx_push_subscriptions_api_token
    ON push_subscriptions(api_token_id) WHERE api_token_id IS NOT NULL;

CREATE TRIGGER IF NOT EXISTS push_subscriptions_end_with_api_token
AFTER UPDATE OF revoked_at ON api_tokens
WHEN NEW.revoked_at IS NOT NULL
BEGIN
    DELETE FROM push_subscriptions WHERE api_token_id = NEW.id;
END;
