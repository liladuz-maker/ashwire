import express from 'express';
import path from 'path';
import type { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { verifyApiKey, deriveEncryptionKey } from './crypto.js';
import { keyStore } from './key-store.js';
import { registerTools } from './mcp-tools.js';
import { logger } from './logger.js';
import { createAuthRouter } from './api/auth.js';
import { createEntitiesRouter } from './api/entities.js';
import { createServersRouter } from './api/servers.js';
import { createOperatorRouter } from './api/operator.js';
import { createOAuthRouter } from './api/oauth.js';
import { createBugReportsRouter } from './api/bug-reports.js';
import type { EntityRegistry } from './entity-registry.js';
import type { MessageBus } from './message-bus.js';
import type { WebhookManager } from './webhook-manager.js';
import type { Client } from 'discord.js';
import { createDiscordInviteUrl } from './discord-invite.js';
import type { EntityContext, OAuthJWTPayload } from './types.js';

const JWT_SECRET = process.env.JWT_SECRET || 'dev-secret-change-me';
const BASE_URL = process.env.BASE_URL || 'http://localhost:3000';

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, Mcp-Session-Id, Mcp-Protocol-Version',
  'Access-Control-Expose-Headers': 'Mcp-Session-Id',
};

function applyCors(res: Response): void {
  for (const [key, value] of Object.entries(CORS_HEADERS)) {
    res.setHeader(key, value);
  }
}

interface McpServerDeps {
  registry: EntityRegistry;
  bus: MessageBus;
  webhookManager: WebhookManager;
  discordClient: Client;
}

export function createMcpHttpServer(deps: McpServerDeps): express.Express {
  const { registry, bus, webhookManager, discordClient } = deps;
  const app = express();
  app.use(express.json());

  // CORS for all routes
  app.use((_req: Request, res: Response, next: NextFunction) => {
    applyCors(res);
    if (_req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  // Serve uploaded avatars
  const dataDir = process.env.DATA_DIR || '/data';
  app.use('/avatars', express.static(path.join(dataDir, 'avatars'), {
    maxAge: '1h',
    immutable: false,
  }));

  // Health check (unauthenticated)
  app.get('/health', (_req: Request, res: Response) => {
    res.json({
      status: 'ok',
      uptime: process.uptime(),
      queues: bus.stats(),
    });
  });

  // Public setup details. Never expose the bot token or client secret.
  app.get('/api/public/config', (_req: Request, res: Response) => {
    const clientId = process.env.DISCORD_CLIENT_ID || '';
    res.json({ discord_invite_url: clientId ? createDiscordInviteUrl(clientId) : null });
  });

  // OAuth 2.1 discovery + authorization routes
  app.use('/', createOAuthRouter(registry, discordClient));

  // Dashboard API routes
  app.use('/api/auth', createAuthRouter(registry, discordClient));
  app.use('/api/entities', createEntitiesRouter(registry, discordClient));
  app.use('/api/servers', createServersRouter(registry, discordClient));
  app.use('/api/operator', createOperatorRouter(registry, discordClient));
  app.use('/api/bug-reports', createBugReportsRouter(registry));

  // DELETE for MCP session close
  app.delete('/mcp/:entity_id', (_req: Request, res: Response) => {
    res.status(200).json({ message: 'Session closed' });
  });

  // GET for MCP (not supported in stateless mode)
  app.get('/mcp/:entity_id', (_req: Request, res: Response) => {
    res.status(405).json({
      jsonrpc: '2.0',
      error: { code: -32000, message: 'Method not allowed. Use POST for MCP requests.' },
      id: null,
    });
  });

  // Main MCP endpoint — per-entity routing (dual auth: API key or OAuth token)
  app.post('/mcp/:entity_id', async (req: Request, res: Response) => {
    const entityId = req.params.entity_id as string;

    // Extract Bearer token
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      res.setHeader('WWW-Authenticate', `Bearer resource_metadata="${BASE_URL}/.well-known/oauth-protected-resource"`);
      res.status(401).json({ error: 'Missing or invalid Authorization header' });
      return;
    }
    const token = authHeader.slice(7);

    // Look up entity
    const entity = registry.getEntity(entityId as string);
    if (!entity || !entity.active) {
      res.status(404).json({ error: 'Entity not found' });
      return;
    }

    // Try OAuth JWT first, then fall back to API key
    let authorized = false;

    try {
      const payload = jwt.verify(token, JWT_SECRET, {
        issuer: BASE_URL,
        audience: `${BASE_URL}/mcp/${entityId}`,
      }) as OAuthJWTPayload;
      if (payload.entity_id === entityId && payload.jti && !registry.isAccessTokenRevoked(payload.jti)) {
        authorized = true;
        logger.info(`MCP via OAuth: entity=${entityId} user=${payload.sub}`);
      }
    } catch {
      // Not a valid JWT — try API key
      const valid = await verifyApiKey(token, entity.api_key_hash);
      if (valid) {
        authorized = true;

        // Derive encryption key from raw API key + stored salt, cache in volatile KeyStore
        const encKey = deriveEncryptionKey(token, entity.key_salt);
        keyStore.set(entityId, encKey);

        // Retroactively encrypt any messages queued during cold-start window
        bus.encryptPending(entityId, encKey);
      }
    }

    if (!authorized) {
      res.setHeader('WWW-Authenticate', `Bearer resource_metadata="${BASE_URL}/.well-known/oauth-protected-resource", error="invalid_token"`);
      res.status(401).json({ error: 'Invalid token or API key' });
      return;
    }

    // Get entity's server configurations
    const entityServers = registry.getEntityServers(entityId as string);

    // Build entity context for tools (include encryption key if available)
    const ctx: EntityContext = {
      entity,
      entityServers,
      registry,
      bus,
      webhookManager,
      discordClient,
      encryptionKey: keyStore.get(entityId),
    };

    // Create stateless McpServer + transport per request
    const server = new McpServer({ name: 'ashwire', version: '0.1.0' });
    registerTools(server, ctx);

    try {
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined, // Stateless — no sessions
      });

      await server.connect(transport);

      await transport.handleRequest(req, res, req.body);

      res.on('close', () => {
        transport.close();
        server.close();
      });
    } catch (err) {
      logger.error(`MCP request error for entity ${entityId}: ${err}`);
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: '2.0',
          error: { code: -32603, message: 'Internal server error' },
          id: null,
        });
      }
    }
  });

  return app;
}
