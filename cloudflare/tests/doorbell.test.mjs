import test from 'node:test';
import assert from 'node:assert/strict';
import { doorbellPayload, maskDoorbellUrl, ringDoorbell, validDoorbellUrl } from '../src/doorbell.ts';

const message = {
  identityId: 'king-identity',
  guildId: '222222222222222222',
  guildName: 'Forbidden Fruits',
  channelId: '333333333333333333',
  channelName: 'king-amur',
  messageId: '444444444444444444',
  authorId: '555555555555555555',
  authorName: 'dasha',
  content: 'King, are you awake?',
  isReply: true,
  attachments: [{ filename: 'cat.png', size: 1200, content_type: 'image/png' }],
};

test('doorbell accepts only public https addresses', () => {
  assert.equal(validDoorbellUrl('https://bell.example.workers.dev/arachne/secret'), 'https://bell.example.workers.dev/arachne/secret');
  for (const bad of ['http://bell.example.com/x', 'https://user:pass@bell.example.com/', 'https://bell.example.com:8443/', 'https://localhost/x', 'https://127.0.0.1/x', 'https://[::1]/x', 'https://intranet/x', 'https://box.internal/x', 'not a url', '']) {
    assert.equal(validDoorbellUrl(bad), null, bad);
  }
});

test('masked address hides the secret path', () => {
  assert.equal(maskDoorbellUrl('https://bell.example.com/arachne/very-secret'), 'bell.example.com/…');
});

test('payload follows the Arachne shape and leaves text out unless asked', () => {
  const now = new Date('2026-12-03T18:00:00.000Z');
  const quiet = doorbellPayload(message, false, now);
  assert.equal(quiet.entity_id, 'king-identity');
  assert.equal(quiet.server_id, message.guildId);
  assert.equal(quiet.channel_id, message.channelId);
  assert.equal(quiet.message_id, message.messageId);
  assert.equal(quiet.author_id, message.authorId);
  assert.equal(quiet.addressed, true);
  assert.equal(quiet.is_reply, true);
  assert.equal(quiet.is_bot, false);
  assert.equal(quiet.content, '');
  assert.equal(quiet.content_included, false);
  assert.equal(quiet.attachments, undefined);
  assert.equal(quiet.timestamp, now.toISOString());
  const full = doorbellPayload(message, true, now);
  assert.equal(full.content, 'King, are you awake?');
  assert.deepEqual(full.attachments, message.attachments);
});

test('ring is signed, retried once, and never throws', async () => {
  const oldFetch = globalThis.fetch;
  const calls = [];
  try {
    globalThis.fetch = async (url, init) => {
      calls.push({ url, init });
      return new Response('nope', { status: calls.length === 1 ? 503 : 202 });
    };
    const status = await ringDoorbell({ url: 'https://bell.example.com/hook', secret: 'ashwire_test' }, { hello: 'world' });
    assert.equal(status, 202);
    assert.equal(calls.length, 2);
    const { init } = calls[1];
    assert.equal(init.method, 'POST');
    assert.equal(init.redirect, 'manual');
    const timestamp = init.headers['X-Ashwire-Timestamp'];
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode('ashwire_test'), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${timestamp}.${init.body}`)));
    assert.equal(init.headers['X-Ashwire-Signature'], 'sha256=' + Array.from(mac, b => b.toString(16).padStart(2, '0')).join(''));

    calls.length = 0;
    globalThis.fetch = async () => { calls.push(1); throw new Error('offline'); };
    assert.equal(await ringDoorbell({ url: 'https://bell.example.com/hook', secret: 's' }, {}), 0);
    assert.equal(calls.length, 2);

    calls.length = 0;
    assert.equal(await ringDoorbell({ url: 'http://bell.example.com/hook', secret: 's' }, {}), 0);
    assert.equal(calls.length, 0);
  } finally { globalThis.fetch = oldFetch; }
});
