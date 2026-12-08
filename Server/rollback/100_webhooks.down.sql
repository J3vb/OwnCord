-- Rollback of 100: remove the webhook tables.
--
-- Cost: every webhook and every webhook message's byline (name and picture) is
-- lost. The messages stay, owned by the hidden webhook account, which keeps its
-- registration_status of 'webhook' (an older binary already lists only
-- 'active' members, so the account stays out of sight).
DROP INDEX IF EXISTS idx_users_webhook_account;
DROP INDEX IF EXISTS idx_message_webhook_authors_avatar;
DROP INDEX IF EXISTS idx_message_webhook_authors_webhook;
DROP TABLE IF EXISTS message_webhook_authors;
DROP INDEX IF EXISTS idx_webhooks_avatar;
DROP INDEX IF EXISTS idx_webhooks_channel;
DROP TABLE IF EXISTS webhooks;
DELETE FROM schema_versions WHERE version = '100_webhooks.sql';
