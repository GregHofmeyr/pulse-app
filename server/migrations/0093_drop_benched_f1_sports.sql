-- Drop what F1, Sports, Podium Prophet and Squad Win left behind (#808). #807 benched them on 2026-12-01 (code at tag
-- `bench/f1-sports-badges-2026-12-01`) and kept their data so they could come back; the owner has since decided they
-- stay benched. Nothing references these tables (they only point out at servers, channels, users and messages), and no
-- trigger or view names them, so each drops on its own.
--
-- Badges: the earned rows, firsts and counters of the two retired badges and their stats go. Their keys stay in
-- `catalogue::RETIRED` so they're never reused. A showcase slot one of them held just becomes free.
--
-- With `sports_media` gone the media sweep no longer exempts the team logos (media/mod.rs), so their files are pruned
-- after the usual grace.
--
-- Rollback = restore the pre-deploy backup. The data is not recoverable otherwise; the code is, from the tag.
DROP TABLE IF EXISTS server_f1_channels;
DROP TABLE IF EXISTS f1_cache;
DROP TABLE IF EXISTS f1_posts;
DROP TABLE IF EXISTS f1_predictions;
DROP TABLE IF EXISTS sports_prefs;
DROP TABLE IF EXISTS sports_follows;
DROP TABLE IF EXISTS sports_teams;
DROP TABLE IF EXISTS sports_fixtures;
DROP TABLE IF EXISTS sports_posts;
DROP TABLE IF EXISTS sports_quota;
DROP TABLE IF EXISTS sports_state;
DROP TABLE IF EXISTS server_sports_channels;
DROP TABLE IF EXISTS sports_media;

DELETE FROM user_badges WHERE badge_key IN ('podium_prophet', 'squad_win');
DELETE FROM badge_firsts WHERE badge_key IN ('podium_prophet', 'squad_win');
DELETE FROM badge_stats WHERE key IN ('podium_prophet', 'squad_win', 'f1_season_points', 'deadlock_squad_wins');
