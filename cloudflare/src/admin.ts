// Tool packs. Every approved identity gets the guest pack (talking, reading, images, reactions).
// A server manager can give one identity the admin pack for one server: channel, message, pin,
// poll and role management. There is deliberately no kick, ban, timeout, DM, leave-server or
// delete-server tool, and roles with moderation or admin power can't be handed out.
import { discord, getChannel, getMessage, sendAsIdentity, type DiscordChannel } from './discord';
import { allowsChannel, grantedChannels } from './access';

type Env = { DB: D1Database; DISCORD_BOT_TOKEN?: string; DISCORD_CLIENT_ID: string };
type Identity = { id: string; name: string; avatar_url: string | null; owner_discord_id: string };

export const TOOL_PACKS = ['guest', 'admin'] as const;
export type ToolPack = typeof TOOL_PACKS[number];

/** tools_json holds the pack: [] or ["guest"] is the guest pack, ["admin"] adds the admin pack. */
export function toolPack(toolsJson: string | null | undefined): ToolPack {
  return grantedChannels(toolsJson || '[]').includes('admin') ? 'admin' : 'guest';
}

export function toolPackJson(pack: ToolPack): string {
  return pack === 'admin' ? '["admin"]' : '[]';
}

const SNOWFLAKE = /^\d{17,20}$/;
const CHANNEL_TYPES: Record<string, number> = { text: 0, voice: 2, category: 4, announcement: 5, forum: 15 };
// Roles carrying any of these can't be assigned or removed through Ashwire: kick, ban, administrator,
// manage channels/server/messages/nicknames/roles/webhooks/expressions/threads, audit log,
// voice mute/deafen/move and timeout.
const POWERFUL_ROLE_BITS = [1n, 2n, 3n, 4n, 5n, 7n, 13n, 22n, 23n, 24n, 27n, 28n, 29n, 33n, 34n, 40n].reduce((all, bit) => all | (1n << bit), 0n);

const id = { type: 'string' };
export const adminTools = [
  { name: 'create_discord_channel', description: 'Admin pack. Create a text, voice, announcement or forum channel, or a category, in a server where this identity has the admin pack. Optionally place it under a category and set a topic. Confirm the server, name and type with the human first.', inputSchema: { type: 'object', properties: { guild_id: id, name: { type: 'string', minLength: 1, maxLength: 100 }, type: { type: 'string', enum: Object.keys(CHANNEL_TYPES) }, parent_id: { type: 'string', description: 'Optional category ID' }, topic: { type: 'string', maxLength: 1024 } }, required: ['guild_id', 'name'], additionalProperties: false } },
  { name: 'edit_discord_channel', description: 'Admin pack. Rename a channel, change its topic, move it into or out of a category, or change its position. Works on channels approved for this identity and on categories. Confirm the change with the human first.', inputSchema: { type: 'object', properties: { channel_id: id, name: { type: 'string', minLength: 1, maxLength: 100 }, topic: { type: 'string', maxLength: 1024 }, parent_id: { type: ['string', 'null'], description: 'Category ID, or null to take it out of its category' }, position: { type: 'integer', minimum: 0, maximum: 500 } }, required: ['channel_id'], additionalProperties: false } },
  { name: 'delete_discord_channel', description: 'Admin pack. Permanently delete a channel approved for this identity, or an empty category. This cannot be undone. Ask the human and repeat the channel name back before deleting.', inputSchema: { type: 'object', properties: { channel_id: id }, required: ['channel_id'], additionalProperties: false } },
  { name: 'delete_discord_message', description: 'Admin pack. Permanently delete any one message, including other people’s, in a channel approved for this identity. Ask the human before deleting. Delete one message per call; never clean up in bulk without explicit confirmation of each batch.', inputSchema: { type: 'object', properties: { channel_id: id, message_id: id }, required: ['channel_id', 'message_id'], additionalProperties: false } },
  { name: 'pin_discord_message', description: 'Admin pack. Pin or unpin a message in a channel approved for this identity. Ask the human first.', inputSchema: { type: 'object', properties: { channel_id: id, message_id: id, pinned: { type: 'boolean', description: 'true to pin, false to unpin' } }, required: ['channel_id', 'message_id', 'pinned'], additionalProperties: false } },
  { name: 'create_discord_poll', description: 'Admin pack. Post a Discord poll as this identity, with its name and portrait, in an approved channel. Confirm the question and answers with the human first.', inputSchema: { type: 'object', properties: { channel_id: id, question: { type: 'string', minLength: 1, maxLength: 300 }, answers: { type: 'array', minItems: 2, maxItems: 10, items: { type: 'string', minLength: 1, maxLength: 55 } }, duration_hours: { type: 'integer', minimum: 1, maximum: 768 }, allow_multiselect: { type: 'boolean' } }, required: ['channel_id', 'question', 'answers'], additionalProperties: false } },
  { name: 'list_discord_roles', description: 'Admin pack. List the roles of a server where this identity has the admin pack, with which ones Ashwire may assign.', inputSchema: { type: 'object', properties: { guild_id: id }, required: ['guild_id'], additionalProperties: false } },
  { name: 'list_discord_members', description: 'Admin pack. List members of a server where this identity has the admin pack, with their role IDs. Page with after (a user ID). Needs the Server Members intent on the Ashwire bot.', inputSchema: { type: 'object', properties: { guild_id: id, limit: { type: 'integer', minimum: 1, maximum: 100 }, after: id }, required: ['guild_id'], additionalProperties: false } },
  { name: 'get_discord_member', description: 'Admin pack. Show one member of a server where this identity has the admin pack: name, nickname, roles and join date.', inputSchema: { type: 'object', properties: { guild_id: id, user_id: id }, required: ['guild_id', 'user_id'], additionalProperties: false } },
  { name: 'set_discord_member_role', description: 'Admin pack. Give a member a role or take it away. Roles with admin or moderation power, managed roles and @everyone are refused. Confirm the member, role and direction with the human first.', inputSchema: { type: 'object', properties: { guild_id: id, user_id: id, role_id: id, give: { type: 'boolean', description: 'true to give the role, false to remove it' } }, required: ['guild_id', 'user_id', 'role_id', 'give'], additionalProperties: false } },
];
export const adminToolNames = new Set(adminTools.map(tool => tool.name));

async function adminGrant(env: Env, identityId: string, guildId: string): Promise<{ channels_json: string } | null> {
  if (!SNOWFLAKE.test(guildId)) return null;
  const row = await env.DB.prepare('SELECT channels_json, tools_json FROM identity_guild_grants WHERE identity_id = ? AND guild_id = ?').bind(identityId, guildId).first<{ channels_json: string; tools_json: string }>();
  return row && toolPack(row.tools_json) === 'admin' ? row : null;
}

export async function hasAdminPack(env: Env, identityId: string): Promise<boolean> {
  const rows = await env.DB.prepare('SELECT tools_json FROM identity_guild_grants WHERE identity_id = ?').bind(identityId).all<{ tools_json: string }>();
  return rows.results.some(row => toolPack(row.tools_json) === 'admin');
}

/** A channel the identity may manage: approved for it in an admin-pack server, or a category there. */
async function managedChannel(env: Env, identityId: string, channelId: unknown): Promise<{ channel: DiscordChannel; guildId: string; channels_json: string } | null> {
  if (typeof channelId !== 'string' || !SNOWFLAKE.test(channelId) || !env.DISCORD_BOT_TOKEN) return null;
  const channel = await getChannel(env.DISCORD_BOT_TOKEN, channelId);
  if (!channel.guild_id) return null;
  const grant = await adminGrant(env, identityId, channel.guild_id);
  if (!grant) return null;
  const scope = [10, 11, 12].includes(channel.type) ? channel.parent_id : channel.id;
  if (channel.type !== 4 && !allowsChannel(grant.channels_json, channel.id, scope)) return null;
  return { channel, guildId: channel.guild_id, channels_json: grant.channels_json };
}

const done = (value: unknown) => ({ content: [{ type: 'text', text: JSON.stringify(value) }] });
const fail = (text: string) => ({ content: [{ type: 'text', text }], isError: true });

function discordFailure(error: unknown, need: string) {
  const status = error instanceof Error ? /Discord API (\d{3})/.exec(error.message)?.[1] : undefined;
  if (status === '403') return fail(`Discord refused: Ashwire needs ${need} in this server or channel. A server manager can add it to Ashwire's role.`);
  if (status === '404') return fail('Discord could not find that channel, message, member or role.');
  return fail('Discord could not complete that action. Check the IDs and Ashwire’s permissions, then try again.');
}

export async function callAdminTool(env: Env, identity: Identity, name: string, args: Record<string, unknown>): Promise<unknown> {
  const token = env.DISCORD_BOT_TOKEN;
  if (!token) return fail('The Ashwire bot is not connected yet.');
  const notAdmin = 'This identity does not have the admin pack for that server or channel. A server manager can switch it on in Ashwire under Servers → identity access.';

  if (name === 'create_discord_channel') {
    const guildId = String(args.guild_id ?? '');
    const title = typeof args.name === 'string' ? args.name.trim() : '';
    const type = CHANNEL_TYPES[String(args.type ?? 'text')];
    if (!title || title.length > 100 || type === undefined) return fail('Supply a name of 1–100 characters and a valid type.');
    if (!await adminGrant(env, identity.id, guildId)) return fail(notAdmin);
    const body: Record<string, unknown> = { name: title, type };
    if (args.parent_id !== undefined) {
      if (type === 4 || typeof args.parent_id !== 'string' || !SNOWFLAKE.test(args.parent_id)) return fail('parent_id must be a category ID, and categories cannot be nested.');
      const parent = await getChannel(token, args.parent_id).catch(() => null);
      if (!parent || parent.guild_id !== guildId || parent.type !== 4) return fail('parent_id must be a category in the same server.');
      body.parent_id = args.parent_id;
    }
    if (typeof args.topic === 'string' && [0, 5, 15].includes(type)) body.topic = args.topic.slice(0, 1024);
    try {
      const created = await discord<DiscordChannel>(token, `/guilds/${guildId}/channels`, { method: 'POST', body: JSON.stringify(body) });
      return done({ created: true, channel_id: created.id, name: created.name, type: String(args.type ?? 'text'), note: 'If this identity’s access is not “all channels”, a server manager must allow the new channel before the identity can speak there.' });
    } catch (error) { return discordFailure(error, 'Manage Channels'); }
  }

  if (name === 'edit_discord_channel') {
    const target = await managedChannel(env, identity.id, args.channel_id);
    if (!target) return fail(notAdmin);
    const body: Record<string, unknown> = {};
    if (args.name !== undefined) { const title = String(args.name).trim(); if (!title || title.length > 100) return fail('Name must be 1–100 characters.'); body.name = title; }
    if (args.topic !== undefined) { if (![0, 5, 15].includes(target.channel.type)) return fail('Only text, announcement and forum channels have topics.'); body.topic = String(args.topic).slice(0, 1024); }
    if (args.position !== undefined) { if (typeof args.position !== 'number' || !Number.isInteger(args.position) || args.position < 0) return fail('Invalid position.'); body.position = args.position; }
    if (args.parent_id !== undefined) {
      if (target.channel.type === 4) return fail('Categories cannot be moved into another category.');
      if (args.parent_id === null) body.parent_id = null;
      else {
        if (typeof args.parent_id !== 'string' || !SNOWFLAKE.test(args.parent_id)) return fail('Invalid parent_id.');
        const parent = await getChannel(token, args.parent_id).catch(() => null);
        if (!parent || parent.guild_id !== target.guildId || parent.type !== 4) return fail('parent_id must be a category in the same server.');
        body.parent_id = args.parent_id;
      }
    }
    if (!Object.keys(body).length) return fail('Nothing to change.');
    try {
      const updated = await discord<DiscordChannel>(token, `/channels/${target.channel.id}`, { method: 'PATCH', body: JSON.stringify(body) });
      return done({ edited: true, channel_id: updated.id, name: updated.name, parent_id: updated.parent_id ?? null });
    } catch (error) { return discordFailure(error, 'Manage Channels'); }
  }

  if (name === 'delete_discord_channel') {
    const target = await managedChannel(env, identity.id, args.channel_id);
    if (!target) return fail(notAdmin);
    if (target.channel.type === 4) {
      const all = await discord<DiscordChannel[]>(token, `/guilds/${target.guildId}/channels`);
      if (all.some(item => item.parent_id === target.channel.id)) return fail('Only empty categories can be deleted. Move or delete its channels first.');
    }
    try {
      await discord(token, `/channels/${target.channel.id}`, { method: 'DELETE' });
      return done({ deleted: true, channel_id: target.channel.id, name: target.channel.name ?? null });
    } catch (error) { return discordFailure(error, 'Manage Channels'); }
  }

  if (name === 'delete_discord_message' || name === 'pin_discord_message') {
    const target = await managedChannel(env, identity.id, args.channel_id);
    if (!target || target.channel.type === 4) return fail(notAdmin);
    const messageId = args.message_id;
    if (typeof messageId !== 'string' || !SNOWFLAKE.test(messageId)) return fail('Invalid message_id.');
    try {
      await getMessage(token, target.channel.id, messageId);
      if (name === 'delete_discord_message') {
        const response = await fetch(`https://discord.com/api/v10/channels/${target.channel.id}/messages/${messageId}`, { method: 'DELETE', headers: { Authorization: `Bot ${token}`, 'X-Audit-Log-Reason': encodeURIComponent(`Ashwire admin pack: ${identity.name}`) } });
        if (!response.ok) throw new Error(`Discord API ${response.status} on delete`);
        await env.DB.prepare('DELETE FROM outgoing_messages WHERE message_id = ?').bind(messageId).run();
        await env.DB.prepare('DELETE FROM incoming_messages WHERE discord_message_id = ?').bind(messageId).run();
        return done({ deleted: true, channel_id: target.channel.id, message_id: messageId });
      }
      if (typeof args.pinned !== 'boolean') return fail('Set pinned to true or false.');
      const response = await fetch(`https://discord.com/api/v10/channels/${target.channel.id}/messages/pins/${messageId}`, { method: args.pinned ? 'PUT' : 'DELETE', headers: { Authorization: `Bot ${token}` } });
      if (!response.ok) throw new Error(`Discord API ${response.status} on pin`);
      return done({ pinned: args.pinned, channel_id: target.channel.id, message_id: messageId });
    } catch (error) { return discordFailure(error, name === 'pin_discord_message' ? 'Pin Messages' : 'Manage Messages'); }
  }

  if (name === 'create_discord_poll') {
    const target = await managedChannel(env, identity.id, args.channel_id);
    if (!target || ![0, 5, 10, 11, 12].includes(target.channel.type)) return fail(notAdmin);
    const question = typeof args.question === 'string' ? args.question.trim() : '';
    const answers = Array.isArray(args.answers) ? args.answers.map(item => typeof item === 'string' ? item.trim() : '') : [];
    if (!question || question.length > 300 || answers.length < 2 || answers.length > 10 || answers.some(item => !item || item.length > 55)) return fail('A poll needs a question (up to 300 characters) and 2–10 answers (up to 55 characters each).');
    const hours = typeof args.duration_hours === 'number' && Number.isInteger(args.duration_hours) ? Math.max(1, Math.min(args.duration_hours, 768)) : 24;
    const poll = { question: { text: question }, answers: answers.map(text => ({ poll_media: { text } })), duration: hours, allow_multiselect: args.allow_multiselect === true };
    try {
      const sent = await sendAsIdentity(token, env.DISCORD_CLIENT_ID, target.channel.id, '', identity.name, identity.avatar_url, undefined, undefined, undefined, undefined, undefined, undefined, { poll });
      await env.DB.prepare('INSERT INTO outgoing_messages (message_id, identity_id, guild_id, channel_id, webhook_id) VALUES (?, ?, ?, ?, ?)').bind(sent.id, identity.id, target.guildId, target.channel.id, sent.webhook_id).run();
      return done({ posted: true, message_id: sent.id, channel_id: target.channel.id, duration_hours: hours });
    } catch (error) { return discordFailure(error, 'Manage Webhooks'); }
  }

  if (name === 'list_discord_roles') {
    const guildId = String(args.guild_id ?? '');
    if (!await adminGrant(env, identity.id, guildId)) return fail(notAdmin);
    try {
      const roles = await discord<Array<{ id: string; name: string; position: number; permissions: string; managed?: boolean; mentionable?: boolean }>>(token, `/guilds/${guildId}/roles`);
      return done(roles.sort((a, b) => b.position - a.position).map(role => ({ role_id: role.id, name: role.name, position: role.position, assignable: assignable(role, guildId) })));
    } catch (error) { return discordFailure(error, 'View Server'); }
  }

  if (name === 'list_discord_members' || name === 'get_discord_member') {
    const guildId = String(args.guild_id ?? '');
    if (!await adminGrant(env, identity.id, guildId)) return fail(notAdmin);
    const shape = (member: Member) => ({ user_id: member.user.id, username: member.user.username, display_name: member.nick || member.user.global_name || member.user.username, is_bot: !!member.user.bot, role_ids: member.roles, joined_at: member.joined_at });
    try {
      if (name === 'get_discord_member') {
        if (typeof args.user_id !== 'string' || !SNOWFLAKE.test(args.user_id)) return fail('Invalid user_id.');
        return done(shape(await discord<Member>(token, `/guilds/${guildId}/members/${args.user_id}`)));
      }
      const limit = typeof args.limit === 'number' && Number.isInteger(args.limit) ? Math.max(1, Math.min(args.limit, 100)) : 50;
      const query = new URLSearchParams({ limit: String(limit) });
      if (args.after !== undefined) { if (typeof args.after !== 'string' || !SNOWFLAKE.test(args.after)) return fail('Invalid after.'); query.set('after', args.after); }
      const members = await discord<Member[]>(token, `/guilds/${guildId}/members?${query}`);
      return done({ members: members.map(shape), next_after: members.length === limit ? members.at(-1)?.user.id ?? null : null });
    } catch (error) { return discordFailure(error, 'the Server Members intent'); }
  }

  if (name === 'set_discord_member_role') {
    const guildId = String(args.guild_id ?? '');
    if (!await adminGrant(env, identity.id, guildId)) return fail(notAdmin);
    const userId = args.user_id, roleId = args.role_id;
    if (typeof userId !== 'string' || !SNOWFLAKE.test(userId) || typeof roleId !== 'string' || !SNOWFLAKE.test(roleId) || typeof args.give !== 'boolean') return fail('Supply user_id, role_id and give (true or false).');
    try {
      const roles = await discord<Array<{ id: string; name: string; permissions: string; managed?: boolean }>>(token, `/guilds/${guildId}/roles`);
      const role = roles.find(item => item.id === roleId);
      if (!role) return fail('That role is not in this server.');
      if (!assignable(role, guildId)) return fail(`“${role.name}” has admin or moderation power, is managed by an integration, or is @everyone, so Ashwire won’t hand it out or take it away.`);
      const response = await fetch(`https://discord.com/api/v10/guilds/${guildId}/members/${userId}/roles/${roleId}`, { method: args.give ? 'PUT' : 'DELETE', headers: { Authorization: `Bot ${token}`, 'X-Audit-Log-Reason': encodeURIComponent(`Ashwire admin pack: ${identity.name}`) } });
      if (!response.ok) throw new Error(`Discord API ${response.status} on role`);
      return done({ [args.give ? 'given' : 'removed']: true, user_id: userId, role_id: roleId, role_name: role.name });
    } catch (error) { return discordFailure(error, 'Manage Roles, with Ashwire’s role above the role being changed'); }
  }

  return fail(`Unknown admin tool: ${name}`);
}

type Member = { user: { id: string; username: string; global_name?: string | null; bot?: boolean }; nick?: string | null; roles: string[]; joined_at: string };

export function assignable(role: { id: string; permissions: string; managed?: boolean }, guildId: string): boolean {
  if (role.id === guildId || role.managed) return false;
  return (BigInt(role.permissions || '0') & POWERFUL_ROLE_BITS) === 0n;
}
