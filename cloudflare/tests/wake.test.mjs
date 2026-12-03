import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { runDueWakes, scheduleWakes, sealToken } from '../src/wake.ts';

// Minimal D1 adapter over node:sqlite with the real migrations applied.
function d1() {
  const db = new DatabaseSync(':memory:');
  const dir = new URL('../migrations/', import.meta.url);
  for (const file of readdirSync(dir).filter(name => name.endsWith('.sql')).sort()) db.exec(readFileSync(new URL(file, dir), 'utf8'));
  return {
    raw: db,
    prepare(sql) {
      const statement = params => ({
        bind: (...next) => statement(next),
        async run() { const info = db.prepare(sql).run(...params); return { meta: { changes: Number(info.changes) } }; },
        async first() { return db.prepare(sql).get(...params) ?? null; },
        async all() { return { results: db.prepare(sql).all(...params) }; },
      });
      return statement([]);
    },
  };
}

const identityId = '11111111-1111-1111-1111-111111111111';
const routineId = 'trig_01ABCDEFGHJKLMNOPQRSTUVW';
const token = 'sk-ant-oat01-' + 'x'.repeat(40);

async function setup() {
  const DB = d1();
  const env = { DB, DISCORD_BOT_TOKEN: 'bot-secret' };
  DB.raw.exec(`INSERT INTO users (discord_id, username) VALUES ('777777777777777777', 'dasha');
    INSERT INTO identities (id, owner_discord_id, name, platform) VALUES ('${identityId}', '777777777777777777', 'Amur', 'claude');`);
  const sealed = await sealToken(env, identityId, token);
  DB.raw.prepare('INSERT INTO identity_wake (identity_id, routine_id, token_encrypted, delay_seconds) VALUES (?, ?, ?, 120)').run(identityId, routineId, sealed);
  return env;
}

function addressed(env, n, addressedFlag = 1) {
  env.DB.raw.prepare("INSERT INTO incoming_messages (discord_message_id, identity_id, guild_id, channel_id, author_id, author_name, content, addressed) VALUES (?, ?, '222222222222222222', '333333333333333333', '555555555555555555', 'someone', 'v1:secret-text', ?)").run(String(900000000000000000n + BigInt(n)), identityId, addressedFlag);
}

function wakeRow(env) { return env.DB.raw.prepare('SELECT * FROM identity_wake WHERE identity_id = ?').get(identityId); }

async function withFetch(handler, body) {
  const old = globalThis.fetch;
  globalThis.fetch = handler;
  try { await body(); } finally { globalThis.fetch = old; }
}

test('a burst of addressed messages fires the routine once, with IDs only', async () => {
  const env = await setup();
  const now = 1_000_000;
  addressed(env, 1);
  await scheduleWakes(env, [identityId], now);
  assert.equal(wakeRow(env).due_at, now + 120_000);
  addressed(env, 2);
  addressed(env, 3, 0);
  await scheduleWakes(env, [identityId], now + 30_000);
  assert.equal(wakeRow(env).due_at, now + 120_000, 'later messages join the pending wake');

  const calls = [];
  await withFetch(async (url, init) => { calls.push({ url: String(url), init }); return new Response('{}', { status: 200 }); }, async () => {
    await runDueWakes(env, now + 60_000);
    assert.equal(calls.length, 0, 'not due yet');
    await runDueWakes(env, now + 120_000);
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, `https://api.anthropic.com/v1/claude_code/routines/${routineId}/fire`);
  assert.equal(calls[0].init.headers.Authorization, `Bearer ${token}`);
  assert.equal(calls[0].init.headers['anthropic-version'], '2023-06-01');
  const text = JSON.parse(calls[0].init.body).text;
  assert.match(text, /"Amur": 2 Discord message/);
  assert.match(text, /900000000000000001/);
  assert.match(text, /900000000000000002/);
  assert.doesNotMatch(text, /900000000000000003/, 'unaddressed messages are not sent');
  assert.doesNotMatch(text, /secret-text|someone/, 'content and names never leave Ashwire');
  const row = wakeRow(env);
  assert.equal(row.due_at, null);
  assert.equal(row.last_status, 'ok');

  await withFetch(async () => { throw new Error('should not fire again'); }, () => runDueWakes(env, now + 999_000));
});

test('rate limits retry later; a rejected token pauses the wake', async () => {
  const env = await setup();
  addressed(env, 1);
  await scheduleWakes(env, [identityId], 0);
  await withFetch(async () => new Response('', { status: 429 }), () => runDueWakes(env, 200_000));
  assert.equal(wakeRow(env).due_at, 120_000, 'still due after 429');
  assert.equal(wakeRow(env).last_status, 'http_429');
  await withFetch(async () => new Response('', { status: 401 }), () => runDueWakes(env, 260_000));
  const row = wakeRow(env);
  assert.equal(row.enabled, 0);
  assert.equal(row.due_at, null);
  await scheduleWakes(env, [identityId], 300_000);
  assert.equal(wakeRow(env).due_at, null, 'a paused wake is not scheduled');
});

test('the stored token is encrypted', async () => {
  const env = await setup();
  assert.doesNotMatch(wakeRow(env).token_encrypted, /sk-ant/);
});
