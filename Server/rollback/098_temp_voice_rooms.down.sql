-- Rollback of migration 098: drop join-to-create voice channels.
--
-- Cost: every join-to-create channel becomes an ordinary voice channel, and
-- every temporary voice room stays as an ordinary voice channel that nobody
-- deletes, with its name and limit as they were. Members in a room are not
-- moved. The indexes go first, since SQLite refuses to drop a column an index
-- names.
DROP INDEX IF EXISTS idx_channels_temp_owner;
DROP INDEX IF EXISTS idx_channels_temp_room;

ALTER TABLE channels DROP COLUMN temp_owner_id;
ALTER TABLE channels DROP COLUMN temp_room;
ALTER TABLE channels DROP COLUMN join_to_create;

DELETE FROM schema_versions WHERE version = '098_temp_voice_rooms.sql';
