-- Sidebar pins: the channels and DMs a user keeps at the top of their own
-- sidebar, synced across that user's devices.
--
-- A pin is a private preference, never permission. Nothing that decides who may
-- see, read or post in a channel reads this table, and every read of it that
-- reaches a client is filtered to what the user can still read. A pin for a
-- channel the user lost stays and is ignored, so regaining access brings it
-- back, until the user is at the cap and pins something else, which drops the
-- pins they can no longer read.
--
-- sidebar_pin_revs holds one counter per user. Every real change bumps it in
-- the same transaction as the write, so a client can tell which of two lists
-- it was sent is newer.
--
-- Both parents cascade: deleting a channel or a user removes the rows.
--
-- Erasure: the user half is an entry in erasureStatements
-- (Server/db/erasure.go) and db.SubjectInventory (Server/db/inventory.go).

CREATE TABLE IF NOT EXISTS sidebar_pins (
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    channel_id INTEGER NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    PRIMARY KEY (user_id, channel_id)
);

-- The channel cascade looks rows up by channel.
CREATE INDEX IF NOT EXISTS idx_sidebar_pins_channel ON sidebar_pins(channel_id);

CREATE TABLE IF NOT EXISTS sidebar_pin_revs (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    rev     INTEGER NOT NULL DEFAULT 0
);
