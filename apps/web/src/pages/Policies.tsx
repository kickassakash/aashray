import { useCallback, useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router-dom';
import { inr, LINES, stream } from '../api';
import { DocVault, contentUrl } from '../docs';
import { Application, type AppPolicy } from './Application';
import { Empty, ErrorNote, Page, Status, useLoad, usePoll } from '../ui';

export interface Policy {
  id: string; number: string; insurer: string; productName: string; line: keyof typeof LINES; premium: number; sumInsured: number;
  startDate: string; endDate: string; status: string; features: string[]; exclusions: string[]; wording?: string; tenantId: string;
  customerName: string; submittedAt: string | null;
}

export function Policies() {
  const { data, error } = useLoad<{ policies: Policy[] }>('/policy/policies');
  const policies = data?.policies ?? [];
  return (
    <Page title="Policies and applications" lead="Applications in progress, and the policies they turn into." actions={<Link className="btn ghost" to="/quotes">Get another quote</Link>}>
      <ErrorNote error={error} />
      {data && !policies.length && <Empty>No policies or applications yet. <Link to="/quotes">Compare quotes</Link> or <Link to="/">describe what you need</Link>.</Empty>}
      {policies.length > 0 && (
        <table className="table">
          <thead><tr><th>Policy</th><th>Cover</th><th>Insurer</th><th>Period</th><th className="num">Premium</th><th>Status</th></tr></thead>
          <tbody>
            {policies.map((p) => (
              <tr key={p.id}>
                <td><Link to={`/policies/${p.id}`}>{p.number}</Link>{p.status !== 'ACTIVE' && <div className="sub">{p.status === 'DRAFT' ? 'Continue application' : p.status === 'AWAITING_PAYMENT' ? 'Ready to pay' : ''}</div>}</td>
                <td>{LINES[p.line]} · {p.productName}</td>
                <td>{p.insurer}</td>
                <td>{p.startDate} to {p.endDate}</td>
                <td className="num">{inr(p.premium)}</td>
                <td><Status value={p.status} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Page>
  );
}

interface Source { heading: string; content: string; score: number }

function Assistant({ policyId }: { policyId: string }) {
  const [q, setQ] = useState('');
  const [turns, setTurns] = useState<{ q: string; a: string; sources: Source[]; model?: string; busy: boolean }[]>([]);
  const ask = async (e: FormEvent, question = q) => {
    e.preventDefault();
    if (!question.trim()) return;
    setQ('');
    setTurns((t) => [...t, { q: question, a: '', sources: [], busy: true }]);
    const patch = (fn: (x: (typeof turns)[number]) => Partial<(typeof turns)[number]>) =>
      setTurns((t) => t.map((x, i) => (i === t.length - 1 ? { ...x, ...fn(x) } : x)));
    try {
      await stream('/ai/assistant/ask', { policyId, question }, (l) => {
        if (l.type === 'sources') patch(() => ({ sources: l.sources }));
        if (l.type === 'token') patch((x) => ({ a: x.a + l.text }));
        if (l.type === 'done') patch(() => ({ busy: false, model: l.model }));
      });
    } catch (err: any) {
      patch(() => ({ a: err.message, busy: false }));
    }
  };
  const suggestions = ['Is a pre-existing condition covered?', 'How do I make a claim?', 'What is not covered?'];
  return (
    <section className="assistant">
      <h2>Ask about this policy</h2>
      <p className="muted">Answers come only from your policy wording, and quote the clause they rely on. The model runs locally through Ollama.</p>
      {turns.map((t, i) => (
        <div key={i} className="turn">
          <p className="ask">{t.q}</p>
          <div className="answer" aria-live="polite">
            <p>{t.a || (t.busy ? 'Reading your policy…' : '')}</p>
            {t.sources.length > 0 && (
              <details open={t.model === 'none'}>
                <summary>Clauses used ({t.sources.length})</summary>
                {t.sources.map((s, j) => <blockquote key={j}><strong>[{j + 1}] {s.heading}</strong><pre>{s.content}</pre></blockquote>)}
              </details>
            )}
            {t.model && <span className="ai-meta">{t.model === 'none' ? 'No local model: clauses only' : `Answered by ${t.model}`}</span>}
          </div>
        </div>
      ))}
      <form onSubmit={ask} className="ask-form">
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Am I covered for…" aria-label="Your question" />
        <button className="btn">Ask</button>
      </form>
      {!turns.length && (
        <div className="chips">
          {suggestions.map((s) => <button key={s} className="chip" onClick={(e) => ask(e, s)}>{s}</button>)}
        </div>
      )}
    </section>
  );
}

export function PolicyDetail() {
  const { id } = useParams();
  const { data: p, error, reload } = useLoad<AppPolicy>(`/policy/policies/${id}`);
  const { data: docs, reload: reloadDocs } = useLoad<{ documents: { id: string; filename: string; category: string }[] }>(`/document/documents?reference=${id}`);
  const pdf = docs?.documents.find((d) => d.category === 'policy_schedule');
  const waiting = p?.status === 'PENDING_PAYMENT' || p?.status === 'UNDER_REVIEW' || (p?.status === 'ACTIVE' && !pdf);
  usePoll(useCallback(() => { if (waiting) { reload(); reloadDocs(); } }, [waiting, reload, reloadDocs]), 1500);
  if (error) return <Page title="Policy"><ErrorNote error={error} /></Page>;
  if (!p) return <Page title="Policy"><p className="muted">Loading…</p></Page>;
  if (p.status !== 'ACTIVE') return <Application p={p} reload={reload} />;
  return (
    <Page title={p.productName} lead={<>{p.insurer} · policy {p.number}</>} actions={<Status value={p.status} />}>
      <div className="split">
        <section>
          <dl className="facts">
            <div><dt>Cover</dt><dd>{inr(p.sumInsured)}</dd></div>
            <div><dt>Premium paid</dt><dd>{inr(p.premium)}</dd></div>
            <div><dt>Period</dt><dd>{p.startDate} to {p.endDate}</dd></div>
            <div><dt>Schedule</dt><dd>{pdf ? <a href={contentUrl(pdf.id)} target="_blank" rel="noreferrer">{pdf.filename}</a> : 'Being generated…'}</dd></div>
          </dl>
          {p.status === 'ACTIVE' && <Link className="btn" to={`/claims/new?policy=${p.id}`}>Make a claim on this policy</Link>}
          {p.loadingPercent > 0 && <p className="muted">Premium includes a {p.loadingPercent}% underwriting loading: {p.decisionNote}</p>}
          <h2 className="section">Documents on this policy</h2>
          <DocVault path={`/document/documents?reference=${p.id}`} empty="No documents yet." />
          <h2 className="section">Policy wording</h2>
          <pre className="wording">{p.wording}</pre>
        </section>
        {p.status === 'ACTIVE' && <Assistant policyId={p.id} />}
      </div>
    </Page>
  );
}
