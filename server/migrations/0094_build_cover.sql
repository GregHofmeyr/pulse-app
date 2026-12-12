-- A build's own thumbnail (#644): the screenshot its author picked to show for it. NULL keeps the default order (its
-- YouTube video's thumbnail, else its first screenshot). Edits clear it when that screenshot is removed.
ALTER TABLE builds ADD COLUMN cover_id TEXT REFERENCES attachments(id) ON DELETE SET NULL;
