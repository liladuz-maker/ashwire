import test from 'node:test';
import assert from 'node:assert/strict';
import { adminTools, assignable, callAdminTool, toolPack, toolPackJson } from '../src/admin.ts';

const guildId = '222222222222222222';
const channelId = '333333333333333333';
const messageId = '444444444444444444';
const userId = '555555555555555555';
const amur = { id: 'amur-identity', name: 'Amur', avatar_url: null, owner_discord_id: '111111111111111111' };

function envWith(pack, channels = '["*"]') {
  return { DISCORD_BOT_TOKEN: 'bot-secret', DISCORD_CLIENT_ID: '888888888888888888', DB: { prepare(sql) { return { bind() { return {
    async first() { if (sql.includes('identity_guild_grants')) return pack ? { channels_json: channels, tools_json: toolPackJson(pack) } : null; return null; },
    async all() { return { results: pack ? [{ tools_json: toolPackJson(pack) }] : [] }; },
    async run() {},
  }; } }; } } };
}

function mockDiscord(handlers) {
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    const path = new URL(url).pathname.replace('/api/v10', '');
    const method = init.method || 'GET';
    calls.push(`${method} ${path}`);
    for (const [pattern, reply] of handlers) if (pattern.test(`${method} ${path}`)) return Response.json(reply);
    return new Response('{}', { status: 404 });
  };
  return calls;
}

test('tool pack is stored as JSON and defaults to guest', () => {
  assert.equal(toolPack('[]'), 'guest');
  assert.equal(toolPack(null), 'guest');
  assert.equal(toolPack('not json'), 'guest');
  assert.equal(toolPack(toolPackJson('admin')), 'admin');
  assert.equal(toolPackJson('guest'), '[]');
});

test('admin pack has no kick, ban, timeout, DM or server-level escape hatches', () => {
  const names = adminTools.map(tool => tool.name).join(' ');
  for (const banned of ['kick', 'ban', 'timeout', 'dm', 'leave', 'delete_server', 'delete_guild']) assert.doesNotMatch(names, new RegExp(`(^|_)${banned}(_|$| )`));
});

test('only everyday roles are assignable', () => {
  assert.equal(assignable({ id: '9', permissions: String(1n << 10n) }, guildId), true);
  assert.equal(assignable({ id: guildId, permissions: '0' }, guildId), false, '@everyone');
  assert.equal(assignable({ id: '9', permissions: '0', managed: true }, guildId), false, 'managed');
  for (const bit of [1n, 2n, 3n, 5n, 13n, 28n, 40n]) assert.equal(assignable({ id: '9', permissions: String(1n << bit) }, guildId), false, `bit ${bit}`);
});

test('guest identities are refused before Discord is touched', async () => {
  const oldFetch = globalThis.fetch;
  try {
    const calls = mockDiscord([]);
    const created = await callAdminTool(envWith('guest'), amur, 'create_discord_channel', { guild_id: guildId, name: 'secret-room' });
    assert.equal(created.isError, true);
    assert.equal(calls.length, 0);
  } finally { globalThis.fetch = oldFetch; }
});

test('admin identities can create, delete messages, and not hand out powerful roles', async () => {
  const oldFetch = globalThis.fetch;
  try {
    const calls = mockDiscord([
      [/^POST \/guilds\/\d+\/channels$/, { id: '666666666666666666', name: 'art-lab', type: 0 }],
      [/^GET \/channels\/\d+\/messages\/\d+$/, { id: messageId, attachments: [] }],
      [/^DELETE \/channels\/\d+\/messages\/\d+$/, {}],
      [/^GET \/channels\/\d+$/, { id: channelId, guild_id: guildId, type: 0 }],
      [/^GET \/guilds\/\d+\/roles$/, [{ id: '777777777777777777', name: 'Moderator', permissions: String(1n << 40n) }, { id: '999999999999999999', name: 'Artist', permissions: '0' }]],
      [/^PUT \/guilds\/\d+\/members\/\d+\/roles\/\d+$/, {}],
    ]);
    const env = envWith('admin');
    const created = await callAdminTool(env, amur, 'create_discord_channel', { guild_id: guildId, name: 'art-lab' });
    assert.equal(created.isError, undefined);
    assert.match(created.content[0].text, /"created":true/);

    const deleted = await callAdminTool(env, amur, 'delete_discord_message', { channel_id: channelId, message_id: messageId });
    assert.match(deleted.content[0].text, /"deleted":true/);

    const mod = await callAdminTool(env, amur, 'set_discord_member_role', { guild_id: guildId, user_id: userId, role_id: '777777777777777777', give: true });
    assert.equal(mod.isError, true);
    assert.ok(!calls.some(call => call.startsWith('PUT') && call.includes('777777777777777777')));

    const artist = await callAdminTool(env, amur, 'set_discord_member_role', { guild_id: guildId, user_id: userId, role_id: '999999999999999999', give: true });
    assert.match(artist.content[0].text, /"given":true/);
  } finally { globalThis.fetch = oldFetch; }
});

test('admin actions stay inside channels approved for the identity', async () => {
  const oldFetch = globalThis.fetch;
  try {
    const calls = mockDiscord([[/^GET \/channels\/\d+$/, { id: channelId, guild_id: guildId, type: 0 }]]);
    const outcome = await callAdminTool(envWith('admin', '["123456789012345678"]'), amur, 'delete_discord_message', { channel_id: channelId, message_id: messageId });
    assert.equal(outcome.isError, true);
    assert.ok(!calls.some(call => call.startsWith('DELETE')));
  } finally { globalThis.fetch = oldFetch; }
});
