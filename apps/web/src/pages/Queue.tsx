import { useCallback, useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, auth, inr, LINES, when } from '../api';
import { Empty, ErrorNote, Field, Page, Risk, Status, useLoad, usePoll } from '../ui';
import { Timeline, type Claim } from './Claims';
import { DocVault } from '../docs';

export function ClaimsQueue() {
  const [status, setStatus] = useState('');
  const { data, error, reload } = useLoad<{ claims: Claim[] }>(`/claims/claims${status ? `?status=${status}` : ''}`, [status]);
  usePoll(reload, 4000);
  const claims = data?.claims ?? [];
  return (
    <Page title="Claims queue" lead="Open claims first, riskiest at the top. The AI score is advice: every decision is yours.">
      <div className="filters">
        {['', 'IN_REVIEW', 'SUBMITTED', 'INFO_REQUESTED', 'APPROVED', 'REJECTED'].map((s) => (
          <button key={s} className={status === s ? 'chip on' : 'chip'} onClick={() => setStatus(s)}>{s ? s.replace(/_/g, ' ').toLowerCase() : 'all'}</button>
        ))}
      </div>
      <ErrorNote error={error} />
      {data && !claims.length && <Empty>No claims here. New claims arrive live as customers submit them.</Empty>}
      {claims.length > 0 && (
        <table className="table">
          <thead><tr><th>Claim</th><th>Customer</th><th>Cover</th><th className="num">Claimed</th><th>AI risk</th><th>Top signal</th><th>Status</th></tr></thead>
          <tbody>
            {claims.map((c) => (
              <tr key={c.id}>
                <td><Link to={`/portal/claims/${c.id}`}>{c.number}</Link><div className="sub">{when(c.createdAt)}</div></td>
                <td>{c.customerName}</td>
                <td>{LINES[c.line]}</td>
                <td className="num">{inr(c.amountClaimed)}</td>
                <td><Risk score={c.ai?.score} band={c.ai?.band} /></td>
                <td className="signal">{c.ai?.reasons[0] ?? '—'}</td>
                <td><Status value={c.status} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Page>
  );
}

interface Analysis { documents: { documentId: string; mimeType: string; status: string; extraction: { fields: Record<string, any>; confidence: number; model: string } | null }[] }

export function QueueDetail() {
  const { id } = useParams();
  const { data: c, error, reload } = useLoad<Claim>(`/claims/claims/${id}`);
  const { data: analysis, reload: reloadAnalysis } = useLoad<Analysis>(`/ai/claims/${id}/analysis`);
  usePoll(useCallback(() => { if (c && !c.ai) { reload(); reloadAnalysis(); } }, [c, reload, reloadAnalysis]), 2000);
  const [form, setForm] = useState({ decision: 'APPROVED', amountApproved: '', note: '' });
  const [err, setErr] = useState<string | null>(null);
  const decide = async (e: FormEvent) => {
    e.preventDefault();
    setErr(null);
    try {
      await api(`/claims/claims/${id}/decision`, { decision: form.decision, amountApproved: Number(form.amountApproved || c!.amountClaimed), note: form.note });
      reload();
    } catch (e: any) {
      setErr(e.message);
    }
  };
  if (error) return <Page title="Claim"><ErrorNote error={error} /></Page>;
  if (!c) return <Page title="Claim"><p className="muted">Loading…</p></Page>;
  const open = ['IN_REVIEW', 'SUBMITTED'].includes(c.status);
  return (
    <Page title={`Claim ${c.number}`} lead={<>{c.customerName} · {c.productName} · policy {c.policyNumber}</>} actions={<Status value={c.status} />}>
      <div className="split">
        <section>
          <dl className="facts">
            <div><dt>Claimed</dt><dd>{inr(c.amountClaimed)}</dd></div>
            <div><dt>Incident</dt><dd>{c.incidentDate}</dd></div>
            <div><dt>Filed</dt><dd>{when(c.createdAt)}</dd></div>
          </dl>
          <p>{c.description}</p>

          <h2 className="section">AI triage</h2>
          {!c.ai && <p className="muted">The AI service is reading the documents and scoring this claim…</p>}
          {c.ai && (
            <div className={`triage triage-${c.ai.band}`}>
              <Risk score={c.ai.score} band={c.ai.band} />
              <p>{c.ai.summary}</p>
              <ul>{c.ai.reasons.map((r) => <li key={r}>{r}</li>)}</ul>
              <span className="ai-meta">Scored by {c.ai.model}. Advice only.</span>
            </div>
          )}

          <h2 className="section">Evidence</h2>
          <DocVault path={`/document/documents?reference=${c.id}`} empty="No documents were attached." />
          <h2 className="section">What the AI read from the bills</h2>
          {(analysis?.documents ?? []).filter((d) => d.extraction).map((d) => (
            <div key={d.documentId} className="doc">
              <a href={`/api/document/documents/${d.documentId}/content?token=${auth.token}`} target="_blank" rel="noreferrer">{d.documentId}</a>
              {d.extraction ? (
                <table className="mini">
                  <tbody>
                    {Object.entries(d.extraction.fields).filter(([, v]) => v !== '' && v != null && typeof v !== 'object').map(([k, v]) => <tr key={k}><td>{k}</td><td>{String(v)}</td></tr>)}
                    <tr><td>read by</td><td>{d.extraction.model} (confidence {d.extraction.confidence})</td></tr>
                  </tbody>
                </table>
              ) : <span className="muted"> {d.status === 'pending' ? 'reading…' : d.status}</span>}
            </div>
          ))}
          {!analysis?.documents.length && <p className="muted">No documents attached.</p>}
        </section>

        <section>
          {open && (
            <form className="decision card" onSubmit={decide}>
              <h2>Your decision</h2>
              <Field label="Decision">
                <select value={form.decision} onChange={(e) => setForm({ ...form, decision: e.target.value })}>
                  <option value="APPROVED">Approve</option>
                  <option value="INFO_REQUESTED">Ask the customer for more information</option>
                  <option value="REJECTED">Reject</option>
                </select>
              </Field>
              {form.decision === 'APPROVED' && (
                <Field label="Amount to pay (₹)" hint={`Up to ${inr(c.amountClaimed)}`}>
                  <input type="number" min={0} max={c.amountClaimed} placeholder={String(c.amountClaimed)} value={form.amountApproved} onChange={(e) => setForm({ ...form, amountApproved: e.target.value })} />
                </Field>
              )}
              <Field label="Note to the customer"><textarea required minLength={3} rows={3} value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} /></Field>
              <ErrorNote error={err} />
              <button className="btn">Record decision</button>
            </form>
          )}
          <h2 className="section">History</h2>
          <Timeline history={c.history ?? []} />
        </section>
      </div>
    </Page>
  );
}

export { Empty };
