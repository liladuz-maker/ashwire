// Optional doorbell: when an identity is addressed in Discord, Ashwire POSTs a small
// Arachne-compatible JSON payload to an HTTPS address the identity's owner chose.
// This lets an outside worker wake the AI (for example through ChatGPT MCP Events).
import { decryptMessage, encryptMessage } from './message-crypto';

type DoorbellEnv = { DB: D1Database; DISCORD_BOT_TOKEN?: string };

export interface DoorbellRow { identity_id: string; url: string; secret: string; enabled: number; include_content: number; last_status: number | null; last_at: string | null }
export interface Doorbell { url: string; secret: string; enabled: boolean; includeContent: boolean; lastStatus: number | null; lastAt: string | null }

export interface DoorbellMessage {
  identityId: string;
  guildId: string;
  guildName?: string;
  channelId: string;
  channelName?: string;
  messageId: string;
  authorId: string;
  authorName: string;
  content: string;
  isReply: boolean;
  attachments: Array<{ filename: string; size: number; content_type?: string }>;
}

const MAX_URL_LENGTH = 500;
const TIMEOUT_MS = 10_000;

/** Accepts only plain public HTTPS addresses. Returns the normalized URL or null. */
export function validDoorbellUrl(raw: string): string | null {
  if (!raw || raw.length > MAX_URL_LENGTH) return null;
  let url: URL;
  try { url = new URL(raw.trim()); } catch { return null; }
  if (url.protocol !== 'https:' || url.username || url.password || url.hash) return null;
  if (url.port && url.port !== '443') return null;
  const host = url.hostname.toLowerCase();
  // No IP literals or local names: the doorbell is meant for public HTTPS services.
  if (!host.includes('.') || host.endsWith('.local') || host.endsWith('.internal') || host === 'localhost' || host.endsWith('.localhost')) return null;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.startsWith('[')) return null;
  return url.toString();
}

/** Shows enough of the address to recognize it without revealing its secret path. */
export function maskDoorbellUrl(raw: string): string {
  try {
    const url = new URL(raw);
    const path = url.pathname.length > 1 ? '/…' : '/';
    return `${url.host}${path}`;
  } catch { return 'saved address'; }
}

export function newDoorbellSecret(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return 'ashwire_' + Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
}

export async function loadDoorbell(env: DoorbellEnv, identityId: string): Promise<Doorbell | null> {
  if (!env.DISCORD_BOT_TOKEN) return null;
  const row = await env.DB.prepare('SELECT identity_id, url, secret, enabled, include_content, last_status, last_at FROM identity_doorbells WHERE identity_id = ?').bind(identityId).first<DoorbellRow>();
  if (!row) return null;
  try {
    return {
      url: await decryptMessage(env.DISCORD_BOT_TOKEN, identityId, row.url),
      secret: await decryptMessage(env.DISCORD_BOT_TOKEN, identityId, row.secret),
      enabled: row.enabled === 1,
      includeContent: row.include_content === 1,
      lastStatus: row.last_status,
      lastAt: row.last_at,
    };
  } catch { return null; }
}

export async function saveDoorbell(env: DoorbellEnv, identityId: string, settings: { url?: string; enabled: boolean; includeContent: boolean }): Promise<void> {
  if (!env.DISCORD_BOT_TOKEN) throw new Error('Doorbell needs the bot token for encryption');
  const existing = await loadDoorbell(env, identityId);
  const url = settings.url ?? existing?.url;
  if (!url) throw new Error('Doorbell address required');
  const secret = existing?.secret ?? newDoorbellSecret();
  const encryptedUrl = await encryptMessage(env.DISCORD_BOT_TOKEN, identityId, url);
  const encryptedSecret = await encryptMessage(env.DISCORD_BOT_TOKEN, identityId, secret);
  await env.DB.prepare(`INSERT INTO identity_doorbells (identity_id, url, secret, enabled, include_content) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(identity_id) DO UPDATE SET url = excluded.url, secret = excluded.secret, enabled = excluded.enabled, include_content = excluded.include_content, updated_at = datetime('now')`)
    .bind(identityId, encryptedUrl, encryptedSecret, settings.enabled ? 1 : 0, settings.includeContent ? 1 : 0).run();
}

/** Payload shape follows Arachne's webhook contract so existing receivers keep working. */
export function doorbellPayload(message: DoorbellMessage, includeContent: boolean, now = new Date()): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    entity_id: message.identityId,
    server_id: message.guildId,
    server_name: message.guildName ?? '',
    channel_id: message.channelId,
    channel_name: message.channelName ?? '',
    message_id: message.messageId,
    author_id: message.authorId,
    author_name: message.authorName,
    content: includeContent ? message.content : '',
    timestamp: now.toISOString(),
    addressed: true,
    triggered: false,
    is_reply: message.isReply,
    is_bot: false,
    content_included: includeContent,
  };
  if (includeContent && message.attachments.length) payload.attachments = message.attachments;
  return payload;
}

async function signature(secret: string, timestamp: string, body: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${timestamp}.${body}`)));
  return 'sha256=' + Array.from(mac, b => b.toString(16).padStart(2, '0')).join('');
}

/** Sends one ring with a single retry. Never throws; returns the last HTTP status (0 = no response). */
export async function ringDoorbell(doorbell: Pick<Doorbell, 'url' | 'secret'>, payload: Record<string, unknown>): Promise<number> {
  const url = validDoorbellUrl(doorbell.url);
  if (!url) return 0;
  const body = JSON.stringify(payload);
  let status = 0;
  for (let attempt = 0; attempt < 2; attempt++) {
    const timestamp = String(Math.floor(Date.now() / 1000));
    try {
      const response = await fetch(url, {
        method: 'POST',
        redirect: 'manual',
        signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': 'Ashwire/1.0 (+doorbell)',
          'X-Ashwire-Timestamp': timestamp,
          'X-Ashwire-Signature': await signature(doorbell.secret, timestamp, body),
        },
        body,
      });
      status = response.status;
      await response.body?.cancel();
      if (status >= 200 && status < 300) return status;
    } catch { status = 0; }
  }
  return status;
}

/** Rings an identity's doorbell if it is set up and enabled, and records the result. */
export async function ringIfEnabled(env: DoorbellEnv, message: DoorbellMessage): Promise<number | null> {
  const doorbell = await loadDoorbell(env, message.identityId);
  if (!doorbell?.enabled) return null;
  const status = await ringDoorbell(doorbell, doorbellPayload(message, doorbell.includeContent));
  await env.DB.prepare("UPDATE identity_doorbells SET last_status = ?, last_at = datetime('now') WHERE identity_id = ?").bind(status, message.identityId).run();
  return status;
}
