import { randomUUID } from 'node:crypto';
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import cors from '@fastify/cors';
import { PORTS, serviceUrl, type ServiceName } from './config.ts';
import { createLogger, type Logger } from './log.ts';

export type Role = 'customer' | 'insurer_admin' | 'adjuster' | 'platform_admin';

export interface Caller {
  userId: string;
  role: Role;
  tenantId: string;
  name: string;
  email: string;
}

declare module 'fastify' {
  interface FastifyRequest {
    cid: string;
    caller: Caller | null;
  }
}

export class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

/**
 * Every service is built the same way: Fastify, correlation IDs, caller context
 * forwarded by the gateway, a /health endpoint and uniform JSON errors.
 * Services bind to 127.0.0.1 only; the gateway (port 8080) is the single way in.
 */
export function createService(name: ServiceName, opts: { quiet?: string[] } = {}): { app: FastifyInstance; log: Logger; start: () => Promise<void> } {
  const log = createLogger(name);
  const app = Fastify({ logger: false, bodyLimit: 15 * 1024 * 1024 });
  app.register(cors, { origin: true });

  app.decorateRequest('cid', '');
  app.decorateRequest('caller', null);
  app.addHook('onRequest', async (req, reply) => {
    req.cid = (req.headers['x-correlation-id'] as string) || randomUUID();
    reply.header('x-correlation-id', req.cid);
    const userId = req.headers['x-user-id'] as string | undefined;
    req.caller = userId
      ? {
          userId,
          role: req.headers['x-user-role'] as Role,
          tenantId: req.headers['x-tenant-id'] as string,
          name: decodeURIComponent((req.headers['x-user-name'] as string) ?? ''),
          email: (req.headers['x-user-email'] as string) ?? '',
        }
      : null;
  });
  app.addHook('onResponse', async (req, reply) => {
    if (req.url === '/health' || opts.quiet?.some((q) => req.url.startsWith(q))) return;
    log.info(`${req.method} ${req.url} ${reply.statusCode}`, { cid: req.cid, ms: Math.round(reply.elapsedTime) });
  });
  app.setErrorHandler((err: any, req, reply) => {
    const status = err instanceof HttpError ? err.status : err.statusCode ?? (err.name === 'ZodError' ? 400 : 500);
    if (status >= 500) log.error(err.message, { cid: req.cid, stack: err.stack?.split('\n')[1]?.trim() });
    reply.status(status).send({ error: err.name === 'ZodError' ? 'Invalid request' : err.message, details: err.issues, cid: req.cid });
  });
  app.get('/health', async () => ({ service: name, status: 'ok', time: new Date().toISOString() }));

  return {
    app,
    log,
    start: async () => {
      await app.listen({ port: PORTS[name], host: '127.0.0.1' });
      log.info(`ready on ${serviceUrl(name)}`);
    },
  };
}

/** Throws 401/403 unless the gateway forwarded a caller with one of the roles. */
export function requireRole(req: FastifyRequest, ...roles: Role[]): Caller {
  if (!req.caller) throw new HttpError(401, 'Sign in required');
  if (roles.length && !roles.includes(req.caller.role)) throw new HttpError(403, 'Not allowed for your role');
  return req.caller;
}

/** Synchronous service-to-service call (used only for reads a user is waiting on). */
export async function callService<T = any>(
  name: ServiceName,
  path: string,
  opts: { method?: string; body?: unknown; cid?: string; caller?: Caller | null } = {},
): Promise<T> {
  const headers: Record<string, string> = { 'content-type': 'application/json', 'x-internal': '1' };
  if (opts.cid) headers['x-correlation-id'] = opts.cid;
  if (opts.caller) {
    headers['x-user-id'] = opts.caller.userId;
    headers['x-user-role'] = opts.caller.role;
    headers['x-tenant-id'] = opts.caller.tenantId;
    headers['x-user-name'] = encodeURIComponent(opts.caller.name);
    headers['x-user-email'] = opts.caller.email;
  }
  const res = await fetch(`${serviceUrl(name)}${path}`, {
    method: opts.method ?? (opts.body ? 'POST' : 'GET'),
    headers,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const data: any = await res.json().catch(() => ({}));
  if (!res.ok) throw new HttpError(res.status, data.error ?? `${name} answered ${res.status}`);
  return data as T;
}
