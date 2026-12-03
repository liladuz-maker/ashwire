type Env = { DB: D1Database };
type User = { id: string; username: string } | null;
type Client = { client_id: string; client_name: string; redirect_uris: string };
type AuthRequest = { id: string; client_id: string; redirect_uri: string; code_challenge: string; state: string; scope: string; identity_hint: string | null; expires_at: number };
type AuthCode = { client_id: string; redirect_uri: string; identity_id: string; owner_discord_id: string; code_challenge: string; scope: string; expires_at: number };
type Token = { client_id: string; identity_id: string; owner_discord_id: string; scope: string; expires_at: number };

const now = () => Math.floor(Date.now() / 1000);
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' } });
const error = (code: string, status = 400) => json({ error: code }, status);
const escapeHtml = (value: string) => value.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const token = () => Array.from(crypto.getRandomValues(new Uint8Array(32)), b => b.toString(16).padStart(2, '0')).join('');

async function hash(value: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)));
  return Array.from(digest, b => b.toString(16).padStart(2, '0')).join('');
}

async function challenge(value: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)));
  return btoa(String.fromCharCode(...digest)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function redirect(location: string, cookie?: string): Response {
  const headers = new Headers({ Location: location, 'Cache-Control': 'no-store' });
  if (cookie) headers.append('Set-Cookie', cookie);
  return new Response(null, { status: 302, headers });
}

function validRedirect(uri: string): boolean {
  try {
    const url = new URL(uri);
    return !url.hash && !url.username && !url.password && (url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)));
  } catch { return false; }
}

async function bodyParams(request: Request): Promise<Record<string, string>> {
  if (Number(request.headers.get('Content-Length') || 0) > 16_000) throw new Error('Request too large');
  if ((request.headers.get('Content-Type') || '').includes('application/json')) return await request.json() as Record<string, string>;
  const values: Record<string, string> = {};
  (await request.formData()).forEach((value, key) => { if (typeof value === 'string') values[key] = value; });
  return values;
}

async function register(request: Request, env: Env): Promise<Response> {
  let input: { client_name?: string; redirect_uris?: unknown; token_endpoint_auth_method?: string; grant_types?: string[]; response_types?: string[] };
  try { input = await request.json(); } catch { return error('invalid_client_metadata'); }
  if (!Array.isArray(input.redirect_uris) || input.redirect_uris.length < 1 || input.redirect_uris.length > 10 || input.redirect_uris.some(uri => typeof uri !== 'string' || !validRedirect(uri))) return error('invalid_client_metadata');
  if (input.token_endpoint_auth_method && input.token_endpoint_auth_method !== 'none') return error('invalid_client_metadata');
  if (input.grant_types && input.grant_types.some(item => !['authorization_code', 'refresh_token'].includes(item))) return error('invalid_client_metadata');
  if (input.response_types && input.response_types.some(item => item !== 'code')) return error('invalid_client_metadata');
  const id = token();
  const name = String(input.client_name || 'MCP client').slice(0, 100);
  await env.DB.prepare('INSERT INTO oauth_clients (client_id, client_name, redirect_uris, created_at) VALUES (?, ?, ?, ?)').bind(id, name, JSON.stringify(input.redirect_uris), now()).run();
  return json({ client_id: id, client_name: name, redirect_uris: input.redirect_uris, grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none', client_id_issued_at: now() }, 201);
}

async function authorize(request: Request, env: Env, origin: string, user: User): Promise<Response> {
  const query = new URL(request.url).searchParams;
  const clientId = query.get('client_id') || '';
  const redirectUri = query.get('redirect_uri') || '';
  const codeChallenge = query.get('code_challenge') || '';
  const resource = query.get('resource');
  const requestedScopes = new Set((query.get('scope') || 'mcp').split(/\s+/).filter(Boolean));
  if (query.get('response_type') !== 'code' || query.get('code_challenge_method') !== 'S256' || !/^[A-Za-z0-9_-]{43,128}$/.test(codeChallenge) || !requestedScopes.has('mcp') || [...requestedScopes].some(scope => !['mcp', 'offline_access'].includes(scope))) return error('invalid_request');
  const scope = requestedScopes.has('offline_access') ? 'mcp offline_access' : 'mcp';
  const client = await env.DB.prepare('SELECT * FROM oauth_clients WHERE client_id = ?').bind(clientId).first<Client>();
  if (!client || !JSON.parse(client.redirect_uris).includes(redirectUri)) return error('invalid_client');
  let identityHint: string | null = null;
  if (resource) {
    const match = new RegExp(`^${origin.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/mcp/([0-9a-f-]{36})$`).exec(resource);
    if (!match) return error('invalid_target');
    identityHint = match[1];
  }
  const id = token();
  await env.DB.prepare('INSERT INTO oauth_requests (id, client_id, redirect_uri, code_challenge, state, scope, identity_hint, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').bind(id, clientId, redirectUri, codeChallenge, query.get('state') || '', scope, identityHint, now() + 600).run();
  if (!user) return redirect(`${origin}/login?auth_request=${id}`);
  return redirect(`${origin}/oauth/consent?request=${id}`);
}

async function consentPage(request: Request, env: Env, origin: string, user: User): Promise<Response> {
  const id = new URL(request.url).searchParams.get('request') || '';
  if (!/^[a-f0-9]{64}$/.test(id)) return error('invalid_request');
  if (!user) return redirect(`${origin}/login?auth_request=${id}`);
  const auth = await env.DB.prepare('SELECT * FROM oauth_requests WHERE id = ? AND expires_at > ?').bind(id, now()).first<AuthRequest>();
  if (!auth) return error('invalid_request');
  const client = await env.DB.prepare('SELECT * FROM oauth_clients WHERE client_id = ?').bind(auth.client_id).first<Client>();
  if (!client) return error('invalid_client');
  const identities = await env.DB.prepare('SELECT id, name FROM identities WHERE owner_discord_id = ? ORDER BY created_at').bind(user.id).all<{ id: string; name: string }>();
  const options = identities.results.filter(item => !auth.identity_hint || item.id === auth.identity_hint).map(item => `<label style="display:block;margin:12px 0"><input type="radio" name="identity_id" value="${item.id}" required> ${escapeHtml(item.name)}</label>`).join('');
  return new Response(`<!doctype html><html lang="en"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Connect ${escapeHtml(client.client_name)} · Ashwire</title><body style="font:16px system-ui;background:#101419;color:#f1eee8;max-width:560px;margin:10vh auto;padding:24px"><h1>Connect ${escapeHtml(client.client_name)}?</h1><p>Signed in as ${escapeHtml(user.username)}. Choose one identity this MCP client may use. It will have access to that identity's approved Discord channels and tools.</p>${options ? `<form method="post" action="/oauth/consent"><input type="hidden" name="request" value="${id}">${options}<button style="padding:12px 18px;margin-top:18px">Authorize connection</button></form>` : '<p>Create an identity in Ashwire first.</p>'}<p><a style="color:#e7a969" href="/">Back to Ashwire</a></p></body></html>`, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
}

async function consent(request: Request, env: Env, origin: string, user: User): Promise<Response> {
  if (request.headers.get('Origin') !== origin) return error('invalid_origin', 403);
  if (!user) return error('unauthorized', 401);
  const form = await request.formData();
  const id = String(form.get('request') || '');
  const identityId = String(form.get('identity_id') || '');
  const auth = await env.DB.prepare('DELETE FROM oauth_requests WHERE id = ? AND expires_at > ? RETURNING *').bind(id, now()).first<AuthRequest>();
  if (!auth) return error('invalid_request');
  const owned = await env.DB.prepare('SELECT id FROM identities WHERE id = ? AND owner_discord_id = ?').bind(identityId, user.id).first();
  if (!owned || auth.identity_hint && auth.identity_hint !== identityId) return error('access_denied', 403);
  const code = token();
  await env.DB.prepare('INSERT INTO oauth_codes (code_hash, client_id, redirect_uri, identity_id, owner_discord_id, code_challenge, scope, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').bind(await hash(code), auth.client_id, auth.redirect_uri, identityId, user.id, auth.code_challenge, auth.scope, now() + 600).run();
  const target = new URL(auth.redirect_uri);
  target.searchParams.set('code', code);
  if (auth.state) target.searchParams.set('state', auth.state);
  return redirect(target.toString());
}

async function issueTokens(env: Env, clientId: string, identityId: string, ownerId: string, scope: string): Promise<Response> {
  const access = token();
  const refresh = token();
  await env.DB.batch([
    env.DB.prepare('INSERT INTO oauth_tokens (token_hash, token_type, client_id, identity_id, owner_discord_id, scope, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(await hash(access), 'access', clientId, identityId, ownerId, scope, now() + 3600),
    env.DB.prepare('INSERT INTO oauth_tokens (token_hash, token_type, client_id, identity_id, owner_discord_id, scope, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(await hash(refresh), 'refresh', clientId, identityId, ownerId, scope, now() + 30 * 86400),
  ]);
  return json({ access_token: access, token_type: 'Bearer', expires_in: 3600, refresh_token: refresh, scope });
}

async function tokenEndpoint(request: Request, env: Env): Promise<Response> {
  let body: Record<string, string>;
  try { body = await bodyParams(request); } catch { return error('invalid_request'); }
  const clientId = body.client_id || '';
  if (body.grant_type === 'authorization_code') {
    if (!body.code || !body.code_verifier || !body.redirect_uri || !clientId) return error('invalid_request');
    const code = await env.DB.prepare('DELETE FROM oauth_codes WHERE code_hash = ? AND expires_at > ? RETURNING *').bind(await hash(body.code), now()).first<AuthCode>();
    if (!code || code.client_id !== clientId || code.redirect_uri !== body.redirect_uri || await challenge(body.code_verifier) !== code.code_challenge) return error('invalid_grant');
    return issueTokens(env, clientId, code.identity_id, code.owner_discord_id, code.scope);
  }
  if (body.grant_type === 'refresh_token') {
    if (!body.refresh_token || !clientId) return error('invalid_request');
    const old = await env.DB.prepare("DELETE FROM oauth_tokens WHERE token_hash = ? AND token_type = 'refresh' AND expires_at > ? RETURNING *").bind(await hash(body.refresh_token), now()).first<Token>();
    if (!old || old.client_id !== clientId) return error('invalid_grant');
    return issueTokens(env, clientId, old.identity_id, old.owner_discord_id, old.scope);
  }
  return error('unsupported_grant_type');
}

export async function oauthToken(env: Env, value: string, identityId: string): Promise<Token | null> {
  if (!/^[a-f0-9]{64}$/.test(value)) return null;
  return env.DB.prepare("SELECT client_id, identity_id, owner_discord_id, expires_at FROM oauth_tokens WHERE token_hash = ? AND token_type = 'access' AND identity_id = ? AND expires_at > ?").bind(await hash(value), identityId, now()).first<Token>();
}

export async function handleOAuth(request: Request, env: Env, user: User): Promise<Response | null> {
  const url = new URL(request.url);
  const origin = url.origin;
  if (url.pathname === '/.well-known/oauth-authorization-server' && request.method === 'GET') return json({ issuer: origin, authorization_endpoint: `${origin}/oauth/authorize`, token_endpoint: `${origin}/oauth/token`, registration_endpoint: `${origin}/oauth/register`, response_types_supported: ['code'], grant_types_supported: ['authorization_code', 'refresh_token'], code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['none'], scopes_supported: ['mcp', 'offline_access'] });
  if ((url.pathname === '/.well-known/oauth-protected-resource' || /^\/\.well-known\/oauth-protected-resource\/mcp\/[0-9a-f-]{36}$/.test(url.pathname)) && request.method === 'GET') {
    const suffix = url.pathname.split('/mcp/')[1];
    return json({ resource: suffix ? `${origin}/mcp/${suffix}` : origin, authorization_servers: [origin], bearer_methods_supported: ['header'], scopes_supported: ['mcp', 'offline_access'] });
  }
  if (url.pathname === '/oauth/register' && request.method === 'POST') return register(request, env);
  if (url.pathname === '/oauth/authorize' && request.method === 'GET') return authorize(request, env, origin, user);
  if (url.pathname === '/oauth/consent' && request.method === 'GET') return consentPage(request, env, origin, user);
  if (url.pathname === '/oauth/consent' && request.method === 'POST') return consent(request, env, origin, user);
  if (url.pathname === '/oauth/token' && request.method === 'POST') return tokenEndpoint(request, env);
  return null;
}
