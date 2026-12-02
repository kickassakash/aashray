import { PGlite } from '@electric-sql/pglite';
const extra = process.argv[2] === 'small' ? { startParams: [...PGlite.defaultStartParams, '-c', 'shared_buffers=8MB', '-c', 'work_mem=2MB', '-c', 'maintenance_work_mem=8MB', '-c', 'wal_buffers=256kB', '-c', 'temp_buffers=1MB'] } : {};
const db = await PGlite.create('./data/_m' + (process.argv[2] ?? ''), extra);
await db.exec('create table if not exists x(id serial, t text); insert into x(t) select md5(i::text) from generate_series(1,5000) i;');
console.log(process.argv[2] ?? 'default', Math.round(process.memoryUsage().rss / 1048576), 'MB', (await db.query("show shared_buffers")).rows);
await db.close();
