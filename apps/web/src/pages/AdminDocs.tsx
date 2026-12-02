import { useState, type FormEvent } from 'react';
import { api, auth, when } from '../api';
import { DocVault, UploadSlot } from '../docs';
import { Empty, ErrorNote, Page, Status, useLoad, usePoll } from '../ui';

interface Review {
  userId: string; name: string; email: string; city: string | null; dob: string | null;
  kyc: { status: string; idType: string | null; idLast4: string | null; documentIds: string[]; note: string | null; checks: Record<string, any>; submittedAt: string | null };
}

function ReviewCard({ r, onDone }: { r: Review; onDone: () => void }) {
  const [note, setNote] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const decide = async (e: FormEvent, status: 'VERIFIED' | 'REJECTED') => {
    e.preventDefault();
    try { await api(`/identity/kyc/${r.userId}/decision`, { status, note: note || (status === 'VERIFIED' ? 'Checked manually by the platform team' : 'Document unclear') }); onDone(); } catch (e: any) { setErr(e.message); }
  };
  return (
    <article className="card review">
      <header>
        <div><h3>{r.name}</h3><p className="muted">{r.email} · born {r.dob ?? '—'} · {r.city ?? '—'}</p></div>
        <Status value={r.kyc.status} />
      </header>
      <p>{r.kyc.idType} ending <strong>{r.kyc.idLast4}</strong>{r.kyc.submittedAt && <> · submitted {when(r.kyc.submittedAt)}</>}</p>
      <p className="muted">{r.kyc.note}</p>
      <UploadSlot req={{ key: 'id', label: 'ID document', category: 'id_proof', min: 1, hint: '', accept: '' }} ids={r.kyc.documentIds} onChange={() => {}} disabled />
      {r.kyc.status === 'PENDING' && (
        <form className="review-actions" onSubmit={(e) => decide(e, 'VERIFIED')}>
          <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Note (optional for approval)" />
          <button className="btn">Verify</button>
          <button type="button" className="btn ghost danger" onClick={(e) => decide(e as unknown as FormEvent, 'REJECTED')}>Reject</button>
        </form>
      )}
      <ErrorNote error={err} />
    </article>
  );
}

export function KycReviews() {
  const { data, error, reload } = useLoad<{ reviews: Review[] }>('/identity/kyc/reviews');
  usePoll(reload, 5000);
  const pending = (data?.reviews ?? []).filter((r) => r.kyc.status === 'PENDING');
  const rest = (data?.reviews ?? []).filter((r) => r.kyc.status !== 'PENDING');
  return (
    <Page title="KYC reviews" lead="Most IDs are verified automatically when the AI check agrees with the ID type chosen. The rest wait here for a person.">
      <ErrorNote error={error} />
      <h2 className="section">Waiting for review ({pending.length})</h2>
      {!pending.length && <Empty>Nothing to review.</Empty>}
      <div className="reviews">{pending.map((r) => <ReviewCard key={r.userId} r={r} onDone={reload} />)}</div>
      <h2 className="section">Decided</h2>
      <div className="reviews">{rest.map((r) => <ReviewCard key={r.userId} r={r} onDone={reload} />)}</div>
    </Page>
  );
}

export function AllDocuments() {
  const staff = auth.user?.role !== 'platform_admin';
  return (
    <Page title={staff ? 'Shared documents' : 'All documents'} lead={staff ? `Documents customers have shared with ${auth.user?.tenantName} through applications and claims.` : 'Every document on the platform, grouped by customer, with the AI check result and who it is shared with.'}>
      <DocVault path="/document/documents" showOwner empty="No documents yet." />
    </Page>
  );
}
