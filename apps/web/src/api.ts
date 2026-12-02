// Every call goes through the API gateway at /api/<service>/...
export interface User {
  userId: string;
  role: 'customer' | 'insurer_admin' | 'adjuster' | 'platform_admin';
  tenantId: string;
  name: string;
  email: string;
  tenantName: string;
  brandColor: string;
}

export const BRAND = 'Aashray';
const KEY = 'aashray.session';
let session: { token: string; user: User } | null = null;
try {
  session = JSON.parse(localStorage.getItem(KEY) ?? 'null');
} catch {
  session = null;
}

export const auth = {
  get user() {
    return session?.user ?? null;
  },
  get token() {
    return session?.token ?? null;
  },
  set(token: string, user: User) {
    session = { token, user };
    try { localStorage.setItem(KEY, JSON.stringify(session)); } catch { /* private mode */ }
  },
  clear() {
    session = null;
    try { localStorage.removeItem(KEY); } catch { /* ignore */ }
  },
};

export class ApiError extends Error {
  constructor(public status: number, message: string, public cid?: string) {
    super(message);
  }
}

export async function api<T = any>(path: string, body?: unknown, method?: string): Promise<T> {
  const res = await fetch(`/api${path}`, {
    method: method ?? (body === undefined ? 'GET' : 'POST'),
    headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(auth.token ? { authorization: `Bearer ${auth.token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && auth.token) {
    auth.clear();
    location.href = `/login?next=${encodeURIComponent(location.pathname + location.search)}`;
  }
  if (!res.ok) throw new ApiError(res.status, data.error ?? `Request failed (${res.status})`, data.cid);
  return data as T;
}

/** Reads an NDJSON stream (AI answers) and calls onLine for each JSON line. */
export async function stream(path: string, body: unknown, onLine: (line: any) => void, signal?: AbortSignal) {
  const res = await fetch(`/api${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(auth.token ? { authorization: `Bearer ${auth.token}` } : {}) },
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok || !res.body) {
    const data = await res.json().catch(() => ({}));
    throw new ApiError(res.status, data.error ?? 'The AI service did not answer');
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (line) onLine(JSON.parse(line));
    }
  }
}

export const fileToBase64 = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1]);
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });

export const inr = (n: number | null | undefined) =>
  n == null ? '—' : `₹${Math.round(n).toLocaleString('en-IN')}`;

export const when = (iso: string) =>
  new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

export const LINES = { health: 'Health', life: 'Life', motor: 'Motor', travel: 'Travel' } as const;
export type LineKey = keyof typeof LINES;
