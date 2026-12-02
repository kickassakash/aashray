import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { config } from './config.ts';

/**
 * Database per service, with zero install: each service owns one SQLite file at data/<service>/<service>.db
 * using Node's built-in node:sqlite (Node 22.13+). Each process stays small enough to run all
 * eleven services next to Ollama on a laptop.
 *
 * The adapter accepts Postgres-flavoured SQL ($1 params, now(), jsonb, ::casts) so the
 * services read like Postgres code and could move to a real Postgres later with few changes.
 */
export interface QueryResult<T> {
  rows: T[];
  affectedRows: number;
}
export interface Tx {
  query<T = any>(sql: string, params?: unknown[]): Promise<QueryResult<T>>;
  exec(sql: string): Promise<void>;
}
export interface Db extends Tx {
  transaction<R>(fn: (tx: Tx) => Promise<R>): Promise<R>;
}

const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";

/** Translate the small Postgres dialect the services use into SQLite. */
export function toSqlite(sql: string) {
  return sql
    .replace(/\$(\d+)/g, '?$1')
    .replace(/default now\(\)/gi, `default (${NOW})`)
    .replace(/now\(\)/gi, NOW)
    .replace(/::(text|int|integer|float|numeric|jsonb|json|uuid|boolean)(\[\])?/gi, '')
    .replace(/\b(big)?serial primary key/gi, 'integer primary key autoincrement')
    .replace(/\btimestamptz\b/gi, 'text')
    .replace(/\bjsonb\b/gi, 'text')
    .replace(/\bnumeric\b/gi, 'real')
    .replace(/\buuid\b/gi, 'text')
    .replace(/\bgreatest\(/gi, 'max(');
}

const toParam = (v: unknown): SQLInputValue => {
  if (v === undefined || v === null) return null;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (v instanceof Date) return v.toISOString();
  if (typeof v === 'object' && !(v instanceof Uint8Array)) return JSON.stringify(v);
  return v as SQLInputValue;
};

/** JSON columns come back as strings; turn them back into objects. */
const fromRow = (row: Record<string, unknown>) => {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) {
    if (typeof v === 'string' && (v[0] === '{' || v[0] === '[')) {
      try {
        out[k] = JSON.parse(v);
        continue;
      } catch { /* plain text that happens to start with a bracket */ }
    }
    out[k] = v;
  }
  return out;
};

const PLATFORM_SQL = `
create table if not exists _migrations (id text primary key, applied_at timestamptz default now());
create table if not exists _counters (name text primary key, n integer not null);
create table if not exists outbox (
  id uuid primary key, type text not null, payload jsonb not null, meta jsonb not null,
  created_at timestamptz default now(), sent_at timestamptz
);
create index if not exists outbox_unsent on outbox (created_at) where sent_at is null;
create table if not exists processed_events (event_id uuid primary key, processed_at timestamptz default now());
`;

export async function openDb(service: string, migrations: Record<string, string>): Promise<Db> {
  const dir = join(config.dataDir, service);
  mkdirSync(dir, { recursive: true });
  const sqlite = new DatabaseSync(join(dir, `${service}.db`));
  sqlite.exec('pragma journal_mode = wal; pragma synchronous = normal; pragma foreign_keys = on; pragma busy_timeout = 5000;');

  const run = <T>(sql: string, params: unknown[] = []): QueryResult<T> => {
    const stmt = sqlite.prepare(toSqlite(sql));
    const args = params.map(toParam);
    if (stmt.columns().length) {
      const rows = stmt.all(...args).map((r) => fromRow(r as Record<string, unknown>)) as T[];
      return { rows, affectedRows: rows.length };
    }
    const info = stmt.run(...args);
    return { rows: [], affectedRows: Number(info.changes) };
  };

  // One connection per service; a promise-chain mutex keeps a transaction's statements together
  // even when its handler awaits in the middle.
  let lock: Promise<unknown> = Promise.resolve();
  const exclusive = <R>(fn: () => Promise<R>): Promise<R> => {
    const next = lock.then(fn, fn);
    lock = next.catch(() => undefined);
    return next;
  };

  const inner: Tx = {
    query: async (sql, params) => run(sql, params),
    exec: async (sql) => sqlite.exec(toSqlite(sql)),
  };

  const db: Db = {
    query: (sql, params) => exclusive(async () => run(sql, params)),
    exec: (sql) => exclusive(async () => sqlite.exec(toSqlite(sql))),
    transaction: (fn) =>
      exclusive(async () => {
        sqlite.exec('begin immediate');
        try {
          const r = await fn(inner);
          sqlite.exec('commit');
          return r;
        } catch (err) {
          sqlite.exec('rollback');
          throw err;
        }
      }),
  };

  await db.exec(PLATFORM_SQL);
  for (const [id, sql] of Object.entries(migrations)) {
    const done = await db.query('select 1 from _migrations where id = $1', [id]);
    if (done.rows.length) continue;
    await db.transaction(async (tx) => {
      await tx.exec(sql);
      await tx.query('insert into _migrations(id) values ($1)', [id]);
    });
  }
  return db;
}

/** Postgres-style sequence: next number for a named counter, starting at `start`. */
export async function nextVal(tx: Tx, name: string, start: number) {
  await tx.query('insert into _counters (name, n) values ($1, $2) on conflict (name) do nothing', [name, start - 1]);
  const { rows } = await tx.query<{ n: number }>('update _counters set n = n + 1 where name = $1 returning n', [name]);
  return rows[0].n;
}
