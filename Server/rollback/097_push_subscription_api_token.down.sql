-- Rollback of 097. Subscriptions lose their API token link and keep the
-- staleness-sweep lifetime. The trigger and the index go first, since SQLite
-- refuses to drop a column an index names.
DROP TRIGGER IF EXISTS push_subscriptions_end_with_api_token;
DROP INDEX IF EXISTS idx_push_subscriptions_api_token;
ALTER TABLE push_subscriptions DROP COLUMN api_token_id;
DELETE FROM schema_versions WHERE version = '097_push_subscription_api_token.sql';
