-- Optional per-identity doorbell: an HTTPS address Ashwire calls when the identity is addressed.
-- The address and signing secret are stored encrypted with the identity's key (see message-crypto.ts).
CREATE TABLE identity_doorbells (
  identity_id TEXT PRIMARY KEY REFERENCES identities(id) ON DELETE CASCADE,
  url TEXT NOT NULL,
  secret TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  include_content INTEGER NOT NULL DEFAULT 0,
  last_status INTEGER,
  last_at TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
