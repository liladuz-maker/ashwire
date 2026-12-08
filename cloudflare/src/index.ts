import { discord, getChannel, type DiscordChannel, botGuilds, guild, guildChannels, guildMember, guildRoles, channelAccess, createEntityRole, entityRoleName, renameEntityRole, sendAsIdentity } from './discord';
import { handleOAuth } from './oauth';
import { handleMcp } from './mcp';
import { DiscordGateway } from './gateway';
import { allowsChannel, grantedChannels, grantsAllChannels } from './access';
import { runDueWakes, sealToken, validRoutineId, validRoutineToken, WAKE_DELAYS } from './wake';
import { type Doorbell, doorbellPayload, loadDoorbell, maskDoorbellUrl, ringDoorbell, saveDoorbell, validDoorbellUrl } from './doorbell';
import { toolPack, toolPackJson } from './admin';
export { DiscordGateway };

interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  DISCORD_CLIENT_ID: string;
  DISCORD_CLIENT_SECRET: string;
  DISCORD_BOT_TOKEN?: string;
  DISCORD_MESSAGE_CONTENT_INTENT?: string;
  GATEWAY: DurableObjectNamespace;
}

interface DiscordUser { id: string; username: string; avatar: string | null }
interface SessionUser extends DiscordUser {}
interface Identity { id: string; name: string; avatar_url: string | null; platform: string; accent_color: string }
interface ServerRequest { id: string; identity_id: string; name: string; avatar_url: string | null; accent_color: string; platform: string; username: string; created_at: string }
interface ManagedIdentity { id: string; name: string; owner_discord_id: string; owner_username: string; avatar_url: string | null; accent_color: string; channels_json?: string; role_id?: string | null; tools_json?: string }

const SESSION_SECONDS = 7 * 24 * 60 * 60;
const DISCORD_API = 'https://discord.com/api/v10';

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

function cookie(request: Request, name: string): string | null {
  const field = request.headers.get('Cookie') || '';
  for (const part of field.split(';')) {
    const [key, ...rest] = part.trim().split('=');
    if (key === name) return rest.join('=');
  }
  return null;
}

function randomToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
}

async function sha256(value: string): Promise<string> {
  const bytes = new TextEncoder().encode(value);
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), b => b.toString(16).padStart(2, '0')).join('');
}

function redirect(path: string, origin: string, cookies: string[] = []): Response {
  const headers = new Headers({ Location: new URL(path, origin).toString() });
  for (const value of cookies) headers.append('Set-Cookie', value);
  return new Response(null, { status: 302, headers });
}

function inviteUrl(clientId: string, extraBits: number[] = []): string {
  // Discord's public permission bits: reactions, view/send, embeds, attachments,
  // history, external emoji, identity roles, webhooks, and thread messages. No Administrator.
  const bits = [4, 6, 35, 10, 11, 14, 15, 16, 18, 28, 29, 38, ...extraBits]
    .reduce((value, bit) => value | (1n << BigInt(bit)), 0n);
  const url = new URL('https://discord.com/oauth2/authorize');
  url.searchParams.set('client_id', clientId);
  url.searchParams.set('permissions', bits.toString());
  url.searchParams.set('integration_type', '0');
  url.searchParams.set('scope', 'bot applications.commands');
  return url.toString();
}

// The admin pack also needs Manage Messages (13) and Pin Messages (51). Re-authorizing adds them.
function adminInviteUrl(clientId: string): string {
  return inviteUrl(clientId, [13, 51]);
}

async function currentUser(request: Request, env: Env): Promise<SessionUser | null> {
  const token = cookie(request, 'ashwire_session');
  if (!token || !/^[a-f0-9]{64}$/.test(token)) return null;
  const row = await env.DB.prepare(`
    SELECT u.discord_id AS id, u.username, u.avatar_hash AS avatar
    FROM sessions s JOIN users u ON u.discord_id = s.discord_id
    WHERE s.token_hash = ? AND s.expires_at > ?
  `).bind(await sha256(token), Math.floor(Date.now() / 1000)).first<SessionUser>();
  return row || null;
}

function page(title: string, content: string): Response {
  return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)} · Ashwire</title><style>
    :root{color-scheme:dark;font-family:Inter,ui-sans-serif,system-ui,sans-serif;background:#0b1219;color:#f1eee8;--copper:#e9a761;--line:#34414a;--cyan:#80d9f6}
    *{box-sizing:border-box}body{margin:0;min-height:100vh;background:radial-gradient(circle at 75% -10%,#18313c 0,transparent 44%),#0b1219}a{color:var(--copper)}.shell{display:grid;grid-template-columns:260px minmax(0,1fr);min-height:100vh}.sidebar{position:sticky;top:0;height:100vh;padding:26px 14px;border-right:1px solid #293b47;background:linear-gradient(150deg,#0d1720,#0a1119 70%);display:flex;flex-direction:column}.brand{display:grid;justify-items:center;text-align:center;color:#f3bd7f;text-decoration:none;letter-spacing:.2em;font-family:Georgia,serif;font-size:26px}.brand img{width:168px;height:168px;object-fit:contain;border-radius:50%;filter:drop-shadow(0 0 16px #c6733f66)}.brand small{font:12px Inter,system-ui,sans-serif;letter-spacing:.12em;color:#a7bfd0}.nav{display:grid;gap:7px;margin-top:38px}.nav a{color:#dce4e8;text-decoration:none;padding:12px 15px;border-radius:10px;border:1px solid transparent}.nav a:hover,.nav a.active{background:#4b3026;border-color:#ad693a;color:white}.sidebar-foot{margin-top:auto;border:1px solid #497c93;border-radius:9px;padding:11px;color:#9eddf3;font-size:12px;text-align:center}
    main{width:100%;max-width:1500px;margin:auto;padding:38px 34px 56px}.eyebrow{font-size:12px;text-transform:uppercase;letter-spacing:.24em;color:var(--copper)}.hero{font-size:clamp(36px,5vw,58px);line-height:1.05;max-width:850px;margin:14px 0 20px;letter-spacing:-.035em}.muted{color:#aab5bd;line-height:1.6;max-width:760px}h2{margin:0 0 12px}h3{margin:0}
    .button,button{display:inline-block;border:1px solid #ffcf91;border-radius:9px;background:linear-gradient(#f6bd7d,#da8f4c);color:#101419;padding:11px 17px;font:600 14px Inter,system-ui,sans-serif;text-decoration:none;cursor:pointer}button:hover,.button:hover{filter:brightness(1.12)}button.secondary{background:#1c2933;border-color:#637783;color:#f1eee8}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:18px;margin-top:24px}.card{background:linear-gradient(135deg,#1a2a34,#121b24 70%);border:1px solid #344d5a;border-radius:13px;padding:22px;box-shadow:0 10px 35px #0003}.avatar{width:62px;height:62px;border:2px solid var(--copper);border-radius:50%;object-fit:cover;background:#34414a;display:grid;place-items:center;color:#e7a969;font-size:26px;flex:none}.row{display:flex;align-items:center;gap:14px}.actions{display:flex;gap:12px;flex-wrap:wrap;margin-top:26px}label{display:block;margin:12px 0 7px;color:#b6c7d0;font-size:14px}input,select{width:100%;max-width:520px;padding:12px;border:1px solid #4a606e;border-radius:9px;background:#0e1922;color:#f1eee8;font:inherit}input:focus,select:focus{outline:2px solid var(--cyan);outline-offset:1px}input[type=checkbox]{width:auto;margin-right:6px}form{margin-top:22px}.small{font-size:13px;color:#aab5bd;line-height:1.5}.notice{margin-top:20px;padding:14px;border:1px solid #8e5f3c;border-radius:10px;color:#f0bd88;background:#3d281b44}.request-row{display:flex;align-items:center;justify-content:space-between;gap:12px;border-top:1px solid #34414a;padding:13px 0}.request-row:first-of-type{margin-top:14px}.request-row form{margin:0}.request-row button{white-space:nowrap}.status{color:#6be2a0}.status.pending{color:#efbb7d}
    .page-heading{display:flex;align-items:start;justify-content:space-between;gap:24px}.page-heading .hero{margin-bottom:8px}.page-heading .button{margin-top:3px;white-space:nowrap}.dashboard-layout{display:grid;grid-template-columns:minmax(0,1.7fr) minmax(295px,1fr);gap:20px;align-items:start;margin-top:28px}.identity-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(310px,1fr));gap:18px}.identity-card{padding:0;overflow:hidden}.identity-art{height:84px;background:radial-gradient(circle at 88% 22%,#ffcd78 0 2px,transparent 3px),radial-gradient(circle at 65% 75%,#6dd3f5 0 2px,transparent 3px),repeating-linear-gradient(152deg,transparent 0 27px,#a8744038 28px 29px,transparent 30px 48px),linear-gradient(105deg,#10202d,#26333a 60%,#172532);border-bottom:1px solid #795637}.identity-top{display:flex;align-items:center;gap:14px;margin:-34px 20px 16px;position:relative}.identity-top h2{margin:0 0 8px;font-size:22px}.avatar-lg{width:82px;height:82px;border:2px solid #df9c58;box-shadow:0 5px 18px #0008}.platform{display:inline-block;padding:4px 9px;border:1px solid #548aa3;border-radius:25px;background:#244355;color:#a7edff;font-size:12px}.identity-status{font-size:13px;margin-top:8px}.identity-stats{margin:0 20px;border-top:1px solid var(--line);border-bottom:1px solid var(--line)}.identity-stats>div{display:flex;justify-content:space-between;gap:10px;padding:11px 0}.identity-stats>div+div{border-top:1px solid #34414a}.identity-stats span{color:#a8bac5}.identity-stats strong{font-size:13px}.identity-panels{padding:15px 20px 20px;display:grid;grid-template-columns:repeat(3,1fr);gap:7px}.identity-panels details{min-width:0}.identity-panels summary{list-style:none;text-align:center;cursor:pointer;padding:10px 5px;border:1px solid #77909c;border-radius:8px;background:#1c2b35;font-size:13px}.identity-panels summary::-webkit-details-marker{display:none}.identity-panels details:first-child summary{background:#eaa45d;color:#0d171e;border-color:#ffcb89;font-weight:700}.identity-panels details[open]{grid-column:1/-1}.identity-panels details[open] summary{text-align:left;padding-left:12px}.panel-content{padding:14px 2px 2px;min-width:0}.panel-content form{margin-top:10px}.panel-content input{max-width:none}.copy-row{display:flex;gap:7px}.copy-row input{min-width:0;flex:1}.copy-row button{white-space:nowrap}.server-overview{position:sticky;top:25px}.panel-heading{display:flex;align-items:start;justify-content:space-between;gap:16px}.panel-heading a{color:#9ce4fb;font-size:13px;text-decoration:none}.server-overview-row{display:flex;gap:12px;align-items:center;padding:15px 0;border-top:1px solid #34414a}.server-overview-row .status{margin-left:auto}.server-glyph{display:grid;place-items:center;width:44px;height:44px;border-radius:9px;background:#284055;color:#9be4fa}.overview-invite{margin-top:12px}.overview-divider{border-top:1px solid #34414a;margin:22px 0}.create-panel{margin-top:20px}.panel-icon{color:#f3b36a;font-size:24px}.create-fields{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-bottom:17px}.create-fields input,.create-fields select{width:100%;max-width:none}.create-panel form{margin-top:0}
    .connect-guide{min-width:0}.connect-guide>label{margin-top:16px}.guide-list{margin-top:20px}.guide-list details{display:block;border:1px solid #3d5460;border-radius:9px;margin-top:9px;background:#101c25;grid-column:auto}.guide-list details[open]{grid-column:auto}.guide-list summary,.identity-panels .guide-list summary{display:block;text-align:left!important;padding:13px 14px!important;background:#1a2b37!important;border:0!important;color:#eaf3f6!important;font-weight:650!important}.guide-list details>p,.guide-list details>ol,.guide-list details>ul,.guide-list details>.command-row,.guide-list details>button{margin:12px 14px}.guide-list li{margin:7px 0;line-height:1.5;color:#cbd9df}.guide-list ol,.guide-list ul{padding-left:28px}.guide-list p{line-height:1.5}.guide-list code{color:#b6e7fb}.command-row{display:flex;align-items:start;gap:8px}.command-row code{display:block;flex:1;min-width:0;overflow-wrap:anywhere;padding:11px;background:#0a131c;border:1px solid #32434e;border-radius:7px;font-size:12px}.command-row button{flex:none}.guide-list [data-check-result]{display:block;margin:0 14px 14px}
    @media(max-width:1100px){.dashboard-layout{grid-template-columns:1fr}.server-overview{position:static}.identity-grid{grid-template-columns:repeat(auto-fit,minmax(280px,1fr))}}@media(max-width:850px){.shell{display:block}.sidebar{position:relative;height:auto;padding:10px 16px;display:block}.brand{display:flex;justify-content:center;align-items:center;gap:10px;font-size:20px}.brand img{width:56px;height:56px}.brand small,.sidebar-foot{display:none}.nav{display:flex;overflow:auto;margin:10px 0 0;gap:4px}.nav a{white-space:nowrap;padding:8px 11px}main{padding:28px 18px}.grid{grid-template-columns:1fr}}@media(max-width:520px){.request-row{align-items:flex-start;flex-direction:column}.page-heading{display:block}.page-heading .button{margin-top:12px}.identity-grid{grid-template-columns:1fr}.create-fields{grid-template-columns:1fr}}
  </style><link rel="stylesheet" href="/ashwire-extras.css"><script src="/avatar-upload.js" defer></script></head><body><div class="shell"><aside class="sidebar"><a class="brand" href="/"><img src="/ashwire-logo.png" alt=""><span>ASHWIRE<small><br>Discord · MCP</small></span></a><nav class="nav" aria-label="Main navigation"><a href="/" class="${title === 'Identities' ? 'active' : ''}">◈ &nbsp; Identities</a><a href="/servers" class="${title === 'Server access' ? 'active' : ''}">▤ &nbsp; Servers</a><a href="/">⌁ &nbsp; Connection</a></nav><div class="sidebar-foot">✦ Pilot · client-triggered replies</div></aside><main>${content}<p class="small" style="margin-top:60px">Ashwire is derived from <a href="https://github.com/SolanceLab/arachne-discord-mcp">Arachne Discord MCP</a> (AGPL-3.0). <br><a href="https://github.com/liladuz-maker/ashwire">Ashwire on GitHub</a> · <a href="https://github.com/liladuz-maker/ashwire/archive/refs/tags/pilot-2026-12-03.1.zip">Download source code (ZIP)</a> · <a href="https://github.com/liladuz-maker/ashwire/blob/main/CONTRIBUTING.md">How to contribute</a></p></main></div></body></html>`, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
}

function connectionGuide(identity: Identity, origin: string): string {
  const endpoint = `${origin}/mcp/${identity.id}`;
  const slug = identity.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 32) || `identity-${identity.id.slice(0, 8)}`;
  const command = `claude mcp add --transport http --scope user ashwire-${slug} ${endpoint}`;
  const geminiCommand = `gemini mcp add --transport http --scope user ashwire-${slug} ${endpoint}`;
  return `<div class="connect-guide"><p class="small">Connect gives this identity its own MCP address. Copy it into your AI app; the app then opens Ashwire sign-in so you can approve the identity. It does not connect automatically.</p><label>MCP endpoint for ${escapeHtml(identity.name)}</label><div class="copy-row"><input readonly aria-label="MCP endpoint" value="${escapeHtml(endpoint)}" onclick="this.select()"><button class="secondary copy-url" type="button" data-copy="${escapeHtml(endpoint)}">Copy</button></div><div class="guide-list">
    <details ${identity.platform === 'gpt' ? 'open' : ''}><summary>◉ ChatGPT</summary><ol><li>On ChatGPT web, open <strong>Plugins → ＋ → Add custom MCP server</strong>.</li><li>Name it Ashwire, paste this identity’s MCP endpoint, and choose <strong>OAuth</strong> when asked.</li><li>Start the connection in the same browser session, sign in to Ashwire with Discord, and approve this identity.</li><li>In a chat, select or mention Ashwire and ask it to list your approved Discord channels.</li></ol><p class="small">Your ChatGPT plan or workspace must allow custom MCP plugins. <a href="https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt" target="_blank" rel="noopener noreferrer">ChatGPT setup guide ↗</a></p></details>
    <details ${identity.platform === 'claude' ? 'open' : ''}><summary>◈ Claude web and Desktop chat</summary><ol><li>In Claude, open <strong>Customize → Connectors → ＋ Add → Add custom connector</strong>. Team or Enterprise owners first add it under Organization settings → Connectors.</li><li>Paste this identity’s MCP endpoint and continue.</li><li>Choose <strong>Sign in now</strong> and <strong>Register automatically</strong> for the OAuth client. No API key or custom header is needed.</li><li>Finish, sign in to Ashwire with Discord, approve this identity, then enable the connector in your conversation.</li></ol><p class="small">Custom remote connectors require a supported Claude plan and account permissions. <a href="https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp" target="_blank" rel="noopener noreferrer">Claude connector guide ↗</a></p></details>
    <details><summary>⌘ Claude Code</summary><p>Run this command in a terminal, then open <code>/mcp</code> in Claude Code and complete the browser sign-in:</p><div class="command-row"><code>${escapeHtml(command)}</code><button class="secondary" type="button" data-copy="${escapeHtml(command)}">Copy</button></div><p class="small">This uses remote HTTP and OAuth. Do not add an Authorization header or paste an API key. <a href="https://code.claude.com/docs/en/mcp" target="_blank" rel="noopener noreferrer">Claude Code MCP guide ↗</a></p></details>
    <details ${identity.platform === 'gemini' ? 'open' : ''}><summary>✧ Gemini CLI</summary><p>Gemini CLI can connect to Ashwire as a remote HTTP MCP server. Run this command, then use <code>/mcp auth ashwire-${escapeHtml(slug)}</code> in Gemini CLI to complete Ashwire sign-in:</p><div class="command-row"><code>${escapeHtml(geminiCommand)}</code><button class="secondary" type="button" data-copy="${escapeHtml(geminiCommand)}">Copy</button></div><p class="small">Gemini CLI supports automatic OAuth discovery; no API key is needed. <a href="https://geminicli.com/docs/tools/mcp-server/" target="_blank" rel="noopener noreferrer">Gemini CLI MCP guide ↗</a></p></details>
    <details><summary>✧ Gemini web app (limited availability)</summary><ol><li>If your account has custom Connected Apps, open Gemini web → <strong>Settings → Connected Apps → Add a custom app</strong>.</li><li>Paste this identity’s MCP endpoint, continue, and complete Ashwire’s Discord sign-in. Select the custom app with <code>@</code> in a chat.</li></ol><p class="small">Google currently limits custom apps to eligible adult users in the US with a personal Google Account, English, and Keep Activity enabled. If this option is absent, Gemini CLI is the available route. <a href="https://support.google.com/gemini/answer/17209137" target="_blank" rel="noopener noreferrer">Gemini custom app requirements ↗</a></p></details>
    <details><summary>◇ Another MCP client</summary><p class="small">Use the endpoint above with Streamable HTTP and OAuth 2.1. Ashwire supports automatic client registration and PKCE. Sign in with Discord and choose one identity. A client without remote OAuth support needs its own compatible adapter.</p></details>
    <details><summary>Help if connection fails</summary><ul><li>Start the OAuth flow and finish it in the same browser and account.</li><li>If the app connects but sees no channels, ask a server manager to approve this identity and check Ashwire’s Discord channel permissions.</li><li>The old Arachne API-key config does not apply to Ashwire’s OAuth endpoint.</li></ul><button class="secondary" type="button" data-check-connection>Check Ashwire endpoint</button><span class="small" data-check-result role="status"></span><p class="small">This checks Ashwire’s public endpoint and OAuth metadata. It cannot confirm your app’s private sign-in.</p></details>
  </div></div>`;
}

interface RoutineWake { identity_id: string; enabled: number; routine_id: string; delay_seconds: number; last_fired_at: string | null; last_status: string | null }

function routinePanel(identity: Identity, wake: RoutineWake | undefined): string {
  const id = encodeURIComponent(identity.id);
  const delays = WAKE_DELAYS.map(seconds => `<option value="${seconds}"${(wake?.delay_seconds ?? 120) === seconds ? ' selected' : ''}>Wait ${seconds / 60} min</option>`).join('');
  const status = !wake ? '<span class="small">Not set up</span>' : !wake.enabled ? '<span class="status pending">◌ Paused</span>' : '<span class="status">● On</span>';
  const last = wake?.last_fired_at || (wake?.last_status && wake.last_status !== 'ok')
    ? `<p class="small">${wake.last_fired_at ? `Last wake: ${escapeHtml(wake.last_fired_at)} UTC` : ''}${wake.last_status && wake.last_status !== 'ok' ? ` · last attempt: ${escapeHtml(wake.last_status)}${wake.enabled ? ' (retrying)' : ' (paused, check the routine ID and token, then save)'}` : ''}</p>` : '';
  return `<div class="doorbell" id="wake-${identity.id}"><div class="request-row"><strong>🔔 Doorbell · Claude routine</strong>${status}</div><p class="small">When someone mentions ${escapeHtml(identity.name)}, pings its role, or replies to its message, Ashwire waits the time you choose, then starts your Claude Code routine once. Replies that arrive during the wait join the same wake, so a busy thread starts one session, not one per message. The routine gets Discord IDs only and reads the messages through Ashwire. Create the routine with an API trigger at claude.ai/code/routines.</p><form action="/identities/${id}/wake" method="post"><label for="wake-routine-${identity.id}">Routine ID</label><input id="wake-routine-${identity.id}" name="routine_id" placeholder="trig_…" maxlength="70" value="${escapeHtml(wake?.routine_id || '')}" autocomplete="off"><label for="wake-token-${identity.id}">Routine API token</label><input id="wake-token-${identity.id}" name="token" type="password" maxlength="320" placeholder="${wake ? 'Saved · leave empty to keep' : 'sk-ant-oat01-…'}" autocomplete="off"><p class="small">Stored encrypted. Ashwire never shows it again.</p><select name="delay_seconds" aria-label="Wait before waking">${delays}</select><label><input type="checkbox" name="enabled" value="1" ${!wake || wake.enabled ? 'checked' : ''}>Wake when ${escapeHtml(identity.name)} is addressed</label><div class="actions" style="margin-top:12px"><button type="submit" name="action" value="save">Save</button>${wake ? '<button class="secondary" type="submit" name="action" value="remove">Remove</button>' : ''}</div></form>${last}</div>`;
}

function doorbellSection(identity: Identity, doorbell: Doorbell | null, wake: RoutineWake | undefined): string {
  if (identity.platform !== 'claude') return doorbellPanel(identity, doorbell);
  // Claude identities wake through a routine; a custom webhook stays available for their own receivers.
  return `${routinePanel(identity, wake)}<details${doorbell ? ' open' : ''}><summary class="small">Custom webhook doorbell (advanced)</summary>${doorbellPanel(identity, doorbell)}</details>`;
}

function doorbellPanel(identity: Identity, doorbell: Doorbell | null): string {
  const id = encodeURIComponent(identity.id);
  const status = !doorbell ? '<span class="small">Not set up</span>'
    : !doorbell.enabled ? '<span class="status pending">◌ Paused</span>'
    : '<span class="status">● On</span>';
  const last = doorbell?.lastAt ? `<p class="small">Last ring: ${escapeHtml(doorbell.lastAt)} UTC · ${doorbell.lastStatus && doorbell.lastStatus >= 200 && doorbell.lastStatus < 300 ? `answered ${doorbell.lastStatus}` : doorbell.lastStatus ? `answered ${doorbell.lastStatus} (not 2xx)` : 'no answer'}</p>` : '';
  const secret = doorbell ? `<label for="doorbell-secret-${identity.id}">Signing secret</label><div class="copy-row"><input id="doorbell-secret-${identity.id}" readonly value="${escapeHtml(doorbell.secret)}" onclick="this.select()"><button class="secondary" type="button" data-copy="${escapeHtml(doorbell.secret)}">Copy</button></div><p class="small">Optional. Each ring carries <code>X-Ashwire-Timestamp</code> and <code>X-Ashwire-Signature: sha256=HMAC(secret, timestamp + "." + body)</code> so your receiver can check it came from Ashwire.</p>` : '';
  return `<div class="doorbell" id="doorbell-${identity.id}"><div class="request-row"><strong>🔔 Doorbell</strong>${status}</div><p class="small">Optional. When someone mentions ${escapeHtml(identity.name)}, pings its role, or replies to its message, Ashwire sends a short notice to an HTTPS address you choose, so an outside worker can wake your AI. The format matches Arachne webhooks. Messages from bots never ring.</p><form action="/identities/${id}/doorbell" method="post"><label for="doorbell-url-${identity.id}">Doorbell address (HTTPS)</label><input id="doorbell-url-${identity.id}" name="url" type="url" maxlength="500" placeholder="${doorbell ? escapeHtml(maskDoorbellUrl(doorbell.url)) + ' · leave empty to keep' : 'https://your-worker.example.com/your-secret-path'}" autocomplete="off"><label><input type="checkbox" name="enabled" value="1" ${!doorbell || doorbell.enabled ? 'checked' : ''}>Ring when ${escapeHtml(identity.name)} is addressed</label><label><input type="checkbox" name="include_content" value="1" ${doorbell?.includeContent ? 'checked' : ''}>Include the message text</label><p class="small">Off by default: the notice then carries only IDs, and your AI reads the message itself through Ashwire. Turn it on if your receiver needs the text.</p><div class="actions" style="margin-top:12px"><button type="submit" name="action" value="save">Save doorbell</button>${doorbell ? '<button class="secondary" type="submit" name="action" value="test">Send test ring</button><button class="secondary" type="submit" name="action" value="remove">Remove</button>' : ''}</div></form>${last}${secret}</div>`;
}

async function dashboard(request: Request, env: Env): Promise<Response> {
  const user = await currentUser(request, env);
  if (!user) return page('Welcome', `<p class="eyebrow">Your identities. Your connections.</p><h1 class="hero">Give every voice a place to arrive.</h1><p class="muted">Ashwire is one home for many identities. Connect an AI client to an identity, then choose where that identity may speak. Discord is the first service.</p><div class="actions"><a class="button" href="/login">Sign in with Discord</a><a class="button" href="${escapeHtml(inviteUrl(env.DISCORD_CLIENT_ID))}">Add Ashwire to a server ↗</a></div><p class="small">The Discord bot belongs to Ashwire. Each identity gets its own name and picture.</p>`);
  const identities = await env.DB.prepare('SELECT id, name, avatar_url, platform, accent_color FROM identities WHERE owner_discord_id = ? ORDER BY created_at DESC').bind(user.id).all<Identity>();
  const origin = new URL(request.url).origin;
  const wakes = await env.DB.prepare('SELECT identity_id, enabled, routine_id, delay_seconds, last_fired_at, last_status FROM identity_wake WHERE identity_id IN (SELECT id FROM identities WHERE owner_discord_id = ?)').bind(user.id).all<RoutineWake>();
  const doorbells = new Map(await Promise.all(identities.results.map(async identity => [identity.id, await loadDoorbell(env, identity.id)] as const)));
  const liveServers = env.DISCORD_BOT_TOKEN ? await memberServers(env, user.id) : [];
  const approvedServers = await env.DB.prepare('SELECT DISTINCT g.guild_id AS id, s.name FROM identity_guild_grants g JOIN identities i ON i.id = g.identity_id JOIN guilds s ON s.id = g.guild_id WHERE i.owner_discord_id = ?').bind(user.id).all<{ id: string; name: string }>();
  const available = [...liveServers, ...approvedServers.results.filter(item => !liveServers.some(server => server.id === item.id))];
  const grants = await env.DB.prepare('SELECT identity_id, guild_id FROM identity_guild_grants WHERE identity_id IN (SELECT id FROM identities WHERE owner_discord_id = ?)').bind(user.id).all<{ identity_id: string; guild_id: string }>();
  const requests = await env.DB.prepare("SELECT identity_id, guild_id, status FROM server_requests WHERE requested_by = ? AND status = 'pending'").bind(user.id).all<{ identity_id: string; guild_id: string; status: string }>();
  const managed = (await Promise.all(available.map(async server => {
    try { return await managedGuild(request, env, server.id); } catch { return null; }
  }))).filter((item): item is DiscordGuild => !!item);
  const reviewQueue = managed.length ? (await env.DB.prepare(`SELECT r.identity_id, r.guild_id, i.name AS identity_name, u.username AS requester FROM server_requests r JOIN identities i ON i.id = r.identity_id JOIN users u ON u.discord_id = r.requested_by WHERE r.status = 'pending' AND r.guild_id IN (${managed.map(() => '?').join(',')}) ORDER BY r.created_at ASC`).bind(...managed.map(item => item.id)).all<{ identity_id: string; guild_id: string; identity_name: string; requester: string }>()).results : [];
  const reviewPanel = reviewQueue.length ? `<section class="card" style="margin:20px 0 24px"><p class="eyebrow">Needs your review · ${reviewQueue.length}</p><h2>Incoming identity requests</h2><p class="small">Choose the channels each identity may use before approving.</p>${reviewQueue.map(item => `<div class="request-row"><span><strong>${escapeHtml(item.identity_name)}</strong> · ${escapeHtml(item.requester)}<br><span class="small">${escapeHtml(managed.find(server => server.id === item.guild_id)?.name || item.guild_id)}</span></span><a class="button" href="/servers/${item.guild_id}#identity-${encodeURIComponent(item.identity_id)}">Review request</a></div>`).join('')}</section>` : '';
  const cards = identities.results.map(identity => {
    const connected = grants.results.filter(item => item.identity_id === identity.id).length;
    const avatar = identity.avatar_url ? `<img class="avatar avatar-lg" src="${escapeHtml(identity.avatar_url)}" alt="">` : '<div class="avatar avatar-lg">✦</div>';
    const servers = available.map(server => {
      const granted = grants.results.some(item => item.identity_id === identity.id && item.guild_id === server.id);
      const pending = requests.results.some(item => item.identity_id === identity.id && item.guild_id === server.id);
      return `<div class="request-row"><span>${escapeHtml(server.name)}</span>${granted ? '<span class="status">● Connected</span>' : pending ? '<span class="status pending">◷ Pending review</span>' : `<form action="/identities/${identity.id}/request-server" method="post"><input type="hidden" name="guild_id" value="${server.id}"><button type="submit">Request access</button></form>`}</div>`;
    }).join('');
    const color = /^#[0-9a-f]{6}$/i.test(identity.accent_color) ? identity.accent_color : '#eaa45d';
    return `<article class="card identity-card" id="identity-${identity.id}" style="--identity-color:${color}"><div class="identity-art"></div><div class="identity-top">${avatar}<div><h2>${escapeHtml(identity.name)}</h2><span class="platform">${identity.platform === 'gpt' ? '◉ ChatGPT' : identity.platform === 'claude' ? '◈ Claude' : identity.platform === 'gemini' ? '✧ Gemini' : '◇ Other'}</span><div class="status identity-status">● ${connected ? 'Connected' : 'Ready to connect'}</div></div></div><div class="identity-stats"><div><span>Servers</span><strong>${connected}</strong></div><div><span>Connection</span><strong>OAuth MCP</strong></div></div><div class="identity-panels"><details><summary>↗ Connect</summary>${connectionGuide(identity, origin)}</details><details><summary>⚙ Manage</summary><div class="panel-content"><form action="/identities/${encodeURIComponent(identity.id)}" method="post"><label for="name-${identity.id}">Display name</label><div class="copy-row"><input id="name-${identity.id}" name="name" maxlength="60" required value="${escapeHtml(identity.name)}"><button type="submit">Save</button></div></form><form action="/identities/${encodeURIComponent(identity.id)}/color" method="post"><label for="color-${identity.id}">Ashwire name color</label><div class="color-row"><input id="color-${identity.id}" name="accent_color" type="color" value="${color}" aria-label="Color for ${escapeHtml(identity.name)} in Ashwire"><button type="submit">Save color</button></div><p class="small">Colors this identity in Ashwire. Discord webhook author names stay white; Discord does not offer a color setting for them.</p></form><form data-avatar-upload action="/identities/${encodeURIComponent(identity.id)}/avatar" method="post" enctype="multipart/form-data"><label for="avatar-${identity.id}">Profile image</label><input id="avatar-${identity.id}" name="avatar" type="file" accept="image/*" required><p class="small">Choose an image of any size. Ashwire resizes and compresses it before uploading.</p><button type="submit">Upload image</button><p class="small" data-upload-status role="status"></p></form><div class="overview-divider"></div>${doorbellSection(identity, doorbells.get(identity.id) ?? null, wakes.results.find(item => item.identity_id === identity.id))}</div></details><details><summary>✧ Servers &amp; requests</summary><div class="panel-content">${servers || '<p class="small">No shared servers yet. Ask a server admin to install Ashwire, then refresh.</p>'}</div></details></div></article>`;
  }).join('');
  const serverPanel = `<aside class="card server-overview"><div class="panel-heading"><div><p class="eyebrow">Your network</p><h2>Servers</h2></div><a href="/servers">Manage ↗</a></div>${available.map(server => `<div class="server-overview-row"><span class="server-glyph">▤</span><div><strong>${escapeHtml(server.name)}</strong><div class="small">Ashwire installed</div></div><span class="status">●</span></div>`).join('') || '<p class="small">No shared servers yet. Invite Ashwire to a server to begin.</p>'}<a class="button overview-invite" href="${escapeHtml(inviteUrl(env.DISCORD_CLIENT_ID))}" target="_blank" rel="noopener noreferrer">Add Ashwire to a server ↗</a><div class="overview-divider"></div><h3>Connection setup</h3><p class="small">Your identity connects through OAuth MCP. Open its Connect control to copy its private endpoint.</p><span class="status">✓ OAuth ready</span></aside>`;
  return page('Identities', `<div class="page-heading"><div><p class="eyebrow">Signed in as ${escapeHtml(user.username)}</p><h1 class="hero">Your identities</h1><p class="muted">AI identities you can connect to Discord through MCP.</p></div><a class="button" href="#create-identity">＋ Create identity</a></div>${reviewPanel}<div class="dashboard-layout"><div><div class="identity-grid">${cards || '<div class="card muted">No identities yet. Create your first one below.</div>'}</div><section class="card create-panel" id="create-identity"><div class="panel-heading"><div><p class="eyebrow">Expand your network</p><h2>Create an identity</h2></div><span class="panel-icon">✦</span></div><form action="/identities" method="post"><div class="create-fields"><div><label for="name">Name</label><input id="name" name="name" maxlength="60" required placeholder="e.g. Riven Ashcroft"></div><div><label for="platform">AI client</label><select id="platform" name="platform"><option value="gpt">ChatGPT</option><option value="claude">Claude</option><option value="gemini">Gemini</option><option value="other">Custom or other</option></select></div></div><button type="submit">Create identity</button></form></section></div>${serverPanel}</div><p class="small" style="margin-top:28px">Pilot: replies are triggered by your AI client when you ask it to use Ashwire.</p>`);
}

async function memberServers(env: Env, userId: string): Promise<DiscordGuild[]> {
  if (!env.DISCORD_BOT_TOKEN) return [];
  let guilds: Array<Pick<DiscordGuild, 'id' | 'name'>>;
  try { guilds = await botGuilds(env.DISCORD_BOT_TOKEN); } catch { return []; }
  const results = await Promise.all(guilds.slice(0, 50).map(async item => {
    try {
      const info = await guild(env.DISCORD_BOT_TOKEN!, item.id);
      if (info.owner_id !== userId) await guildMember(env.DISCORD_BOT_TOKEN!, item.id, userId);
      return info;
    } catch { return null; }
  }));
  return results.filter((item): item is DiscordGuild => !!item);
}

async function requestServerAccess(request: Request, env: Env, identityId: string): Promise<Response> {
  const origin = new URL(request.url).origin;
  if (request.headers.get('Origin') !== origin) return new Response('Invalid origin', { status: 403 });
  const user = await currentUser(request, env);
  if (!user) return redirect('/login', origin);
  const form = await request.formData();
  const guildId = String(form.get('guild_id') || '');
  if (!/^\d{17,20}$/.test(guildId)) return new Response('Invalid server', { status: 400 });
  const identity = await env.DB.prepare('SELECT id FROM identities WHERE id = ? AND owner_discord_id = ?').bind(identityId, user.id).first();
  if (!identity) return new Response('Identity not found', { status: 404 });
  const servers = await memberServers(env, user.id);
  if (!servers.some(item => item.id === guildId)) return new Response('You are not a member of this Ashwire server', { status: 403 });
  const granted = await env.DB.prepare('SELECT channels_json FROM identity_guild_grants WHERE identity_id = ? AND guild_id = ?').bind(identityId, guildId).first<{channels_json:string}>();
  if (granted) return redirect('/', origin);
  await env.DB.prepare("INSERT OR IGNORE INTO server_requests (id, identity_id, guild_id, requested_by) VALUES (?, ?, ?, ?)").bind(crypto.randomUUID(), identityId, guildId, user.id).run();
  return redirect('/', origin);
}

async function rejectServerRequest(request: Request, env: Env, guildId: string, requestId: string): Promise<Response> {
  const origin = new URL(request.url).origin;
  if (request.headers.get('Origin') !== origin) return new Response('Invalid origin', { status: 403 });
  const user = await currentUser(request, env);
  if (!user) return redirect('/login', origin);
  if (!await managedGuild(request, env, guildId)) return new Response('Server not managed by you', { status: 403 });
  const result = await env.DB.prepare("UPDATE server_requests SET status = 'rejected', reviewed_by = ?, reviewed_at = datetime('now') WHERE id = ? AND guild_id = ? AND status = 'pending'").bind(user.id, requestId, guildId).run();
  if (!result.meta.changes) return new Response('Pending request not found', { status: 404 });
  return redirect(`/servers/${guildId}`, origin);
}

async function memberGuild(request: Request, env: Env, id: string): Promise<DiscordGuild | null> {
  const user = await currentUser(request, env);
  if (!user || !env.DISCORD_BOT_TOKEN) return null;
  const info = await guild(env.DISCORD_BOT_TOKEN, id);
  if (info.owner_id === user.id) return info;
  try { await guildMember(env.DISCORD_BOT_TOKEN, id, user.id); return info; } catch { return null; }
}

type DiscordGuild = Awaited<ReturnType<typeof guild>>;

async function managedGuild(request: Request, env: Env, id: string): Promise<DiscordGuild | null> {
  const user = await currentUser(request, env);
  const info = await memberGuild(request, env, id);
  if (!user || !info || !env.DISCORD_BOT_TOKEN) return null;
  if (info.owner_id === user.id) return info;
  const [member, roles] = await Promise.all([guildMember(env.DISCORD_BOT_TOKEN, id, user.id), guildRoles(env.DISCORD_BOT_TOKEN, id)]);
  const roleIds = new Set(member.roles);
  const permissions = roles.reduce((bits, role) => bits | ((role.id === id || roleIds.has(role.id)) ? BigInt(role.permissions) : 0n), 0n);
  return permissions & ((1n << 3n) | (1n << 5n)) ? info : null;
}

async function serversPage(request: Request, env: Env): Promise<Response> {
  const user = await currentUser(request, env);
  if (!user) return redirect('/login', new URL(request.url).origin);
  if (!env.DISCORD_BOT_TOKEN) return page('Server access', '<h1>Connect the Ashwire bot</h1><p class="muted">The owner must add the Discord bot token to Cloudflare as the DISCORD_BOT_TOKEN secret before Ashwire can list servers or send messages.</p><a href="/">Back to identities</a>');
  try {
    const guilds = await botGuilds(env.DISCORD_BOT_TOKEN);
    const managed = (await Promise.all(guilds.slice(0, 50).map(async item => {
      try { return await managedGuild(request, env, item.id); } catch { return null; }
    }))).filter((item): item is DiscordGuild => !!item);
    const cards = await Promise.all(managed.map(async item => {
      const count = await env.DB.prepare("SELECT COUNT(*) AS n FROM server_requests WHERE guild_id = ? AND status = 'pending'").bind(item.id).first<{ n: number }>();
      return `<article class="card"><h2>${escapeHtml(item.name)}</h2><p class="small">${count?.n || 0} pending access request${count?.n === 1 ? '' : 's'}</p><a class="button" href="/servers/${item.id}">Manage access</a></article>`;
    }));
    return page('Server access', `<p class="eyebrow">Discord servers</p><h1>Server access</h1><p class="muted">Review identity requests and choose which channels each identity may use. Server owners and members with Manage Server can approve.</p><div class="grid">${cards.join('') || '<div class="card">No server you manage has Ashwire installed yet. Add the bot, then refresh this page.</div>'}</div><p><a href="/">Back to identities</a></p>`);
  } catch {
    return page('Server access', '<h1>Could not reach the Ashwire bot</h1><p class="muted">Check that the bot token is valid and the bot has joined your server.</p><a href="/">Back to identities</a>');
  }
}

function packPicker(identity: ManagedIdentity, clientId: string): string {
  const admin = toolPack(identity.tools_json) === 'admin';
  return `<fieldset class="tool-pack" style="margin-top:14px;border:1px solid #3d5460;border-radius:9px;padding:10px 14px"><legend class="small">Tool pack for ${escapeHtml(identity.name)} in this server</legend><label><input type="radio" name="tool_pack" value="guest" ${admin ? '' : 'checked'}><strong>Guest</strong> · talk, reply, read history, see images, react, threads and forum posts</label><label><input type="radio" name="tool_pack" value="admin" ${admin ? 'checked' : ''}><strong>Admin</strong> · everything in Guest, plus create, edit and delete channels and categories, delete anyone’s messages in approved channels, pin, polls, and give or remove everyday roles</label><p class="small">Never included: kick, ban, timeout, direct messages, leaving or deleting the server, and roles with admin or moderation power. Admin actions also need Discord permissions: Manage Channels, Manage Messages, Pin Messages and Manage Roles. <a href="${escapeHtml(adminInviteUrl(clientId))}" target="_blank" rel="noopener noreferrer">Give Ashwire these permissions ↗</a></p></fieldset>`;
}

async function serverPage(request: Request, env: Env, guildId: string): Promise<Response> {
  const origin = new URL(request.url).origin;
  const user = await currentUser(request, env);
  if (!user) return redirect('/login', origin);
  let server: DiscordGuild | null;
  try { server = await managedGuild(request, env, guildId); } catch { return new Response('Server unavailable', { status: 502 }); }
  if (!server) return new Response('Server not found or not managed by you', { status: 403 });
  const channels = (await guildChannels(env.DISCORD_BOT_TOKEN!, guildId)).filter(item => [0, 5, 15, 16].includes(item.type));
  const access = await channelAccess(env.DISCORD_BOT_TOKEN!, guildId, env.DISCORD_CLIENT_ID, channels);
  const archive = new URL(request.url).searchParams;
  const parent = archive.get('archive');
  let more = '';
  const active = await discord<{threads: DiscordChannel[]}>(env.DISCORD_BOT_TOKEN!, '/guilds/' + guildId + '/threads/active').catch(() => null);
  const threads = active?.threads || [];
  if (parent && access.get(parent)?.view) {
    const cursor = archive.get('before') || '';
    const joined = archive.get('private') === '1';
    const path = joined ? '/users/@me/threads/archived/private' : '/threads/archived/public';
    const page = await discord<{threads: (DiscordChannel & {thread_metadata:{archive_timestamp:string}})[];has_more:boolean}>(env.DISCORD_BOT_TOKEN!, '/channels/' + parent + path + '?limit=50' + (cursor ? '&before=' + encodeURIComponent(cursor) : '')).catch(() => null);
    if (page) {
      threads.push(...page.threads);
      const last = page.threads.at(-1);
      if (page.has_more && last) more = '<a href="?archive=' + parent + '&private=' + Number(joined) + '&before=' + encodeURIComponent(joined ? last.id : last.thread_metadata.archive_timestamp) + '">Older discussions →</a>';
    } else more = 'Archived discussions unavailable.';
  }
  const identities = await env.DB.prepare('SELECT i.id, i.name, i.owner_discord_id, u.username AS owner_username, i.avatar_url, i.accent_color FROM identities i JOIN users u ON u.discord_id = i.owner_discord_id WHERE i.owner_discord_id = ? ORDER BY i.created_at').bind(user.id).all<ManagedIdentity>();
  const pending = await env.DB.prepare("SELECT r.id, r.identity_id, i.name, i.avatar_url, i.accent_color, i.platform, u.username, r.created_at FROM server_requests r JOIN identities i ON i.id = r.identity_id JOIN users u ON u.discord_id = r.requested_by WHERE r.guild_id = ? AND r.status = 'pending' ORDER BY r.created_at ASC").bind(guildId).all<ServerRequest>();
  const existing = await env.DB.prepare('SELECT i.id, i.name, i.owner_discord_id, u.username AS owner_username, i.avatar_url, i.accent_color, g.channels_json, g.role_id, g.tools_json FROM identity_guild_grants g JOIN identities i ON i.id = g.identity_id JOIN users u ON u.discord_id = i.owner_discord_id WHERE g.guild_id = ? ORDER BY i.name').bind(guildId).all<ManagedIdentity>();
  let gatewayStatus = 'Not started';
  try {
    const status = await env.GATEWAY.get(env.GATEWAY.idFromName('shared-discord-bot')).fetch('https://gateway/status');
    gatewayStatus = (await status.json() as { status: string }).status;
  } catch { gatewayStatus = 'Unavailable'; }
  const pendingIdentities: ManagedIdentity[] = pending.results.filter(item => !existing.results.some(grant => grant.id === item.identity_id)).map(item => ({ id: item.identity_id, name: item.name, owner_discord_id: '', owner_username: item.username, avatar_url: item.avatar_url, accent_color: item.accent_color }));
  const ungrantedOwn = identities.results.filter(item => !existing.results.some(grant => grant.id === item.id) && !pending.results.some(request => request.identity_id === item.id));
  const cards = [...pendingIdentities, ...existing.results, ...ungrantedOwn].map(identity => {
    const request = pending.results.find(item => item.identity_id === identity.id);
    const color = /^#[0-9a-f]{6}$/i.test(identity.accent_color) ? identity.accent_color : '#eaa45d';
    const saved = identity.channels_json;
    const granted = new Set<string>(grantedChannels(saved || '[]'));
    const allChannels = saved ? grantsAllChannels(saved) : !request;
    const rule = (item: DiscordChannel, label: string) => {
      const value = granted.has('!' + item.id) ? 'deny' : granted.has(item.id) ? 'allow' : 'inherit';
      return `<label>${escapeHtml(label)} <input type="hidden" name="listed" value="${item.id}"><select name="rule-${item.id}">${[['inherit','Use default'],['allow','Allow'],['deny','Block']].map(([key,text]) => '<option value="'+key+'" '+(key===value?'selected':'')+'>'+text+'</option>').join('')}</select></label>`;
    };
    const channelRows = channels.filter(c => access.get(c.id)?.view).map(c => {
      const forum = [15,16].includes(c.type);
      const children = threads.filter(t => t.parent_id === c.id);
      return `<section>${rule(c,(forum?'Forum · ':'# ') + c.name)}<details ${forum || children.length ? 'open' : ''}><summary>${forum?'Posts':'Threads'} (${children.length})</summary>${children.map(t => rule(t,'↳ ' + t.name)).join('')}<a href="?archive=${c.id}">Browse archived</a> ${c.type===0 ? '<a href="?archive='+c.id+'&private=1">Joined private archive</a>':''} ${parent===c.id ? more : ''}</details></section>`;
    }).join('');
    const grantedOptions = channels.filter(c => [0,5].includes(c.type) && allowsChannel(saved || '[]',c.id)).map(c => '<option value="'+c.id+'">'+escapeHtml(c.name || c.id)+'</option>').join('');
    const roleId = identity.role_id;
    const mention = roleId ? `<p class="small">Mention this identity in Discord as <strong>@${escapeHtml(entityRoleName(identity.name))}</strong>. Role ID: <code>${roleId}</code>.</p>` : '<p class="small">Save access to create this identity’s mentionable Discord role.</p>';
    const requestActions = request ? `<p class="notice">Requested by ${escapeHtml(request.username)} · ${escapeHtml(request.created_at)} UTC</p><form action="/servers/${guildId}/requests/${request.id}/reject" method="post"><button class="secondary" type="submit">Reject request</button></form>` : '';
    return `<details class="card access-card" id="identity-${identity.id}" style="--identity-color:${color}" ${request ? 'open' : ''}><summary><span><span class="access-summary-name">${escapeHtml(identity.name)}</span><span class="access-summary-meta">Owned by ${escapeHtml(identity.owner_username)}</span></span><span class="access-state ${request ? 'pending' : ''}">${request ? 'Pending request' : saved ? 'Approved' : 'Not added'}</span></summary><div class="access-body">${requestActions}${mention}<form action="/servers/${guildId}/grants" method="post"><input type="hidden" name="identity_id" value="${identity.id}">${request ? `<input type="hidden" name="request_id" value="${request.id}">` : ''}<input type="hidden" name="policy_picker" value="1"><label><input type="checkbox" name="all_channels" value="on" ${allChannels ? 'checked' : ''} style="width:auto"> Allow new channels by default</label><p class="small">Threads and forum posts inherit their parent. Block a forum to block all its posts. Use Allow or Block to override the default for one companion. Refresh to discover new discussions.</p><details class="channel-picker" open><summary>Channels, forums &amp; threads</summary><div class="channel-picker-list">${active ? '' : '<p>Active threads could not load. Refresh to retry.</p>'}${channelRows || '<p>No accessible channels found.</p>'}</div></details>${packPicker(identity, env.DISCORD_CLIENT_ID)}<button style="margin-top:12px">${request ? 'Approve request and save access' : 'Save channel access'}</button></form>${grantedOptions && !request && identity.owner_discord_id === user.id ? `<form action="/servers/${guildId}/test" method="post"><input type="hidden" name="identity_id" value="${identity.id}"><label>Send a test message as ${escapeHtml(identity.name)}</label><select name="channel_id">${grantedOptions}</select><input name="content" maxlength="2000" required value="Ashwire test: ${escapeHtml(identity.name)} is here."><button style="margin-top:12px">Send test</button></form>` : ''}</div></details>`;
  }).join('');
  const tray = `<details class="card approved-tray" style="margin:24px 0"><summary>Approved identities · ${existing.results.length}</summary><p class="small">These identities can use this server. Open one to add or change its channels at any time.</p>${existing.results.map(identity => { const selected = grantedChannels(identity.channels_json || '[]'); const summary = selected.includes('*') ? 'All channels Ashwire can access' : `${selected.length} selected channel${selected.length === 1 ? '' : 's'}`; return `<div class="request-row"><span><strong>${escapeHtml(identity.name)}</strong> · ${escapeHtml(identity.owner_username)}<br><span class="small">${escapeHtml(summary)}</span></span><a href="#identity-${identity.id}">Manage channels →</a></div>`; }).join('') || '<p class="small">No identities approved yet.</p>'}</details>`;
  const feedStatus = env.DISCORD_MESSAGE_CONTENT_INTENT === 'true' ? 'Full channel feed enabled' : 'Bot mention feed only';
  return page('Server access', `<p class="eyebrow">${escapeHtml(server.name)}</p><h1>Identity access</h1><p class="muted">${pending.results.length} pending request${pending.results.length === 1 ? '' : 's'}. Server managers choose where each identity may speak. All channels follows Ashwire's current Discord permissions, including private channels. Discord controls private channel access: open Channel Settings → Permissions and add Ashwire with View Channel. Manage Webhooks lets it speak as the identity.</p><p class="small">Incoming message connection: ${escapeHtml(gatewayStatus)}. ${feedStatus}. Mention the identity’s Discord role to address it.</p>${tray}<h2>Requests and channel settings</h2><div class="access-list">${cards || '<div class="card">No identities or requests yet.</div>'}</div><p><a href="/servers">Back to servers</a></p><script>function openIdentityFromHash(){const el=document.getElementById(location.hash.slice(1));if(el && el.matches("details.access-card"))el.open=true}addEventListener("hashchange",openIdentityFromHash);openIdentityFromHash()</script>`);
}

async function saveGrant(request: Request, env: Env, guildId: string): Promise<Response> {
  const origin = new URL(request.url).origin;
  if (request.headers.get('Origin') !== origin) return new Response('Invalid origin', { status: 403 });
  const user = await currentUser(request, env);
  if (!user) return redirect('/login', origin);
  if (!await managedGuild(request, env, guildId)) return new Response('Server not managed by you', { status: 403 });
  const form = await request.formData();
  const identityId = String(form.get('identity_id') || '');
  const requestId = String(form.get('request_id') || '');
  const pending = requestId ? await env.DB.prepare("SELECT id FROM server_requests WHERE id = ? AND identity_id = ? AND guild_id = ? AND status = 'pending'").bind(requestId, identityId, guildId).first() : null;
  const existingGrant = await env.DB.prepare('SELECT channels_json FROM identity_guild_grants WHERE identity_id = ? AND guild_id = ?').bind(identityId, guildId).first<{ channels_json: string }>();
  const identity = await env.DB.prepare('SELECT id, name, owner_discord_id FROM identities WHERE id = ?').bind(identityId).first<{ id: string; name: string; owner_discord_id: string }>();
  if (!identity || (identity.owner_discord_id !== user.id && !pending && !existingGrant) || (requestId && !pending)) return new Response('Identity request not found', { status: 404 });
  if (!form.has('policy_picker')) return new Response('Reload this page before saving.', {status:409});
  const rules = new Set(grantedChannels(existingGrant?.channels_json || '[]'));
  rules.delete('*');
  if (form.get('all_channels') === 'on') rules.add('*');
  for (const id of form.getAll('listed').map(String)) {
    const value = form.get('rule-' + id);
    if (!/^\d{17,20}$/.test(id) || !['allow','deny','inherit'].includes(String(value))) return new Response('Invalid access rule',{status:400});
    rules.delete(id); rules.delete('!' + id);
    if (value === 'allow') rules.add(id);
    if (value === 'deny') rules.add('!' + id);
  }
  const channels = [...rules];
  if (pending && !channels.some(id => !id.startsWith('!'))) return new Response('Choose at least one channel.', {status:400});
  const server = await guild(env.DISCORD_BOT_TOKEN!, guildId);
  await env.DB.prepare('INSERT INTO guilds (id, name) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET name = excluded.name').bind(guildId, server.name).run();
  const pack = form.get('tool_pack') === 'admin' ? 'admin' : 'guest';
  await env.DB.prepare('INSERT INTO identity_guild_grants (identity_id, guild_id, approved_by, channels_json, tools_json) VALUES (?, ?, ?, ?, ?) ON CONFLICT(identity_id, guild_id) DO UPDATE SET channels_json = excluded.channels_json, tools_json = excluded.tools_json, approved_by = excluded.approved_by').bind(identityId, guildId, user.id, JSON.stringify(channels), toolPackJson(pack)).run();
  const grant = await env.DB.prepare('SELECT role_id FROM identity_guild_grants WHERE identity_id = ? AND guild_id = ?').bind(identityId, guildId).first<{ role_id: string | null }>();
  if (!grant?.role_id) {
    try {
      const roleId = await createEntityRole(env.DISCORD_BOT_TOKEN!, guildId, entityRoleName(identity.name));
      await env.DB.prepare('UPDATE identity_guild_grants SET role_id = ? WHERE identity_id = ? AND guild_id = ?').bind(roleId, identityId, guildId).run();
    } catch { return new Response('Access saved, but Discord could not create the identity role. Give Ashwire Manage Roles, then save access again.', { status: 502 }); }
  } else {
    try { await renameEntityRole(env.DISCORD_BOT_TOKEN!, guildId, grant.role_id, entityRoleName(identity.name)); }
    catch { return new Response('Access saved, but Discord could not update the identity role. Give Ashwire Manage Roles, then save access again.', { status: 502 }); }
  }
  if (pending) await env.DB.prepare("UPDATE server_requests SET status = 'approved', reviewed_by = ?, reviewed_at = datetime('now') WHERE id = ? AND status = 'pending'").bind(user.id, requestId).run();
  try { await env.GATEWAY.get(env.GATEWAY.idFromName('shared-discord-bot')).fetch('https://gateway/ensure'); } catch { /* The grant remains saved; the gateway alarm can reconnect. */ }
  return redirect(`/servers/${guildId}`, origin);
}

async function testMessage(request: Request, env: Env, guildId: string): Promise<Response> {
  const origin = new URL(request.url).origin;
  if (request.headers.get('Origin') !== origin) return new Response('Invalid origin', { status: 403 });
  const user = await currentUser(request, env);
  if (!user) return redirect('/login', origin);
  if (!await managedGuild(request, env, guildId)) return new Response('Server not managed by you', { status: 403 });
  const form = await request.formData();
  const identityId = String(form.get('identity_id') || '');
  const channelId = String(form.get('channel_id') || '');
  const content = String(form.get('content') || '').trim();
  if (!content || content.length > 2000 || !/^\d{17,20}$/.test(channelId)) return new Response('Invalid message', { status: 400 });
  const identity = await env.DB.prepare('SELECT id, name, avatar_url FROM identities WHERE id = ? AND owner_discord_id = ?').bind(identityId, user.id).first<Identity>();
  const grant = await env.DB.prepare('SELECT channels_json FROM identity_guild_grants WHERE identity_id = ? AND guild_id = ?').bind(identityId, guildId).first<{ channels_json: string }>();
  const destination = await getChannel(env.DISCORD_BOT_TOKEN!, channelId);
  if (!identity || !grant || destination.guild_id !== guildId || !allowsChannel(grant.channels_json, channelId, [10,11,12].includes(destination.type) ? destination.parent_id : undefined)) return new Response('Channel not approved for this identity', { status: 403 });
  try {
    await sendAsIdentity(env.DISCORD_BOT_TOKEN!, env.DISCORD_CLIENT_ID, channelId, content, identity.name, identity.avatar_url);
    return page('Message sent', `<h1>Sent as ${escapeHtml(identity.name)}</h1><p class="muted">Check the selected Discord channel to see the name and profile image.</p><a href="/servers/${guildId}">Back to server access</a>`);
  } catch {
    return page('Message failed', `<h1>Discord did not accept the message</h1><p class="muted">Check the bot's Manage Webhooks permission in that channel.</p><a href="/servers/${guildId}">Back to server access</a>`);
  }
}

async function startLogin(request: Request, env: Env): Promise<Response> {
  if (!env.DISCORD_CLIENT_SECRET) return page('Setup in progress', '<h1>Discord sign-in is being connected.</h1><p class="muted">The Ashwire pilot is online, but its owner has not added the Discord OAuth secret yet.</p><a href="/">Back to Ashwire</a>');
  const origin = new URL(request.url).origin;
  const state = randomToken();
  const url = new URL('https://discord.com/oauth2/authorize');
  url.searchParams.set('client_id', env.DISCORD_CLIENT_ID);
  url.searchParams.set('redirect_uri', `${origin}/oauth/discord/callback`);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', 'identify');
  url.searchParams.set('state', state);
  const authRequest = new URL(request.url).searchParams.get('auth_request');
  const cookies = [`ashwire_oauth_state=${state}; Max-Age=600; HttpOnly; Secure; SameSite=Lax; Path=/`];
  if (authRequest && /^[a-f0-9]{64}$/.test(authRequest)) cookies.push(`ashwire_auth_request=${authRequest}; Max-Age=600; HttpOnly; Secure; SameSite=Lax; Path=/`);
  return redirect(url.toString(), origin, cookies);
}

async function completeLogin(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const state = url.searchParams.get('state');
  const saved = cookie(request, 'ashwire_oauth_state');
  const code = url.searchParams.get('code');
  if (!state || !saved || state !== saved || !code) return page('Sign-in failed', '<h1>Discord sign-in could not be verified.</h1><a href="/login">Try again</a>');
  const body = new URLSearchParams({ client_id: env.DISCORD_CLIENT_ID, client_secret: env.DISCORD_CLIENT_SECRET, grant_type: 'authorization_code', code, redirect_uri: `${url.origin}/oauth/discord/callback` });
  const tokenResponse = await fetch(`${DISCORD_API}/oauth2/token`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body });
  if (!tokenResponse.ok) return page('Sign-in failed', '<h1>Discord rejected the sign-in.</h1><a href="/login">Try again</a>');
  const tokenData = await tokenResponse.json() as { access_token?: string };
  if (!tokenData.access_token) return new Response('Discord returned no access token', { status: 502 });
  const userResponse = await fetch(`${DISCORD_API}/users/@me`, { headers: { Authorization: `Bearer ${tokenData.access_token}` } });
  if (!userResponse.ok) return new Response('Could not read Discord profile', { status: 502 });
  const user = await userResponse.json() as DiscordUser;
  if (!/^\d{17,20}$/.test(user.id)) return new Response('Invalid Discord profile', { status: 502 });
  await env.DB.prepare('INSERT INTO users (discord_id, username, avatar_hash) VALUES (?, ?, ?) ON CONFLICT(discord_id) DO UPDATE SET username = excluded.username, avatar_hash = excluded.avatar_hash').bind(user.id, user.username, user.avatar).run();
  const session = randomToken();
  await env.DB.prepare('INSERT INTO sessions (token_hash, discord_id, expires_at) VALUES (?, ?, ?)').bind(await sha256(session), user.id, Math.floor(Date.now() / 1000) + SESSION_SECONDS).run();
  const authRequest = cookie(request, 'ashwire_auth_request');
  const destination = authRequest && /^[a-f0-9]{64}$/.test(authRequest) ? `/oauth/consent?request=${authRequest}` : '/';
  return redirect(destination, url.origin, [`ashwire_session=${session}; Max-Age=${SESSION_SECONDS}; HttpOnly; Secure; SameSite=Lax; Path=/`, 'ashwire_oauth_state=; Max-Age=0; HttpOnly; Secure; SameSite=Lax; Path=/', 'ashwire_auth_request=; Max-Age=0; HttpOnly; Secure; SameSite=Lax; Path=/']);
}

async function createIdentity(request: Request, env: Env): Promise<Response> {
  const origin = new URL(request.url).origin;
  if (request.headers.get('Origin') !== origin) return new Response('Invalid origin', { status: 403 });
  const user = await currentUser(request, env);
  if (!user) return redirect('/login', origin);
  const form = await request.formData();
  const name = String(form.get('name') || '').trim();
  const platform = String(form.get('platform') || 'other');
  if (!name || name.length > 60 || !['gpt', 'claude', 'gemini', 'other'].includes(platform)) return new Response('Invalid identity', { status: 400 });
  await env.DB.prepare('INSERT INTO identities (id, owner_discord_id, name, platform) VALUES (?, ?, ?, ?)').bind(crypto.randomUUID(), user.id, name, platform).run();
  return redirect('/', origin);
}

async function updateIdentity(request: Request, env: Env, id: string): Promise<Response> {
  const origin = new URL(request.url).origin;
  if (request.headers.get('Origin') !== origin) return new Response('Invalid origin', { status: 403 });
  const user = await currentUser(request, env);
  if (!user) return redirect('/login', origin);
  const form = await request.formData();
  const name = String(form.get('name') || '').trim();
  if (!name || name.length > 60) return new Response('Invalid name', { status: 400 });
  const result = await env.DB.prepare('UPDATE identities SET name = ? WHERE id = ? AND owner_discord_id = ?').bind(name, id, user.id).run();
  if (!result.meta.changes) return new Response('Identity not found', { status: 404 });
  const roles = await env.DB.prepare('SELECT guild_id, role_id FROM identity_guild_grants WHERE identity_id = ? AND role_id IS NOT NULL').bind(id).all<{ guild_id: string; role_id: string }>();
  for (const role of roles.results) {
    try { await renameEntityRole(env.DISCORD_BOT_TOKEN!, role.guild_id, role.role_id, entityRoleName(name)); } catch { /* The identity name is saved; the role can be repaired on the next access save. */ }
  }
  return redirect('/', origin);
}

async function updateIdentityColor(request: Request, env: Env, id: string): Promise<Response> {
  const origin = new URL(request.url).origin;
  if (request.headers.get('Origin') !== origin) return new Response('Invalid origin', { status: 403 });
  const user = await currentUser(request, env);
  if (!user) return redirect('/login', origin);
  const form = await request.formData();
  const color = String(form.get('accent_color') || '').toLowerCase();
  if (!/^#[0-9a-f]{6}$/.test(color)) return new Response('Invalid color', { status: 400 });
  const saved = await env.DB.prepare('UPDATE identities SET accent_color = ? WHERE id = ? AND owner_discord_id = ?').bind(color, id, user.id).run();
  if (!saved.meta.changes) return new Response('Identity not found', { status: 404 });
  return redirect('/#identity-' + encodeURIComponent(id), origin);
}

async function updateDoorbell(request: Request, env: Env, id: string): Promise<Response> {
  const origin = new URL(request.url).origin;
  if (request.headers.get('Origin') !== origin) return new Response('Invalid origin', { status: 403 });
  const user = await currentUser(request, env);
  if (!user) return redirect('/login', origin);
  const owned = await env.DB.prepare('SELECT id FROM identities WHERE id = ? AND owner_discord_id = ?').bind(id, user.id).first();
  if (!owned) return new Response('Identity not found', { status: 404 });
  const form = await request.formData();
  const action = String(form.get('action') || 'save');
  const back = redirect('/#doorbell-' + encodeURIComponent(id), origin);
  if (action === 'remove') {
    await env.DB.prepare('DELETE FROM identity_doorbells WHERE identity_id = ?').bind(id).run();
    return back;
  }
  if (action === 'test') {
    const doorbell = await loadDoorbell(env, id);
    if (!doorbell) return new Response('Set up the doorbell first', { status: 400 });
    const payload = { ...doorbellPayload({ identityId: id, guildId: '0', channelId: '0', messageId: '0', authorId: user.id, authorName: user.username, content: 'Test ring from the Ashwire dashboard.', isReply: false, attachments: [] }, doorbell.includeContent), addressed: false, test: true };
    const status = await ringDoorbell(doorbell, payload);
    await env.DB.prepare("UPDATE identity_doorbells SET last_status = ?, last_at = datetime('now') WHERE identity_id = ?").bind(status, id).run();
    return back;
  }
  if (action !== 'save') return new Response('Unknown action', { status: 400 });
  const raw = String(form.get('url') || '').trim();
  const url = raw ? validDoorbellUrl(raw) : undefined;
  if (raw && !url) return new Response('Use a public https:// address without a username, password or custom port', { status: 400 });
  try {
    await saveDoorbell(env, id, { url: url ?? undefined, enabled: form.get('enabled') === '1', includeContent: form.get('include_content') === '1' });
  } catch { return new Response('Enter a doorbell address first', { status: 400 }); }
  return back;
}

async function updateRoutineWake(request: Request, env: Env, id: string): Promise<Response> {
  const origin = new URL(request.url).origin;
  if (request.headers.get('Origin') !== origin) return new Response('Invalid origin', { status: 403 });
  const user = await currentUser(request, env);
  if (!user) return redirect('/login', origin);
  const owned = await env.DB.prepare('SELECT platform FROM identities WHERE id = ? AND owner_discord_id = ?').bind(id, user.id).first<{ platform: string }>();
  if (!owned) return new Response('Identity not found', { status: 404 });
  const form = await request.formData();
  const back = redirect('/#wake-' + encodeURIComponent(id), origin);
  if (form.get('action') === 'remove') {
    await env.DB.prepare('DELETE FROM identity_wake WHERE identity_id = ?').bind(id).run();
    return back;
  }
  if (owned.platform !== 'claude') return new Response('Routine wake is for Claude identities', { status: 400 });
  if (!env.DISCORD_BOT_TOKEN) return new Response('Routine wake needs the bot token for encryption', { status: 503 });
  const routineId = String(form.get('routine_id') || '').trim();
  const token = String(form.get('token') || '').trim();
  const delay = Number(form.get('delay_seconds'));
  if (!validRoutineId(routineId)) return new Response('Invalid routine ID (expected trig_…)', { status: 400 });
  if (!WAKE_DELAYS.includes(delay)) return new Response('Invalid wait', { status: 400 });
  if (token && !validRoutineToken(token)) return new Response('Invalid routine token', { status: 400 });
  const existing = await env.DB.prepare('SELECT 1 FROM identity_wake WHERE identity_id = ?').bind(id).first();
  if (!existing && !token) return new Response('Routine token required', { status: 400 });
  // Start after messages already queued, so saving never wakes for old messages.
  const latest = await env.DB.prepare('SELECT COALESCE(MAX(seq), 0) AS seq FROM incoming_messages WHERE identity_id = ?').bind(id).first<{ seq: number }>();
  const sealed = token ? await sealToken(env, id, token) : null;
  await env.DB.prepare(`INSERT INTO identity_wake (identity_id, enabled, routine_id, token_encrypted, delay_seconds, last_seq) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(identity_id) DO UPDATE SET enabled = excluded.enabled, routine_id = excluded.routine_id, token_encrypted = COALESCE(?, identity_wake.token_encrypted), delay_seconds = excluded.delay_seconds, due_at = NULL, last_seq = excluded.last_seq, last_status = NULL, updated_at = datetime('now')`)
    .bind(id, form.get('enabled') === '1' ? 1 : 0, routineId, sealed ?? '', delay, latest?.seq ?? 0, sealed).run();
  return back;
}

function imageType(bytes: Uint8Array): string | null {
  if (bytes.length >= 8 && [137, 80, 78, 71, 13, 10, 26, 10].every((b, i) => bytes[i] === b)) return 'image/png';
  if (bytes.length >= 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'image/jpeg';
  if (bytes.length >= 12 && new TextDecoder().decode(bytes.slice(0, 4)) === 'RIFF' && new TextDecoder().decode(bytes.slice(8, 12)) === 'WEBP') return 'image/webp';
  return null;
}

async function uploadAvatar(request: Request, env: Env, id: string): Promise<Response> {
  const origin = new URL(request.url).origin;
  if (request.headers.get('Origin') !== origin) return new Response('Invalid origin', { status: 403 });
  const user = await currentUser(request, env);
  if (!user) return redirect('/login', origin);
  const owned = await env.DB.prepare('SELECT id FROM identities WHERE id = ? AND owner_discord_id = ?').bind(id, user.id).first();
  if (!owned) return new Response('Identity not found', { status: 404 });
  if (Number(request.headers.get('Content-Length') || 0) > 300_000) return new Response('Image too large', { status: 413 });
  const form = await request.formData();
  const image = form.get('avatar');
  if (!(image instanceof File) || image.size === 0 || image.size > 256_000) return new Response('Image must be 256 KB or smaller', { status: 400 });
  const bytes = new Uint8Array(await image.arrayBuffer());
  const mime = imageType(bytes);
  if (!mime) return new Response('Use a PNG, JPEG, or WebP image', { status: 400 });
  await env.DB.prepare('INSERT INTO identity_avatars (identity_id, mime_type, data) VALUES (?, ?, ?) ON CONFLICT(identity_id) DO UPDATE SET mime_type = excluded.mime_type, data = excluded.data, updated_at = datetime(\'now\')').bind(id, mime, bytes).run();
  await env.DB.prepare('UPDATE identities SET avatar_url = ? WHERE id = ? AND owner_discord_id = ?').bind(`${origin}/avatars/${id}`, id, user.id).run();
  return redirect('/', origin);
}

async function serveAvatar(env: Env, id: string): Promise<Response> {
  const row = await env.DB.prepare('SELECT mime_type, data FROM identity_avatars WHERE identity_id = ?').bind(id).first<{ mime_type: string; data: number[] }>();
  if (!row) return new Response('Not found', { status: 404 });
  return new Response(new Uint8Array(row.data), { headers: { 'Content-Type': row.mime_type, 'Cache-Control': 'public, max-age=300', 'X-Content-Type-Options': 'nosniff' } });
}

async function signOut(request: Request, env: Env): Promise<Response> {
  const origin = new URL(request.url).origin;
  if (request.headers.get('Origin') !== origin) return new Response('Invalid origin', { status: 403 });
  const token = cookie(request, 'ashwire_session');
  if (token) await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(await sha256(token)).run();
  return redirect('/', origin, ['ashwire_session=; Max-Age=0; HttpOnly; Secure; SameSite=Lax; Path=/']);
}

export default {
  async scheduled(_controller: ScheduledController, env: Env): Promise<void> {
    await runDueWakes(env);
    await env.DB.prepare("DELETE FROM incoming_messages WHERE received_at < datetime('now', '-15 minutes')").run();
  },
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/oauth/') || url.pathname.startsWith('/.well-known/oauth-')) {
      const oauth = await handleOAuth(request, env, await currentUser(request, env));
      if (oauth) return oauth;
    }
    if (url.pathname === '/health' && request.method === 'GET') return Response.json({ status: 'ok', app: 'ashwire', phase: 'identity-pilot' });
    if (url.pathname === '/api/public/config' && request.method === 'GET') return Response.json({ discord_invite_url: inviteUrl(env.DISCORD_CLIENT_ID) });
    const mcpMatch = /^\/mcp\/([0-9a-f-]{36})$/.exec(url.pathname);
    if (mcpMatch) return handleMcp(request, env, mcpMatch[1]);
    if (url.pathname === '/' && request.method === 'GET') return dashboard(request, env);
    if (url.pathname === '/login' && request.method === 'GET') return startLogin(request, env);
    if (url.pathname === '/oauth/discord/callback' && request.method === 'GET') return completeLogin(request, env);
    if (url.pathname === '/identities' && request.method === 'POST') return createIdentity(request, env);
    if (url.pathname === '/servers' && request.method === 'GET') return serversPage(request, env);
    const requestAccessMatch = /^\/identities\/([0-9a-f-]{36})\/request-server$/.exec(url.pathname);
    if (requestAccessMatch && request.method === 'POST') return requestServerAccess(request, env, requestAccessMatch[1]);
    const serverMatch = /^\/servers\/(\d{17,20})$/.exec(url.pathname);
    if (serverMatch && request.method === 'GET') return serverPage(request, env, serverMatch[1]);
    const rejectMatch = /^\/servers\/(\d{17,20})\/requests\/([0-9a-f-]{36})\/reject$/.exec(url.pathname);
    if (rejectMatch && request.method === 'POST') return rejectServerRequest(request, env, rejectMatch[1], rejectMatch[2]);
    const grantMatch = /^\/servers\/(\d{17,20})\/grants$/.exec(url.pathname);
    if (grantMatch && request.method === 'POST') return saveGrant(request, env, grantMatch[1]);
    const testMatch = /^\/servers\/(\d{17,20})\/test$/.exec(url.pathname);
    if (testMatch && request.method === 'POST') return testMessage(request, env, testMatch[1]);
    const avatarMatch = /^\/avatars\/([0-9a-f-]{36})$/.exec(url.pathname);
    if (avatarMatch && request.method === 'GET') return serveAvatar(env, avatarMatch[1]);
    const identityMatch = /^\/identities\/([0-9a-f-]{36})$/.exec(url.pathname);
    if (identityMatch && request.method === 'POST') return updateIdentity(request, env, identityMatch[1]);
    const identityColorMatch = /^\/identities\/([0-9a-f-]{36})\/color$/.exec(url.pathname);
    if (identityColorMatch && request.method === 'POST') return updateIdentityColor(request, env, identityColorMatch[1]);
    const doorbellMatch = /^\/identities\/([0-9a-f-]{36})\/doorbell$/.exec(url.pathname);
    if (doorbellMatch && request.method === 'POST') return updateDoorbell(request, env, doorbellMatch[1]);
    const wakeMatch = /^\/identities\/([0-9a-f-]{36})\/wake$/.exec(url.pathname);
    if (wakeMatch && request.method === 'POST') return updateRoutineWake(request, env, wakeMatch[1]);
    const uploadMatch = /^\/identities\/([0-9a-f-]{36})\/avatar$/.exec(url.pathname);
    if (uploadMatch && request.method === 'POST') return uploadAvatar(request, env, uploadMatch[1]);
    if (url.pathname === '/logout' && request.method === 'POST') return signOut(request, env);
    return env.ASSETS.fetch(request);
  },
} satisfies ExportedHandler<Env>;
