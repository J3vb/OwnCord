-- Join-to-create voice channels.
--
-- channels.join_to_create marks a voice channel nobody stays in: a member who
-- joins it gets a voice room of their own instead, made next to it, and is
-- moved there. Only a voice channel that is not itself a temporary room may
-- carry the flag, checked at the write (the type cannot change after creation).
--
-- channels.temp_room marks such a room. The server deletes it once it has been
-- empty for a short while. temp_owner_id is the member it was made for, who may
-- rename it and set its user limit. Deleting that account leaves the room
-- without an owner (it is still deleted once empty). The partial unique index
-- keeps one room per member, so two joins racing to make a room for the same
-- member cannot leave two.
ALTER TABLE channels ADD COLUMN join_to_create INTEGER NOT NULL DEFAULT 0 CHECK (join_to_create IN (0, 1));
ALTER TABLE channels ADD COLUMN temp_room INTEGER NOT NULL DEFAULT 0 CHECK (temp_room IN (0, 1));
ALTER TABLE channels ADD COLUMN temp_owner_id INTEGER REFERENCES users(id) ON DELETE SET NULL;

CREATE UNIQUE INDEX idx_channels_temp_owner ON channels(temp_owner_id) WHERE temp_owner_id IS NOT NULL;
CREATE INDEX idx_channels_temp_room ON channels(temp_room) WHERE temp_room = 1;
