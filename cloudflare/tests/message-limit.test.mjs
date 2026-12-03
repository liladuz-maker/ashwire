import test from 'node:test';
import assert from 'node:assert/strict';
import { callTool } from '../src/mcp.ts';

test('overlong formatted message reports the limit and a later call still posts unchanged formatting', async () => {
  const oldFetch = globalThis.fetch;
  const channelId = '333333333333333333';
  const guildId = '222222222222222222';
  const messageId = '444444444444444444';
  const pingUserId = '555555555555555555';
  const identity = { id: 'identity-1', name: 'Riven', avatar_url: null, owner_discord_id: '777777777777777777' };
  const posted = [];
  const env = { DISCORD_BOT_TOKEN: 'bot-secret', DISCORD_CLIENT_ID: '888888888888888888', DB: { prepare(sql) { return { bind() { return { async first() { if (sql.includes('identity_guild_grants')) return { channels_json: '["*"]' }; throw new Error(sql); }, async run() {} }; } }; } } };
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url.endsWith(`/channels/${channelId}`)) return Response.json({ id: channelId, guild_id: guildId, type: 0 });
    if (url.endsWith(`/guilds/${guildId}/members/${pingUserId}`)) return Response.json({ roles: [] });
    if (url.endsWith(`/channels/${channelId}/webhooks`)) return Response.json([{ id: '999999999999999999', token: 'hook', name: 'Ashwire', type: 1, user: { id: env.DISCORD_CLIENT_ID } }]);
    if (url.includes('/webhooks/999999999999999999/hook')) { posted.push(JSON.parse(init.body)); return Response.json({ id: messageId, attachments: [] }); }
    throw new Error(url);
  };
  try {
    const long = await callTool(env, identity, 'send_discord_message', { channel_id: channelId, content: 'x'.repeat(2001) });
    assert.equal(long.isError, true);
    assert.deepEqual(JSON.parse(long.content[0].text), { error: 'discord_message_limit', max_characters: 2000, received_characters: 2001, over_by: 1, message_sent: false, connection_open: true, next_step: 'Split the text at paragraph or formatting boundaries into posts of at most 2000 characters each, then call this tool again. The MCP connection remains usable.' });
    assert.equal(posted.length, 0);
    const formatted = '**Bold**\n```js\nconst moon = true;\n```\n<a:peachnoodles:555555555555555555>';
    const sent = await callTool(env, identity, 'send_discord_message', { channel_id: channelId, content: formatted });
    assert.equal(JSON.parse(sent.content[0].text).sent, true);
    assert.equal(posted.length, 1);
    assert.equal(posted[0].content, formatted);
    const pinged = await callTool(env, identity, 'send_discord_message', { channel_id: channelId, content: 'Hello', ping_user_id: pingUserId });
    assert.equal(JSON.parse(pinged.content[0].text).pinged_user_id, pingUserId);
    assert.equal(posted[1].content, `<@${pingUserId}> Hello`);
    assert.deepEqual(posted[1].allowed_mentions, { parse: [], users: [pingUserId] });
    const invalid = await callTool(env, identity, 'send_discord_message', { channel_id: channelId, content: 'Hello', ping_user_id: 'wrong' });
    assert.equal(invalid.isError, true);
    assert.equal(posted.length, 2);
  } finally { globalThis.fetch = oldFetch; }
});
