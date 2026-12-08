const API = 'https://discord.com/api/v10';
import { MAX_IMAGE_BYTES } from './images';

export interface DiscordGuild { id: string; name: string; owner_id: string }
export interface DiscordChannel { id: string; parent_id?: string; available_tags?: Array<{id: string; name: string}>; guild_id?: string; name?: string; type: number; permission_overwrites?: Array<{ id: string; type: number; allow: string; deny: string }> }
export interface DiscordRole { id: string; permissions: string }
export interface DiscordEmoji { id: string | null; name: string | null; animated?: boolean; available?: boolean; roles?: string[] }
export interface DiscordMember { roles: string[] }
export interface DiscordWebhook { id: string; token?: string; name?: string; type: number; user?: { id: string } }
export interface DiscordAttachment { id: string; filename: string; size: number; content_type?: string; url: string; description?: string }
export interface DiscordEmbed { type?: string; url?: string; image?: { url?: string; proxy_url?: string }; thumbnail?: { url?: string; proxy_url?: string }; video?: { url?: string; proxy_url?: string } }
export interface DiscordReaction { count: number; me?: boolean; emoji: { id: string | null; name: string | null; animated?: boolean } }
export interface DiscordMessage { id: string; channel_id?: string; guild_id?: string; content?: string; timestamp?: string; author?: { id: string; username: string; avatar?: string | null; bot?: boolean }; webhook_id?: string; message_reference?: { message_id?: string; channel_id?: string }; attachments: DiscordAttachment[]; embeds?: DiscordEmbed[]; reactions?: DiscordReaction[] }

export async function discord<T>(botToken: string, path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(`${API}${path}`, {
    ...init,
    headers: { Authorization: `Bot ${botToken}`, 'Content-Type': 'application/json', ...init.headers },
  });
  if (!response.ok) throw new Error(`Discord API ${response.status} on ${path.split('?')[0]}`);
  return response.json() as Promise<T>;
}

export function botGuilds(botToken: string): Promise<Array<Pick<DiscordGuild, 'id' | 'name'>>> {
  return discord(botToken, '/users/@me/guilds');
}

export function guild(botToken: string, id: string): Promise<DiscordGuild> {
  return discord(botToken, `/guilds/${id}`);
}

export function guildChannels(botToken: string, id: string): Promise<DiscordChannel[]> {
  return discord(botToken, `/guilds/${id}/channels`);
}

export function guildMember(botToken: string, guildId: string, userId: string): Promise<DiscordMember> {
  return discord(botToken, `/guilds/${guildId}/members/${userId}`);
}

export function guildRoles(botToken: string, guildId: string): Promise<DiscordRole[]> {
  return discord(botToken, `/guilds/${guildId}/roles`);
}

export function guildEmojis(botToken: string, guildId: string): Promise<DiscordEmoji[]> {
  return discord(botToken, `/guilds/${guildId}/emojis`);
}

export async function addReaction(botToken: string, channelId: string, messageId: string, emoji: string): Promise<void> {
  const response = await fetch(`${API}/channels/${channelId}/messages/${messageId}/reactions/${encodeURIComponent(emoji)}/@me`, {
    method: 'PUT', headers: { Authorization: `Bot ${botToken}` },
  });
  if (!response.ok) throw new Error(`Discord reaction ${response.status}`);
}

export function getChannel(botToken: string, id: string): Promise<DiscordChannel> {
  return discord(botToken, `/channels/${id}`);
}

export function getMessage(botToken: string, channelId: string, messageId: string): Promise<DiscordMessage> {
  return discord(botToken, `/channels/${channelId}/messages/${messageId}`);
}

export function getChannelMessages(botToken: string, channelId: string, limit: number, before?: string): Promise<DiscordMessage[]> {
  const params = new URLSearchParams({ limit: String(limit) });
  if (before) params.set('before', before);
  return discord(botToken, `/channels/${channelId}/messages?${params}`);
}

export async function searchGuildMessages(botToken: string, guildId: string, channelId: string, content: string, offset: number): Promise<{ total_results: number; messages: DiscordMessage[][]; indexing?: boolean }> {
  const params = new URLSearchParams({ channel_id: channelId, content, limit: '25', offset: String(offset) });
  const response = await fetch(`${API}/guilds/${guildId}/messages/search?${params}`, { headers: { Authorization: `Bot ${botToken}` } });
  if (response.status === 202) return { total_results: 0, messages: [], indexing: true };
  if (!response.ok) throw new Error(`Discord search ${response.status}`);
  return response.json() as Promise<{ total_results: number; messages: DiscordMessage[][] }>;
}

export function sendBotReply(botToken: string, channelId: string, messageId: string, content: string, pingAuthor: boolean): Promise<DiscordMessage> {
  return discord(botToken, `/channels/${channelId}/messages`, { method: 'POST', body: JSON.stringify({ content, message_reference: { message_id: messageId, fail_if_not_exists: true }, allowed_mentions: { parse: [], replied_user: pingAuthor } }) });
}

export async function editWebhookMessage(webhookId: string, webhookToken: string, messageId: string, content: string, attachments: Array<{ id: string; filename: string }>, threadId?: string): Promise<DiscordMessage> {
  const response = await fetch(`${API}/webhooks/${webhookId}/${webhookToken}/messages/${messageId}${threadId ? "?thread_id=" + threadId : ""}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ content, attachments, allowed_mentions: { parse: [] } }) });
  if (!response.ok) throw new Error(`Discord webhook edit ${response.status}`);
  return response.json() as Promise<DiscordMessage>;
}

export async function deleteWebhookMessage(webhookId: string, webhookToken: string, messageId: string, threadId?: string): Promise<void> {
  const response = await fetch(`${API}/webhooks/${webhookId}/${webhookToken}/messages/${messageId}${threadId ? "?thread_id=" + threadId : ""}`, { method: 'DELETE' });
  if (!response.ok) throw new Error(`Discord webhook delete ${response.status}`);
}

export async function deleteBotMessage(botToken: string, channelId: string, messageId: string): Promise<void> {
  const response = await fetch(`${API}/channels/${channelId}/messages/${messageId}`, { method: 'DELETE', headers: { Authorization: `Bot ${botToken}` } });
  if (!response.ok) throw new Error(`Discord bot message delete ${response.status}`);
}

export function editBotMessage(botToken: string, channelId: string, messageId: string, content: string): Promise<DiscordMessage> {
  return discord(botToken, `/channels/${channelId}/messages/${messageId}`, { method: 'PATCH', body: JSON.stringify({ content, allowed_mentions: { parse: [] } }) });
}

export async function channelAccess(botToken: string, guildId: string, botId: string, channels: DiscordChannel[]): Promise<Map<string, { view: boolean; webhooks: boolean; externalEmojis: boolean; createThreads: boolean; sendMessages: boolean }>> {
  const [roles, member] = await Promise.all([
    discord<DiscordRole[]>(botToken, `/guilds/${guildId}/roles`),
    discord<DiscordMember>(botToken, `/guilds/${guildId}/members/${botId}`),
  ]);
  const roleIds = new Set(member.roles);
  let base = BigInt(roles.find(role => role.id === guildId)?.permissions || '0');
  for (const role of roles) if (roleIds.has(role.id)) base |= BigInt(role.permissions);
  const administrator = 1n << 3n;
  const view = 1n << 10n;
  const externalEmojis = 1n << 18n;
  const webhooks = 1n << 29n;
  const result = new Map<string, { view: boolean; webhooks: boolean; externalEmojis: boolean; createThreads: boolean; sendMessages: boolean }>();
  for (const channel of channels) {
    let permissions = base;
    if (!(base & administrator)) {
      const overwrites = channel.permission_overwrites || [];
      const everyone = overwrites.find(item => item.type === 0 && item.id === guildId);
      if (everyone) permissions = (permissions & ~BigInt(everyone.deny)) | BigInt(everyone.allow);
      let deny = 0n, allow = 0n;
      for (const item of overwrites) if (item.type === 0 && roleIds.has(item.id)) { deny |= BigInt(item.deny); allow |= BigInt(item.allow); }
      permissions = (permissions & ~deny) | allow;
      const memberOverwrite = overwrites.find(item => item.type === 1 && item.id === botId);
      if (memberOverwrite) permissions = (permissions & ~BigInt(memberOverwrite.deny)) | BigInt(memberOverwrite.allow);
    }
    result.set(channel.id, { createThreads: !!(base & administrator) || !!(permissions & (1n << 35n)), sendMessages: !!(base & administrator) || !!(permissions & (1n << 11n)), view: !!(base & administrator) || !!(permissions & view), webhooks: !!(base & administrator) || !!(permissions & webhooks), externalEmojis: !!(base & administrator) || !!(permissions & externalEmojis) });
  }
  return result;
}

export async function createEntityRole(botToken: string, guildId: string, name: string): Promise<string> {
  const role = await discord<{ id: string }>(botToken, `/guilds/${guildId}/roles`, { method: 'POST', body: JSON.stringify({ name, mentionable: true, permissions: '0' }) });
  return role.id;
}

export function entityRoleName(name: string): string {
  return `${name} · Ashwire`;
}

export async function renameEntityRole(botToken: string, guildId: string, roleId: string, name: string): Promise<void> {
  await discord(botToken, `/guilds/${guildId}/roles/${roleId}`, { method: 'PATCH', body: JSON.stringify({ name }) });
}

export async function sendAsIdentity(botToken: string, applicationId: string, channelId: string, content: string, name: string, avatarUrl: string | null, image?: { bytes: Uint8Array; mime: string; filename: string }, pingUserId?: string, embeds?: Array<{ description: string; color: number; author?: { name: string; icon_url?: string } }>, pingRoleId?: string, forumTitle?: string, tags?: string[], extra?: { poll?: unknown }): Promise<DiscordMessage> {
  const channel = await discord<DiscordChannel>(botToken, `/channels/${channelId}`);
  const hookChannel = [10, 11, 12].includes(channel.type) ? channel.parent_id : channel.id;
  if (!hookChannel || !channel.guild_id || !(forumTitle ? channel.type === 15 : [0, 5, 10, 11, 12].includes(channel.type))) throw new Error('Only server text and announcement channels are supported');
  const hooks = await discord<DiscordWebhook[]>(botToken, `/channels/${hookChannel}/webhooks`);
  let hook = hooks.find(item => item.type === 1 && item.name === 'Ashwire' && item.user?.id === applicationId && item.token);
  if (!hook) hook = await discord<DiscordWebhook>(botToken, `/channels/${hookChannel}/webhooks`, { method: 'POST', body: JSON.stringify({ name: 'Ashwire' }) });
  if (!hook.token) throw new Error('Discord did not return an Ashwire webhook token');
  if (image && image.bytes.length > MAX_IMAGE_BYTES) throw new Error('Image exceeds Ashwire’s 10 MiB limit');
  const payload = { ...(forumTitle ? { thread_name: forumTitle, applied_tags: tags || [] } : {}), content, username: name, ...(avatarUrl ? { avatar_url: avatarUrl } : {}), allowed_mentions: { parse: [], ...(pingUserId ? { users: [pingUserId] } : {}), ...(pingRoleId ? { roles: [pingRoleId] } : {}) }, ...(embeds?.length ? { embeds } : {}), ...(image ? { attachments: [{ id: 0, filename: image.filename }] } : {}), ...(extra?.poll ? { poll: extra.poll } : {}) };
  const form = image ? new FormData() : null;
  if (form && image) {
    form.set('payload_json', JSON.stringify(payload));
    form.set('files[0]', new File([new Uint8Array(image.bytes)], image.filename, { type: image.mime }));
  }
  const response = await fetch(`${API}/webhooks/${hook.id}/${hook.token}?wait=true${[10, 11, 12].includes(channel.type) ? "&thread_id=" + channel.id : ""}`, {
    method: 'POST',
    ...(form ? { body: form } : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }),
  });
  if (!response.ok) throw new Error(`Discord webhook ${response.status}`);
  const message = await response.json() as DiscordMessage;
  if (!message.id) throw new Error('Discord did not confirm the message');
  return { id: message.id, channel_id: message.channel_id, webhook_id: hook.id, attachments: message.attachments || [] };
}

export async function identityWebhook(botToken: string, applicationId: string, channelId: string, webhookId: string): Promise<DiscordWebhook | null> {
  const channel = await getChannel(botToken, channelId);
  const hookChannel = [10, 11, 12].includes(channel.type) ? channel.parent_id : channelId;
  const hooks = await discord<DiscordWebhook[]>(botToken, `/channels/${hookChannel}/webhooks`);
  return hooks.find(item => item.id === webhookId && item.type === 1 && item.name === 'Ashwire' && item.user?.id === applicationId && !!item.token) || null;
}
