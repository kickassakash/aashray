import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { api } from './api';

/** Loads data from the API and exposes reload, loading and error state. */
export function useLoad<T>(path: string | null, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const load = useCallback(async () => {
    if (!path) return;
    try {
      setData(await api<T>(path));
      setError(null);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, ...deps]);
  useEffect(() => {
    load();
  }, [load]);
  return { data, error, loading, reload: load };
}

/** Re-runs `fn` every `ms` while mounted (used where events change state behind the scenes). */
export function usePoll(fn: () => void, ms: number) {
  useEffect(() => {
    const t = setInterval(fn, ms);
    return () => clearInterval(t);
  }, [fn, ms]);
}

export function Page({ title, lead, actions, children }: { title: string; lead?: ReactNode; actions?: ReactNode; children: ReactNode }) {
  return (
    <main className="page">
      <header className="page-head">
        <div>
          <h1>{title}</h1>
          {lead && <p className="lead">{lead}</p>}
        </div>
        {actions && <div className="page-actions">{actions}</div>}
      </header>
      {children}
    </main>
  );
}

export const ErrorNote = ({ error }: { error: string | null }) => (error ? <p className="error" role="alert">{error}</p> : null);

export const Empty = ({ children }: { children: ReactNode }) => <div className="empty">{children}</div>;

const STATUS_TONE: Record<string, string> = {
  ACTIVE: 'good', APPROVED: 'good', SUCCEEDED: 'good',
  PENDING_PAYMENT: 'wait', SUBMITTED: 'wait', IN_REVIEW: 'wait', PENDING: 'wait', INFO_REQUESTED: 'warn',
  REJECTED: 'bad', PAYMENT_FAILED: 'bad', FAILED: 'bad', archived: 'muted', active: 'good',
};
export const Status = ({ value }: { value: string }) => (
  <span className={`status status-${STATUS_TONE[value] ?? 'muted'}`}>{value.replace(/_/g, ' ').toLowerCase()}</span>
);

/** Fraud/anomaly score as a short bar: the one place risk colours appear. */
export function Risk({ score, band }: { score: number | null | undefined; band?: string }) {
  if (score == null) return <span className="risk-pending">Scoring…</span>;
  return (
    <span className={`risk risk-${band}`} title={`AI risk score ${score} of 100`}>
      <span className="risk-bar"><span style={{ width: `${Math.max(4, score)}%` }} /></span>
      <span className="risk-num">{score}</span>
    </span>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      {children}
      {hint && <span className="field-hint">{hint}</span>}
    </label>
  );
}
