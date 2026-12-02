import { useCallback, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api, inr, LINES, when } from '../api';
import { DocVault, UploadSlot, type DocReq } from '../docs';
import { Empty, ErrorNote, Field, Page, Status, useLoad, usePoll } from '../ui';
import type { Policy } from './Policies';

export interface Claim {
  id: string; number: string; policyId: string; policyNumber: string; productName: string; insurer: string; tenantId: string;
  customerName: string; line: keyof typeof LINES; amountClaimed: number; amountApproved: number | null; incidentDate: string;
  description: string; documentIds: string[]; status: string; decidedBy: string | null; decisionNote: string | null; createdAt: string;
  ai: { score: number; band: string; reasons: string[]; summary: string; model: string } | null;
  history?: { from: string | null; to: string; actor: string; note: string | null; at: string }[];
}

export function Claims() {
  const { data, error } = useLoad<{ claims: Claim[] }>('/claims/claims');
  return (
    <Page title="My claims" actions={<Link className="btn" to="/claims/new">Make a claim</Link>}>
      <ErrorNote error={error} />
      {data && !data.claims.length && <Empty>No claims so far. If something happens, start a claim from the policy it falls under.</Empty>}
      {data && data.claims.length > 0 && (
        <table className="table">
          <thead><tr><th>Claim</th><th>Policy</th><th>Incident</th><th className="num">Claimed</th><th className="num">Approved</th><th>Status</th></tr></thead>
          <tbody>
            {data.claims.map((c) => (
              <tr key={c.id}>
                <td><Link to={`/claims/${c.id}`}>{c.number}</Link></td>
                <td>{LINES[c.line]} · {c.policyNumber}</td>
                <td>{c.incidentDate}</td>
                <td className="num">{inr(c.amountClaimed)}</td>
                <td className="num">{inr(c.amountApproved)}</td>
                <td><Status value={c.status} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Page>
  );
}

export function NewClaim() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const { data } = useLoad<{ policies: Policy[] }>('/policy/policies');
  const active = (data?.policies ?? []).filter((p) => p.status === 'ACTIVE');
  const [policyId, setPolicyId] = useState(params.get('policy') ?? '');
  const policy = active.find((p) => p.id === policyId) ?? (active.length === 1 ? active[0] : undefined);
  const reqs = useLoad<{ documents: DocReq[] }>(policy ? `/claims/requirements/${policy.line}` : null, [policy?.line]);
  const [docs, setDocs] = useState<Record<string, string[]>>({});
  const [reading, setReading] = useState<string | null>(null);
  const [amount, setAmount] = useState('');
  const [incidentDate, setIncidentDate] = useState('');
  const [description, setDescription] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Bills and estimates are read by the AI to pre-fill the amount and date.
  const readBill = async (documentId: string) => {
    setReading('Reading the bill…');
    try {
      const ex = await api<{ fields: { totalAmount?: number; billDate?: string }; model: string }>('/ai/extract', { documentId });
      if (ex.fields.totalAmount) setAmount((a) => a || String(ex.fields.totalAmount));
      if (ex.fields.billDate) setIncidentDate((d) => d || ex.fields.billDate!);
      setReading(ex.fields.totalAmount ? `Found a total of ${inr(ex.fields.totalAmount)}${ex.fields.billDate ? ` dated ${ex.fields.billDate}` : ''} (${ex.model}). Check it before you submit.` : `Could not find a total (${ex.model}). Enter it yourself.`);
    } catch (e: any) {
      setReading(null);
      setError(e.message);
    }
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ claimId: string }>('/claims/claims', { policyId: policy?.id, amountClaimed: Number(amount), incidentDate, description, documents: docs });
      navigate(`/claims/${r.claimId}`);
    } catch (err: any) {
      setError(err.message);
      setBusy(false);
    }
  };

  return (
    <Page title="Make a claim" lead="Pick the policy, upload the evidence it asks for, and check the amount the AI reads from your bill.">
      {data && !active.length && <Empty>You need an active policy to make a claim. <Link to="/quotes">Compare plans</Link>.</Empty>}
      {active.length > 0 && (
        <form className="claim-form" onSubmit={submit}>
          <Field label="Policy">
            <select required value={policy?.id ?? ''} onChange={(e) => { setPolicyId(e.target.value); setDocs({}); }}>
              <option value="" disabled>Choose a policy</option>
              {active.map((p) => <option key={p.id} value={p.id}>{p.number} · {LINES[p.line]} · {p.insurer}</option>)}
            </select>
          </Field>
          {(reqs.data?.documents ?? []).map((r) => (
            <UploadSlot key={r.key} req={r} ids={docs[r.key] ?? []} onChange={(ids) => setDocs({ ...docs, [r.key]: ids })}
              onUploaded={(id) => { if (r.category === 'claim_evidence' || r.category === 'repair_estimate') readBill(id); }} />
          ))}
          {reading && <p className="ai-inline">{reading}</p>}
          <div className="row">
            <Field label="Amount you are claiming (₹)"><input type="number" required min={1} value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>
            <Field label="Date it happened" hint={policy ? `Between ${policy.startDate} and ${policy.endDate}` : undefined}>
              <input type="date" required value={incidentDate} onChange={(e) => setIncidentDate(e.target.value)} />
            </Field>
          </div>
          <Field label="What happened?"><textarea required minLength={10} rows={4} value={description} onChange={(e) => setDescription(e.target.value)} /></Field>
          <ErrorNote error={error} />
          <button className="btn" disabled={busy || !policy}>Submit claim to {policy?.insurer ?? 'the insurer'}</button>
        </form>
      )}
    </Page>
  );
}

/** The claim's history drawn as stamped steps: the memorable element of the claims screens. */
export function Timeline({ history }: { history: NonNullable<Claim['history']> }) {
  return (
    <ol className="timeline">
      {history.map((h, i) => (
        <li key={i} className={`stamp-${h.to}`}>
          <span className="stamp">{h.to.replace(/_/g, ' ').toLowerCase()}</span>
          <div>
            <time>{when(h.at)}</time> · {h.actor}
            {h.note && <p>{h.note}</p>}
          </div>
        </li>
      ))}
    </ol>
  );
}

export function ClaimDetail() {
  const { id } = useParams();
  const { data: c, error, reload } = useLoad<Claim>(`/claims/claims/${id}`);
  usePoll(useCallback(() => { if (c && ['SUBMITTED', 'IN_REVIEW'].includes(c.status)) reload(); }, [c, reload]), 2000);
  const [note, setNote] = useState('');
  const respond = async (e: FormEvent) => {
    e.preventDefault();
    await api(`/claims/claims/${id}/respond`, { note });
    setNote('');
    reload();
  };
  if (error) return <Page title="Claim"><ErrorNote error={error} /></Page>;
  if (!c) return <Page title="Claim"><p className="muted">Loading…</p></Page>;
  return (
    <Page title={`Claim ${c.number}`} lead={<>{c.productName} · {c.insurer} · policy <Link to={`/policies/${c.policyId}`}>{c.policyNumber}</Link></>} actions={<Status value={c.status} />}>
      <div className="split">
        <section>
          <dl className="facts">
            <div><dt>Claimed</dt><dd>{inr(c.amountClaimed)}</dd></div>
            <div><dt>Approved</dt><dd>{inr(c.amountApproved)}</dd></div>
            <div><dt>Incident</dt><dd>{c.incidentDate}</dd></div>
            <div><dt>Documents</dt><dd>{c.documentIds.length}</dd></div>
          </dl>
          <p>{c.description}</p>
          {c.decisionNote && <div className="notice"><strong>{c.decidedBy}:</strong> {c.decisionNote}</div>}
          <h2 className="section">Evidence you sent</h2>
          <DocVault path={`/document/documents?reference=${c.id}`} empty="No documents on this claim." />
          {c.status === 'INFO_REQUESTED' && (
            <form onSubmit={respond} className="ask-form">
              <input required value={note} onChange={(e) => setNote(e.target.value)} placeholder="Reply to the adjuster" />
              <button className="btn">Send reply</button>
            </form>
          )}
        </section>
        <section>
          <h2 className="section">Progress</h2>
          <Timeline history={c.history ?? []} />
        </section>
      </div>
    </Page>
  );
}
