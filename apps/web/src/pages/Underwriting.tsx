import { useCallback, useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, inr, LINES, when } from '../api';
import { CATEGORY, CheckBadge, DocVault } from '../docs';
import { Empty, ErrorNote, Field, Page, Status, useLoad, usePoll } from '../ui';
import type { AppPolicy } from './Application';

export function UnderwritingQueue() {
  const [status, setStatus] = useState('UNDER_REVIEW');
  const { data, error, reload } = useLoad<{ policies: AppPolicy[] }>(`/policy/policies${status ? `?status=${status}` : ''}`, [status]);
  usePoll(reload, 4000);
  const list = data?.policies ?? [];
  return (
    <Page title="Underwriting" lead="Applications your rules could not accept automatically. Each one comes with its declarations, documents and an AI note.">
      <div className="filters">
        {[['UNDER_REVIEW', 'to review'], ['INFO_REQUESTED', 'waiting on customer'], ['AWAITING_PAYMENT', 'approved, unpaid'], ['ACTIVE', 'issued'], ['REJECTED', 'declined'], ['', 'all']].map(([s, l]) => (
          <button key={s} className={status === s ? 'chip on' : 'chip'} onClick={() => setStatus(s)}>{l}</button>
        ))}
      </div>
      <ErrorNote error={error} />
      {data && !list.length && <Empty>Nothing here. New applications arrive live when customers submit them.</Empty>}
      {list.length > 0 && (
        <table className="table">
          <thead><tr><th>Application</th><th>Applicant</th><th>Plan</th><th className="num">Cover</th><th className="num">Quoted</th><th>Why it needs you</th><th>Status</th></tr></thead>
          <tbody>
            {list.map((p) => (
              <tr key={p.id}>
                <td><Link to={`/portal/applications/${p.id}`}>{p.number}</Link><div className="sub">{p.submittedAt ? when(p.submittedAt) : ''}</div></td>
                <td>{p.customerName}</td>
                <td>{LINES[p.line]} · {p.productName}</td>
                <td className="num">{inr(p.sumInsured)}</td>
                <td className="num">{inr(p.basePremium)}</td>
                <td className="signal">{p.signals[0] ?? 'Within limits'}{p.signals.length > 1 && <span className="muted"> +{p.signals.length - 1} more</span>}</td>
                <td><Status value={p.status} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Page>
  );
}

interface Analysis { status: string; signals: string[]; route: string; result: { summary: string; model: string; docIssues: string[] } | null; documents: { documentId: string; category: string; check: any }[] }

const show = (v: unknown) => (Array.isArray(v) ? (v.length ? v.join(', ') : 'None') : typeof v === 'boolean' ? (v ? 'Yes' : 'No') : v === '' || v == null ? '—' : typeof v === 'number' && v > 9999 ? v.toLocaleString('en-IN') : String(v));
const label = (k: string) => k.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase()).replace('Sum Insured', 'Cover').replace('Cc', 'cc');

export function UnderwritingDetail() {
  const { id } = useParams();
  const { data: p, error, reload } = useLoad<AppPolicy>(`/policy/policies/${id}`);
  const { data: a, reload: reloadA } = useLoad<Analysis>(`/ai/applications/${id}/analysis`);
  usePoll(useCallback(() => { if (!a?.result) reloadA(); }, [a, reloadA]), 2000);
  const [form, setForm] = useState({ decision: 'APPROVED', loadingPercent: 0, note: '' });
  const [err, setErr] = useState<string | null>(null);
  const decide = async (e: FormEvent) => {
    e.preventDefault();
    setErr(null);
    try { await api(`/policy/policies/${id}/decision`, form); reload(); } catch (e: any) { setErr(e.message); }
  };
  if (error) return <Page title="Application"><ErrorNote error={error} /></Page>;
  if (!p) return <Page title="Application"><p className="muted">Loading…</p></Page>;
  const d = p.declarations;
  const bmi = d.heightCm && d.weightKg ? (Number(d.weightKg) / (Number(d.heightCm) / 100) ** 2).toFixed(1) : null;
  const loaded = Math.round(p.basePremium * (1 + form.loadingPercent / 100));
  return (
    <Page title={`Application ${p.number}`} lead={<>{p.customerName} · {LINES[p.line]} · {p.productName} · cover {inr(p.sumInsured)}</>} actions={<Status value={p.status} />}>
      <div className="split">
        <section>
          <h2 className="section">Risk signals</h2>
          {p.signals.length ? <ul className="signals">{p.signals.map((s) => <li key={s}>{s}</li>)}</ul> : <p className="muted">No rule flagged this application.</p>}
          <div className="ai-box">
            <p>{a?.result?.summary ?? 'The AI service is reading the application…'}</p>
            {a?.result && <span className="ai-meta">Note by {a.result.model}. Advice only; the decision is yours.</span>}
          </div>

          <h2 className="section">Declarations</h2>
          <table className="table kv">
            <tbody>
              {p.requirements.fields.map((f) => <tr key={f.key}><th>{f.label}</th><td>{show(d[f.key])}</td></tr>)}
              {bmi && <tr><th>BMI (calculated)</th><td>{bmi}</td></tr>}
              {Object.entries(p.inputs).map(([k, v]) => <tr key={k}><th>{label(k)} (quoted)</th><td>{show(v)}</td></tr>)}
            </tbody>
          </table>

          <h2 className="section">Documents</h2>
          {a && a.documents.length > 0 && (
            <ul className="doc-checks">
              {a.documents.map((x) => (
                <li key={x.documentId}>
                  <span>{CATEGORY[x.category] ?? x.category}</span>
                  {x.check ? <CheckBadge d={{ check: { status: x.check.match ? 'looks_right' : 'needs_review', note: x.check.note } } as any} /> : <span className="status status-wait">Checking…</span>}
                  <span className="muted small">{x.check?.note}</span>
                </li>
              ))}
            </ul>
          )}
          <DocVault path={`/document/documents?reference=${p.id}`} empty="No documents were shared with this application." />
        </section>

        <section>
          {p.status === 'UNDER_REVIEW' ? (
            <form className="card decision" onSubmit={decide}>
              <h2>Your decision</h2>
              <Field label="Decision">
                <select value={form.decision} onChange={(e) => setForm({ ...form, decision: e.target.value })}>
                  <option value="APPROVED">Accept</option>
                  <option value="INFO_REQUESTED">Ask the customer for more</option>
                  <option value="REJECTED">Decline</option>
                </select>
              </Field>
              {form.decision === 'APPROVED' && (
                <Field label="Premium loading (%)" hint={`Quoted ${inr(p.basePremium)} → ${inr(loaded)} with this loading`}>
                  <input type="number" min={0} max={150} step={5} value={form.loadingPercent} onChange={(e) => setForm({ ...form, loadingPercent: Number(e.target.value) })} />
                </Field>
              )}
              <Field label="Note to the customer"><textarea required minLength={3} rows={3} value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })}
                placeholder={form.decision === 'INFO_REQUESTED' ? 'For example: please upload an HbA1c report from the last 3 months.' : ''} /></Field>
              <ErrorNote error={err} />
              <button className="btn">Record decision</button>
            </form>
          ) : (
            <div className="notice">{p.decidedBy ? `${p.decidedBy}: ${p.decisionNote}` : 'Waiting for the customer.'}{p.loadingPercent > 0 && ` Loading +${p.loadingPercent}%, premium ${inr(p.premium)}.`}</div>
          )}
          <h2 className="section">History</h2>
          <ul className="history">{p.history.map((h, i) => <li key={i}><time>{when(h.at)}</time> <strong>{h.to.replace(/_/g, ' ').toLowerCase()}</strong> · {h.actor}{h.note && <p>{h.note}</p>}</li>)}</ul>
        </section>
      </div>
    </Page>
  );
}
