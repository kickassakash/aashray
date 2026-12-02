import { Readable } from 'node:stream';
import { createService, HttpError, PORTS, serviceUrl, verifyToken, type Caller, type ServiceName } from '@insurehub/kit';

/**
 * API gateway: the only port the browser talks to (8080).
 *   /api/<service>/<path>  →  http://127.0.0.1:<service port>/<path>
 * It verifies the JWT, strips any spoofed identity headers, forwards the caller as
 * x-user-* headers, adds a correlation ID and applies a simple per-IP rate limit.
 */
const { app, log, start } = createService('gateway');

const ROUTED: ServiceName[] = ['identity', 'catalog', 'policy', 'payment', 'claims', 'document', 'notification', 'ai', 'audit', 'bus'];

// Routes anyone may call without signing in.
const PUBLIC = [
  /^POST \/api\/identity\/(login|register)$/,
  /^GET \/api\/identity\/demo-accounts$/,
  /^GET \/api\/catalog\/products/,
  /^POST \/api\/catalog\/quotes$/,
  /^POST \/api\/ai\/finder$/,
  /^GET \/api\/ai\/status$/,
  /^GET \/api\/policy\/requirements\//,
  /^GET \/api\/claims\/requirements\//,
  /^GET \/api\/system\/health$/,
];
// Routes restricted by role at the edge (services check again).
const EDGE_ROLES: [RegExp, Caller['role'][]][] = [[/^\/api\/bus\//, ['platform_admin']]];

// Forward raw bodies untouched.
app.removeAllContentTypeParsers();
app.addContentTypeParser('*', { parseAs: 'buffer' }, (_req, body, done) => done(null, body));

// Token bucket per IP: 600 requests a minute is plenty for a demo, and shows the pattern.
const buckets = new Map<string, { tokens: number; at: number }>();
function allow(ip: string) {
  const now = Date.now();
  const b = buckets.get(ip) ?? { tokens: 600, at: now };
  b.tokens = Math.min(600, b.tokens + ((now - b.at) / 60000) * 600);
  b.at = now;
  if (b.tokens < 1) return false;
  b.tokens -= 1;
  buckets.set(ip, b);
  return true;
}

app.get('/api/system/health', async () => {
  const names = (Object.keys(PORTS) as ServiceName[]).filter((n) => n !== 'gateway');
  const results = await Promise.all(
    names.map(async (n) => {
      const t = Date.now();
      try {
        const r = await fetch(`${serviceUrl(n)}/health`, { signal: AbortSignal.timeout(1500) });
        return { service: n, port: PORTS[n], ok: r.ok, ms: Date.now() - t };
      } catch {
        return { service: n, port: PORTS[n], ok: false, ms: null };
      }
    }),
  );
  return { gateway: 'ok', services: results };
});

app.all('/api/:service/*', async (req, reply) => {
  if (!allow(req.ip)) throw new HttpError(429, 'Too many requests');
  const { service } = req.params as { service: ServiceName };
  if (!ROUTED.includes(service)) throw new HttpError(404, `Unknown service ${service}`);

  const path = req.url.split('?')[0];
  const isPublic = PUBLIC.some((r) => r.test(`${req.method} ${path}`));

  const q = req.query as { token?: string };
  const bearer = req.headers.authorization?.replace(/^Bearer /, '') ?? q.token;
  let caller: Caller | null = null;
  if (bearer) {
    try {
      caller = await verifyToken(bearer);
    } catch {
      if (!isPublic) throw new HttpError(401, 'Session expired, please sign in again');
    }
  }
  if (!caller && !isPublic) throw new HttpError(401, 'Sign in required');
  for (const [re, roles] of EDGE_ROLES) {
    if (re.test(path) && (!caller || !roles.includes(caller.role))) throw new HttpError(403, 'Not allowed for your role');
  }

  const headers: Record<string, string> = { 'x-correlation-id': req.cid };
  for (const h of ['content-type', 'accept', 'last-event-id']) if (req.headers[h]) headers[h] = req.headers[h] as string;
  if (caller) {
    headers['x-user-id'] = caller.userId;
    headers['x-user-role'] = caller.role;
    headers['x-tenant-id'] = caller.tenantId;
    headers['x-user-name'] = encodeURIComponent(caller.name);
    headers['x-user-email'] = caller.email;
  }

  const target = serviceUrl(service) + req.url.replace(`/api/${service}`, '');
  let upstream: Response;
  try {
    upstream = await fetch(target, {
      method: req.method,
      headers,
      body: ['GET', 'HEAD'].includes(req.method) ? undefined : (req.body as Uint8Array | undefined) as BodyInit | undefined,
    });
  } catch {
    throw new HttpError(503, `${service} service is not running`);
  }
  reply.status(upstream.status);
  for (const h of ['content-type', 'content-disposition', 'cache-control']) {
    const v = upstream.headers.get(h);
    if (v) reply.header(h, v);
  }
  if (!upstream.body) return reply.send();
  return reply.send(Readable.fromWeb(upstream.body as any));
});

await start();
log.info(`routing /api/<service>/* to ${ROUTED.length} services`);
