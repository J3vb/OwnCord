-- Migration 103: text chat on or off per voice channel.
--
-- NULL means the voice channel follows the server switch (the settings row
-- voice_text_chat_enabled, on when absent). 'on' and 'off' override it for
-- that one channel. Turning chat off keeps the messages: they come back when
-- chat is turned on again.
ALTER TABLE channels
    ADD COLUMN text_chat TEXT
    CHECK (text_chat IS NULL OR text_chat IN ('on', 'off'));
