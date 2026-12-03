import { getChannel } from './discord';
import { DurableObject } from 'cloudflare:workers';
import { allowsChannel } from './access';
import { encryptMessage } from './message-crypto';
import { ringIfEnabled } from './doorbell';
import { scheduleWakes } from './wake';

type Env = { DB: D1Database; DISCORD_BOT_TOKEN?: string; DISCORD_CLIENT_ID: string; DISCORD_MESSAGE_CONTENT_INTENT?: string };
type Session = { session_id: string; resume_url: string; seq: number | null };
type Packet = { op: number; t?: string; s?: number | null; d?: unknown };
type Message = { id: string; guild_id?: string; channel_id: string; content: string; webhook_id?: string; author: { id: string; username: string; bot?: boolean }; mentions?: Array<{ id: string }>; mention_roles?: string[]; message_reference?: { message_id?: string }; attachments?: Array<{ id: string; filename: string; size: number; content_type?: string; description?: string }> };
type Grant = { identity_id: string; name: string; channels_json: string; role_id: string | null };

export class DiscordGateway extends DurableObject<Env> {
  private socket: WebSocket | null = null;
  private session: Session | null = null;
  private heartbeatTimer: number | null = null;
  private firstHeartbeat: number | null = null;
  private openTimer: number | null = null;
  private acked = true;
  private status = 'idle';

  private clearHeartbeat(): void {
    if (this.heartbeatTimer !== null) clearInterval(this.heartbeatTimer);
    if (this.firstHeartbeat !== null) clearTimeout(this.firstHeartbeat);
    this.heartbeatTimer = null;
    this.firstHeartbeat = null;
    if (this.openTimer !== null) clearTimeout(this.openTimer);
    this.openTimer = null;
  }

  private send(op: number, data: unknown): void {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify({ op, d: data }));
  }

  private heartbeat(): void {
    if (!this.acked) {
      this.socket?.close(4000, 'Heartbeat not acknowledged');
      return;
    }
    this.acked = false;
    this.send(1, this.session?.seq ?? null);
  }

  private async openGateway(): Promise<void> {
    if (!this.env.DISCORD_BOT_TOKEN) return;
    const intentMode = this.env.DISCORD_MESSAGE_CONTENT_INTENT === 'true' ? 'full' : 'mentions';
    const previousMode = await this.ctx.storage.get<string>('intent_mode');
    if (previousMode !== intentMode) {
      this.socket?.close(4000, 'Gateway intents changed');
      this.socket = null;
      this.session = null;
      await this.ctx.storage.delete('session');
    }
    if (this.socket && this.socket.readyState !== WebSocket.CLOSED) return;
    await this.ctx.storage.put('intent_mode', intentMode);
    this.session = await this.ctx.storage.get<Session>('session') || null;
    this.status = 'connecting';
    try {
      let url = this.session?.resume_url;
      if (!url) {
        const response = await fetch('https://discord.com/api/v10/gateway/bot', { headers: { Authorization: `Bot ${this.env.DISCORD_BOT_TOKEN}` } });
        if (!response.ok) throw new Error(`Gateway discovery ${response.status}`);
        url = (await response.json() as { url: string }).url;
      }
      const gatewayUrl = new URL(url);
      gatewayUrl.searchParams.set('v', '10');
      gatewayUrl.searchParams.set('encoding', 'json');
      const socket = new WebSocket(gatewayUrl.toString());
      this.socket = socket;
      this.openTimer = setTimeout(() => { if (socket.readyState === WebSocket.CONNECTING) socket.close(4000, 'Connection timed out'); }, 30_000) as unknown as number;
      socket.addEventListener('open', () => { if (this.openTimer !== null) clearTimeout(this.openTimer); this.openTimer = null; });
      socket.addEventListener('message', event => {
        if (typeof event.data !== 'string') return;
        try { this.ctx.waitUntil(this.onPacket(JSON.parse(event.data) as Packet)); } catch { this.status = 'invalid_packet'; }
      });
      socket.addEventListener('close', event => {
        this.clearHeartbeat();
        if (this.socket === socket) this.socket = null;
        this.status = `closed:${event.code}`;
        if ([4004, 4010, 4011, 4013, 4014].includes(event.code)) this.ctx.waitUntil(this.ctx.storage.delete('session'));
        this.ctx.waitUntil(this.ctx.storage.setAlarm(Date.now() + 30_000));
      });
      socket.addEventListener('error', () => { this.status = 'socket_error'; });
      await this.ctx.storage.setAlarm(Date.now() + 5 * 60_000);
    } catch {
      this.status = 'connection_failed';
      await this.ctx.storage.setAlarm(Date.now() + 30_000);
    }
  }

  private async onPacket(packet: Packet): Promise<void> {
    if (typeof packet.s === 'number') {
      if (this.session) this.session.seq = packet.s;
      if (this.session) await this.ctx.storage.put('session', this.session);
    }
    if (packet.op === 10) {
      const interval = (packet.d as { heartbeat_interval: number }).heartbeat_interval;
      this.acked = true;
      this.clearHeartbeat();
      this.firstHeartbeat = setTimeout(() => {
        this.heartbeat();
        this.heartbeatTimer = setInterval(() => this.heartbeat(), interval) as unknown as number;
      }, Math.floor(Math.random() * interval)) as unknown as number;
      if (this.session && this.env.DISCORD_BOT_TOKEN) this.send(6, { token: this.env.DISCORD_BOT_TOKEN, session_id: this.session.session_id, seq: this.session.seq });
      else this.send(2, { token: this.env.DISCORD_BOT_TOKEN, intents: (1 << 0) | (1 << 9) | (this.env.DISCORD_MESSAGE_CONTENT_INTENT === 'true' ? 1 << 15 : 0), properties: { os: 'cloudflare', browser: 'ashwire', device: 'ashwire' } });
      return;
    }
    if (packet.op === 11) { this.acked = true; return; }
    if (packet.op === 1) { this.heartbeat(); return; }
    if (packet.op === 7) { this.socket?.close(4000, 'Reconnect requested'); return; }
    if (packet.op === 9) {
      if (packet.d === false) { this.session = null; await this.ctx.storage.delete('session'); }
      this.socket?.close(4000, 'Invalid session');
      return;
    }
    if (packet.op !== 0) return;
    if (packet.t === 'READY') {
      const ready = packet.d as { session_id: string; resume_gateway_url: string };
      this.session = { session_id: ready.session_id, resume_url: ready.resume_gateway_url, seq: packet.s ?? null };
      await this.ctx.storage.put('session', this.session);
      this.status = 'connected';
    } else if (packet.t === 'RESUMED') this.status = 'connected';
    else if (packet.t === 'MESSAGE_CREATE') await this.onMessage(packet.d as Message);
  }

  private async onMessage(message: Message): Promise<void> {
    if (!message.guild_id || (!message.content && !message.attachments?.length) || message.author.bot || message.webhook_id) return;
    const botMentioned = !!message.mentions?.some(user => user.id === this.env.DISCORD_CLIENT_ID);
    const roleMentions = new Set(message.mention_roles || []);
    const fullFeed = this.env.DISCORD_MESSAGE_CONTENT_INTENT === 'true';
    if (!fullFeed && !botMentioned) return;
    const rows = await this.env.DB.prepare('SELECT g.identity_id, i.name, g.channels_json, g.role_id FROM identity_guild_grants g JOIN identities i ON i.id = g.identity_id WHERE g.guild_id = ?').bind(message.guild_id).all<Grant>();
    if (!rows.results.length || !this.env.DISCORD_BOT_TOKEN) return;
    const channel = await getChannel(this.env.DISCORD_BOT_TOKEN, message.channel_id);
    if (channel.guild_id !== message.guild_id) return;
    const parent = [10, 11, 12].includes(channel.type) ? channel.parent_id : undefined;
    const candidates = rows.results.filter(row => allowsChannel(row.channels_json, message.channel_id, parent));
    if (!candidates.length) return;
    const addressed = candidates.filter(row => row.role_id && roleMentions.has(row.role_id));
    // A Discord reply to an identity's own post addresses that identity, as it does in Arachne.
    let repliedTo: string | null = null;
    const referenced = message.message_reference?.message_id;
    if (referenced) {
      const owner = await this.env.DB.prepare('SELECT identity_id FROM outgoing_messages WHERE message_id = ?').bind(referenced).first<{ identity_id: string }>();
      const target = owner && candidates.find(row => row.identity_id === owner.identity_id);
      if (target) {
        repliedTo = target.identity_id;
        if (!addressed.some(row => row.identity_id === target.identity_id)) addressed.push(target);
      }
    }
    const clean = message.content.replace(new RegExp(`<@!?${this.env.DISCORD_CLIENT_ID}>`, 'g'), '').replace(/<@&\d+>/g, '').trim();
    if (botMentioned && !addressed.length) {
      const fallback = candidates.length === 1 ? candidates[0] : candidates.find(row => clean.toLowerCase().startsWith(row.name.toLowerCase()));
      if (fallback) addressed.push(fallback);
    }
    const addressedIds = new Set(addressed.map(row => row.identity_id));
    const selected = fullFeed ? candidates : addressed;
    if (!selected.length) return;
    const attachments = (message.attachments || []).map(({ id, filename, size, content_type, description }) => ({ id, filename, size, content_type, description }));
    for (const entity of selected) {
      const content = addressedIds.has(entity.identity_id) ? clean : message.content;
      if (!content && !attachments.length) continue;
      const encrypted = await encryptMessage(this.env.DISCORD_BOT_TOKEN!, entity.identity_id, content.slice(0, 4000));
      const encryptedAttachments = await encryptMessage(this.env.DISCORD_BOT_TOKEN!, entity.identity_id, JSON.stringify(attachments));
      await this.env.DB.prepare('INSERT OR IGNORE INTO incoming_messages (discord_message_id, identity_id, guild_id, channel_id, author_id, author_name, content, addressed, attachments_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').bind(message.id, entity.identity_id, message.guild_id, message.channel_id, message.author.id, message.author.username, encrypted, addressedIds.has(entity.identity_id) ? 1 : 0, encryptedAttachments).run();
      await this.env.DB.prepare('DELETE FROM incoming_messages WHERE identity_id = ? AND seq NOT IN (SELECT seq FROM incoming_messages WHERE identity_id = ? ORDER BY seq DESC LIMIT 500)').bind(entity.identity_id, entity.identity_id).run();
    }
    if (!addressed.length) return;
    // Doorbell, Claude side: schedule a routine wake; the minute cron fires it after the identity's delay.
    try { await scheduleWakes(this.env, addressed.map(row => row.identity_id)); } catch { /* Never block the feed. */ }
    const guildRow = await this.env.DB.prepare('SELECT name FROM guilds WHERE id = ?').bind(message.guild_id).first<{ name: string }>();
    for (const entity of addressed) {
      // Doorbells ring only for addressed identities; failures never block the message feed.
      this.ctx.waitUntil(ringIfEnabled(this.env, {
        identityId: entity.identity_id,
        guildId: message.guild_id,
        guildName: guildRow?.name,
        channelId: message.channel_id,
        channelName: channel.name,
        messageId: message.id,
        authorId: message.author.id,
        authorName: message.author.username,
        content: clean,
        isReply: repliedTo === entity.identity_id,
        attachments: attachments.map(({ filename, size, content_type }) => ({ filename, size, content_type })),
      }).catch(() => null));
    }
  }

  async fetch(request: Request): Promise<Response> {
    const path = new URL(request.url).pathname;
    if (path === '/status') return Response.json({ status: this.status, connected: this.socket?.readyState === WebSocket.OPEN });
    if (path !== '/ensure') return new Response('Not found', { status: 404 });
    const active = await this.env.DB.prepare("SELECT 1 FROM identity_guild_grants WHERE channels_json != '[]' LIMIT 1").first();
    if (!active) {
      this.socket?.close(1000, 'No approved channels');
      await this.ctx.storage.deleteAlarm();
      this.status = 'idle';
      return Response.json({ status: this.status });
    }
    await this.openGateway();
    return Response.json({ status: this.status });
  }

  async alarm(): Promise<void> {
    await this.fetch(new Request('https://gateway/ensure'));
    if (this.socket) await this.ctx.storage.setAlarm(Date.now() + 5 * 60_000);
  }
}
