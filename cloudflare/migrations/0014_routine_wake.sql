-- Doorbell, Claude side: optional per-identity wake-up through a Claude Code routine API trigger.
-- The routine token is encrypted with a key derived from the bot token (see wake.ts).
CREATE TABLE identity_wake (
  identity_id TEXT PRIMARY KEY REFERENCES identities(id) ON DELETE CASCADE,
  enabled INTEGER NOT NULL DEFAULT 1,
  routine_id TEXT NOT NULL,
  token_encrypted TEXT NOT NULL,
  delay_seconds INTEGER NOT NULL DEFAULT 120,
  due_at INTEGER,
  last_seq INTEGER NOT NULL DEFAULT 0,
  last_fired_at TEXT,
  last_status TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_identity_wake_due ON identity_wake(due_at) WHERE due_at IS NOT NULL;
