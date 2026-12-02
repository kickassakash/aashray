import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, inr, LINES, when } from '../api';
import { UploadSlot, type DocReq } from '../docs';
import { ErrorNote, Field, Page, Status, useLoad } from '../ui';
import { KycCard, type ProfileData } from './Profile';
import type { Policy } from './Policies';

export interface FieldReq { key: string; label: string; type: 'number' | 'text' | 'date' | 'select' | 'boolean' | 'multi'; required: boolean; options?: string[]; hint?: string }
export interface AppPolicy extends Policy {
  basePremium: number; loadingPercent: number; declarations: Record<string, any>; documents: Record<string, string[]>; signals: string[];
  decisionNote: string | null; decidedBy: string | null; inputs: Record<string, any>;
  requirements: { documents: DocReq[]; fields: FieldReq[] };
  history: { from: string | null; to: string; actor: string; note: string | null; at: string }[];
}

const STAGES = ['DRAFT', 'UNDER_REVIEW', 'AWAITING_PAYMENT', 'ACTIVE'];
const STAGE_NAME: Record<string, string> = { DRAFT: 'Application', UNDER_REVIEW: 'Underwriting', AWAITING_PAYMENT: 'Payment', ACTIVE: 'Covered' };
const stageOf = (s: string) => (s === 'INFO_REQUESTED' ? 'DRAFT' : s === 'PENDING_PAYMENT' || s === 'PAYMENT_FAILED' ? 'AWAITING_PAYMENT' : s === 'REJECTED' ? 'UNDER_REVIEW' : s);

function DeclField({ f, value, set, disabled }: { f: FieldReq; value: any; set: (v: any) => void; disabled: boolean }) {
  if (f.type === 'boolean')
    return (
      <fieldset className="field yesno" disabled={disabled}>
        <legend className="field-label">{f.label}{f.required ? '' : ' (optional)'}</legend>
        <label className="check"><input type="radio" checked={value === true} onChange={() => set(true)} /> Yes</label>
        <label className="check"><input type="radio" checked={value === false} onChange={() => set(false)} /> No</label>
      </fieldset>
    );
  if (f.type === 'multi')
    return (
      <fieldset className="field" disabled={disabled}>
        <legend className="field-label">{f.label}</legend>
        <div className="multi">
          {f.options!.map((o) => (
            <label key={o} className="check"><input type="checkbox" checked={(value ?? []).includes(o)} onChange={(e) => set(e.target.checked ? [...(value ?? []), o] : (value ?? []).filter((x: string) => x !== o))} /> {o}</label>
          ))}
        </div>
        {f.hint && <span className="field-hint">{f.hint}</span>}
      </fieldset>
    );
  return (
    <Field label={`${f.label}${f.required ? '' : ' (optional)'}`} hint={f.hint}>
      {f.type === 'select' ? (
        <select disabled={disabled} value={value ?? ''} onChange={(e) => set(e.target.value)}>
          <option value="" disabled>Choose</option>{f.options!.map((o) => <option key={o}>{o}</option>)}
        </select>
      ) : (
        <input disabled={disabled} type={f.type === 'number' ? 'number' : f.type === 'date' ? 'date' : 'text'} value={value ?? ''}
          onChange={(e) => set(f.type === 'number' ? (e.target.value === '' ? '' : Number(e.target.value)) : e.target.value)} />
      )}
    </Field>
  );
}

/** The proposal: KYC → declarations → documents → submit; then underwriting, payment and cover. */
export function Application({ p, reload }: { p: AppPolicy; reload: () => void }) {
  const profile = useLoad<ProfileData>('/identity/profile');
  const editable = p.status === 'DRAFT' || p.status === 'INFO_REQUESTED';
  const [decl, setDecl] = useState<Record<string, any>>(p.declarations ?? {});
  const [docs, setDocs] = useState<Record<string, string[]>>(p.documents ?? {});
  const [saved, setSaved] = useState<'saved' | 'saving' | 'dirty'>('saved');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const first = useRef(true);

  // Autosave the proposal a moment after each change.
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    if (!editable) return;
    setSaved('dirty');
    const t = setTimeout(async () => {
      setSaved('saving');
      try { await api(`/policy/policies/${p.id}/application`, { declarations: decl, documents: docs }, 'PUT'); setSaved('saved'); } catch (e: any) { setError(e.message); }
    }, 700);
    return () => clearTimeout(t);
  }, [decl, docs]); // eslint-disable-line react-hooks/exhaustive-deps

  const kycOk = profile.data?.kyc.status === 'VERIFIED';
  const reqFields = p.requirements.fields.filter((f) => f.required);
  const fieldsDone = reqFields.filter((f) => decl[f.key] !== undefined && decl[f.key] !== '').length;
  const docReqs = p.requirements.documents.filter((r) => r.min > 0);
  const docsDone = docReqs.filter((r) => (docs[r.key]?.length ?? 0) >= r.min).length;

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await api(`/policy/policies/${p.id}/application`, { declarations: decl, documents: docs }, 'PUT');
      await api(`/policy/policies/${p.id}/submit`, {});
      reload();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  const pay = async () => {
    setBusy(true);
    try { await api(`/policy/policies/${p.id}/pay`, {}); reload(); } catch (e: any) { setError(e.message); } finally { setBusy(false); }
  };

  const stage = stageOf(p.status);
  return (
    <Page title={p.productName} lead={<>{p.insurer} · {LINES[p.line]} · application {p.number}</>} actions={<Status value={p.status} />}>
      <ol className="progress" aria-label="Application progress">
        {STAGES.map((s) => (
          <li key={s} className={STAGES.indexOf(s) < STAGES.indexOf(stage) ? 'done' : s === stage ? 'now' : ''}>{STAGE_NAME[s]}</li>
        ))}
      </ol>

      {p.status === 'INFO_REQUESTED' && <div className="notice warn"><strong>{p.decidedBy} needs more from you:</strong> {p.decisionNote} Update the form or add documents, then submit again.</div>}
      {p.status === 'UNDER_REVIEW' && <div className="notice">An underwriter at {p.insurer} is reviewing your application. You’ll get a notification when they decide.{p.signals.length > 0 && <> They’re looking at: {p.signals.join('; ')}.</>}</div>}
      {p.status === 'REJECTED' && <div className="notice bad"><strong>{p.insurer} declined this application.</strong> {p.decisionNote} You can <Link to="/quotes">compare other insurers</Link>.</div>}
      {(p.status === 'AWAITING_PAYMENT' || p.status === 'PAYMENT_FAILED') && (
        <div className="pay card">
          <div>
            <h2>Approved. Pay to start your cover.</h2>
            <p>{p.decisionNote}</p>
            {p.loadingPercent > 0 && <p className="warn-text">The insurer added a {p.loadingPercent}% loading to the quoted {inr(p.basePremium)} because of the details you declared.</p>}
            {p.status === 'PAYMENT_FAILED' && <p className="error">The last payment failed. Try again.</p>}
          </div>
          <div className="pay-box">
            <span className="premium">{inr(p.premium)}</span>
            <span className="muted">incl. 18% GST · {p.line === 'travel' ? 'for the trip' : p.line === 'life' ? 'per year' : 'for one year'}</span>
            <button className="btn" onClick={pay} disabled={busy}>{busy ? 'Paying…' : `Pay ${inr(p.premium)}`}</button>
            <span className="muted small">Simulated payment: no money moves.</span>
          </div>
        </div>
      )}
      {p.status === 'PENDING_PAYMENT' && <div className="notice">Confirming your payment with the bank… this page updates by itself.</div>}

      <div className="split">
        <section>
          {editable && (
            <>
              <h2 className="section">1. Identity</h2>
              {profile.data ? <KycCard p={profile.data} compact /> : null}
              {profile.data && !kycOk && <p><Link className="btn ghost" to="/profile">{profile.data.kyc.status === 'PENDING' ? 'See KYC status' : 'Verify your identity'}</Link></p>}
            </>
          )}
          <h2 className="section">{editable ? '2. ' : ''}Your declarations</h2>
          <p className="muted">{editable ? `${fieldsDone} of ${reqFields.length} required answers. Answer truthfully: the insurer relies on these if you claim.` : 'As submitted to the insurer.'}</p>
          <div className="decl">
            {p.requirements.fields.map((f) => <DeclField key={f.key} f={f} value={decl[f.key]} set={(v) => setDecl({ ...decl, [f.key]: v })} disabled={!editable} />)}
          </div>
        </section>
        <section>
          <h2 className="section">{editable ? '3. ' : ''}Documents</h2>
          <p className="muted">{editable ? `${docsDone} of ${docReqs.length} required document sets. Only ${p.insurer} can open them, once you submit.` : `Shared with ${p.insurer}.`}</p>
          {p.requirements.documents.map((r) => (
            <UploadSlot key={r.key} req={r} ids={docs[r.key] ?? []} onChange={(ids) => setDocs({ ...docs, [r.key]: ids })} reference={p.id} disabled={!editable} />
          ))}
          {editable && (
            <div className="submit-box">
              <ErrorNote error={error} />
              <button className="btn" onClick={submit} disabled={busy || !kycOk}>{busy ? 'Submitting…' : p.status === 'INFO_REQUESTED' ? 'Submit again' : `Submit to ${p.insurer}`}</button>
              <span className="muted small">{saved === 'saved' ? 'All changes saved' : saved === 'saving' ? 'Saving…' : 'Unsaved changes'}</span>
              {!kycOk && <p className="muted small">Verify your identity first.</p>}
            </div>
          )}
          {!editable && <ErrorNote error={error} />}
          <h2 className="section">History</h2>
          <ul className="history">{p.history.map((h, i) => <li key={i}><time>{when(h.at)}</time> <strong>{h.to.replace(/_/g, ' ').toLowerCase()}</strong> · {h.actor}{h.note && <p>{h.note}</p>}</li>)}</ul>
        </section>
      </div>
    </Page>
  );
}
