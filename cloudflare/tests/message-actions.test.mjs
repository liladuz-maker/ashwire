import test from 'node:test';
import assert from 'node:assert/strict';
import { callTool, formatOutgoingProse } from '../src/mcp.ts';

const guildId = '222222222222222222';
const channelId = '333333333333333333';
const targetId = '444444444444444444';
const postedId = '555555555555555555';
const replyId = '666666666666666666';
const webhookId = '777777777777777777';
const botId = '888888888888888888';
const roleId = '999999999999999999';
const riven = { id: 'riven-identity', name: 'Riven', avatar_url: null, owner_discord_id: '111111111111111111' };

test('long plain prose gains breathing room while deliberate Markdown remains intact', () => {
  const prose = 'Milo, your dragon has claimed the biscuit jar. '.repeat(12) + 'We should probably negotiate before the spoon arrives.';
  assert.match(formatOutgoingProse(prose), /\n\n/);
  const laidOut = '*I lean against the door.*\n\nMilo, your dragon has claimed the biscuit jar.\n\n**We should negotiate.**';
  assert.equal(formatOutgoingProse(laidOut), laidOut);
  const code = '```js\nconst biscuit = true;\n```';
  assert.equal(formatOutgoingProse(code), code);
});
const milo = { id: 'milo-identity', name: 'Milo', avatar_url: null, owner_discord_id: '999999999999999999' };

test('search stays channel scoped and only the posting identity can edit or delete', async () => {
  const oldFetch = globalThis.fetch;
  const owned = new Map();
  const calls = [];
  let permitted = true;
  const env = { DISCORD_BOT_TOKEN: 'bot-secret', DISCORD_CLIENT_ID: botId, DB: { prepare(sql) { return { bind(...values) { return {
    async first() {
      if (sql.includes('identity_guild_grants')) return { channels_json: permitted ? '["*"]' : '[]' };
      if (sql.includes('FROM outgoing_messages')) return owned.get(values[0])?.identity_id === values[1] ? { webhook_id: owned.get(values[0]).webhook_id } : null;
      throw new Error(sql);
    },
    async run() {
      if (sql.includes('INSERT INTO outgoing_messages')) owned.set(values[0], { identity_id: values[1], webhook_id: values[4] });
      if (sql.includes('DELETE FROM outgoing_messages')) owned.delete(values[0]);
    },
  }; } }; } } };
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    const method = init.method || 'GET';
    calls.push({ url, method, body: init.body });
    if (url.endsWith(`/channels/${channelId}`)) return Response.json({ id: channelId, guild_id: guildId, type: 0 });
    if (url.includes(`/guilds/${guildId}/messages/search?`)) return Response.json({ total_results: 2, messages: [[{ id: targetId, channel_id: channelId, content: 'moon biscuit', attachments: [] }, { id: '999999999999999998', channel_id: '999999999999999997', content: 'private', attachments: [] }]] });
    if (url.endsWith(`/channels/${channelId}/webhooks`)) return Response.json([{ id: webhookId, token: 'hook', name: 'Ashwire', type: 1, user: { id: botId } }]);
    if (url.endsWith(`/channels/${channelId}/messages/${postedId}`)) return Response.json({ id: postedId, webhook_id: webhookId, attachments: [] });
    if (url.includes(`/webhooks/${webhookId}/hook/messages/${postedId}`)) return method === 'DELETE' ? new Response(null, { status: 204 }) : Response.json({ id: postedId, attachments: [] });
    if (url.includes(`/webhooks/${webhookId}/hook`)) return Response.json({ id: postedId, attachments: [] });
    throw new Error(`${method} ${url}`);
  };
  try {
    const found = JSON.parse((await callTool(env, riven, 'search_discord_messages', { channel_id: channelId, query: 'moon' })).content[0].text);
    assert.equal(found.messages.length, 1);
    assert.equal(found.messages[0].content, 'moon biscuit');
    assert.ok(calls.find(call => call.url.includes('/messages/search?') && call.url.includes(`channel_id=${channelId}`)));
    const sent = JSON.parse((await callTool(env, riven, 'send_discord_message', { channel_id: channelId, content: 'before' })).content[0].text);
    assert.equal(sent.message_id, postedId);
    const denied = await callTool(env, milo, 'edit_own_discord_message', { channel_id: channelId, message_id: postedId, content: 'stolen' });
    assert.equal(denied.isError, true);
    assert.equal(calls.filter(call => call.method === 'PATCH').length, 0);
    const edited = JSON.parse((await callTool(env, riven, 'edit_own_discord_message', { channel_id: channelId, message_id: postedId, content: '**after**' })).content[0].text);
    assert.equal(edited.edited, true);
    const patch = calls.find(call => call.method === 'PATCH');
    assert.equal(JSON.parse(patch.body).content, '**after**');
    assert.deepEqual(JSON.parse(patch.body).allowed_mentions, { parse: [] });
    const deleted = JSON.parse((await callTool(env, riven, 'delete_own_discord_message', { channel_id: channelId, message_id: postedId })).content[0].text);
    assert.equal(deleted.deleted, true);
    assert.ok(calls.some(call => call.method === 'DELETE' && call.url.includes(`/messages/${postedId}`)));
    permitted = false;
    const blocked = await callTool(env, riven, 'search_discord_messages', { channel_id: channelId, query: 'moon' });
    assert.equal(blocked.isError, true);
  } finally { globalThis.fetch = oldFetch; }
});

test('ordinary reply keeps the identity while native reply clearly uses Ashwire', async () => {
  const oldFetch = globalThis.fetch;
  const posts = [];
  const parentId = "123456789012345678";
  const env = { DISCORD_BOT_TOKEN: 'bot-secret', DISCORD_CLIENT_ID: botId, DB: { prepare(sql) { return { bind() { return {
    async first() { if (sql.includes('identity_guild_grants')) return { channels_json: JSON.stringify([parentId]) }; throw new Error(sql); },
    async run() {},
  }; } }; } } };
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    if (url.endsWith(`/channels/${channelId}`)) return Response.json({ id: channelId, guild_id: guildId, type: 11, parent_id: parentId });
    if (url.endsWith(`/channels/${channelId}/messages/${targetId}`)) return Response.json({ id: targetId, content: 'The original words', author: { id: '111111111111111111', username: 'Litchi', bot: false }, attachments: [] });
    if (url.endsWith(`/channels/${parentId}/webhooks`)) return Response.json([{ id: webhookId, token: 'hook', name: 'Ashwire', type: 1, user: { id: botId } }]);
    if (url.endsWith('/members/111111111111111111')) return Response.json({roles: []});
    if (url.includes(`/webhooks/${webhookId}/hook`)) { posts.push(JSON.parse(init.body)); return Response.json({ id: replyId, attachments: [] }); }
    if (url.endsWith(`/channels/${channelId}/messages`) && init.method === 'POST') { posts.push(JSON.parse(init.body)); return Response.json({ id: replyId, attachments: [] }); }
    throw new Error(url);
  };
  try {
    const result = JSON.parse((await callTool(env, riven, 'reply_discord_message', { channel_id: channelId, message_id: targetId, content: 'Hello', ping_role_id: roleId })).content[0].text);
    assert.equal(result.displayed_as, 'Riven');
    assert.equal(result.native_reply, false);
    assert.equal(posts[0].username, 'Riven');
    assert.equal(posts[0].content, `<@&${roleId}> Hello`);
    assert.deepEqual(posts[0].embeds, [{ author: { name: 'Litchi ↩️' }, description: `**[Reply to:](https://discord.com/channels/${guildId}/${channelId}/${targetId})** The original words`, color: 0x6a65e8 }]);
    assert.equal(result.reply_style, 'quoted_card');
    assert.deepEqual(posts[0].allowed_mentions, { parse: [], roles: [roleId] });
    assert.equal(result.pinged_role_id, roleId);
    await callTool(env, riven, 'native_reply_discord_message', { channel_id: channelId, message_id: targetId, content: 'Ping', ping_author: true });
    assert.equal(posts[1].content, '**Riven:** Ping');
    assert.deepEqual(posts[1].message_reference, { message_id: targetId, fail_if_not_exists: true });
    assert.equal(posts[1].allowed_mentions.replied_user, true);
    await callTool(env, riven, 'send_discord_message', { channel_id: channelId, content: 'Hello', ping_role_id: roleId, ping_user_id: '111111111111111111' });
    assert.deepEqual(posts[2].allowed_mentions, {parse: [], users: ['111111111111111111'], roles: [roleId]});
  } finally { globalThis.fetch = oldFetch; }
});
