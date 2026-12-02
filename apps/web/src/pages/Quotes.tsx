import { useEffect, useState, type FormEvent } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { api, inr, LINES, stream, type LineKey } from '../api';
import { ErrorNote, Field, Page, useLoad } from '../ui';

interface Quote {
  quoteId: string; insurer: string; productName: string; premium: number; basePremium: number; gst: number;
  sumInsured: number; features: string[]; exclusions: string[]; breakdown: { factor: string; value: string }[];
}

const DEFAULTS: Record<LineKey, Record<string, string | number | boolean>> = {
  health: { age: 34, members: 2, sumInsured: 500000, cityTier: 1, smoker: false },
  motor: { vehicleValue: 750000, vehicleAgeYears: 2, engineCc: 1197, noClaimYears: 1 },
  travel: { tripDays: 14, travellers: 2, region: 'asia', oldestAge: 34, sumInsured: 4000000 },
  life: { age: 34, sumInsured: 10000000, termYears: 30, smoker: false, annualIncome: 1500000 },
};

function Inputs({ line, v, set }: { line: LineKey; v: Record<string, any>; set: (k: string, val: any) => void }) {
  const num = (k: string) => ({ type: 'number', value: v[k], onChange: (e: any) => set(k, Number(e.target.value)) });
  if (line === 'health')
    return (
      <>
        <Field label="Age of eldest member"><input {...num('age')} min={18} max={75} /></Field>
        <Field label="People covered"><input {...num('members')} min={1} max={6} /></Field>
        <Field label="Sum insured">
          <select value={v.sumInsured} onChange={(e) => set('sumInsured', Number(e.target.value))}>
            {[300000, 500000, 1000000, 2500000].map((s) => <option key={s} value={s}>{inr(s)}</option>)}
          </select>
        </Field>
        <Field label="City">
          <select value={v.cityTier} onChange={(e) => set('cityTier', Number(e.target.value))}>
            <option value={1}>Metro (tier 1)</option><option value={2}>Tier 2</option><option value={3}>Tier 3</option>
          </select>
        </Field>
        <label className="check"><input type="checkbox" checked={v.smoker} onChange={(e) => set('smoker', e.target.checked)} /> Someone smokes</label>
      </>
    );
  if (line === 'life')
    return (
      <>
        <Field label="Your age"><input {...num('age')} min={18} max={65} /></Field>
        <Field label="Cover (sum assured)">
          <select value={v.sumInsured} onChange={(e) => set('sumInsured', Number(e.target.value))}>
            {[5000000, 10000000, 15000000, 20000000].map((s) => <option key={s} value={s}>{inr(s)}</option>)}
          </select>
        </Field>
        <Field label="Term (years)"><input {...num('termYears')} min={10} max={40} /></Field>
        <Field label="Yearly income (₹)" hint="Cover is limited to 25× income"><input {...num('annualIncome')} min={200000} step={50000} /></Field>
        <label className="check"><input type="checkbox" checked={v.smoker} onChange={(e) => set('smoker', e.target.checked)} /> I use tobacco</label>
      </>
    );
  if (line === 'motor')
    return (
      <>
        <Field label="Showroom value of the car (₹)"><input {...num('vehicleValue')} min={100000} step={10000} /></Field>
        <Field label="Car age (years)"><input {...num('vehicleAgeYears')} min={0} max={15} /></Field>
        <Field label="Engine (cc)"><input {...num('engineCc')} min={100} max={5000} /></Field>
        <Field label="Claim-free years"><input {...num('noClaimYears')} min={0} max={5} /></Field>
      </>
    );
  return (
    <>
      <Field label="Trip length (days)"><input {...num('tripDays')} min={1} max={180} /></Field>
      <Field label="Travellers"><input {...num('travellers')} min={1} max={6} /></Field>
      <Field label="Destination">
        <select value={v.region} onChange={(e) => set('region', e.target.value)}>
          <option value="asia">Asia</option><option value="europe">Europe</option><option value="worldwide">Worldwide incl. USA</option>
        </select>
      </Field>
      <Field label="Age of oldest traveller"><input {...num('oldestAge')} min={1} max={85} /></Field>
    </>
  );
}

export function Quotes() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [line, setLine] = useState<LineKey>((params.get('line') as LineKey) in LINES ? (params.get('line') as LineKey) : 'health');
  const reqs = useLoad<{ documents: { key: string; label: string; min: number }[]; fields: { label: string }[] }>(`/policy/requirements/${line}`, [line]);
  useEffect(() => { setQuotes(null); }, [line]); // eslint-disable-line react-hooks/exhaustive-deps
  const [inputs, setInputs] = useState(DEFAULTS);
  const [quotes, setQuotes] = useState<Quote[] | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [explain, setExplain] = useState<{ text: string; model?: string; busy: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [buying, setBuying] = useState<string | null>(null);

  const getQuotes = async (e?: FormEvent) => {
    e?.preventDefault();
    setError(null);
    setExplain(null);
    setPicked([]);
    try {
      const r = await api<{ quotes: Quote[] }>('/catalog/quotes', { line, inputs: inputs[line] });
      setQuotes(r.quotes);
    } catch (err: any) {
      setError(err.message);
    }
  };

  const compare = async () => {
    const chosen = quotes!.filter((q) => picked.includes(q.quoteId));
    setExplain({ text: '', busy: true });
    try {
      await stream('/ai/quotes/explain', { quotes: chosen }, (l) => {
        if (l.type === 'token') setExplain((x) => ({ ...x!, text: x!.text + l.text }));
        if (l.type === 'done') setExplain((x) => ({ ...x!, busy: false, model: l.model }));
      });
    } catch (err: any) {
      setExplain({ text: err.message, busy: false });
    }
  };

  const buy = async (q: Quote) => {
    setBuying(q.quoteId);
    try {
      const r = await api<{ policyId: string }>('/policy/policies', { quoteId: q.quoteId }); // starts an application (DRAFT)
      navigate(`/policies/${r.policyId}`);
    } catch (err: any) {
      setError(err.message);
      setBuying(null);
    }
  };

  return (
    <Page title="Compare plans" lead="Answer a few questions and compare the same cover from every insurer. Prices include 18% GST; the insurer confirms the final price after reviewing your application.">
      <div className="tabs" role="tablist">
        {(Object.keys(LINES) as LineKey[]).map((l) => (
          <button key={l} role="tab" aria-selected={line === l} className={line === l ? 'tab on' : 'tab'} onClick={() => setLine(l)}>
            {LINES[l]}
          </button>
        ))}
      </div>
      <form className="quote-form" onSubmit={getQuotes}>
        <Inputs line={line} v={inputs[line]} set={(k, val) => setInputs({ ...inputs, [line]: { ...inputs[line], [k]: val } })} />
        <button className="btn">Compare prices</button>
      </form>
      <ErrorNote error={error} />
      {reqs.data && (
        <p className="needs-line"><strong>To apply you’ll need:</strong> verified ID (KYC), {reqs.data.documents.map((d) => `${d.label.toLowerCase()}${d.min ? '' : ' (if relevant)'}`).join(', ')}, and answers to {reqs.data.fields.length} questions.</p>
      )}

      {quotes && (
        <>
          <div className="compare-bar">
            <span>{picked.length < 2 ? 'Tick two quotes to have the local AI explain the difference.' : `${picked.length} quotes selected`}</span>
            <button className="btn ghost" disabled={picked.length < 2 || explain?.busy} onClick={compare}>Explain the difference</button>
          </div>
          {explain && (
            <div className="ai-box" aria-live="polite">
              <p>{explain.text || 'Thinking…'}</p>
              {explain.model && <span className="ai-meta">{explain.model === 'rules' ? 'Rules-based comparison: no local model running' : `Written by ${explain.model} on your machine`}</span>}
            </div>
          )}
          <div className="schedules">
            {quotes.map((q, i) => (
              <article key={q.quoteId} className={`schedule ${picked.includes(q.quoteId) ? 'picked' : ''}`}>
                <header>
                  <label className="check">
                    <input type="checkbox" checked={picked.includes(q.quoteId)} onChange={(e) => setPicked(e.target.checked ? [...picked, q.quoteId].slice(-3) : picked.filter((p) => p !== q.quoteId))} />
                    Compare
                  </label>
                  {i === 0 && <span className="cheapest">Lowest price</span>}
                </header>
                <h2>{q.insurer}</h2>
                <p className="product">{q.productName}</p>
                <p className="premium">{inr(q.premium)}<span> a {line === 'travel' ? 'trip' : 'year'}</span></p>
                <p className="muted">Covers up to {inr(q.sumInsured)}</p>
                <h3>Covered</h3>
                <ul className="ticks">{q.features.map((f) => <li key={f}>{f}</li>)}</ul>
                <h3>Not covered</h3>
                <ul className="crosses">{q.exclusions.map((f) => <li key={f}>{f}</li>)}</ul>
                <details>
                  <summary>How this price is worked out</summary>
                  <table className="mini">
                    <tbody>
                      {q.breakdown.map((b) => <tr key={b.factor}><td>{b.factor}</td><td>{b.value}</td></tr>)}
                      <tr><td>Premium before tax</td><td>{inr(q.basePremium)}</td></tr>
                      <tr><td>GST 18%</td><td>{inr(q.gst)}</td></tr>
                    </tbody>
                  </table>
                </details>
                <button className="btn" onClick={() => buy(q)} disabled={!!buying}>{buying === q.quoteId ? 'Starting…' : `Apply for ${inr(q.premium)}`}</button>
              </article>
            ))}
          </div>
        </>
      )}
    </Page>
  );
}
