import { useEffect, useState } from 'react';
import { api, auth, fileToBase64, when } from './api';
import { ErrorNote } from './ui';

export interface Doc {
  id: string; ownerId: string; ownerName: string; category: string; filename: string; mimeType: string; size: number;
  reference: string | null; note: string | null; locked: boolean; createdAt: string;
  check: { status: string; detected: string | null; note: string | null; confidence: number | null; model: string | null };
  sharedWith?: string[];
}
export interface DocReq { key: string; label: string; category: string; min: number; hint: string; accept: string }

export const CATEGORY: Record<string, string> = {
  id_proof: 'ID proof', address_proof: 'Address proof', medical_report: 'Medical report', income_proof: 'Income proof',
  vehicle_rc: 'Registration certificate (RC)', vehicle_photo: 'Car photo', driving_licence: 'Driving licence', passport: 'Passport',
  travel_itinerary: 'Tickets / itinerary', claim_evidence: 'Bill or receipt', damage_photo: 'Damage photo', repair_estimate: 'Repair estimate',
  discharge_summary: 'Discharge summary', policy_schedule: 'Policy schedule', other: 'Other',
};

export const contentUrl = (id: string) => `/api/document/documents/${id}/content?token=${auth.token}`;

const CHECK: Record<string, [string, string]> = {
  pending: ['Checking…', 'wait'],
  looks_right: ['Looks right', 'good'],
  needs_review: ['Needs review', 'warn'],
  verified: ['Issued', 'good'],
  skip: ['Stored', 'muted'],
};
export function CheckBadge({ d }: { d: Doc }) {
  const [label, tone] = CHECK[d.check.status] ?? ['Stored', 'muted'];
  return <span className={`status status-${tone}`} title={d.check.note ?? ''}>{label}</span>;
}

/** Thumbnail tile for any document. Images show the picture; other types show their kind. */
export function DocTile({ d, onOpen, onRemove }: { d: Doc; onOpen: (d: Doc) => void; onRemove?: (d: Doc) => void }) {
  const isImg = d.mimeType.startsWith('image/');
  return (
    <div className="doc-tile">
      <button className="doc-thumb" onClick={() => onOpen(d)} aria-label={`Open ${d.filename}`}>
        {isImg ? <img src={contentUrl(d.id)} alt="" loading="lazy" /> : <span className="doc-kind">{d.mimeType === 'application/pdf' ? 'PDF' : 'TXT'}</span>}
      </button>
      <div className="doc-meta">
        <strong title={d.filename}>{d.filename}</strong>
        <span>{CATEGORY[d.category] ?? d.category}</span>
        <CheckBadge d={d} />
      </div>
      {onRemove && !d.locked && <button className="link small" onClick={() => onRemove(d)}>Remove</button>}
    </div>
  );
}

/** In-page viewer: image, PDF or text, plus what the AI check found. */
export function DocViewer({ d, onClose }: { d: Doc; onClose: () => void }) {
  const [text, setText] = useState<string | null>(null);
  useEffect(() => {
    if (d.mimeType === 'text/plain') fetch(contentUrl(d.id)).then((r) => r.text()).then(setText).catch(() => setText('Could not load this file.'));
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    addEventListener('keydown', esc);
    return () => removeEventListener('keydown', esc);
  }, [d, onClose]);
  return (
    <div className="viewer-backdrop" onClick={onClose} role="dialog" aria-modal="true" aria-label={d.filename}>
      <div className="viewer" onClick={(e) => e.stopPropagation()}>
        <header>
          <div>
            <h2>{d.filename}</h2>
            <p className="muted">{CATEGORY[d.category] ?? d.category} · uploaded by {d.ownerName} · {when(d.createdAt)} · {(d.size / 1024).toFixed(0)} KB</p>
          </div>
          <div className="viewer-actions">
            <a className="btn ghost" href={contentUrl(d.id)} target="_blank" rel="noreferrer">Open in new tab</a>
            <button className="btn ghost" onClick={onClose}>Close</button>
          </div>
        </header>
        <div className="viewer-body">
          {d.mimeType.startsWith('image/') && <img src={contentUrl(d.id)} alt={d.filename} />}
          {d.mimeType === 'application/pdf' && <iframe src={contentUrl(d.id)} title={d.filename} />}
          {d.mimeType === 'text/plain' && <pre>{text ?? 'Loading…'}</pre>}
        </div>
        <footer>
          <CheckBadge d={d} />
          <span>{d.check.note ?? 'Not checked yet.'}{d.check.model ? ` (${d.check.model}${d.check.confidence != null ? `, confidence ${d.check.confidence}` : ''})` : ''}</span>
        </footer>
      </div>
    </div>
  );
}

/** Polls document metadata so AI check results appear as they arrive. */
export function useDocs(ids: string[]) {
  const [docs, setDocs] = useState<Doc[]>([]);
  const key = ids.join(',');
  useEffect(() => {
    if (!key) { setDocs([]); return; }
    let alive = true;
    const load = () => api<{ documents: Doc[] }>(`/document/documents?ids=${key}`).then((r) => alive && setDocs(r.documents)).catch(() => {});
    load();
    const t = setInterval(load, 2500);
    return () => { alive = false; clearInterval(t); };
  }, [key]);
  return docs;
}

/** One requirement on a form: shows what is needed, uploads files with the right category, lists what is there. */
export function UploadSlot({ req, ids, onChange, reference, disabled, onUploaded }: {
  req: DocReq; ids: string[]; onChange: (ids: string[]) => void; reference?: string | null; disabled?: boolean;
  onUploaded?: (documentId: string, file: File) => void;
}) {
  const docs = useDocs(ids);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<Doc | null>(null);
  const add = async (files: FileList | null) => {
    if (!files?.length) return;
    setBusy(true);
    setError(null);
    const added: string[] = [];
    for (const file of Array.from(files)) {
      try {
        const r = await api<{ documentId: string }>('/document/documents', {
          filename: file.name, mimeType: file.type || 'text/plain', contentBase64: await fileToBase64(file), category: req.category, reference: reference ?? null,
        });
        added.push(r.documentId);
        onUploaded?.(r.documentId, file);
      } catch (e: any) {
        setError(`${file.name}: ${e.message}`);
      }
    }
    onChange([...ids, ...added]);
    setBusy(false);
  };
  const remove = async (d: Doc) => {
    try { await api(`/document/documents/${d.id}`, undefined, 'DELETE'); } catch { /* locked docs just get detached */ }
    onChange(ids.filter((x) => x !== d.id));
  };
  const done = ids.length >= req.min;
  return (
    <div className={`slot ${req.min > 0 && !done ? 'slot-todo' : ''}`}>
      <div className="slot-head">
        <div>
          <strong>{req.label}</strong>
          <span className="muted"> {req.min > 0 ? `${ids.length} of ${req.min} required` : 'optional'}</span>
          <p className="field-hint">{req.hint}</p>
        </div>
        {!disabled && (
          <label className="btn ghost upload-btn">
            {busy ? 'Uploading…' : 'Upload'}
            <input type="file" multiple accept={req.accept} disabled={busy} onChange={(e) => { add(e.target.files); e.target.value = ''; }} />
          </label>
        )}
      </div>
      <ErrorNote error={error} />
      {docs.length > 0 && <div className="doc-grid">{docs.map((d) => <DocTile key={d.id} d={d} onOpen={setOpen} onRemove={disabled ? undefined : remove} />)}</div>}
      {open && <DocViewer d={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

/** A browsable vault: filters by category, tiles, viewer. Used by customers, insurer staff and admins. */
export function DocVault({ path, showOwner, allowDelete, empty, limit }: { path: string; showOwner?: boolean; allowDelete?: boolean; empty: React.ReactNode; limit?: number }) {
  const [docs, setDocs] = useState<Doc[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [cat, setCat] = useState('');
  const [open, setOpen] = useState<Doc | null>(null);
  const load = () => api<{ documents: Doc[] }>(path).then((r) => setDocs(r.documents)).catch((e) => setError(e.message));
  useEffect(() => { load(); const t = setInterval(load, 5000); return () => clearInterval(t); }, [path]); // eslint-disable-line react-hooks/exhaustive-deps
  const cats = [...new Set((docs ?? []).map((d) => d.category))];
  const shown = (docs ?? []).filter((d) => !cat || d.category === cat).slice(0, limit ?? Infinity);
  const remove = async (d: Doc) => {
    try { await api(`/document/documents/${d.id}`, undefined, 'DELETE'); load(); } catch (e: any) { setError(e.message); }
  };
  if (limit) return (
    <div>
      {docs && !docs.length && <div className="empty">{empty}</div>}
      <div className="doc-grid">{shown.map((d) => <DocTile key={d.id} d={d} onOpen={setOpen} />)}</div>
      {open && <DocViewer d={open} onClose={() => setOpen(null)} />}
    </div>
  );
  const groups = shown.reduce<Record<string, Doc[]>>((g, d) => ((g[showOwner ? d.ownerName : CATEGORY[d.category] ?? d.category] ??= []).push(d), g), {});
  return (
    <div>
      <ErrorNote error={error} />
      {docs && docs.length > 0 && !limit && (
        <div className="filters">
          <button className={!cat ? 'chip on' : 'chip'} onClick={() => setCat('')}>All ({docs.length})</button>
          {cats.map((c) => <button key={c} className={cat === c ? 'chip on' : 'chip'} onClick={() => setCat(c)}>{CATEGORY[c] ?? c}</button>)}
        </div>
      )}
      {docs && !docs.length && <div className="empty">{empty}</div>}
      {Object.entries(groups).map(([g, list]) => (
        <section key={g} className="vault-group">
          <h3>{g} <span className="muted">· {list.length}</span></h3>
          <div className="doc-grid">{list.map((d) => <DocTile key={d.id} d={d} onOpen={setOpen} onRemove={allowDelete ? remove : undefined} />)}</div>
        </section>
      ))}
      {open && <DocViewer d={open} onClose={() => setOpen(null)} />}
    </div>
  );
}
