import test from 'node:test';
import assert from 'node:assert/strict';
import { audioExtension, audioMime, decodeAudio } from '../src/audio.ts';
import { callTool } from '../src/mcp.ts';

const bytes = (...values) => new Uint8Array(values);
const ascii = text => Array.from(text, character => character.charCodeAt(0));

test('audio is recognized by its first bytes', () => {
  assert.equal(audioMime(bytes(...ascii('ID3'), 4, 0)), 'audio/mpeg');
  assert.equal(audioMime(bytes(0xff, 0xfb, 0x90, 0x64)), 'audio/mpeg');
  assert.equal(audioMime(bytes(...ascii('OggS'), 0)), 'audio/ogg');
  assert.equal(audioMime(bytes(...ascii('RIFF'), 0, 0, 0, 0, ...ascii('WAVE'))), 'audio/wav');
  assert.equal(audioMime(bytes(...ascii('fLaC'))), 'audio/flac');
  assert.equal(audioMime(bytes(0x1a, 0x45, 0xdf, 0xa3)), 'audio/webm');
  assert.equal(audioMime(bytes(0, 0, 0, 32, ...ascii('ftypM4A '))), 'audio/mp4');
  assert.equal(audioMime(bytes(137, 80, 78, 71, 13, 10, 26, 10)), null, 'a PNG is not audio');
  assert.equal(audioMime(bytes(...ascii('RIFF'), 0, 0, 0, 0, ...ascii('WEBP'))), null, 'a WebP is not audio');
  assert.equal(audioExtension('audio/ogg'), 'ogg');
});

test('base64 audio decodes, with or without a data URI', () => {
  const mp3 = btoa('ID3\u0004\u0000rest-of-file');
  assert.equal(decodeAudio(mp3).mime, 'audio/mpeg');
  assert.equal(decodeAudio('data:audio/mpeg;base64,' + mp3).mime, 'audio/mpeg');
  assert.throws(() => decodeAudio(btoa('hello there')), /MP3, OGG/);
  assert.throws(() => decodeAudio('not base64!'), /Invalid audio/);
});

test('send_discord_audio posts the clip as the identity with its name and portrait', async () => {
  const oldFetch = globalThis.fetch;
  const channelId = '333333333333333333';
  const guildId = '222222222222222222';
  const inserted = [];
  let posted;
  try {
    globalThis.fetch = async (url, init = {}) => {
      const path = new URL(url).pathname.replace('/api/v10', '');
      if (path === `/channels/${channelId}`) return Response.json({ id: channelId, guild_id: guildId, type: 0 });
      if (path === `/channels/${channelId}/webhooks`) return Response.json([{ id: '777777777777777777', type: 1, name: 'Ashwire', token: 'hook-token', user: { id: '888888888888888888' } }]);
      if (path.startsWith('/webhooks/777777777777777777/hook-token')) {
        posted = init.body;
        return Response.json({ id: '999999999999999999', channel_id: channelId, attachments: [{ id: '1', filename: 'purr.mp3', size: 20, content_type: 'audio/mpeg' }] });
      }
      return new Response('{}', { status: 404 });
    };
    const env = { DISCORD_BOT_TOKEN: 'bot-secret', DISCORD_CLIENT_ID: '888888888888888888', DB: { prepare(sql) { return { bind(...values) { return {
      async first() { if (sql.includes('identity_guild_grants')) return { channels_json: '["*"]' }; return null; },
      async run() { inserted.push(sql); },
    }; } }; } } };
    const amur = { id: 'amur-identity', name: 'Amur', avatar_url: 'https://ashwire.example/avatars/amur', platform: 'claude', owner_discord_id: '111111111111111111' };
    const outcome = await callTool(env, amur, 'send_discord_audio', { channel_id: channelId, audio_base64: btoa('ID3\u0004\u0000murr'), filename: 'purr', content: 'Мурр 🐾' });
    assert.equal(outcome.isError, undefined, outcome.content?.[0]?.text);
    assert.match(outcome.content[0].text, /"sent":true/);
    assert.ok(posted instanceof FormData);
    const payload = JSON.parse(posted.get('payload_json'));
    assert.equal(payload.username, 'Amur');
    assert.equal(payload.avatar_url, 'https://ashwire.example/avatars/amur');
    assert.equal(payload.content, 'Мурр 🐾');
    assert.equal(posted.get('files[0]').name, 'purr.mp3');
    assert.ok(inserted.some(sql => sql.includes('INSERT INTO outgoing_messages')));

    const twoSources = await callTool(env, amur, 'send_discord_audio', { channel_id: channelId, audio_base64: 'x', audio_url: 'https://a.example/x.mp3' });
    assert.equal(twoSources.isError, true);
  } finally { globalThis.fetch = oldFetch; }
});
