import { useState, type FormEvent } from 'react';
import { api, when } from '../api';
import { UploadSlot } from '../docs';
import { ErrorNote, Field, Page, Status, useLoad, usePoll } from '../ui';

export interface ProfileData {
  name: string; email: string; phone: string | null; dob: string | null; gender: string | null; address: string | null; city: string | null; pincode: string | null;
  kyc: { status: string; idType: string | null; idLast4: string | null; documentIds: string[]; note: string | null; submittedAt: string | null; decidedAt: string | null };
}

const ID_TYPES = ['Aadhaar', 'PAN', 'Passport', 'Voter ID', 'Driving licence'];

/** KYC status card, reused on the home page and inside applications. */
export function KycCard({ p, compact }: { p: ProfileData; compact?: boolean }) {
  const s = p.kyc.status;
  const text = {
    VERIFIED: `Verified with ${p.kyc.idType} ending ${p.kyc.idLast4}. You won’t be asked again.`,
    PENDING: p.kyc.note ?? 'We are checking your document. This usually takes a few seconds.',
    REJECTED: `Not verified: ${p.kyc.note}. Upload a clearer copy below.`,
    NOT_STARTED: 'Needed once before any insurer can issue you a policy.',
  }[s];
  return (
    <div className={`kyc-card kyc-${s}`}>
      <div><strong>Identity (KYC)</strong> <Status value={s === 'NOT_STARTED' ? 'not started' : s} /></div>
      <p>{text}</p>
      {!compact && p.kyc.decidedAt && <span className="muted small">Decided {when(p.kyc.decidedAt)}</span>}
    </div>
  );
}

export function Profile() {
  const { data: p, error, reload } = useLoad<ProfileData>('/identity/profile');
  usePoll(() => { if (p?.kyc.status === 'PENDING') reload(); }, 2000);
  const [form, setForm] = useState<Record<string, string> | null>(null);
  const [kyc, setKyc] = useState({ idType: 'PAN', idNumber: '', documentIds: [] as string[] });
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  if (!p) return <Page title="Profile and KYC"><ErrorNote error={error} /></Page>;
  const f = form ?? { phone: p.phone ?? '', dob: p.dob ?? '', gender: p.gender ?? '', address: p.address ?? '', city: p.city ?? '', pincode: p.pincode ?? '' };
  const set = (k: string, v: string) => setForm({ ...f, [k]: v });

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setErr(null);
    try { await api('/identity/profile', f, 'PUT'); setMsg('Saved.'); setForm(null); reload(); } catch (e: any) { setErr(e.message); }
  };
  const submitKyc = async (e: FormEvent) => {
    e.preventDefault();
    setErr(null);
    try { await api('/identity/kyc', kyc); reload(); } catch (e: any) { setErr(e.message); }
  };
  const canKyc = p.kyc.status === 'NOT_STARTED' || p.kyc.status === 'REJECTED';
  return (
    <Page title="Profile and KYC" lead="Insurers need these details to issue a policy. You fill them in once; every application reuses them.">
      <div className="split">
        <form className="card" onSubmit={save}>
          <h2>Personal details</h2>
          <p className="muted">{p.name} · {p.email}</p>
          <div className="row">
            <Field label="Mobile number"><input required value={f.phone} onChange={(e) => set('phone', e.target.value)} placeholder="98xxx xxxxx" /></Field>
            <Field label="Date of birth"><input type="date" required value={f.dob} onChange={(e) => set('dob', e.target.value)} /></Field>
          </div>
          <Field label="Gender">
            <select required value={f.gender} onChange={(e) => set('gender', e.target.value)}>
              <option value="" disabled>Choose</option><option>Female</option><option>Male</option><option>Other</option>
            </select>
          </Field>
          <Field label="Address"><input required value={f.address} onChange={(e) => set('address', e.target.value)} /></Field>
          <div className="row">
            <Field label="City"><input required value={f.city} onChange={(e) => set('city', e.target.value)} /></Field>
            <Field label="PIN code"><input required inputMode="numeric" pattern="\d{6}" value={f.pincode} onChange={(e) => set('pincode', e.target.value)} /></Field>
          </div>
          {msg && !form && <p className="ok-text">{msg}</p>}
          <button className="btn">Save details</button>
        </form>

        <section>
          <KycCard p={p} />
          {canKyc && (
            <form className="card kyc-form" onSubmit={submitKyc}>
              <h2>Verify your identity</h2>
              <div className="row">
                <Field label="ID type">
                  <select value={kyc.idType} onChange={(e) => setKyc({ ...kyc, idType: e.target.value })}>{ID_TYPES.map((t) => <option key={t}>{t}</option>)}</select>
                </Field>
                <Field label="ID number" hint="Only the last 4 characters are stored.">
                  <input required minLength={6} value={kyc.idNumber} onChange={(e) => setKyc({ ...kyc, idNumber: e.target.value })} autoComplete="off" />
                </Field>
              </div>
              <UploadSlot
                req={{ key: 'id', label: 'Photo or scan of the ID', category: 'id_proof', min: 1, hint: 'Front side, all four corners visible, no glare. Try samples/id-card-pan.png.', accept: 'image/png,image/jpeg,image/webp,application/pdf' }}
                ids={kyc.documentIds} onChange={(ids) => setKyc({ ...kyc, documentIds: ids })}
              />
              <ErrorNote error={err} />
              <button className="btn" disabled={!kyc.documentIds.length}>Submit for verification</button>
            </form>
          )}
          {!canKyc && p.kyc.documentIds.length > 0 && (
            <div className="card">
              <h3>Your ID document</h3>
              <UploadSlot req={{ key: 'id', label: `${p.kyc.idType} ending ${p.kyc.idLast4}`, category: 'id_proof', min: 1, hint: '', accept: '' }} ids={p.kyc.documentIds} onChange={() => {}} disabled />
            </div>
          )}
          <ErrorNote error={canKyc ? null : err} />
        </section>
      </div>
    </Page>
  );
}
