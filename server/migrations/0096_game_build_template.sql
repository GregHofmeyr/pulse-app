-- Per-game notes templates for builds (#626): a game's markdown outline ("**Weapon:**", "**Reactor:**", …) that a new
-- build's notes start from when that game is picked. Any member of the server sets or clears it; who and when are kept
-- for the editor. Nullable columns on the shared `games` table: clips never read them. No rebuild.
-- Rollback = restore the pre-deploy backup (or leave it: an older server never reads them).
ALTER TABLE games ADD COLUMN build_template TEXT;
ALTER TABLE games ADD COLUMN build_template_by TEXT REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE games ADD COLUMN build_template_at TEXT;
