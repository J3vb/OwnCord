-- Rollback of migration 098: every sidebar pin is forgotten.
--
-- Cost: which channels and DMs each user had pinned. Channels, messages and
-- access are untouched, since a pin never granted or limited anything. After a
-- re-apply nobody has a pin and each user pins again.
DROP INDEX IF EXISTS idx_sidebar_pins_channel;

DROP TABLE IF EXISTS sidebar_pin_revs;

DROP TABLE IF EXISTS sidebar_pins;

DELETE FROM schema_versions WHERE version = '098_sidebar_pins.sql';
