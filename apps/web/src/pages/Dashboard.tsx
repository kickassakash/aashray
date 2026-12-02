import { inr, LINES } from '../api';
import { ErrorNote, Page, useLoad, usePoll } from '../ui';

interface Dash {
  scope: string;
  kpi: { policiesSold: number; premium: number; openClaims: number; paidOut: number; highRiskClaims: number; lossRatio: number; applications: number; applicationsPending: number; autoApproved: number };
  byLine: { line: keyof typeof LINES; policies: number; premium: number; claims: number }[];
  byInsurer: { insurer: string; policies: number; premium: number }[];
  claimsByStatus: { status: string; count: number }[];
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Horizontal bars: one measure across a few items, labelled directly. */
function Bars({ rows, max }: { rows: { label: string; value: number; text: string }[]; max: number }) {
  return (
    <div className="bars">
      {rows.map((r) => (
        <div key={r.label} className="bar-row">
          <span className="bar-label">{r.label}</span>
          <span className="bar-track"><span style={{ width: `${max ? (r.value / max) * 100 : 0}%` }} /></span>
          <span className="bar-value">{r.text}</span>
        </div>
      ))}
    </div>
  );
}

export function Dashboard() {
  const { data: d, error, reload } = useLoad<Dash>('/audit/dashboards');
  usePoll(reload, 5000);
  if (!d) return <Page title="Dashboard"><ErrorNote error={error} />{!error && <p className="muted">Loading…</p>}</Page>;
  const k = d.kpi;
  return (
    <Page title="Dashboard" lead={`Built from the event log by the audit-analytics service. Scope: ${d.scope === 'all tenants' ? 'all insurers' : 'your company'}.`}>
      <div className="kpis">
        <div><span>Premium written</span><strong>{inr(k.premium)}</strong><em>{plural(k.policiesSold, 'policy', 'policies')}</em></div>
        <div><span>Paid out on claims</span><strong>{inr(k.paidOut)}</strong><em>loss ratio {(k.lossRatio * 100).toFixed(0)}%</em></div>
        <div><span>Applications</span><strong>{k.applications}</strong><em>{k.autoApproved} accepted automatically · {k.applicationsPending} waiting</em></div>
        <div><span>Open claims</span><strong>{k.openClaims}</strong><em>{k.highRiskClaims} scored high risk</em></div>
      </div>
      <div className="grid-2">
        <section>
          <h2 className="section">Premium by line</h2>
          <Bars max={Math.max(...d.byLine.map((l) => l.premium))} rows={d.byLine.map((l) => ({ label: LINES[l.line], value: l.premium, text: `${inr(l.premium)} · ${plural(l.policies, 'policy', 'policies')} · ${plural(l.claims, 'claim')}` }))} />
        </section>
        {d.byInsurer.length > 1 && (
          <section>
            <h2 className="section">Premium by insurer</h2>
            <Bars max={Math.max(...d.byInsurer.map((l) => l.premium))} rows={d.byInsurer.map((l) => ({ label: l.insurer, value: l.premium, text: `${inr(l.premium)} · ${plural(l.policies, 'policy', 'policies')}` }))} />
          </section>
        )}
        <section>
          <h2 className="section">Claims by status</h2>
          <Bars max={Math.max(1, ...d.claimsByStatus.map((s) => s.count))} rows={d.claimsByStatus.map((s) => ({ label: s.status.replace(/_/g, ' ').toLowerCase(), value: s.count, text: String(s.count) }))} />
        </section>
      </div>
    </Page>
  );
}
