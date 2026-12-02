import { Link } from 'react-router-dom';
import { auth, inr, LINES } from '../api';
import { DocVault } from '../docs';
import { Page, Status, useLoad } from '../ui';
import { Finder } from './Finder';
import { KycCard, type ProfileData } from './Profile';
import type { Policy } from './Policies';
import type { Claim } from './Claims';

/** Customer home: what needs doing, then search, then the vault. */
export function Home() {
  const profile = useLoad<ProfileData>('/identity/profile');
  const pol = useLoad<{ policies: Policy[] }>('/policy/policies');
  const cl = useLoad<{ claims: Claim[] }>('/claims/claims');
  const policies = pol.data?.policies ?? [];
  const todo = [
    ...(profile.data && profile.data.kyc.status !== 'VERIFIED' ? [{ to: '/profile', text: profile.data.kyc.status === 'PENDING' ? 'Your ID is being checked' : 'Verify your identity (needed once)' }] : []),
    ...policies.filter((p) => p.status === 'DRAFT' || p.status === 'INFO_REQUESTED').map((p) => ({ to: `/policies/${p.id}`, text: `${p.status === 'DRAFT' ? 'Finish' : 'Update'} your ${LINES[p.line].toLowerCase()} application with ${p.insurer}` })),
    ...policies.filter((p) => p.status === 'AWAITING_PAYMENT').map((p) => ({ to: `/policies/${p.id}`, text: `Pay ${inr(p.premium)} to activate ${p.productName}` })),
    ...(cl.data?.claims ?? []).filter((c) => c.status === 'INFO_REQUESTED').map((c) => ({ to: `/claims/${c.id}`, text: `Reply to the adjuster on claim ${c.number}` })),
  ];
  const active = policies.filter((p) => p.status === 'ACTIVE');
  return (
    <Page title={`Hello, ${auth.user?.name.split(' ')[0]}`} lead="Your cover, what needs doing, and every document in one place.">
      {todo.length > 0 && (
        <section className="todo">
          <h2 className="section">To do</h2>
          {todo.map((t) => <Link key={t.to + t.text} to={t.to} className="todo-item">{t.text}</Link>)}
        </section>
      )}
      <div className="split">
        <section>
          <h2 className="section">Your cover</h2>
          {!active.length && <p className="muted">No active policies yet.</p>}
          <div className="covers">
            {active.map((p) => (
              <Link key={p.id} to={`/policies/${p.id}`} className="cover">
                <span className="muted">{LINES[p.line]} · {p.insurer}</span>
                <strong>{p.productName}</strong>
                <span>{inr(p.sumInsured)} cover · until {p.endDate}</span>
              </Link>
            ))}
          </div>
          <h2 className="section">Find a plan in your own words</h2>
          <Finder embedded />
        </section>
        <section>
          {profile.data && <KycCard p={profile.data} compact />}
          <h2 className="section">Recent claims</h2>
          {(cl.data?.claims ?? []).slice(0, 4).map((c) => (
            <Link key={c.id} to={`/claims/${c.id}`} className="claim-row"><span>{c.number} · {inr(c.amountClaimed)}</span><Status value={c.status} /></Link>
          ))}
          {!cl.data?.claims.length && <p className="muted">No claims.</p>}
          <h2 className="section">Latest documents <Link className="link small" to="/documents">All documents</Link></h2>
          <DocVault path="/document/documents" limit={6} empty="Documents you upload for KYC, applications and claims appear here." />
        </section>
      </div>
    </Page>
  );
}

export function Documents() {
  return (
    <Page title="Your documents" lead="Everything you have uploaded or been issued. Insurers can open a document only after you submit it to them with an application or claim. You can remove uploads that haven’t been submitted yet.">
      <DocVault path="/document/documents" allowDelete empty="Nothing yet. Documents you upload for KYC, applications and claims are kept here." />
    </Page>
  );
}
