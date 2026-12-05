-- Rollback of the guild channel index (096).
--
-- The index is additive: dropping it only makes the channel list and the
-- unread counts read the whole channels table again, and no read depends on
-- it existing. It names a 074 column, so it is dropped before 074 is reversed.
DROP INDEX IF EXISTS idx_channels_guild;

DELETE FROM schema_versions WHERE version = '096_channels_guild_index.sql';
