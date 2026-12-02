import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { api, auth, BRAND, inr, LINES, stream, type LineKey } from '../api';
import { ErrorNote } from '../ui';

interface Result {
  productId: string; productName: string; insurer: string; line: LineKey; score: number; reasons: string[];
  clauses: { heading: string; content: string; score: number }[]; premium: number | null; sumInsured: number | null;
  quoteId: string | null; withinBudget: boolean | null; features: string[];
}
interface Needs { line: LineKey; age?: number; members?: number; budgetPerYear?: number; sumInsured?: number; mustHave: string[]; [k: string]: unknown }

/** Natural-language policy finder: understanding → retrieved clauses → priced, ranked plans → written advice. */
export function Finder({ embedded }: { embedded?: boolean }) {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const q = params.get('q') ?? '';
  const [draft, setDraft] = useState(q);
  const [needs, setNeeds] = useState<{ needs: Needs; model: string; retrieval: string } | null>(null);
  const [results, setResults] = useState<Result[] | null>(null);
  const [pricingNote, setPricingNote] = useState<string | null>(null);
  const [advice, setAdvice] = useState('');
  const [done, setDone] = useState<{ model: string; ms: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [applying, setApplying] = useState<string | null>(null);
  const ctrl = useRef<AbortController | null>(null);

  useEffect(() => {
    setDraft(q);
    if (q.length < 8) return;
    ctrl.current?.abort();
    const c = new AbortController();
    ctrl.current = c;
    setNeeds(null); setResults(null); setAdvice(''); setDone(null); setError(null); setPricingNote(null);
    stream('/ai/finder', { query: q }, (l) => {
      if (l.type === 'needs') setNeeds(l);
      if (l.type === 'results') { setResults(l.results); setPricingNote(l.pricingNote); }
      if (l.type === 'token') setAdvice((a) => a + l.text);
      if (l.type === 'done') setDone(l);
      if (l.type === 'error') setError(l.message);
    }, c.signal).catch((e) => { if (e.name !== 'AbortError') setError(e.message); });
    return () => c.abort();
  }, [q]);

  const search = (e: FormEvent) => {
    e.preventDefault();
    if (draft.trim().length >= 8) setParams({ q: draft.trim() });
  };

  const apply = async (r: Result) => {
    if (!auth.user) return navigate(`/login?next=${encodeURIComponent(`/find?q=${encodeURIComponent(q)}`)}`);
    if (auth.user.role !== 'customer') return setError('Sign in as a customer to apply.');
    if (!r.quoteId) return navigate(`/quotes?line=${r.line}`);
    setApplying(r.productId);
    try {
      const p = await api<{ policyId: string }>('/policy/policies', { quoteId: r.quoteId });
      navigate(`/policies/${p.policyId}`);
    } catch (e: any) {
      setError(e.status === 410 ? 'These prices have expired. Search again for fresh quotes.' : e.message);
      setApplying(null);
    }
  };

  const n = needs?.needs;
  const facts = n ? [
    LINES[n.line], n.age && `age ${n.age}`, n.members && `${n.members} ${n.members === 1 ? 'person' : 'people'}`,
    n.sumInsured && `cover ${inr(n.sumInsured)}`, n.budgetPerYear && `budget ${inr(n.budgetPerYear)}`,
    n.annualIncome ? `income ${inr(n.annualIncome as number)}` : null, n.termYears ? `${n.termYears}-year term` : null, n.smoker ? 'tobacco user' : null,
    n.tripDays ? `${n.tripDays} days` : null, n.region ? String(n.region) : null, n.vehicleValue ? `car worth ${inr(n.vehicleValue as number)}` : null, ...n.mustHave,
  ].filter(Boolean) as string[] : [];

  const body = (
    <>
      <form className="finder-box finder-inline" onSubmit={search}>
        <label htmlFor="q" className="sr-only">Describe the cover you need</label>
        <textarea id="q" rows={2} value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="Describe the cover you need" />
        <button className="btn" disabled={draft.trim().length < 8}>Search again</button>
      </form>
      <ErrorNote error={error} />
      {q.length >= 8 && !needs && !error && <p className="muted thinking">Reading your request…</p>}
      {needs && (
        <div className="understood">
          <span className="muted">Understood as</span>
          {facts.map((f) => <span key={f} className="chip static">{f}</span>)}
          <span className="ai-meta">by {needs.model} · searched with {needs.retrieval}</span>
        </div>
      )}
      {(advice || (results && !done)) && (
        <div className="ai-box advice" aria-live="polite">
          <p>{advice || 'Writing a recommendation…'}</p>
          {done && <span className="ai-meta">{done.model === 'rules' ? 'Rules-based summary: the AI model is not available' : `Written by ${done.model} in ${(done.ms / 1000).toFixed(1)} s`}. Options are numbered in order below.</span>}
        </div>
      )}
      {pricingNote && <p className="warn-text">Prices could not be worked out from your request: {pricingNote}</p>}
      {results && (
        <div className="results">
          {results.map((r, i) => (
            <article key={r.productId} className={`result ${i === 0 ? 'top' : ''}`}>
              <div className="result-head">
                <span className="result-rank">Option {i + 1}</span>
                {i === 0 && <span className="stamp">best fit</span>}
              </div>
              <h2>{r.productName}</h2>
              <p className="muted">{r.insurer}</p>
              {r.premium != null && <p className="premium">{inr(r.premium)}<span> a {r.line === 'travel' ? 'trip' : 'year'} · covers {inr(r.sumInsured)}</span></p>}
              {r.reasons.length > 0 && <ul className="reasons">{r.reasons.map((x) => <li key={x} className={/above|excludes/i.test(x) ? 'neg' : ''}>{x}</li>)}</ul>}
              <details open={i === 0}>
                <summary>Clauses that matched your request</summary>
                {r.clauses.map((c) => <blockquote key={c.content}>{c.content}</blockquote>)}
              </details>
              <button className="btn" onClick={() => apply(r)} disabled={!!applying}>{applying === r.productId ? 'Starting…' : auth.user ? 'Apply for this plan' : 'Sign in to apply'}</button>
            </article>
          ))}
        </div>
      )}
    </>
  );

  if (embedded) return body;
  return (
    <div className="landing">
      <header className="site-nav">
        <Link to="/" className="brand brand-ink"><span>{BRAND}</span></Link>
        <div className="site-nav-actions">{auth.user ? <Link className="btn" to="/home">Your account</Link> : <Link className="btn" to={`/login?next=${encodeURIComponent(`/find?q=${encodeURIComponent(q)}`)}`}>Sign in</Link>}</div>
      </header>
      <main className="page finder-page">
        <h1>Plans that fit what you asked for</h1>
        <p className="lead">Ranked by how well each insurer’s policy wording matches your request, what you must have, and your budget. Prices are live quotes.</p>
        {body}
      </main>
    </div>
  );
}
