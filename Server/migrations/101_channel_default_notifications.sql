-- Migration 101: an admin default notification level per channel.
--
-- NULL means the channel follows the server default (the settings row
-- default_notification_level, absent when the admin set none). 'all' and
-- 'mentions' are the two levels a member's app resolves when the member has
-- not chosen one for the channel or the server.
ALTER TABLE channels
    ADD COLUMN default_notification_level TEXT
    CHECK (default_notification_level IS NULL OR default_notification_level IN ('all', 'mentions'));
