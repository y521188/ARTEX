-- Workspaces may be anchored to a local folder (opened from the chat sidebar).
-- The chat agent then uses that folder as its file root, so experiment materials
-- land where the user chose instead of under the server data directory.
-- Idempotent: fresh databases already have the column from schema.sql.

ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS root_path TEXT NOT NULL DEFAULT '';
