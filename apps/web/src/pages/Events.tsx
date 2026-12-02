import { useEffect, useMemo, useState } from 'react';
import { auth, when } from '../api';
import { ErrorNote, Page, useLoad } from '../ui';

interface Ev { offset: number; meta: { eventId: string; type: string; source: string; correlationId: string; occurredAt: string; tenantId: string | null }; data: Record<string, any> }
interface Group { name: string; offset: number; head: number }

/**
 * The engineering view: the bus's event log, live. Click a correlation ID to see one
 * user action fan out across services (e.g. a claim: claims → ai → claims → notification → audit).
 */
export function Events() {
  const { data, error } = useLoad<{ events: Ev[] }>('/bus/events?limit=300');
  const groups = useLoad<{ groups: Group[] }>('/bus/groups');
  const [live, setLive] = useState<Ev[]>([]);
  const [cid, setCid] = useState<string | null>(null);
  const [type, setType] = useState('');
  const [open, setOpen] = useState<number | null>(null);

  useEffect(() => {
    const es = new EventSource(`/api/bus/stream?token=${auth.token}`);
    es.onmessage = (m) => setLive((xs) => [JSON.parse(m.data), ...xs].slice(0, 300));
    const t = setInterval(groups.reload, 3000);
    return () => { es.close(); clearInterval(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const all = useMemo(() => {
    const seen = new Set<number>();
    return [...live, ...(data?.events ?? [])].filter((e) => !seen.has(e.offset) && seen.add(e.offset));
  }, [live, data]);
  const types = [...new Set(all.map((e) => e.meta.type))].sort();
  const shown = all.filter((e) => (!cid || e.meta.correlationId === cid) && (!type || e.meta.type === type));
  const trace = cid ? [...shown].reverse() : shown;

  return (
    <Page title="Event explorer" lead="Every event on the bus, as it happens. Pick a correlation ID to follow one action across services.">
      <ErrorNote error={error} />
      <div className="consumers">
        {(groups.data?.groups ?? []).map((g) => (
          <div key={g.name} title="Consumer group: last event it acknowledged">
            <strong>{g.name}</strong>
            <span>acked up to #{g.offset}</span>
          </div>
        ))}
      </div>
      <div className="filters">
        <select value={type} onChange={(e) => setType(e.target.value)} aria-label="Event type">
          <option value="">All event types</option>
          {types.map((t) => <option key={t}>{t}</option>)}
        </select>
        {cid && <button className="chip on" onClick={() => setCid(null)}>Trace {cid.slice(0, 8)} · clear</button>}
        <span className="muted">{shown.length} events{live.length ? ` · ${live.length} arrived live` : ''}</span>
      </div>
      <table className="table events">
        <thead><tr><th className="num">#</th><th>Time</th><th>Event</th><th>From</th><th>Correlation</th><th>Payload</th></tr></thead>
        <tbody>
          {trace.map((e) => (
            <tr key={e.offset} className={live.includes(e) ? 'fresh' : ''}>
              <td className="num">{e.offset}</td>
              <td>{when(e.meta.occurredAt)}</td>
              <td><code>{e.meta.type}</code></td>
              <td>{e.meta.source}</td>
              <td><button className="link" onClick={() => setCid(e.meta.correlationId)}>{e.meta.correlationId.slice(0, 8)}</button></td>
              <td>
                <button className="link" onClick={() => setOpen(open === e.offset ? null : e.offset)}>{open === e.offset ? 'Hide' : 'Show'}</button>
                {open === e.offset && <pre className="payload">{JSON.stringify(e.data, (k, v) => (k === 'wording' ? `${String(v).slice(0, 80)}…` : v), 2)}</pre>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </Page>
  );
}
