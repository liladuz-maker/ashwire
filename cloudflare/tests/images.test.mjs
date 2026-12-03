import test from 'node:test';
import assert from 'node:assert/strict';
import { decodeImage, discordMediaUrl, encodeImage, fetchImage, imageMime, publicImageUrl } from '../src/images.ts';
import { sendAsIdentity } from '../src/discord.ts';
import { callTool } from '../src/mcp.ts';
import { decryptMessage } from '../src/message-crypto.ts';

const png = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 0]);

test('image bytes are checked and round-trip through MCP base64', () => {
  assert.equal(imageMime(png), 'image/png');
  assert.deepEqual(decodeImage(encodeImage(png)).bytes, png);
  assert.throws(() => decodeImage(encodeImage(new Uint8Array([1, 2, 3]))), /PNG/);
});

test('image URLs reject private destinations', () => {
  for (const url of ['http://example.com/a.png', 'https://localhost/a.png', 'https://127.0.0.1/a.png', 'https://user@example.com/a.png']) {
    assert.throws(() => publicImageUrl(url));
  }
  assert.equal(publicImageUrl('https://cdn.discordapp.com/a.png', true).hostname, 'cdn.discordapp.com');
  assert.throws(() => publicImageUrl('https://example.com/a.png', true));
  assert.equal(discordMediaUrl('https://media.tenor.com/test/tenor.gif').hostname, 'media.tenor.com');
  assert.throws(() => discordMediaUrl('https://example.com/a.png'));
});

test('approved channel history exposes old image and GIF pixels without an inbox row', async () => {
  const originalFetch = globalThis.fetch;
  const channelId = '123456789012345678';
  const guildId = '222222222222222222';
  const attachmentId = '666666666666666666';
  const messageId = '555555555555555555';
  const gifId = '777777777777777777';
  const gif = Uint8Array.from([71, 73, 70, 56, 57, 97, 0]);
  const messages = [
    { id: messageId, content: 'Old portrait', timestamp: '2026-11-28T19:35:00Z', author: { id: '888888888888888888', username: 'Riven', bot: true }, attachments: [{ id: attachmentId, filename: 'portrait.png', size: png.length, content_type: 'image/png', url: 'https://cdn.discordapp.com/portrait.png' }] },
    { id: gifId, content: 'A GIF', timestamp: '2026-11-28T19:36:00Z', author: { id: '999999999999999999', username: 'Lune' }, attachments: [], embeds: [{ type: 'gifv', url: 'https://tenor.com/view/test', thumbnail: { proxy_url: 'https://media.discordapp.net/gif-preview.png' } }] },
  ];
  const calls = [];
  globalThis.fetch = async input => {
    const url = String(input);
    calls.push(url);
    if (url.endsWith(`/channels/${channelId}`)) return Response.json({ id: channelId, guild_id: guildId, type: 0 });
    if (url.includes(`/channels/${channelId}/messages?`)) return Response.json(messages);
    if (url.endsWith(`/channels/${channelId}/messages/${messageId}`)) return Response.json(messages[0]);
    if (url.endsWith(`/channels/${channelId}/messages/${gifId}`)) return Response.json(messages[1]);
    if (url.endsWith('/portrait.png')) return new Response(png);
    if (url.endsWith('/gif-preview.png')) return new Response(gif);
    throw new Error(`Unexpected request ${url}`);
  };
  let allowed = true;
  const env = { DISCORD_BOT_TOKEN: 'bot-secret', DB: { prepare(sql) { return { bind() { return { async first() { assert.match(sql, /identity_guild_grants/); return { channels_json: allowed ? '["*"]' : '[]' }; } }; } }; } } };
  const identity = { id: '0d510017-f18e-4e7c-9180-e33920c6cad5', name: 'Riven', owner_discord_id: '111111111111111111' };
  try {
    const history = JSON.parse((await callTool(env, identity, 'get_discord_messages', { channel_id: channelId })).content[0].text);
    assert.equal(history.source, 'discord_channel_history');
    assert.equal(history.messages[0].images[0].attachment_id, attachmentId);
    assert.equal(history.messages[1].images[0].preview_only, true);
    assert.equal(history.messages[0].images[0].url, undefined);
    const portrait = await callTool(env, identity, 'get_discord_image', { channel_id: channelId, message_id: messageId, attachment_id: attachmentId });
    assert.deepEqual(decodeImage(portrait.content[1].data).bytes, png);
    const preview = await callTool(env, identity, 'get_discord_image', { channel_id: channelId, message_id: gifId, image_index: 0 });
    assert.equal(preview.content[1].mimeType, 'image/gif');
    assert.deepEqual(decodeImage(preview.content[1].data).bytes, gif);
    allowed = false;
    const denied = await callTool(env, identity, 'get_discord_image', { channel_id: channelId, message_id: messageId, attachment_id: attachmentId });
    assert.equal(denied.isError, true);
    assert.equal(calls.filter(url => url.endsWith('/portrait.png')).length, 1);
  } finally { globalThis.fetch = originalFetch; }
});

test('temporary image download redirects are checked before fetching', async () => {
  const originalFetch = globalThis.fetch;
  const visited = [];
  globalThis.fetch = async (input) => {
    visited.push(String(input));
    if (visited.length === 1) return new Response(null, { status: 302, headers: { Location: 'https://cdn.example.com/image.png' } });
    return new Response(png, { headers: { 'Content-Type': 'image/png' } });
  };
  try {
    const result = await fetchImage(publicImageUrl('https://files.example.com/image.png'));
    assert.equal(result.mime, 'image/png');
    assert.equal(visited.length, 2);
  } finally { globalThis.fetch = originalFetch; }
});

test('webhook upload sends image bytes and identity avatar in one multipart request', async () => {
  const originalFetch = globalThis.fetch;
  let uploaded = false;
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url.endsWith('/channels/123456789012345678')) return Response.json({ id: '123456789012345678', guild_id: '222222222222222222', type: 0 });
    if (url.endsWith('/channels/123456789012345678/webhooks')) return Response.json([{ id: '333333333333333333', token: 'hook-secret', name: 'Ashwire', type: 1, user: { id: '444444444444444444' } }]);
    if (url.includes('/webhooks/333333333333333333/hook-secret')) {
      assert.equal(init.method, 'POST');
      assert.ok(init.body instanceof FormData);
      assert.deepEqual(new Uint8Array(await init.body.get('files[0]').arrayBuffer()), png);
      const payload = JSON.parse(init.body.get('payload_json'));
      assert.equal(payload.username, 'Riven Ashcroft');
      assert.equal(payload.avatar_url, 'https://example.com/riven.jpg');
      assert.deepEqual(payload.allowed_mentions, { parse: [] });
      uploaded = true;
      return Response.json({ id: '555555555555555555', attachments: [{ id: '666666666666666666', filename: 'portrait.png', size: png.length, content_type: 'image/png', url: 'https://cdn.discordapp.com/portrait.png' }] });
    }
    throw new Error(`Unexpected request ${url}`);
  };
  try {
    const id = await sendAsIdentity('bot-secret', '444444444444444444', '123456789012345678', 'A new portrait', 'Riven Ashcroft', 'https://example.com/riven.jpg', { bytes: png, mime: 'image/png', filename: 'portrait.png' });
    assert.equal(id.id, '555555555555555555');
    assert.equal(id.attachments[0].filename, 'portrait.png');
    assert.equal(uploaded, true);
  } finally { globalThis.fetch = originalFetch; }
});

test('an identity can find and view its own image after sending it', async () => {
  const originalFetch = globalThis.fetch;
  const channelId = '123456789012345678';
  const guildId = '222222222222222222';
  const messageId = '555555555555555555';
  const attachmentId = '666666666666666666';
  const attachment = { id: attachmentId, filename: 'portrait.png', size: png.length, content_type: 'image/png', url: 'https://cdn.discordapp.com/portrait.png' };
  let row;
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.endsWith(`/channels/${channelId}`)) return Response.json({ id: channelId, guild_id: guildId, type: 0 });
    if (url.endsWith(`/channels/${channelId}/webhooks`)) return Response.json([{ id: '333333333333333333', token: 'hook-secret', name: 'Ashwire', type: 1, user: { id: '444444444444444444' } }]);
    if (url.includes('/webhooks/333333333333333333/hook-secret')) return Response.json({ id: messageId, attachments: [attachment] });
    if (url.endsWith(`/channels/${channelId}/messages/${messageId}`)) return Response.json({ id: messageId, attachments: [attachment] });
    if (url === attachment.url) return new Response(png);
    throw new Error(`Unexpected request ${url}`);
  };
  const env = {
    DISCORD_BOT_TOKEN: 'bot-secret',
    DISCORD_CLIENT_ID: '444444444444444444',
    DB: { prepare(sql) {
      return { bind(...values) {
        return {
          async first() {
            if (sql.includes('SELECT channels_json FROM identity_guild_grants')) return { channels_json: '["*"]' };
            if (sql.includes('SELECT guild_id, channel_id, attachments_json FROM incoming_messages')) return row;
            throw new Error(`Unexpected first: ${sql}`);
          },
          async all() {
            if (sql.includes('FROM identity_guild_grants g JOIN guilds')) return { results: [{ guild_id: guildId, name: 'Test', channels_json: '["*"]' }] };
            if (sql.includes('FROM incoming_messages')) return { results: [row] };
            throw new Error(`Unexpected all: ${sql}`);
          },
          async run() {
            if (sql.includes('INSERT INTO outgoing_messages')) return;
            if (!sql.includes('INSERT OR IGNORE INTO incoming_messages')) throw new Error(`Unexpected run: ${sql}`);
            row = { seq: 1, discord_message_id: values[0], identity_id: values[1], guild_id: values[2], channel_id: values[3], author_id: values[4], author_name: values[5], content: values[6], addressed: 0, attachments_json: values[7], received_at: '2026-12-01 19:35:00' };
          },
        };
      }};
    } },
  };
  const identity = { id: '0d510017-f18e-4e7c-9180-e33920c6cad5', name: 'Riven Ashcroft', avatar_url: 'https://example.com/riven.jpg', platform: 'gpt', owner_discord_id: '777777777777777777' };
  try {
    const sent = await callTool(env, identity, 'send_discord_image', { channel_id: channelId, image_base64: encodeImage(png) });
    assert.equal(JSON.parse(sent.content[0].text).in_recent_history, true);
    assert.equal(await decryptMessage('bot-secret', identity.id, row.content), '');
    assert.equal(JSON.parse(await decryptMessage('bot-secret', identity.id, row.attachments_json))[0].id, attachmentId);
    const history = await callTool(env, identity, 'get_discord_messages', {});
    const messages = JSON.parse(history.content[0].text).messages;
    assert.equal(messages[0].discord_message_id, messageId);
    assert.equal(messages[0].attachments[0]?.id, attachmentId, JSON.stringify(messages[0]));
    const image = await callTool(env, identity, 'get_discord_image', { message_id: messageId, attachment_id: attachmentId });
    assert.equal(image.content[1].type, 'image');
    assert.deepEqual(decodeImage(image.content[1].data).bytes, png);
  } finally { globalThis.fetch = originalFetch; }
});
