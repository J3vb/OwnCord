-- Rollback of 099. Channels lose their admin default notification level, and the server default
-- setting goes with it, so members' apps fall back to their own choices.
ALTER TABLE channels DROP COLUMN default_notification_level;
DELETE FROM settings WHERE key = 'default_notification_level';
DELETE FROM schema_versions WHERE version = '099_channel_default_notifications.sql';
