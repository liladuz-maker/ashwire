CREATE TABLE IF NOT EXISTS server_requests (
  id TEXT PRIMARY KEY,
  identity_id TEXT NOT NULL REFERENCES identities(id) ON DELETE CASCADE,
  guild_id TEXT NOT NULL,
  requested_by TEXT NOT NULL REFERENCES users(discord_id),
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'approved', 'rejected')),
  reviewed_by TEXT REFERENCES users(discord_id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  reviewed_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_server_requests_pending ON server_requests(identity_id, guild_id) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_server_requests_guild ON server_requests(guild_id, status, created_at);
