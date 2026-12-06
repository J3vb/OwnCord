-- Migration 098: incoming webhooks.
--
-- A webhook posts messages into one text channel for whatever calls its URL.
-- Only a hash of the secret token is stored. avatar_id names an uploaded
-- picture and is cleared, not cascaded, when that file goes away.
CREATE TABLE webhooks (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    channel_id     INTEGER NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    name           TEXT    NOT NULL,
    avatar_id      TEXT    REFERENCES attachments(id) ON DELETE SET NULL,
    token_hash     BLOB    NOT NULL,
    allow_everyone INTEGER NOT NULL DEFAULT 0,
    created_by     INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at     TEXT    NOT NULL DEFAULT (datetime('now')),
    last_used_at   TEXT
);

CREATE INDEX idx_webhooks_channel ON webhooks(channel_id);
CREATE INDEX idx_webhooks_avatar ON webhooks(avatar_id) WHERE avatar_id IS NOT NULL;

-- The name and picture a webhook message is shown under. Every webhook
-- message is owned by the one hidden webhook account, so this row says who
-- wrote it. The name and picture are copied at post time, and webhook_id is
-- cleared when the webhook is deleted, so the message and its byline stay.
CREATE TABLE message_webhook_authors (
    message_id INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
    webhook_id INTEGER REFERENCES webhooks(id) ON DELETE SET NULL,
    name       TEXT    NOT NULL,
    avatar_id  TEXT    REFERENCES attachments(id) ON DELETE SET NULL
);

CREATE INDEX idx_message_webhook_authors_webhook ON message_webhook_authors(webhook_id) WHERE webhook_id IS NOT NULL;
CREATE INDEX idx_message_webhook_authors_avatar ON message_webhook_authors(avatar_id) WHERE avatar_id IS NOT NULL;

-- The hidden webhook account is a users row whose registration_status is
-- 'webhook'. The member list, the admin member list and the two-factor count
-- keep only 'active' rows, and a direct message needs an active recipient, so
-- it falls out of all of them. At most one such row can exist, created on first
-- use, apart from the import account's own 'system' row.
CREATE UNIQUE INDEX idx_users_webhook_account ON users(registration_status) WHERE registration_status = 'webhook';
