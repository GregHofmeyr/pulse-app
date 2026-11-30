-- B1: an image's display copy (at most 864 px on its long side), uploaded by the client beside the original and shown
-- in the message instead of it. Its size in bytes; NULL when there is none (older clients, animations, temporary and
-- view-once files, or one that didn't arrive). The object is `attachments/<key>.display`.
ALTER TABLE attachments ADD COLUMN display_size INTEGER;
