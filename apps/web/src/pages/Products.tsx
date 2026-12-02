import { useState } from 'react';
import { api, auth, LINES } from '../api';
import { ErrorNote, Page, Status, useLoad } from '../ui';

interface Product { id: string; line: keyof typeof LINES; name: string; version: number; status: string; baseRate: number; features: string[]; exclusions: string[] }

function Editor({ p, onDone }: { p: Product; onDone: () => void }) {
  const [rate, setRate] = useState(p.baseRate);
  const [features, setFeatures] = useState(p.features.join('\n'));
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    try {
      await api(`/catalog/my/products/${p.id}/versions`, {
        baseRate: Number(rate),
        features: features.split('\n').map((f) => f.trim()).filter(Boolean),
      });
      onDone();
    } catch (e: any) {
      setError(e.message);
    }
  };
  return (
    <div className="editor">
      <label className="field"><span className="field-label">Rate multiplier (1.00 = market rate)</span>
        <input type="number" step="0.01" min="0.5" max="2" value={rate} onChange={(e) => setRate(Number(e.target.value))} />
      </label>
      <label className="field"><span className="field-label">What is covered, one per line</span>
        <textarea rows={6} value={features} onChange={(e) => setFeatures(e.target.value)} />
      </label>
      <ErrorNote error={error} />
      <button className="btn" onClick={save}>Publish version {p.version + 1}</button>
      <p className="muted">New quotes use the new version straight away. Policies already sold keep their wording.</p>
    </div>
  );
}

export function Products() {
  const { data, error, reload } = useLoad<{ products: Product[] }>('/catalog/my/products');
  const [editing, setEditing] = useState<string | null>(null);
  const isAdmin = auth.user?.role === 'insurer_admin';
  return (
    <Page title="Products" lead={`${auth.user?.tenantName}'s products on the platform, with every published version.`}>
      <ErrorNote error={error} />
      <div className="products">
        {(data?.products ?? []).map((p) => (
          <article key={p.id} className={`product-row ${p.status}`}>
            <header>
              <div>
                <h2>{p.name} <span className="muted">v{p.version}</span></h2>
                <p className="muted">{LINES[p.line]} · rate ×{p.baseRate}</p>
              </div>
              <Status value={p.status} />
            </header>
            {p.status === 'active' && (
              <>
                <ul className="ticks">{p.features.map((f) => <li key={f}>{f}</li>)}</ul>
                {isAdmin && editing !== p.id && <button className="btn ghost" onClick={() => setEditing(p.id)}>Change pricing or cover</button>}
                {editing === p.id && <Editor p={p} onDone={() => { setEditing(null); reload(); }} />}
              </>
            )}
          </article>
        ))}
      </div>
      {!isAdmin && <p className="muted">Only insurer admins can publish new versions.</p>}
    </Page>
  );
}
