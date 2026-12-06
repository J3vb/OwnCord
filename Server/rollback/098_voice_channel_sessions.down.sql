-- Rollback of 098. Voice channels lose their running time and status line.
DROP TABLE IF EXISTS voice_channel_sessions;
DELETE FROM schema_versions WHERE version = '098_voice_channel_sessions.sql';
