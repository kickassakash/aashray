import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { auth, BRAND } from '../api';

const EXAMPLES = [
  'I’m 34, married with a 3-year-old in Pune. Health cover with maternity, under ₹30,000 a year.',
  'Term life cover of ₹1.5 crore for my family. I’m 38, non-smoker, earn ₹18 lakh.',
  'My 3 year old Swift is worth 7 lakh. I want zero depreciation and roadside help.',
  'Two weeks in Europe in May for two of us, we like skiing.',
];

const LINES = [
  { key: 'health', name: 'Health', line: 'Hospital bills for you and your family, cashless at network hospitals.', needs: ['ID (KYC)', 'Health declaration', 'Medical reports if over 45 or a condition'] },
  { key: 'life', name: 'Term life', line: 'A lump sum for your family if you die during the term. Premiums never rise.', needs: ['ID (KYC)', 'Income proof', 'Health declaration', 'Nominee details'] },
  { key: 'motor', name: 'Car', line: 'Damage, theft and third-party liability, with repairs at network garages.', needs: ['ID (KYC)', 'RC / blue book', '4 photos of the car', 'Driving licence'] },
  { key: 'travel', name: 'Travel', line: 'Medical emergencies abroad, lost baggage and cancelled trips.', needs: ['ID (KYC)', 'Passport', 'Itinerary (optional)'] },
];

const STEPS = [
  ['Describe what you need', 'In your own words. The AI reads every insurer’s policy wording and shows the plans that fit, with the clauses that prove it.'],
  ['Verify your identity once', 'Upload one ID. We keep only its last four characters, and your KYC is reused for every policy you buy here.'],
  ['Apply with your documents', 'Answer the insurer’s questions and upload what they need: medical reports, your car’s RC and photos, your passport.'],
  ['The insurer underwrites', 'Most applications are accepted in seconds. Anything unusual goes to a person at the insurer, who may ask for more.'],
  ['Pay and you’re covered', 'Your policy document lands in your vault. Ask questions about it in plain words at any time.'],
];

const FAQ = [
  ['Who sells the policy: you or the insurer?', `The insurer. ${BRAND} compares plans, collects your application and passes it to the insurer you choose; they decide and issue the policy.`],
  ['Why do you need my ID and health details?', 'Insurers are required to verify who you are before issuing a policy, and they price health and life cover on your declared health. Undeclared conditions are the most common reason claims are refused.'],
  ['Who can see my documents?', 'You, and only the insurer you apply or claim with, from the moment you submit. Other insurers on the platform cannot open them.'],
  ['Does the AI decide my application or claim?', 'No. It checks that documents look right, flags things for a person to look at and explains plans. Every decision that affects you is made by the insurer’s staff or their published rules.'],
  ['Where does the AI run?', 'On Azure AI Foundry models in the platform’s own Azure resource. In text prompts, names, emails, phone numbers and ID numbers are replaced with placeholders; uploaded photos are sent to a vision model to check what they show.'],
];

export function Landing() {
  const navigate = useNavigate();
  const [q, setQ] = useState('');
  const user = auth.user;
  const go = (e?: FormEvent, text = q) => {
    e?.preventDefault();
    if (text.trim().length >= 8) navigate(`/find?q=${encodeURIComponent(text.trim())}`);
  };
  return (
    <div className="landing">
      <header className="site-nav">
        <Link to="/" className="brand brand-ink">
          <svg width="28" height="28" viewBox="0 0 32 32" aria-hidden="true"><path d="M3 15 16 4l13 11" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinejoin="round" /><path d="M7 13v14h18V13" fill="currentColor" /><path d="m12 20 3 3 6-7" stroke="#F6F7F9" strokeWidth="2.6" fill="none" /></svg>
          <span>{BRAND}</span>
        </Link>
        <nav aria-label="Main">
          <a href="#plans">Plans</a>
          <a href="#how">How it works</a>
          <a href="#insurers">For insurers</a>
          <a href="#faq">Questions</a>
        </nav>
        <div className="site-nav-actions">
          {user ? <Link className="btn" to="/home">Go to your account</Link> : <>
            <Link className="link" to="/login">Sign in</Link>
            <Link className="btn" to="/login?mode=register">Create account</Link>
          </>}
        </div>
      </header>

      <section className="hero">
        <div className="hero-copy">
          <h1>Insurance that reads the fine print for you.</h1>
          <p className="lead">Tell {BRAND} what you need in your own words. It searches the policy wording of every insurer here and shows the plans that fit, with the exact clauses and today’s price.</p>
          <form className="finder-box" onSubmit={go}>
            <label htmlFor="need" className="sr-only">Describe the cover you need</label>
            <textarea id="need" rows={3} value={q} onChange={(e) => setQ(e.target.value)} placeholder="For example: health cover for my parents, both over 60, father has diabetes"
              onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) go(e as unknown as FormEvent); }} />
            <button className="btn" disabled={q.trim().length < 8}>Find my plan</button>
          </form>
          <div className="chips">
            {EXAMPLES.map((x) => <button key={x} className="chip" onClick={() => go(undefined, x)}>{x.length > 58 ? `${x.slice(0, 56)}…` : x}</button>)}
          </div>
        </div>
        <figure className="hero-picture" aria-label="Example of a recommendation">
          <div className="sheet sheet-back" />
          <div className="sheet sheet-mid" />
          <div className="sheet sheet-front">
            <p className="sheet-ask">“Health cover with maternity for 3 of us, under ₹30,000”</p>
            <div className="sheet-row"><strong>Kavach Health Shield</strong><span>₹27,600 / year</span></div>
            <p className="sheet-insurer">Kavach Assurance · covers ₹10,00,000</p>
            <ul className="ticks">
              <li>Maternity cover after 24 months</li>
              <li>No room-rent limit</li>
              <li>OPD consultations up to ₹10,000 a year</li>
            </ul>
            <blockquote>Matched clause: “Covered: Maternity cover after 24 months”</blockquote>
            <span className="stamp sheet-stamp">best fit</span>
          </div>
          <figcaption className="muted">Illustration of a result. Prices on the demo are live quotes from three fictional insurers.</figcaption>
        </figure>
      </section>

      <section className="band" id="plans">
        <h2>Four kinds of cover, three insurers, one application</h2>
        <p className="lead">Each plan asks for what a real insurer would. You see the list before you start, so nothing is a surprise.</p>
        <div className="plans">
          {LINES.map((l) => (
            <article key={l.key} className="plan">
              <h3>{l.name}</h3>
              <p>{l.line}</p>
              <p className="plan-needs-title">You’ll need</p>
              <ul className="plan-needs">{l.needs.map((n) => <li key={n}>{n}</li>)}</ul>
              <Link className="link" to={user ? `/quotes?line=${l.key}` : `/login?next=${encodeURIComponent(`/quotes?line=${l.key}`)}`}>Compare {l.name.toLowerCase()} plans</Link>
            </article>
          ))}
        </div>
      </section>

      <section className="band band-ink" id="how">
        <h2>From question to cover in five steps</h2>
        <ol className="steps">
          {STEPS.map(([t, d]) => <li key={t}><strong>{t}</strong><span>{d}</span></li>)}
        </ol>
      </section>

      <section className="band" id="insurers">
        <div className="two">
          <div>
            <h2>For insurers: a desk that sorts itself</h2>
            <p className="lead">Applications and claims arrive with their documents already checked and the risk signals written out. Your underwriters and adjusters spend their time on the cases that need a person.</p>
            <ul className="ticks">
              <li>Underwriting queue with declarations, documents and an AI note</li>
              <li>Premium loading, requests for more information, or decline, with a note</li>
              <li>Claims ordered by AI risk score, with the bill fields it read</li>
              <li>Only your applicants’ documents, never another insurer’s</li>
            </ul>
          </div>
          <div className="partners">
            <p className="muted">On the platform today</p>
            {[['Suraksha General', '#2563eb'], ['Nirbhay Insurance', '#059669'], ['Kavach Assurance', '#d97706']].map(([n, c]) => (
              <div key={n} className="partner"><span className="swatch" style={{ background: c }} />{n}</div>
            ))}
            <p className="muted small">Fictional insurers with synthetic products, for the demo.</p>
          </div>
        </div>
      </section>

      <section className="band" id="faq">
        <h2>Questions people ask</h2>
        <div className="faq">
          {FAQ.map(([q2, a]) => <details key={q2}><summary>{q2}</summary><p>{a}</p></details>)}
        </div>
      </section>

      <footer className="site-foot">
        <span className="brand brand-ink small-brand">{BRAND}</span>
        <p>A demo insurance marketplace with synthetic data. Not a licensed insurer or broker. Plans, prices and insurers are fictional.</p>
        <Link className="link" to="/login">Sign in to the demo</Link>
      </footer>
    </div>
  );
}
