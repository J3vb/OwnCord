-- Rollback of 103. Voice channels lose their own text chat choice, and the server switch goes with it,
-- so every voice channel has its chat again.
ALTER TABLE channels DROP COLUMN text_chat;
DELETE FROM settings WHERE key = 'voice_text_chat_enabled';
DELETE FROM schema_versions WHERE version = '103_voice_text_chat.sql';
