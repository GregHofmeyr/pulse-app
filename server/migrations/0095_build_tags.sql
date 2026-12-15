-- Build tags (#624): a build's author tags it ("boss", "farming", a character's name) so a builds channel can be counted
-- and filtered by them. No registry: a channel's tags are the ones its builds carry, so a tag goes when nothing uses it.
-- `key` is the tag's normalised form (lowercased, inner whitespace collapsed); `name` is how it shows, one spelling
-- per key per channel (a save snaps to the channel's). A row goes with its build: the `builds` row is deleted when a
-- build is deleted and cascades from its message when that is purged, as `build_favourites` does. A new table only:
-- nothing is copied, dropped or rebuilt.
-- Rollback = restore the pre-deploy backup (or leave it: an older server never reads it).
CREATE TABLE build_tags (
    message_id TEXT NOT NULL REFERENCES builds(message_id) ON DELETE CASCADE,
    channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    key        TEXT NOT NULL,
    name       TEXT NOT NULL,
    position   INTEGER NOT NULL,
    PRIMARY KEY (message_id, key)
) STRICT, WITHOUT ROWID;
CREATE INDEX build_tags_channel ON build_tags(channel_id, key, message_id);
