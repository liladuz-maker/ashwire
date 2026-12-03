import test from 'node:test';
import assert from 'node:assert/strict';
import { callTool } from '../src/mcp.ts';

const guildId = '222222222222222222';
const channelId = '333333333333333333';
const messageId = '444444444444444444';
const emojiId = '555555555555555555';
const identity = { id: 'identity-1', name: 'Riven', owner_discord_id: '777777777777777777' };

test('approved identity discovers usable server emoji and reacts as Ashwire', async () => {
  const oldFetch = globalThis.fetch;
  const calls = [];
  let permitted = true;
  const env = { DISCORD_BOT_TOKEN: 'secret', DISCORD_CLIENT_ID: '888888888888888888', DB: { prepare(sql) { return { bind() { return { async first() { assert.match(sql, /identity_guild_grants/); return { channels_json: permitted ? '["*"]' : '[]' }; }, async all() { assert.match(sql, /identity_guild_grants/); return { results: [{ guild_id: guildId, name: 'Test', channels_json: permitted ? '["*"]' : '[]' }] }; } }; } }; } } };
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    calls.push({ url, method: init?.method || 'GET' });
    if (url.endsWith(`/channels/${channelId}`)) return Response.json({ id: channelId, guild_id: guildId, type: 0 });
    if (url.endsWith(`/guilds/${guildId}/emojis`)) return Response.json([
      { id: emojiId, name: 'peachnoodles', animated: true, available: true, roles: [] },
      { id: '666666666666666666', name: 'locked', available: true, roles: ['999999999999999999'] },
      { id: '777777777777777777', name: 'gone', available: false },
    ]);
    if (url.endsWith(`/guilds/${guildId}/members/888888888888888888`)) return Response.json({ roles: [] });
    if (url.endsWith(`/channels/${channelId}/messages/${messageId}`)) return Response.json({ id: messageId, attachments: [], reactions: [{ count: 3, me: true, emoji: { id: emojiId, name: 'peachnoodles', animated: true } }, { count: 2, me: false, emoji: { id: null, name: '💜' } }] });
    if (url.includes('/reactions/')) return new Response(null, { status: 204 });
    throw new Error(`Unexpected ${url}`);
  };
  try {
    const list = JSON.parse((await callTool(env, identity, 'list_discord_emojis', { guild_id: guildId })).content[0].text);
    assert.equal(list.emojis.length, 1);
    assert.equal(list.emojis[0].reaction_code, `peachnoodles:${emojiId}`);
    assert.equal(list.emojis[0].mention_code, `<a:peachnoodles:${emojiId}>`);
    const reacted = JSON.parse((await callTool(env, identity, 'add_discord_reaction', { channel_id: channelId, message_id: messageId, emoji: list.emojis[0].reaction_code })).content[0].text);
    assert.equal(reacted.displayed_as, 'Ashwire bot');
    assert.ok(calls.some(call => call.method === 'PUT' && call.url.includes(`peachnoodles%3A${emojiId}`)));
    const visible = JSON.parse((await callTool(env, identity, 'get_discord_reactions', { channel_id: channelId, message_id: messageId })).content[0].text);
    assert.deepEqual(visible.reactions, [{ emoji: `peachnoodles:${emojiId}`, count: 3, ashwire_reacted: true, animated: true }, { emoji: '💜', count: 2, ashwire_reacted: false, animated: false }]);
    permitted = false;
    const count = calls.length;
    const denied = await callTool(env, identity, 'add_discord_reaction', { channel_id: channelId, message_id: messageId, emoji: '💜' });
    assert.equal(denied.isError, true);
    assert.equal((await callTool(env, identity, 'get_discord_reactions', { channel_id: channelId, message_id: messageId })).isError, true);
    assert.equal(calls.slice(count).filter(call => call.method === 'PUT').length, 0);
  } finally { globalThis.fetch = oldFetch; }
});

test('an approved source server emoji can react across servers only with target permission', async () => {
  const oldFetch = globalThis.fetch;
  const sourceGuildId = '666666666666666666';
  const botId = '888888888888888888';
  const sent = [];
  let externalAllowed = false;
  let sourceApproved = true;
  const env = { DISCORD_BOT_TOKEN: 'secret', DISCORD_CLIENT_ID: botId, DB: { prepare(sql) { return { bind() { return {
    async first() { if (sql.includes('identity_guild_grants')) return { channels_json: '["*"]' }; throw new Error(sql); },
    async all() { if (sql.includes('identity_guild_grants')) return { results: [{ guild_id: guildId, name: 'Target', channels_json: '["*"]' }, { guild_id: sourceGuildId, name: 'Source', channels_json: sourceApproved ? '["*"]' : '[]' }] }; throw new Error(sql); },
  }; } }; } } };
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    if (url.endsWith(`/channels/${channelId}`)) return Response.json({ id: channelId, guild_id: guildId, type: 0 });
    if (url.endsWith(`/guilds/${guildId}/emojis`)) return Response.json([]);
    if (url.endsWith(`/guilds/${sourceGuildId}/emojis`)) return Response.json([{ id: emojiId, name: 'peachnoodles', animated: true, available: true, roles: [] }]);
    if (url.endsWith(`/guilds/${guildId}/roles`)) return Response.json([{ id: guildId, permissions: String((1n << 10n) | (externalAllowed ? 1n << 18n : 0n)) }]);
    if (url.endsWith(`/guilds/${guildId}/members/${botId}`) || url.endsWith(`/guilds/${sourceGuildId}/members/${botId}`)) return Response.json({ roles: [] });
    if (url.endsWith(`/channels/${channelId}/messages/${messageId}`)) return Response.json({ id: messageId, attachments: [] });
    if (url.includes('/reactions/')) { sent.push(url); return new Response(null, { status: 204 }); }
    throw new Error(url);
  };
  try {
    const unavailable = JSON.parse((await callTool(env, identity, 'list_discord_emojis', { channel_id: channelId })).content[0].text);
    assert.equal(unavailable.emojis[0].source_guild_id, sourceGuildId);
    assert.equal(unavailable.emojis[0].usable_in_target, false);
    assert.equal((await callTool(env, identity, 'add_discord_reaction', { channel_id: channelId, message_id: messageId, emoji: `peachnoodles:${emojiId}` })).isError, true);
    assert.equal(sent.length, 0);
    externalAllowed = true;
    const available = JSON.parse((await callTool(env, identity, 'list_discord_emojis', { channel_id: channelId })).content[0].text);
    assert.equal(available.emojis[0].usable_in_target, true);
    assert.equal(JSON.parse((await callTool(env, identity, 'add_discord_reaction', { channel_id: channelId, message_id: messageId, emoji: `peachnoodles:${emojiId}` })).content[0].text).reacted, true);
    assert.equal(sent.length, 1);
    sourceApproved = false;
    assert.equal((await callTool(env, identity, 'add_discord_reaction', { channel_id: channelId, message_id: messageId, emoji: `peachnoodles:${emojiId}` })).isError, true);
    assert.equal(sent.length, 1);
  } finally { globalThis.fetch = oldFetch; }
});

test('media finder pages back to older images', async () => {
  const oldFetch = globalThis.fetch;
  const first = Array.from({ length: 100 }, (_, index) => ({ id: String(900000000000000000n - BigInt(index)), content: '', attachments: [] }));
  first[0].content = 'https://klipy.com/gifs/wwe-yes-2';
  const old = { id: '444444444444444444', content: 'Original selfie', attachments: [{ id: '555555555555555555', filename: 'selfie.png', size: 42, content_type: 'image/png', url: 'https://cdn.discordapp.com/selfie.png' }] };
  let batches = 0;
  const env = { DISCORD_BOT_TOKEN: 'secret', DB: { prepare() { return { bind() { return { async first() { return { channels_json: '["*"]' }; } }; } }; } } };
  globalThis.fetch = async input => {
    const url = String(input);
    if (url.endsWith(`/channels/${channelId}`)) return Response.json({ id: channelId, guild_id: guildId, type: 0 });
    if (url.includes(`/channels/${channelId}/messages?`)) { batches++; return Response.json(batches === 1 ? first : [old]); }
    throw new Error(`Unexpected ${url}`);
  };
  try {
    const found = JSON.parse((await callTool(env, identity, 'find_discord_media', { channel_id: channelId, scan_limit: 150 })).content[0].text);
    assert.equal(batches, 2);
    assert.equal(found.scanned, 101);
    assert.equal(found.matches[0].external_media_links[0], 'https://klipy.com/gifs/wwe-yes-2');
    assert.equal(found.matches[1].discord_message_id, old.id);
    assert.equal(found.matches[1].images[0].attachment_id, '555555555555555555');
  } finally { globalThis.fetch = oldFetch; }
});
