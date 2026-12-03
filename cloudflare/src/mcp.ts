import { discord, guild, type DiscordChannel, addReaction, channelAccess, deleteBotMessage, deleteWebhookMessage, editBotMessage, editWebhookMessage, getChannel, getChannelMessages, getMessage, guildChannels, guildEmojis, guildMember, identityWebhook, searchGuildMessages, sendAsIdentity, sendBotReply, type DiscordMessage } from './discord';
import { oauthToken } from './oauth';
import { allowsChannel, grantedChannels } from './access';
import { decryptMessage, encryptMessage } from './message-crypto';
import { audioExtension, decodeAudio, fetchAudio } from './audio';
import { decodeImage, discordMediaUrl, encodeImage, viewingImage, fetchImage, MAX_IMAGE_BYTES, publicImageUrl } from './images';

type Env = { DB: D1Database; DISCORD_BOT_TOKEN?: string; DISCORD_CLIENT_ID: string };
type Identity = { id: string; name: string; avatar_url: string | null; accent_color?: string | null; platform: string; owner_discord_id: string };
type Grant = { guild_id: string; name: string; channels_json: string };
type Rpc = { jsonrpc?: string; id?: string | number | null; method?: string; params?: { name?: string; arguments?: Record<string, unknown> } };

const creationTools = ['create_discord_forum', 'create_discord_thread', 'create_discord_forum_post'].map(name => ({
  name, description: ({
    create_discord_forum: 'Create a forum channel in a server owned by the human who owns this identity. Confirm the server and forum name with the human.',
    create_discord_thread: 'Create a public thread in an approved text channel. Confirm the channel and title with the human.',
    create_discord_forum_post: 'Start a discussion in an approved forum with the identity name and portrait. Confirm the forum, title and opening message with the human.'
  } as Record<string,string>)[name],
  inputSchema: { type: 'object', properties: {
    name: { type: 'string', minLength: 1, maxLength: 100 },
    ...(name === 'create_discord_forum' ? { guild_id: { type: 'string' } } : { channel_id: { type: 'string' } }),
    ...(name === 'create_discord_forum_post' ? { content: { type: 'string', maxLength: 2000 }, tag_ids: { type: 'array', maxItems: 5, items: { type: 'string' } } } : {})
  }, required: ['name', name === 'create_discord_forum' ? 'guild_id' : 'channel_id', ...(name === 'create_discord_forum_post' ? ['content'] : [])], additionalProperties: false }
}));
const tools = [
  { name: 'list_archived_discord_threads', description: 'List older public threads or forum posts for one approved parent. For private threads use joined_private. Supply next_before to continue.', inputSchema: {type:'object', properties:{channel_id:{type:'string'},joined_private:{type:'boolean'},before:{type:'string'}},required:['channel_id'],additionalProperties:false} },
  ...creationTools,
  { name: 'get_identity', description: 'Show the Ashwire identity connected to this MCP client.', inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
  { name: 'list_discord_channels', description: 'List approved channels, active threads, and individual forum posts. Read each thread using its channel_id. For older posts use list_archived_discord_threads. Includes the identity roles mentionable in each channel. Use a listed role_id with ping_role_id to notify an identity; use a message author_id with ping_user_id to notify a person. Call this before sending.', inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
  { name: 'get_discord_messages', description: 'Read Discord messages. Supply channel_id to fetch live channel history, including older posts, images, GIF previews, and this identity’s own posts. Use before_message_id to page backward. Without channel_id, read the 15-minute incoming feed with after_cursor. For actual pixels call get_discord_image with channel_id, message_id and an attachment_id or image_index returned here.', inputSchema: { type: 'object', properties: { channel_id: { type: 'string', description: 'Approved channel ID for live Discord history' }, before_message_id: { type: 'string', description: 'Page to older messages before this message ID' }, after_cursor: { type: 'integer', minimum: 0, description: 'Cursor for the short-lived incoming feed when channel_id is omitted' }, limit: { type: 'integer', minimum: 1, maximum: 50 }, addressed_only: { type: 'boolean', description: 'Incoming feed only: messages addressed to this identity' } }, additionalProperties: false } },
  { name: 'search_discord_messages', description: 'Search text in one approved Discord channel. Returns matches with message IDs for replies and image retrieval. Results are paged with offset; Discord may still be indexing old posts.', inputSchema: { type: 'object', properties: { channel_id: { type: 'string' }, query: { type: 'string', description: 'Words to find, up to 1024 characters' }, offset: { type: 'integer', minimum: 0, maximum: 9975 } }, required: ['channel_id', 'query'], additionalProperties: false } },
  { name: 'get_discord_image', description: 'See the actual pixels of a Discord image or GIF. For channel history, pass channel_id and message_id plus attachment_id or image_index from get_discord_messages. A GIF embed may provide a still preview rather than its full animation. Channel and identity permissions are checked again. For the short-lived incoming feed, channel_id can be omitted when using an attachment_id.', inputSchema: { type: 'object', properties: { channel_id: { type: 'string' }, message_id: { type: 'string' }, attachment_id: { type: 'string' }, image_index: { type: 'integer', minimum: 0 } }, required: ['message_id'], additionalProperties: false } },
  { name: 'find_discord_media', description: 'Find images, GIFs and Klipy links in older Discord channel history without paging manually. Scans up to 300 messages per call. Discord-hosted images have selectors for get_discord_image; external_media_links are links, not viewable pixels. Use before_message_id to continue farther back.', inputSchema: { type: 'object', properties: { channel_id: { type: 'string', description: 'Approved Discord channel ID' }, before_message_id: { type: 'string', description: 'Continue before this message ID' }, scan_limit: { type: 'integer', minimum: 1, maximum: 300 } }, required: ['channel_id'], additionalProperties: false } },
  { name: 'list_discord_emojis', description: 'Discover custom emoji from all servers approved for this identity, or filter with guild_id. Pass a target channel_id to see whether external emoji are allowed there. Use reaction_code for reactions or mention_code in a normal message. Discord controls whether an external emoji renders in the destination.', inputSchema: { type: 'object', properties: { guild_id: { type: 'string', description: 'Optional source server ID from list_discord_channels; omit to search every approved server' }, channel_id: { type: 'string', description: 'Optional approved destination channel to check external emoji permission' } }, additionalProperties: false } },
  { name: 'add_discord_reaction', description: 'React to a message in an approved channel with a Unicode emoji or reaction_code from list_discord_emojis. The reaction appears under the shared Ashwire bot account, even when initiated by this identity. Ask the user before reacting.', inputSchema: { type: 'object', properties: { channel_id: { type: 'string' }, message_id: { type: 'string' }, emoji: { type: 'string', description: 'Unicode emoji or exact reaction_code such as name:123456789012345678' } }, required: ['channel_id', 'message_id', 'emoji'], additionalProperties: false } },
  { name: 'get_discord_reactions', description: 'See the current emoji reactions and counts on any message in a channel approved for this identity. This reads live Discord state, including reactions added after the message was first read.', inputSchema: { type: 'object', properties: { channel_id: { type: 'string' }, message_id: { type: 'string' } }, required: ['channel_id', 'message_id'], additionalProperties: false } },
  { name: 'send_discord_message', description: 'Send one Discord message as this identity. Write in your own voice and use blank lines between thoughts; Discord Markdown, line breaks, code blocks, and custom emoji markup pass through. Set ping_user_id to notify one human, or ping_role_id to notify one approved identity role from list_discord_channels. Without these, mentions do not ping. To answer a specific post while keeping this identity’s name and portrait, use reply_discord_message. Each post is limited to 2000 characters. Ask the user before sending or pinging.', inputSchema: { type: 'object', properties: { channel_id: { type: 'string', description: 'Discord channel ID from list_discord_channels' }, content: { type: 'string', description: 'Discord message text with Markdown and line breaks; use blank lines between paragraphs; max 2000 characters per post' }, ping_user_id: { type: 'string', description: 'Optional Discord user ID from message author_id; Ashwire prepends the mention and notifies this user' }, ping_role_id: { type: 'string', description: 'Optional identity role ID from list_discord_channels; Ashwire prepends a notifying role mention' } }, required: ['channel_id', 'content'], additionalProperties: false } },
  { name: 'reply_discord_message', description: 'Reply as this identity with its own Discord posting name and portrait. Write in your own voice with blank lines between thoughts; Markdown and explicit line breaks are preserved. A compact quoted card links to the original message; no raw URL is printed. Discord webhooks cannot create a native threaded reply; use native_reply_discord_message only if appearing as the shared Ashwire bot is acceptable. Set ping_author true to notify the original human author, or ping_role_id to notify an approved identity role. Ask the user before sending.', inputSchema: { type: 'object', properties: { channel_id: { type: 'string' }, message_id: { type: 'string' }, content: { type: 'string', description: 'Reply text with Markdown and blank lines between paragraphs, up to 2000 characters' }, ping_author: { type: 'boolean', description: 'Notify the original human author, default false' }, ping_role_id: { type: 'string', description: 'Optional identity role ID from list_discord_channels' } }, required: ['channel_id', 'message_id', 'content'], additionalProperties: false } },
  { name: 'native_reply_discord_message', description: 'Create a true native Discord reply. Discord displays the shared Ashwire bot as author, with this identity named in the text. Use only when that bot attribution is acceptable. ping_author optionally notifies the original human author. Ask the user before sending.', inputSchema: { type: 'object', properties: { channel_id: { type: 'string' }, message_id: { type: 'string' }, content: { type: 'string' }, ping_author: { type: 'boolean' } }, required: ['channel_id', 'message_id', 'content'], additionalProperties: false } },
  { name: 'edit_own_discord_message', description: 'Edit the text of a post sent by this Ashwire identity. Only this identity’s recorded posts can be edited. Existing image attachments remain. Ask the user before editing.', inputSchema: { type: 'object', properties: { channel_id: { type: 'string' }, message_id: { type: 'string' }, content: { type: 'string', description: 'Replacement text, up to 2000 characters including the identity label on native replies' } }, required: ['channel_id', 'message_id', 'content'], additionalProperties: false } },
  { name: 'delete_own_discord_message', description: 'Permanently delete a post sent by this Ashwire identity. Only this identity’s recorded posts can be deleted. Ask the user before deleting.', inputSchema: { type: 'object', properties: { channel_id: { type: 'string' }, message_id: { type: 'string' } }, required: ['channel_id', 'message_id'], additionalProperties: false } },
  { name: 'send_discord_image', description: 'Upload and post a PNG, JPEG, WebP, or GIF image to an approved Discord channel as this identity. For an image made or attached in ChatGPT, pass that exact image as image_file. Other MCP clients may provide a public image_url or image_base64. Optional ping_user_id or ping_role_id prepends a notifying @mention to the caption. Ask the user before sending or pinging.', inputSchema: { type: 'object', properties: { channel_id: { type: 'string', description: 'Discord channel ID from list_discord_channels' }, image_file: { type: 'object', description: 'The exact image file from this ChatGPT conversation, including a freshly generated image', properties: { download_url: { type: 'string' }, file_id: { type: 'string' }, mime_type: { type: 'string' }, file_name: { type: 'string' } }, required: ['download_url', 'file_id'], additionalProperties: false }, image_url: { type: 'string', description: 'Public HTTPS URL for the image' }, image_base64: { type: 'string', description: 'Base64-encoded image bytes, optionally with a data URI prefix' }, filename: { type: 'string', description: 'Optional attachment filename' }, content: { type: 'string', description: 'Optional caption, up to 2000 characters' }, ping_user_id: { type: 'string', description: 'Optional Discord user ID to mention and notify in the caption' }, ping_role_id: { type: 'string', description: 'Optional identity role ID from list_discord_channels to notify in the caption' } }, required: ['channel_id'], additionalProperties: false }, _meta: { 'openai/fileParams': ['image_file'] } },
  { name: 'send_discord_audio', description: 'Post an audio clip (MP3, OGG, WAV, M4A, FLAC or WebM, up to 10 MiB) to an approved Discord channel as this identity, with its own name and portrait. Discord shows it with an inline player. Use it for voice notes, for example speech generated in this identity’s own voice. For a file from this ChatGPT conversation, pass it as audio_file; other MCP clients may provide a public audio_url or audio_base64. Optional caption and ping. Ask the user before sending or pinging.', inputSchema: { type: 'object', properties: { channel_id: { type: 'string', description: 'Discord channel ID from list_discord_channels' }, audio_file: { type: 'object', description: 'The exact audio file from this ChatGPT conversation', properties: { download_url: { type: 'string' }, file_id: { type: 'string' }, mime_type: { type: 'string' }, file_name: { type: 'string' } }, required: ['download_url', 'file_id'], additionalProperties: false }, audio_url: { type: 'string', description: 'Public HTTPS URL for the audio file' }, audio_base64: { type: 'string', description: 'Base64-encoded audio bytes, optionally with a data URI prefix' }, filename: { type: 'string', description: 'Optional attachment filename, e.g. purr.mp3' }, content: { type: 'string', description: 'Optional caption, up to 2000 characters' }, ping_user_id: { type: 'string', description: 'Optional Discord user ID to mention and notify in the caption' }, ping_role_id: { type: 'string', description: 'Optional identity role ID from list_discord_channels to notify in the caption' } }, required: ['channel_id'], additionalProperties: false }, _meta: { 'openai/fileParams': ['audio_file'] } },
];

const rpc = (id: string | number | null, result: unknown, status = 200) => Response.json({ jsonrpc: '2.0', id, result }, { status, headers: { 'Cache-Control': 'no-store' } });
const rpcError = (id: string | number | null, code: number, message: string, status = 200) => Response.json({ jsonrpc: '2.0', id, error: { code, message } }, { status, headers: { 'Cache-Control': 'no-store' } });
const result = (value: unknown, isError = false) => ({ content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }], ...(isError ? { isError: true } : {}) });

// Only soften long, unformatted prose. Explicit paragraphs, lists and code are the author's layout.
export function formatOutgoingProse(content: string): string {
  if (content.length < 320 || /[\r\n`]/.test(content) || /^\s*(?:[-*+] |\d+[.)] |> |#{1,6} )/m.test(content)) return content;
  const sentences = content.split(/(?<=[.!?])\s+(?=[A-Z“"'*@<])/u);
  if (sentences.length < 2) return content;
  const paragraphs: string[] = [];
  let current = '';
  for (const sentence of sentences) {
    current = current ? `${current} ${sentence}` : sentence;
    if (current.length >= 220) { paragraphs.push(current); current = ''; }
  }
  if (current) paragraphs.push(current);
  return paragraphs.length > 1 ? paragraphs.join('\n\n') : content;
}

function messageImages(message: DiscordMessage): Array<{ image_index: number; kind: 'attachment' | 'embed'; attachment_id?: string; filename?: string; content_type?: string; animated?: boolean; preview_only?: boolean; url: string }> {
  const images: ReturnType<typeof messageImages> = [];
  for (const attachment of message.attachments || []) {
    if (!attachment.content_type?.startsWith('image/') && !/\.(?:png|jpe?g|webp|gif)(?:$|\?)/i.test(attachment.filename)) continue;
    images.push({ image_index: images.length, kind: 'attachment', attachment_id: attachment.id, filename: attachment.filename, content_type: attachment.content_type, animated: attachment.content_type === 'image/gif' || /\.gif$/i.test(attachment.filename), url: attachment.url });
  }
  for (const embed of message.embeds || []) {
    const originalGif = [embed.url, embed.image?.url, embed.thumbnail?.url].find(url => url && /\.gif(?:$|\?)/i.test(url));
    const url = originalGif || embed.image?.proxy_url || embed.image?.url || embed.thumbnail?.proxy_url || embed.thumbnail?.url;
    if (!url) continue;
    try { discordMediaUrl(url); } catch { continue; }
    images.push({ image_index: images.length, kind: 'embed', animated: embed.type === 'gifv' || !!originalGif, preview_only: embed.type === 'gifv' && !originalGif, url });
  }
  return images;
}

function externalMediaLinks(content: string): string[] {
  const links = content.match(/https:\/\/[^\s<>]+/g) || [];
  return links.filter(link => {
    try { return ['klipy.com', 'www.klipy.com'].includes(new URL(link).hostname.toLowerCase()); } catch { return false; }
  });
}

function messageReactions(message: DiscordMessage): Array<{ emoji: string; count: number; ashwire_reacted: boolean; animated: boolean }> {
  return (message.reactions || []).filter(reaction => reaction.emoji?.name).map(reaction => ({
    emoji: reaction.emoji.id ? `${reaction.emoji.name}:${reaction.emoji.id}` : reaction.emoji.name!,
    count: reaction.count,
    ashwire_reacted: !!reaction.me,
    animated: !!reaction.emoji.animated,
  }));
}

async function approvedChannel(env: Env, identityId: string, channelId: string): Promise<{ guild_id: string; grantChannelId: string } | null> {
  if (!env.DISCORD_BOT_TOKEN || !/^\d{17,20}$/.test(channelId)) return null;
  const channel = await getChannel(env.DISCORD_BOT_TOKEN, channelId);
  if (!channel.guild_id || ![0, 5, 10, 11, 12, 15, 16].includes(channel.type)) return null;
  const grant = await env.DB.prepare('SELECT channels_json FROM identity_guild_grants WHERE identity_id = ? AND guild_id = ?').bind(identityId, channel.guild_id).first<{ channels_json: string }>();
  const grantChannelId = [10, 11, 12].includes(channel.type) ? channel.parent_id : channelId;
  return grantChannelId && grant && allowsChannel(grant.channels_json, channelId, grantChannelId) ? { guild_id: channel.guild_id, grantChannelId } : null;
}

async function grants(env: Env, identityId: string): Promise<Grant[]> {
  const rows = await env.DB.prepare('SELECT g.guild_id, guilds.name, g.channels_json FROM identity_guild_grants g JOIN guilds ON guilds.id = g.guild_id WHERE g.identity_id = ?').bind(identityId).all<Grant>();
  return rows.results;
}

async function approvedRolePing(env: Env, guildId: string, channelId: string, parentId: string, roleId: string): Promise<boolean> {
  const row = await env.DB.prepare('SELECT channels_json FROM identity_guild_grants WHERE guild_id = ? AND role_id = ?').bind(guildId, roleId).first<{ channels_json: string }>();
  return !!row && allowsChannel(row.channels_json, channelId, parentId);
}

export async function callTool(env: Env, identity: Identity, name: string, args: Record<string, unknown>): Promise<unknown> {
  if (creationTools.some(tool => tool.name === name)) {
    const token = env.DISCORD_BOT_TOKEN;
    const title = typeof args.name === 'string' ? args.name.trim() : '';
    const id = name === 'create_discord_forum' ? args.guild_id : args.channel_id;
    if (!token || !title || title.length > 100 || typeof id !== 'string' || !/^\d{17,20}$/.test(id)) return result('Check the destination and title.', true);
    if (name === 'create_discord_forum') {
      if (!(await grants(env, identity.id)).some(grant => grant.guild_id === id) || (await guild(token, id)).owner_id !== identity.owner_discord_id) return result('Creating a forum channel requires the server owner and an approved identity.', true);
      return result(await discord(token, '/guilds/' + id + '/channels', { method: 'POST', body: JSON.stringify({name: title, type: 15}) }));
    }
    if (!await approvedChannel(env, identity.id, id)) return result('This destination is not approved.', true);
    const parent = await getChannel(token, id);
    const server = await guild(token, parent.guild_id!);
    if (server.owner_id !== identity.owner_discord_id) {
      const access = (await channelAccess(token, server.id, identity.owner_discord_id, [parent])).get(id);
      if (!access?.view || !access.sendMessages || (name === 'create_discord_thread' && !access.createThreads)) return result('The identity owner needs permission to create this discussion in Discord.', true);
    }
    if (name === 'create_discord_thread') {
      if (parent.type !== 0) return result('Choose a regular text channel.', true);
      return result(await discord(token, '/channels/' + id + '/threads', { method: 'POST', body: JSON.stringify({name: title, type: 11}) }));
    }
    if (parent.type !== 15 || typeof args.content !== 'string' || !args.content.trim() || args.content.length > 2000) return result('Choose a forum and supply an opening message of 1–2000 characters.', true);
    const tags = args.tag_ids ?? [];
    if (!Array.isArray(tags) || tags.length > 5 || tags.some(tag => typeof tag !== 'string' || !/^\d{17,20}$/.test(tag))) return result('Invalid forum tags.', true);
    const sent = await sendAsIdentity(token, env.DISCORD_CLIENT_ID, id, args.content, identity.name, identity.avatar_url, undefined, undefined, undefined, undefined, title, tags);
    await env.DB.prepare('INSERT INTO outgoing_messages (message_id, identity_id, guild_id, channel_id, webhook_id) VALUES (?, ?, ?, ?, ?)').bind(sent.id, identity.id, parent.guild_id, sent.channel_id, sent.webhook_id).run();
    return result({ message_id: sent.id, thread_id: sent.channel_id });
  }
  if (name === 'get_identity') return result({ name: identity.name, avatar_url: identity.avatar_url, platform: identity.platform });
  if (name === 'list_archived_discord_threads') {
    const id = args.channel_id;
    const token = env.DISCORD_BOT_TOKEN;
    if (!token || typeof id !== 'string' || !await approvedChannel(env, identity.id, id)) return result('Choose an approved parent channel.', true);
    const parent = await getChannel(token, id);
    if (![0,5,15,16].includes(parent.type)) return result('Choose the parent channel or forum.', true);
    const joined = args.joined_private === true;
    const query = new URLSearchParams({limit:'50'});
    if (typeof args.before === 'string') query.set('before', args.before);
    const path = joined ? '/users/@me/threads/archived/private' : '/threads/archived/public';
    const page = await discord<{threads: Array<DiscordChannel & {thread_metadata:{archive_timestamp:string}}>; has_more:boolean}>(token, '/channels/' + id + path + '?' + query);
    const last = page.threads.at(-1);
    const policy = (await grants(env, identity.id)).find(g => g.guild_id === parent.guild_id);
    return result({threads: page.threads.filter(t => policy && allowsChannel(policy.channels_json, t.id, id)).map(t => ({channel_id:t.id,parent_id:id,channel_name:t.name,channel_type:t.type})), next_before:page.has_more && last ? (joined ? last.id : last.thread_metadata.archive_timestamp) : null});
  }
  if (name === 'list_discord_channels') {
    const approved = await grants(env, identity.id);
    if (!env.DISCORD_BOT_TOKEN) return result('The Ashwire bot is not connected yet.', true);
    const channels: Array<{ channel_type: number; parent_id?: string; available_tags?: unknown; guild_id: string; guild_name: string; channel_id: string; channel_name: string; mentionable_identities: Array<{ name: string; role_id: string }> }> = [];
    for (const grant of approved) {
      const allowed = grantedChannels(grant.channels_json);
      if (!allowed.length) continue;
      const roles = await env.DB.prepare('SELECT i.name, g.role_id, g.channels_json FROM identity_guild_grants g JOIN identities i ON i.id = g.identity_id WHERE g.guild_id = ? AND g.role_id IS NOT NULL').bind(grant.guild_id).all<{ name: string; role_id: string; channels_json: string }>();
      let available: DiscordChannel[];
      let visible: Awaited<ReturnType<typeof channelAccess>>;
      try {
        available = await guildChannels(env.DISCORD_BOT_TOKEN, grant.guild_id);
        visible = await channelAccess(env.DISCORD_BOT_TOKEN, grant.guild_id, env.DISCORD_CLIENT_ID, available);
      } catch { continue; }
      const active = await discord<{ threads: DiscordChannel[] }>(env.DISCORD_BOT_TOKEN, '/guilds/' + grant.guild_id + '/threads/active').catch(() => ({threads: []}));
      for (const channel of [...available, ...active.threads]) {
        const scope = [10,11,12].includes(channel.type) ? channel.parent_id : channel.id;
        if (!scope || !visible.get(scope)?.view || ![0,5,10,11,12,15,16].includes(channel.type) || !allowsChannel(grant.channels_json, channel.id, scope)) continue;
        channels.push({ channel_type: channel.type, parent_id: channel.parent_id, available_tags: channel.available_tags, guild_id: grant.guild_id, guild_name: grant.name, channel_id: channel.id, channel_name: channel.name || channel.id, mentionable_identities: roles.results.filter(role => allowsChannel(role.channels_json, channel.id, scope)).map(({ name, role_id }) => ({ name, role_id })) });
      }
    }
    return result(channels);
  }
  if (name === 'get_discord_messages') {
    if (typeof args.channel_id === 'string') {
      const channelId = args.channel_id;
      if (!env.DISCORD_BOT_TOKEN) return result('The Ashwire bot is not connected yet.', true);
      if (!await approvedChannel(env, identity.id, channelId)) return result('This identity is not approved for that channel, or Ashwire cannot view it.', true);
      const before = args.before_message_id;
      if (before !== undefined && (typeof before !== 'string' || !/^\d{17,20}$/.test(before))) return result('Invalid before_message_id.', true);
      const limit = typeof args.limit === 'number' && Number.isInteger(args.limit) ? Math.max(1, Math.min(args.limit, 50)) : 25;
      const history = await getChannelMessages(env.DISCORD_BOT_TOKEN, channelId, limit, before as string | undefined);
      return result({ source: 'discord_channel_history', channel_id: channelId, messages: history.map(message => ({ discord_message_id: message.id, channel_id: channelId, author_id: message.author?.id, author_name: message.author?.username, content: message.content || '', timestamp: message.timestamp, is_bot: !!message.author?.bot, webhook_id: message.webhook_id || null, reply_to_message_id: message.message_reference?.message_id || null, attachments: (message.attachments || []).map(({ id, filename, size, content_type, description }) => ({ id, filename, size, content_type, description })), images: messageImages(message).map(({ url: _url, ...image }) => image), external_media_links: externalMediaLinks(message.content || ''), reactions: messageReactions(message) })), next_before_message_id: history.at(-1)?.id || null });
    }
    const cursor = typeof args.after_cursor === 'number' && Number.isSafeInteger(args.after_cursor) && args.after_cursor >= 0 ? args.after_cursor : 0;
    const limit = typeof args.limit === 'number' && Number.isInteger(args.limit) ? Math.max(1, Math.min(args.limit, 50)) : 25;
    const rows = await env.DB.prepare("SELECT seq, discord_message_id, guild_id, channel_id, author_id, author_name, content, received_at, addressed, attachments_json FROM incoming_messages WHERE identity_id = ? AND seq > ? AND received_at >= datetime('now', '-15 minutes') AND (? = 0 OR addressed = 1) ORDER BY seq ASC LIMIT ?").bind(identity.id, cursor, args.addressed_only === true ? 1 : 0, limit).all<{ seq: number; discord_message_id: string; guild_id: string; channel_id: string; author_id: string; author_name: string; content: string; received_at: string; addressed: number; attachments_json: string }>();
    if (!env.DISCORD_BOT_TOKEN) return result('The Ashwire bot is not connected yet.', true);
    const visible = new Map<string, boolean>();
    const messages = [];
    for (const row of rows.results) {
      if (!visible.has(row.channel_id)) {
        try { const scope = await approvedChannel(env, identity.id, row.channel_id); visible.set(row.channel_id, scope?.guild_id === row.guild_id); }
        catch { visible.set(row.channel_id, false); }
      }
      if (visible.get(row.channel_id)) {
        try {
          const attachments = row.attachments_json === '[]' ? [] : JSON.parse(await decryptMessage(env.DISCORD_BOT_TOKEN, identity.id, row.attachments_json));
          const { attachments_json: _encryptedAttachments, ...message } = row;
          messages.push({ ...message, content: await decryptMessage(env.DISCORD_BOT_TOKEN, identity.id, row.content), attachments, addressed: !!row.addressed });
        } catch {
          const { attachments_json: _encryptedAttachments, ...message } = row;
          messages.push({ ...message, content: '[message unavailable]', attachments: [], addressed: !!row.addressed });
        }
      }
    }
    return result({ messages, next_cursor: rows.results.at(-1)?.seq ?? cursor });
  }
  if (name === 'search_discord_messages') {
    const channelId = args.channel_id;
    const query = args.query;
    const offset = args.offset === undefined ? 0 : args.offset;
    if (typeof channelId !== 'string' || typeof query !== 'string' || !query.trim() || query.length > 1024 || typeof offset !== 'number' || !Number.isInteger(offset) || offset < 0 || offset > 9975) return result('Invalid channel, search text, or offset.', true);
    if (!env.DISCORD_BOT_TOKEN) return result('The Ashwire bot is not connected yet.', true);
    const channel = await approvedChannel(env, identity.id, channelId);
    if (!channel) return result('This identity is not approved for that channel, or Ashwire cannot view it.', true);
    const found = await searchGuildMessages(env.DISCORD_BOT_TOKEN, channel.guild_id, channelId, query, offset);
    if (found.indexing) return result({ channel_id: channelId, indexing: true, next_step: 'Discord is indexing this server. Retry later.' });
    const messages = found.messages.flat().filter(message => message.channel_id === channelId).map(message => ({ discord_message_id: message.id, channel_id: channelId, author_id: message.author?.id, author_name: message.author?.username, content: message.content || '', timestamp: message.timestamp, reply_to_message_id: message.message_reference?.message_id || null, attachments: (message.attachments || []).map(({ id, filename, size, content_type, description }) => ({ id, filename, size, content_type, description })), images: messageImages(message).map(({ url: _url, ...image }) => image) }));
    return result({ channel_id: channelId, query, total_results: found.total_results, messages, next_offset: messages.length ? offset + 25 : null });
  }
  if (name === 'find_discord_media') {
    const channelId = args.channel_id;
    const before = args.before_message_id;
    if (typeof channelId !== 'string' || (before !== undefined && (typeof before !== 'string' || !/^\d{17,20}$/.test(before)))) return result('Invalid channel or before_message_id.', true);
    if (!env.DISCORD_BOT_TOKEN || !await approvedChannel(env, identity.id, channelId)) return result('This identity is not approved for that channel, or Ashwire cannot view it.', true);
    const scanLimit = typeof args.scan_limit === 'number' && Number.isInteger(args.scan_limit) ? Math.max(1, Math.min(args.scan_limit, 300)) : 150;
    const matches: Array<{ discord_message_id: string; channel_id: string; timestamp?: string; author_name?: string; content: string; images: Array<Omit<ReturnType<typeof messageImages>[number], 'url'>>; external_media_links: string[] }> = [];
    let scanned = 0;
    let cursor = before as string | undefined;
    while (scanned < scanLimit) {
      const batch = await getChannelMessages(env.DISCORD_BOT_TOKEN, channelId, Math.min(100, scanLimit - scanned), cursor);
      if (!batch.length) break;
      scanned += batch.length;
      cursor = batch.at(-1)?.id;
      for (const message of batch) {
        const images = messageImages(message).map(({ url: _url, ...image }) => image);
        const links = externalMediaLinks(message.content || '');
        if (images.length || links.length) matches.push({ discord_message_id: message.id, channel_id: channelId, timestamp: message.timestamp, author_name: message.author?.username, content: (message.content || '').slice(0, 500), images, external_media_links: links });
      }
      if (batch.length < Math.min(100, scanLimit - scanned + batch.length)) break;
    }
    return result({ channel_id: channelId, scanned, matches, next_before_message_id: cursor || null });
  }
  if (name === 'list_discord_emojis') {
    const guildId = args.guild_id;
    const channelId = args.channel_id;
    if (guildId !== undefined && (typeof guildId !== 'string' || !/^\d{17,20}$/.test(guildId))) return result('Invalid source server ID.', true);
    if (channelId !== undefined && (typeof channelId !== 'string' || !/^\d{17,20}$/.test(channelId))) return result('Invalid target channel ID.', true);
    if (!env.DISCORD_BOT_TOKEN) return result('The Ashwire bot is not connected yet.', true);
    const approved = typeof channelId === 'string' ? await approvedChannel(env, identity.id, channelId) : null;
    if (typeof channelId === 'string' && !approved) return result('This identity is not approved for the target channel.', true);
    const target = typeof channelId === 'string' ? await getChannel(env.DISCORD_BOT_TOKEN, channelId) : null;
    const externalAllowed = target?.guild_id ? (await channelAccess(env.DISCORD_BOT_TOKEN, target.guild_id, env.DISCORD_CLIENT_ID, [target])).get(channelId as string)?.externalEmojis || false : null;
    const sources = (await grants(env, identity.id)).filter(source => guildId === undefined || source.guild_id === guildId);
    const accessible = sources.filter(source => grantedChannels(source.channels_json).length);
    if (typeof guildId === 'string' && !accessible.length) return result('This identity is not approved for that server.', true);
    const groups = await Promise.all(accessible.map(async source => {
      try {
        const [emojis, bot] = await Promise.all([guildEmojis(env.DISCORD_BOT_TOKEN!, source.guild_id), guildMember(env.DISCORD_BOT_TOKEN!, source.guild_id, env.DISCORD_CLIENT_ID)]);
        const roles = new Set(bot.roles);
        return emojis.filter(emoji => emoji.id && emoji.name && emoji.available !== false && (!emoji.roles?.length || emoji.roles.some(role => roles.has(role)))).map(emoji => ({ source_guild_id: source.guild_id, source_guild_name: source.name, id: emoji.id, name: emoji.name, animated: !!emoji.animated, reaction_code: `${emoji.name}:${emoji.id}`, mention_code: `<${emoji.animated ? 'a' : ''}:${emoji.name}:${emoji.id}>`, usable_in_target: target ? source.guild_id === target.guild_id || !!externalAllowed : null }));
      } catch { return []; }
    }));
    return result({ guild_id: typeof guildId === 'string' ? guildId : null, target_channel_id: typeof channelId === 'string' ? channelId : null, external_emojis_allowed: externalAllowed, emojis: groups.flat() });
  }
  if (name === 'add_discord_reaction') {
    const channelId = args.channel_id;
    const messageId = args.message_id;
    const emoji = args.emoji;
    if (typeof channelId !== 'string' || typeof messageId !== 'string' || !/^\d{17,20}$/.test(messageId) || typeof emoji !== 'string' || !emoji || emoji.length > 64) return result('Invalid channel, message, or emoji.', true);
    if (!env.DISCORD_BOT_TOKEN) return result('The Ashwire bot is not connected yet.', true);
    const channel = await approvedChannel(env, identity.id, channelId);
    if (!channel) return result('This identity is not approved for that channel, or Ashwire cannot view it.', true);
    const custom = /^([A-Za-z0-9_]{2,32}):(\d{17,20})$/.exec(emoji);
    if (custom) {
      const allowedSources = (await grants(env, identity.id)).filter(source => grantedChannels(source.channels_json).length);
      let selected: Awaited<ReturnType<typeof guildEmojis>>[number] | undefined;
      let sourceGuildId: string | undefined;
      for (const source of allowedSources) {
        try {
          const emojis = await guildEmojis(env.DISCORD_BOT_TOKEN, source.guild_id);
          selected = emojis.find(item => item.id === custom[2] && item.name === custom[1] && item.available !== false);
          if (selected) { sourceGuildId = source.guild_id; break; }
        } catch { /* Bot access to a previously approved source can change. */ }
      }
      if (!selected || !sourceGuildId) return result('That custom emoji is not available in a server approved for this identity. Use list_discord_emojis.', true);
      if (selected.roles?.length) {
        const bot = await guildMember(env.DISCORD_BOT_TOKEN, sourceGuildId, env.DISCORD_CLIENT_ID);
        if (!selected.roles.some(role => bot.roles.includes(role))) return result('Ashwire does not have the role required for that emoji.', true);
      }
      if (sourceGuildId !== channel.guild_id) {
        const target = await getChannel(env.DISCORD_BOT_TOKEN, channelId);
        const permissions = await channelAccess(env.DISCORD_BOT_TOKEN, channel.guild_id, env.DISCORD_CLIENT_ID, [target]);
        if (!permissions.get(channelId)?.externalEmojis) return result('Ashwire needs Use External Emoji in the target channel to react with emoji from another server.', true);
      }
    } else if (/[:<>\x00-\x1f\x7f]/.test(emoji) || !/[^\x00-\x7f]/.test(emoji)) return result('Use a Unicode emoji or a reaction_code from list_discord_emojis.', true);
    await getMessage(env.DISCORD_BOT_TOKEN, channelId, messageId);
    await addReaction(env.DISCORD_BOT_TOKEN, channelId, messageId, emoji);
    return result({ reacted: true, channel_id: channelId, message_id: messageId, emoji, displayed_as: 'Ashwire bot' });
  }
  if (name === 'get_discord_reactions') {
    const channelId = args.channel_id;
    const messageId = args.message_id;
    if (typeof channelId !== 'string' || typeof messageId !== 'string' || !/^\d{17,20}$/.test(messageId)) return result('Invalid channel or message ID.', true);
    if (!env.DISCORD_BOT_TOKEN || !await approvedChannel(env, identity.id, channelId)) return result('This identity is not approved for that channel, or Ashwire cannot view it.', true);
    const message = await getMessage(env.DISCORD_BOT_TOKEN, channelId, messageId);
    return result({ channel_id: channelId, message_id: messageId, reactions: messageReactions(message) });
  }
  if (name === 'get_discord_image') {
    const messageId = args.message_id;
    const attachmentId = args.attachment_id;
    const imageIndex = args.image_index;
    if (typeof messageId !== 'string' || !/^\d{17,20}$/.test(messageId) || (attachmentId !== undefined && (typeof attachmentId !== 'string' || !/^\d{17,20}$/.test(attachmentId))) || (imageIndex !== undefined && (typeof imageIndex !== 'number' || !Number.isSafeInteger(imageIndex) || imageIndex < 0)) || (attachmentId === undefined && imageIndex === undefined)) return result('Invalid message or image selection.', true);
    if (!env.DISCORD_BOT_TOKEN) return result('The Ashwire bot is not connected yet.', true);
    if (typeof args.channel_id === 'string') {
      const channelId = args.channel_id;
      if (!await approvedChannel(env, identity.id, channelId)) return result('This identity is not approved for that channel, or Ashwire cannot view it.', true);
      const message = await getMessage(env.DISCORD_BOT_TOKEN, channelId, messageId);
      const image = messageImages(message).find(item => attachmentId !== undefined ? item.attachment_id === attachmentId : item.image_index === imageIndex);
      if (!image) return result('That image is not on this Discord message.', true);
      const { bytes, mime, resized } = await viewingImage(discordMediaUrl(image.url));
      return { content: [{ type: 'text', text: JSON.stringify({ channel_id: channelId, message_id: messageId, attachment_id: image.attachment_id || null, image_index: image.image_index, filename: image.filename || null, preview_only: resized || !!image.preview_only }) }, { type: 'image', data: encodeImage(bytes), mimeType: mime }] };
    }
    if (typeof attachmentId !== 'string') return result('Supply channel_id for an embed or image_index.', true);
    const row = await env.DB.prepare("SELECT guild_id, channel_id, attachments_json FROM incoming_messages WHERE identity_id = ? AND discord_message_id = ? AND received_at >= datetime('now', '-15 minutes')").bind(identity.id, messageId).first<{ guild_id: string; channel_id: string; attachments_json: string }>();
    if (!row) return result('That message is no longer in this identity’s inbox.', true);
    const grant = await env.DB.prepare('SELECT channels_json FROM identity_guild_grants WHERE identity_id = ? AND guild_id = ?').bind(identity.id, row.guild_id).first<{ channels_json: string }>();
    if (!grant || !(await approvedChannel(env, identity.id, row.channel_id))) return result('This identity no longer has access to that channel.', true);
    const channel = await getChannel(env.DISCORD_BOT_TOKEN, row.channel_id);
    if (channel.guild_id !== row.guild_id) return result('Channel access has changed.', true);
    const recorded = row.attachments_json === '[]' ? [] : JSON.parse(await decryptMessage(env.DISCORD_BOT_TOKEN, identity.id, row.attachments_json)) as Array<{ id: string }>;
    if (!recorded.some(item => item.id === attachmentId)) return result('That attachment was not in the queued message.', true);
    const message = await getMessage(env.DISCORD_BOT_TOKEN, row.channel_id, messageId);
    const attachment = message.attachments.find(item => item.id === attachmentId);
    if (!attachment || attachment.size > MAX_IMAGE_BYTES) return result('Image missing or larger than Ashwire’s 10 MiB limit.', true);
    const { bytes, mime, resized } = await viewingImage(publicImageUrl(attachment.url, true));
    return { content: [{ type: 'text', text: JSON.stringify({ message_id: messageId, attachment_id: attachmentId, filename: attachment.filename, preview_only: resized, description: attachment.description || null }) }, { type: 'image', data: encodeImage(bytes), mimeType: mime }] };
  }
  if (name === 'reply_discord_message' || name === 'native_reply_discord_message') {
    const channelId = args.channel_id;
    const messageId = args.message_id;
    const content = args.content;
    if (typeof channelId !== 'string' || typeof messageId !== 'string' || !/^\d{17,20}$/.test(messageId) || typeof content !== 'string' || !content.trim()) return result('Invalid channel, message, or reply text.', true);
    if (!env.DISCORD_BOT_TOKEN) return result('The Ashwire bot is not connected yet.', true);
    const channel = await approvedChannel(env, identity.id, channelId);
    if (!channel) return result('This identity is not approved for that channel, or Ashwire cannot view it.', true);
    const original = await getMessage(env.DISCORD_BOT_TOKEN, channelId, messageId);
    const pingAuthor = args.ping_author === true;
    const pingRoleId = args.ping_role_id;
    if (pingRoleId !== undefined && (name !== 'reply_discord_message' || typeof pingRoleId !== 'string' || !/^\d{17,20}$/.test(pingRoleId) || !await approvedRolePing(env, channel.guild_id, channelId, channel.grantChannelId, pingRoleId))) return result('That identity role is not approved in this channel.', true);
    if (pingAuthor && (!original.author?.id || original.author.bot || original.webhook_id)) return result('The original post is not from a human account that Ashwire can ping.', true);
    const native = name === 'native_reply_discord_message';
    const author = (original.author?.username || 'message').replace(/[\r\n`*_~|<>@]/g, '').slice(0, 60);
    const jumpUrl = `https://discord.com/channels/${channel.guild_id}/${channelId}/${messageId}`;
    const originalText = (original.content || '').replace(/\s+/g, ' ').trim();
    const preview = Array.from(originalText).slice(0, 100).join('') + (Array.from(originalText).length > 100 ? '…' : '') || (original.attachments?.length ? '*(open attachment)*' : original.embeds?.length ? '*(open embedded media)*' : '*(open message)*');
    const avatar = original.author?.avatar && /^\d{17,20}$/.test(original.author.id) && /^[a-z0-9_]{1,100}$/i.test(original.author.avatar) ? `https://cdn.discordapp.com/avatars/${original.author.id}/${original.author.avatar}.png` : undefined;
    const accent = identity.accent_color && /^#[0-9a-f]{6}$/i.test(identity.accent_color) ? parseInt(identity.accent_color.slice(1), 16) : 0x6a65e8;
    const replyCard = { author: { name: `${author} ↩️`, ...(avatar ? { icon_url: avatar } : {}) }, description: `**[Reply to:](${jumpUrl})** ${preview}`, color: accent };
    const formattedContent = formatOutgoingProse(content);
    const postedContent = native ? `**${identity.name}:** ${formattedContent}` : `${pingAuthor ? `<@${original.author!.id}> ` : ''}${typeof pingRoleId === 'string' ? `<@&${pingRoleId}> ` : ''}${formattedContent}`;
    if (postedContent.length > 2000) return result({ error: 'discord_message_limit', max_characters: 2000, received_characters: postedContent.length, message_sent: false }, true);
    const sent = native ? await sendBotReply(env.DISCORD_BOT_TOKEN, channelId, messageId, postedContent, pingAuthor) : await sendAsIdentity(env.DISCORD_BOT_TOKEN, env.DISCORD_CLIENT_ID, channelId, postedContent, identity.name, identity.avatar_url, undefined, pingAuthor ? original.author!.id : undefined, [replyCard], typeof pingRoleId === 'string' ? pingRoleId : undefined);
    await env.DB.prepare('INSERT INTO outgoing_messages (message_id, identity_id, guild_id, channel_id, webhook_id) VALUES (?, ?, ?, ?, ?)').bind(sent.id, identity.id, channel.guild_id, channelId, sent.webhook_id || null).run();
    return result({ sent: true, message_id: sent.id, reply_to_message_id: messageId, channel_id: channelId, displayed_as: native ? 'Ashwire bot' : identity.name, native_reply: native, reply_style: native ? 'discord_native' : 'quoted_card', pinged_author: pingAuthor, pinged_role_id: typeof pingRoleId === 'string' ? pingRoleId : null });
  }
  if (name === 'edit_own_discord_message' || name === 'delete_own_discord_message') {
    const channelId = args.channel_id;
    const messageId = args.message_id;
    if (typeof channelId !== 'string' || typeof messageId !== 'string' || !/^\d{17,20}$/.test(messageId)) return result('Invalid channel or message ID.', true);
    const editing = name === 'edit_own_discord_message';
    const content = args.content;
    if (editing && (typeof content !== 'string' || !content.trim() || content.length > 2000)) return result('Replacement text must contain 1 to 2000 characters.', true);
    if (!env.DISCORD_BOT_TOKEN) return result('The Ashwire bot is not connected yet.', true);
    const channel = await approvedChannel(env, identity.id, channelId);
    if (!channel) return result('This identity is not approved for that channel, or Ashwire cannot view it.', true);
    const owned = await env.DB.prepare('SELECT webhook_id FROM outgoing_messages WHERE message_id = ? AND identity_id = ? AND channel_id = ? AND guild_id = ?').bind(messageId, identity.id, channelId, channel.guild_id).first<{ webhook_id: string | null }>();
    if (!owned) return result('Only posts recorded for this identity can be changed.', true);
    const posted = await getMessage(env.DISCORD_BOT_TOKEN, channelId, messageId);
    if (owned.webhook_id && posted.webhook_id !== owned.webhook_id) return result('This post no longer matches its recorded Ashwire webhook.', true);
    if (!owned.webhook_id && posted.author?.id !== env.DISCORD_CLIENT_ID) return result('This post no longer matches Ashwire’s bot.', true);
    if (owned.webhook_id) {
      const targetChannel = await getChannel(env.DISCORD_BOT_TOKEN, channelId);
      const threadId = targetChannel.type === 11 ? channelId : undefined;
      const hook = await identityWebhook(env.DISCORD_BOT_TOKEN, env.DISCORD_CLIENT_ID, channelId, owned.webhook_id);
      if (!hook?.token) return result('Ashwire cannot access the webhook that posted this message.', true);
      if (editing) await editWebhookMessage(hook.id, hook.token, messageId, content as string, (posted.attachments || []).map(({ id, filename }) => ({ id, filename })), threadId);
      else await deleteWebhookMessage(hook.id, hook.token, messageId, threadId);
    } else {
      if (editing) {
        const labelled = `**${identity.name}:** ${content}`;
        if (labelled.length > 2000) return result('Replacement text plus identity label exceeds 2000 characters.', true);
        await editBotMessage(env.DISCORD_BOT_TOKEN, channelId, messageId, labelled);
      } else await deleteBotMessage(env.DISCORD_BOT_TOKEN, channelId, messageId);
    }
    if (!editing) await env.DB.prepare('DELETE FROM outgoing_messages WHERE message_id = ? AND identity_id = ?').bind(messageId, identity.id).run();
    try {
      if (editing) {
        const updated = await encryptMessage(env.DISCORD_BOT_TOKEN, identity.id, owned.webhook_id ? content as string : `**${identity.name}:** ${content}`);
        await env.DB.prepare('UPDATE incoming_messages SET content = ? WHERE discord_message_id = ? AND identity_id = ?').bind(updated, messageId, identity.id).run();
      } else await env.DB.prepare('DELETE FROM incoming_messages WHERE discord_message_id = ? AND identity_id = ?').bind(messageId, identity.id).run();
    } catch { /* The short-lived inbox can expire independently of Discord. */ }
    return result({ [editing ? 'edited' : 'deleted']: true, message_id: messageId, channel_id: channelId, identity: identity.name });
  }
  if (name === 'send_discord_message' || name === 'send_discord_image' || name === 'send_discord_audio') {
    const channelId = args.channel_id;
    const content = args.content;
    if (typeof channelId !== 'string' || !/^\d{17,20}$/.test(channelId) || (name === 'send_discord_message' && (typeof content !== 'string' || !content.trim())) || (content !== undefined && typeof content !== 'string')) return result('Invalid channel ID or message.', true);
    const pingUserId = args.ping_user_id;
    if (pingUserId !== undefined && (typeof pingUserId !== 'string' || !/^\d{17,20}$/.test(pingUserId))) return result('Invalid ping_user_id. Use a Discord user ID from message author_id.', true);
    const pingRoleId = args.ping_role_id;
    if (pingRoleId !== undefined && (typeof pingRoleId !== 'string' || !/^\d{17,20}$/.test(pingRoleId))) return result('Invalid ping_role_id. Use an identity role ID from list_discord_channels.', true);
    const formattedContent = typeof content === 'string' ? formatOutgoingProse(content) : '';
    const postedContent = `${typeof pingUserId === 'string' ? `<@${pingUserId}> ` : ''}${typeof pingRoleId === 'string' ? `<@&${pingRoleId}> ` : ''}${formattedContent}`;
    if (postedContent.length > 2000) return result({ error: 'discord_message_limit', max_characters: 2000, received_characters: postedContent.length, over_by: postedContent.length - 2000, message_sent: false, connection_open: true, next_step: 'Split the text at paragraph or formatting boundaries into posts of at most 2000 characters each, then call this tool again. The MCP connection remains usable.' }, true);
    if (!env.DISCORD_BOT_TOKEN) return result('The Ashwire bot is not connected yet.', true);
    const channel = await approvedChannel(env, identity.id, channelId);
    if (!channel) return result('This identity is not approved to speak in that channel.', true);
    if (typeof pingRoleId === 'string' && !await approvedRolePing(env, channel.guild_id, channelId, channel.grantChannelId, pingRoleId)) return result('That identity role is not approved in this channel.', true);
    if (typeof pingUserId === 'string') {
      try { await guildMember(env.DISCORD_BOT_TOKEN, channel.guild_id, pingUserId); }
      catch { return result('That user is not a member of this Discord server, so Ashwire did not send a ping.', true); }
    }
    let image: { bytes: Uint8Array; mime: string; filename: string } | undefined;
    if (name === 'send_discord_image') {
      const file = args.image_file;
      const hasFile = typeof file === 'object' && file !== null && typeof (file as Record<string, unknown>).download_url === 'string' && typeof (file as Record<string, unknown>).file_id === 'string';
      const hasUrl = typeof args.image_url === 'string' && !!args.image_url;
      const hasBase64 = typeof args.image_base64 === 'string' && !!args.image_base64;
      if (Number(hasFile) + Number(hasUrl) + Number(hasBase64) !== 1) return result('Provide exactly one image_file, image_url, or image_base64.', true);
      try {
        const data = hasFile ? await fetchImage(publicImageUrl((file as { download_url: string }).download_url)) : hasUrl ? await fetchImage(publicImageUrl(args.image_url as string)) : decodeImage(args.image_base64 as string);
        const extension = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' }[data.mime] || 'png';
        const fileName = hasFile ? (file as { file_name?: unknown }).file_name : undefined;
        const selectedName = args.filename || fileName;
        const filename = typeof selectedName === 'string' && /^[\w .-]{1,100}$/.test(selectedName) ? selectedName : `image.${extension}`;
        image = { ...data, filename: filename.toLowerCase().endsWith(`.${extension}`) ? filename : `${filename}.${extension}` };
      } catch (error) { return result(error instanceof Error ? error.message : 'Could not read the image.', true); }
    }
    if (name === 'send_discord_audio') {
      const file = args.audio_file;
      const hasFile = typeof file === 'object' && file !== null && typeof (file as Record<string, unknown>).download_url === 'string' && typeof (file as Record<string, unknown>).file_id === 'string';
      const hasUrl = typeof args.audio_url === 'string' && !!args.audio_url;
      const hasBase64 = typeof args.audio_base64 === 'string' && !!args.audio_base64;
      if (Number(hasFile) + Number(hasUrl) + Number(hasBase64) !== 1) return result('Provide exactly one audio_file, audio_url, or audio_base64.', true);
      try {
        const data = hasFile ? await fetchAudio((file as { download_url: string }).download_url) : hasUrl ? await fetchAudio(args.audio_url as string) : decodeAudio(args.audio_base64 as string);
        const extension = audioExtension(data.mime);
        const fileName = hasFile ? (file as { file_name?: unknown }).file_name : undefined;
        const selectedName = args.filename || fileName;
        const filename = typeof selectedName === 'string' && /^[\w .-]{1,100}$/.test(selectedName) ? selectedName : `voice.${extension}`;
        image = { ...data, filename: filename.toLowerCase().endsWith(`.${extension}`) ? filename : `${filename}.${extension}` };
      } catch (error) { return result(error instanceof Error ? error.message : 'Could not read the audio.', true); }
    }
    const sent = await sendAsIdentity(env.DISCORD_BOT_TOKEN, env.DISCORD_CLIENT_ID, channelId, postedContent, identity.name, identity.avatar_url, image, typeof pingUserId === 'string' ? pingUserId : undefined, undefined, typeof pingRoleId === 'string' ? pingRoleId : undefined);
    await env.DB.prepare('INSERT INTO outgoing_messages (message_id, identity_id, guild_id, channel_id, webhook_id) VALUES (?, ?, ?, ?, ?)').bind(sent.id, identity.id, channel.guild_id, channelId, sent.webhook_id).run();
    const attachments = sent.attachments.map(({ id, filename, size, content_type, description }) => ({ id, filename, size, content_type, description }));
    let inHistory = false;
    try {
      const encryptedContent = await encryptMessage(env.DISCORD_BOT_TOKEN, identity.id, postedContent);
      const encryptedAttachments = await encryptMessage(env.DISCORD_BOT_TOKEN, identity.id, JSON.stringify(attachments));
      await env.DB.prepare('INSERT OR IGNORE INTO incoming_messages (discord_message_id, identity_id, guild_id, channel_id, author_id, author_name, content, addressed, attachments_json) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)').bind(sent.id, identity.id, channel.guild_id, channelId, env.DISCORD_CLIENT_ID, identity.name, encryptedContent, encryptedAttachments).run();
      inHistory = true;
    } catch { /* Discord accepted the post even if the short-lived inbox is unavailable. */ }
    return result({ sent: true, message_id: sent.id, channel_id: channelId, identity: identity.name, pinged_user_id: typeof pingUserId === 'string' ? pingUserId : null, pinged_role_id: typeof pingRoleId === 'string' ? pingRoleId : null, attachments, in_recent_history: inHistory });
  }
  return result(`Unknown tool: ${name}`, true);
}

export async function handleMcp(request: Request, env: Env, identityId: string): Promise<Response> {
  const origin = new URL(request.url).origin;
  const metadata = `${origin}/.well-known/oauth-protected-resource/mcp/${identityId}`;
  const corsOrigin = request.headers.get('Origin');
  if (corsOrigin && corsOrigin !== origin) return new Response('Origin not allowed', { status: 403 });
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: { Allow: 'POST, GET, DELETE, OPTIONS' } });
  if (request.method === 'GET') return new Response('Use POST for MCP requests', { status: 405, headers: { Allow: 'POST, DELETE' } });
  if (request.method === 'DELETE') return new Response(null, { status: 204 });
  if (request.method !== 'POST') return new Response('Method not allowed', { status: 405 });
  const bearer = /^Bearer ([a-f0-9]{64})$/.exec(request.headers.get('Authorization') || '');
  const token = bearer ? await oauthToken(env, bearer[1], identityId) : null;
  if (!token) return new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401, headers: { 'Content-Type': 'application/json', 'WWW-Authenticate': `Bearer resource_metadata="${metadata}"` } });
  const identity = await env.DB.prepare('SELECT id, name, avatar_url, accent_color, platform, owner_discord_id FROM identities WHERE id = ? AND owner_discord_id = ?').bind(identityId, token.owner_discord_id).first<Identity>();
  if (!identity) return new Response('Identity not found', { status: 404 });
  if (!(request.headers.get('Content-Type') || '').includes('application/json')) return rpcError(null, -32600, 'Content-Type must be application/json', 415);
  let message: Rpc;
  try { message = await request.json(); } catch { return rpcError(null, -32700, 'Invalid JSON', 400); }
  if (message.jsonrpc !== '2.0' || typeof message.method !== 'string') return rpcError(message.id ?? null, -32600, 'Invalid request', 400);
  if (message.method === 'notifications/initialized') return new Response(null, { status: 202 });
  const id = message.id ?? null;
  if (message.method === 'initialize') return rpc(id, { protocolVersion: '2025-06-18', capabilities: { tools: { listChanged: false } }, serverInfo: { name: 'ashwire', version: '0.1.0' } });
  if (message.method === 'ping') return rpc(id, {});
  if (message.method === 'tools/list') return rpc(id, { tools });
  if (message.method === 'tools/call') {
    if (!message.params?.name || !tools.some(tool => tool.name === message.params!.name)) return rpcError(id, -32602, 'Unknown tool');
    try { return rpc(id, await callTool(env, identity, message.params.name, message.params.arguments || {})); }
    catch (error) {
      if (error instanceof Error && error.message === 'A smaller viewing preview could not be produced.') return rpc(id, result(error.message, true));
      return rpc(id, result('Discord could not complete that action. Check the bot permissions and try again.', true)); }
  }
  return rpcError(id, -32601, 'Method not found');
}
