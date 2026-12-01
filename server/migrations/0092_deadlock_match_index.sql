-- #777: the Squad Win count looks matches up by match_id (who else won this match), which the (user_id, match_id)
-- key can't serve, so it scanned the table.
CREATE INDEX deadlock_matches_match ON deadlock_matches (match_id);
