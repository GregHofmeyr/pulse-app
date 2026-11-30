-- Pinned conversations in your own order (#185): where a pinned conversation sits among your pinned ones, after a
-- drag or a Move up / Move down. A nullable column only (no rebuilds). NULL = never placed: it follows the placed ones,
-- newest first, as every pinned conversation did before. Unpinning clears it. Older servers never read it, and older
-- clients keep a pinned conversation's place when they change its category.
-- Rollback = leave it (older servers ignore it).
ALTER TABLE dm_placements ADD COLUMN pin_position INTEGER;
