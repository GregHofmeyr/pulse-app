-- #584: the mic sample a person chose to send with a bug report (two 16 kHz mono WAVs: the device before processing,
-- and what listeners got). Its own table so listings and `report <id>` never load it; it goes with its report (the
-- hourly prune and a deleted account both cascade here).
CREATE TABLE report_mic_samples (
    report_id TEXT PRIMARY KEY REFERENCES bug_reports(id) ON DELETE CASCADE,
    raw       BLOB NOT NULL,
    sent      BLOB NOT NULL
) STRICT;
