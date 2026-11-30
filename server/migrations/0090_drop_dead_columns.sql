-- Drop two columns from 0001 that nothing has ever read or written (#690):
-- `users.status` (replaced by `presence` in 0019) and `user_badges.first_earner` (badges keep their firsts in
-- `badge_firsts` since 0015; the API's `first_earner` is worked out from that table). Every row held the default.
-- Neither column has an index, trigger, view or foreign key on it, and `status`'s CHECK is its own, so SQLite drops
-- both in place (no table rebuild, so foreign keys being OFF while migrating (db.rs) changes nothing).
-- Rollback = restore the pre-deploy backup (or leave it: an older server never names either column).
ALTER TABLE users DROP COLUMN status;
ALTER TABLE user_badges DROP COLUMN first_earner;
