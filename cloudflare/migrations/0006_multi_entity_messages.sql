CREATE TABLE incoming_messages_new (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  discord_message_id TEXT NOT NULL,
  identity_id TEXT NOT NULL REFERENCES identities(id) ON DELETE CASCADE,
  guild_id TEXT NOT NULL,
  channel_id TEXT NOT NULL,
  author_id TEXT NOT NULL,
  author_name TEXT NOT NULL,
  content TEXT NOT NULL,
  received_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(discord_message_id, identity_id)
);
INSERT INTO incoming_messages_new (seq, discord_message_id, identity_id, guild_id, channel_id, author_id, author_name, content, received_at)
SELECT seq, discord_message_id, identity_id, guild_id, channel_id, author_id, author_name, content, received_at FROM incoming_messages;
DROP TABLE incoming_messages;
ALTER TABLE incoming_messages_new RENAME TO incoming_messages;
CREATE INDEX idx_incoming_identity_seq ON incoming_messages(identity_id, seq);
