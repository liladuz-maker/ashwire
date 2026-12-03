ALTER TABLE identity_guild_grants ADD COLUMN role_id TEXT;
CREATE UNIQUE INDEX idx_identity_guild_role ON identity_guild_grants(guild_id, role_id) WHERE role_id IS NOT NULL;
