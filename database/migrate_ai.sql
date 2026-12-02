USE findit_ai;
-- Run only when upgrading a database created before the AI milestone.
ALTER TABLE matches ADD COLUMN reasons JSON NULL AFTER score, ADD COLUMN breakdown JSON NULL AFTER reasons;
