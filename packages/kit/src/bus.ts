import { randomUUID } from 'node:crypto';
import type { Db, Tx } from './db.ts';
import { serviceUrl } from './config.ts';
import { Events, type Envelope, type EventMeta, type EventPayload, type EventType } from './contracts.ts';
import type { Logger } from './log.ts';

const BUS = serviceUrl('bus');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Transactional outbox: write the event in the SAME transaction as the state change.
 * A relay loop ships it to the bus later, so a crash can never lose or invent an event.
 */
export async function publish<T extends EventType>(
  tx: Tx,
  source: string,
  type: T,
  data: EventPayload<T>,
  ctx: { correlationId?: string; tenantId?: string | null } = {},
) {
  const parsed = Events[type].parse(data); // contract check at the producer
  const meta: EventMeta = {
    eventId: randomUUID(),
    type,
    occurredAt: new Date().toISOString(),
    source,
    correlationId: ctx.correlationId ?? randomUUID(),
    tenantId: ctx.tenantId ?? null,
  };
  await tx.query('insert into outbox (id, type, payload, meta) values ($1, $2, $3, $4)', [meta.eventId, type, parsed, meta]);
  return meta.eventId;
}

/** Ships unsent outbox rows to the bus, in order, every 250 ms. */
export function startOutboxRelay(db: Db, log: Logger) {
  let stopped = false;
  (async () => {
    while (!stopped) {
      try {
        const { rows } = await db.query<{ id: string; type: string; payload: unknown; meta: EventMeta }>(
          'select id, type, payload, meta from outbox where sent_at is null order by created_at limit 50',
        );
        for (const row of rows) {
          const res = await fetch(`${BUS}/publish`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ meta: row.meta, data: row.payload }),
          });
          if (!res.ok) throw new Error(`bus answered ${res.status}`);
          await db.query('update outbox set sent_at = now() where id = $1', [row.id]);
          log.info(`→ published ${row.type}`, { eventId: row.id, cid: row.meta.correlationId });
        }
      } catch (err) {
        log.debug('outbox relay waiting for bus', { err: String(err) });
        await sleep(1000);
      }
      await sleep(250);
    }
  })();
  return () => { stopped = true; };
}

type Handler<T extends EventType> = (event: Envelope<T>, tx: Tx) => Promise<void>;

/**
 * Consumer group: long-polls the bus from the group's committed offset.
 * Each event is handled once per service (processed_events table), then acknowledged.
 */
export function subscribe(
  db: Db,
  log: Logger,
  group: string,
  handlers: Partial<{ [K in EventType]: Handler<K> }>,
) {
  const topics = Object.keys(handlers);
  const failures = new Map<string, number>();
  let stopped = false;
  (async () => {
    while (!stopped) {
      try {
        const res = await fetch(`${BUS}/poll?group=${group}&topics=${topics.join(',')}&wait=20`);
        if (!res.ok) throw new Error(`bus answered ${res.status}`);
        const { events } = (await res.json()) as { events: (Envelope & { offset: number })[] };
        for (const ev of events) {
          const handler = handlers[ev.meta.type] as Handler<EventType> | undefined;
          try {
            await db.transaction(async (tx) => {
              const seen = await tx.query('select 1 from processed_events where event_id = $1', [ev.meta.eventId]);
              if (seen.rows.length || !handler) return;
              await handler(ev, tx);
              await tx.query('insert into processed_events(event_id) values ($1)', [ev.meta.eventId]);
            });
            log.info(`← handled ${ev.meta.type}`, { eventId: ev.meta.eventId, cid: ev.meta.correlationId });
          } catch (err) {
            const n = (failures.get(ev.meta.eventId) ?? 0) + 1;
            failures.set(ev.meta.eventId, n);
            if (n < 3) {
              log.warn(`handler failed for ${ev.meta.type}, retry ${n}/3`, { err: String(err) });
              await sleep(500 * n);
              break; // re-poll from the same offset
            }
            log.error(`dead-lettered ${ev.meta.type} after 3 attempts`, { eventId: ev.meta.eventId, err: String(err) });
          }
          await fetch(`${BUS}/ack`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ group, offset: ev.offset }),
          });
        }
      } catch (err) {
        log.debug('consumer waiting for bus', { err: String(err) });
        await sleep(1000);
      }
    }
  })();
  return () => { stopped = true; };
}
