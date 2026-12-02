import { EventEmitter } from 'node:events';
import { createService, openDb, type EventMeta } from '@insurehub/kit';

/**
 * A tiny, durable event log (think "Kafka in 120 lines") so the demo needs no broker install.
 * - POST /publish   append an event (idempotent on eventId)
 * - GET  /poll      long-poll a consumer group from its committed offset
 * - POST /ack       commit a group's offset
 * - GET  /events    + GET /stream (SSE) power the Event Explorer in the web app
 */
const { app, log, start } = createService('bus', { quiet: ['/publish', '/poll', '/ack'] });
const db = await openDb('bus', {
  '001_log': `
    create table events (
      "offset" bigserial primary key,
      event_id uuid unique not null,
      type text not null,
      meta jsonb not null,
      data jsonb not null,
      created_at timestamptz default now()
    );
    create index events_type on events(type, "offset");
    create table groups (name text primary key, "offset" bigint not null default 0, updated_at timestamptz default now());
  `,
});

const appended = new EventEmitter();
appended.setMaxListeners(200);

type Row = { offset: number; meta: EventMeta; data: unknown };
const toEvent = (r: Row) => ({ offset: Number(r.offset), meta: r.meta, data: r.data });

app.post('/publish', async (req) => {
  const { meta, data } = req.body as { meta: EventMeta; data: unknown };
  const res = await db.query<Row>(
    `insert into events (event_id, type, meta, data) values ($1, $2, $3, $4)
     on conflict (event_id) do nothing returning "offset", meta, data`,
    [meta.eventId, meta.type, meta, data],
  );
  if (res.rows.length) {
    const ev = toEvent(res.rows[0]);
    appended.emit('event', ev);
    return { offset: ev.offset };
  }
  return { duplicate: true };
});

async function fetchFor(group: string, topics: string[], limit: number) {
  await db.query('insert into groups(name) values ($1) on conflict do nothing', [group]);
  const { rows } = await db.query<Row>(
    `select e."offset", e.meta, e.data from events e, groups g
     where g.name = $1 and e."offset" > g."offset" and e.type in (select value from json_each($2))
     order by e."offset" limit $3`,
    [group, topics, limit],
  );
  return rows.map(toEvent);
}

app.get('/poll', async (req) => {
  const q = req.query as { group: string; topics: string; wait?: string; limit?: string };
  const topics = q.topics.split(',').filter(Boolean);
  const limit = Number(q.limit ?? 20);
  let events = await fetchFor(q.group, topics, limit);
  if (events.length) return { events };
  // Long-poll: hold the request until a matching event lands or the wait runs out.
  const waitMs = Math.min(Number(q.wait ?? 20), 25) * 1000;
  await new Promise<void>((resolve) => {
    const onEvent = (ev: { meta: EventMeta }) => {
      if (topics.includes(ev.meta.type)) done();
    };
    const timer = setTimeout(() => done(), waitMs);
    function done() {
      clearTimeout(timer);
      appended.off('event', onEvent);
      resolve();
    }
    appended.on('event', onEvent);
    req.raw.on('close', done);
  });
  events = await fetchFor(q.group, topics, limit);
  return { events };
});

app.post('/ack', async (req) => {
  const { group, offset } = req.body as { group: string; offset: number };
  await db.query(
    `update groups set "offset" = greatest("offset", $2), updated_at = now() where name = $1`,
    [group, offset],
  );
  return { ok: true };
});

app.get('/events', async (req) => {
  const q = req.query as { limit?: string; type?: string; correlationId?: string };
  const { rows } = await db.query<Row>(
    `select "offset", meta, data from events
     where ($1::text is null or type = $1) and ($2::text is null or json_extract(meta, '$.correlationId') = $2)
     order by "offset" desc limit $3`,
    [q.type ?? null, q.correlationId ?? null, Number(q.limit ?? 100)],
  );
  return { events: rows.map(toEvent) };
});

app.get('/groups', async () => {
  const { rows } = await db.query<{ name: string; offset: number; head: number; updated_at: string }>(
    `select g.name, g."offset", (select coalesce(max("offset"), 0) from events) as head, g.updated_at from groups g order by g.name`,
  );
  return { groups: rows.map((r) => ({ name: r.name, offset: Number(r.offset), head: Number(r.head), updatedAt: r.updated_at })) };
});

// Server-sent events: the web app's Event Explorer watches the log live.
app.get('/stream', (req, reply) => {
  reply.hijack();
  reply.raw.writeHead(200, {
    'content-type': 'text/event-stream',
    'cache-control': 'no-cache',
    connection: 'keep-alive',
    'access-control-allow-origin': '*',
  });
  const send = (ev: unknown) => reply.raw.write(`data: ${JSON.stringify(ev)}\n\n`);
  const ping = setInterval(() => reply.raw.write(': ping\n\n'), 15000);
  appended.on('event', send);
  req.raw.on('close', () => {
    clearInterval(ping);
    appended.off('event', send);
  });
});

await start();
log.info('event log ready; consumers long-poll /poll');
