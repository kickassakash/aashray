import { useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { api, auth, BRAND, type User } from '../api';
import { HOME, Logo } from '../App';
import { ErrorNote, Field, useLoad } from '../ui';

interface Account { email: string; name: string; role: string; tenant: string }
const ROLE: Record<string, string> = { customer: 'Customer', adjuster: 'Claims adjuster', insurer_admin: 'Insurer admin', platform_admin: 'Platform admin' };

export function Login() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const next = params.get('next');
  const [mode, setMode] = useState<'login' | 'register'>(params.get('mode') === 'register' ? 'register' : 'login');
  const after = (u: User) => navigate(next && (u.role === 'customer' || !next.startsWith('/find')) ? next : HOME[u.role]);
  const [form, setForm] = useState({ name: '', email: '', password: '' });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const demo = useLoad<{ password: string; accounts: Account[] }>('/identity/demo-accounts');

  const signIn = async (email: string, password: string) => {
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ token: string; user: User }>('/identity/login', { email, password });
      auth.set(r.token, r.user);
      after(r.user);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (mode === 'login') return signIn(form.email, form.password);
    setBusy(true);
    try {
      const r = await api<{ token: string; user: User }>('/identity/register', form);
      auth.set(r.token, r.user);
      navigate(next ?? '/profile');
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const groups = (demo.data?.accounts ?? []).reduce<Record<string, Account[]>>((g, a) => ((g[a.tenant] ??= []).push(a), g), {});

  return (
    <div className="login">
      <section className="login-intro">
        <Link to="/" className="brand brand-lg"><Logo size={40} /><span>{BRAND}</span></Link>
        <h1>Sign in to see the platform from any side of the counter.</h1>
        <p className="lead">Customers apply and claim, insurers underwrite and settle, and the platform team checks identities and watches every event. Pick a demo account on the right.</p>
        <Link className="link" to="/">Back to the home page</Link>
      </section>

      <section className="login-panel">
        <form onSubmit={submit} className="card">
          <h2>{mode === 'login' ? 'Sign in' : 'Create a customer account'}</h2>
          {mode === 'register' && (
            <Field label="Full name"><input required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
          )}
          <Field label="Email"><input type="email" required value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></Field>
          <Field label="Password"><input type="password" required minLength={mode === 'register' ? 6 : 1} value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} /></Field>
          <ErrorNote error={error} />
          <button className="btn" disabled={busy}>{mode === 'login' ? 'Sign in' : 'Create account'}</button>
          <button type="button" className="link" onClick={() => setMode(mode === 'login' ? 'register' : 'login')}>
            {mode === 'login' ? 'New here? Create a customer account' : 'Have an account? Sign in'}
          </button>
        </form>

        <div className="demo-accounts">
          <h2>Demo accounts</h2>
          <p className="muted">All use the password <code>{demo.data?.password ?? 'demo1234'}</code>. Click one to sign in.</p>
          {demo.error && <p className="error">Can’t reach the identity service. Is <code>npm run dev</code> running?</p>}
          {Object.entries(groups).map(([tenant, accounts]) => (
            <div key={tenant} className="demo-group">
              <h3>{tenant}</h3>
              {accounts.map((a) => (
                <button key={a.email} className="demo-account" onClick={() => signIn(a.email, demo.data!.password)} disabled={busy}>
                  <span>{a.name}</span>
                  <span className="muted">{ROLE[a.role] ?? a.role}</span>
                </button>
              ))}
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
