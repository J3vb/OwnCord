-- Migration 099: a voice channel's running session.
--
-- One row per voice channel that has been occupied: started_at is the
-- join token (voice_states.joined_at) of the join that found the channel
-- empty, so the session's start is that join's time. status is the short
-- line anyone in the channel may set, status_by who set it last. A join
-- into an empty channel resets the whole row, which is how an emptied
-- channel loses its timer and status without a hook in every leave path.
-- rev rises on every write so clients keep the newest broadcast.
CREATE TABLE IF NOT EXISTS voice_channel_sessions (
    channel_id INTEGER PRIMARY KEY REFERENCES channels(id) ON DELETE CASCADE,
    started_at TEXT    NOT NULL,
    status     TEXT    NOT NULL DEFAULT '',
    status_by  INTEGER REFERENCES users(id) ON DELETE SET NULL,
    rev        INTEGER NOT NULL DEFAULT 1
);
