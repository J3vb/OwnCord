-- Migration 096: an index over the guild's own channels.

-- DM channels, group DMs and threads share the channels table with the
-- guild's text, voice, announcement and forum channels. The channel list and
-- the unread counts that every sign-in, reconnect and visibility recompute
-- runs want only the guild's channels, but no index left the rest out, so
-- both read the whole table and slowed with every DM and thread ever opened.
-- The key also gives the channel list its ORDER BY position, id without a sort.
CREATE INDEX IF NOT EXISTS idx_channels_guild
    ON channels(position, id) WHERE parent_channel_id IS NULL AND type != 'dm';
