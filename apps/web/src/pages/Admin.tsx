import { useState, type FormEvent } from 'react';
import { api, when } from '../api';
import { ErrorNote, Field, Page, useLoad, usePoll } from '../ui';

function Platform() {
  const tenants = useLoad<{ tenants: { id: string; name: string; kind: string; brand_color: string; users: number; created_at: string }[] }>('/identity/tenants');
  const audit = useLoad<{ entries: { eventId: string; type: string; summary: string; tenantId: string; occurredAt: string }[] }>('/audit/audit?limit=60');
  const emails = useLoad<{ emails: { id: string; to_email: string; subject: string; body: string; created_at: string }[] }>('/notification/emails');
  const [form, setForm] = useState({ name: '', adminEmail: '' });
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const onboard = async (e: FormEvent) => {
    e.preventDefault();
    setErr(null);
    try {
      const r = await api<{ adminEmail: string; password: string }>('/identity/tenants', form);
      setMsg(`Created. ${r.adminEmail} can sign in with ${r.password}. Its catalog starts empty until it publishes products.`);
      setForm({ name: '', adminEmail: '' });
      tenants.reload();
    } catch (e: any) {
      setErr(e.message);
    }
  };
  return (
    <Page title="Platform" lead="Tenants, the audit trail of every change, and the local email inbox.">
      <div className="grid-2">
        <section>
          <h2 className="section">Tenants</h2>
          <table className="table">
            <thead><tr><th>Name</th><th>Kind</th><th className="num">Users</th></tr></thead>
            <tbody>
              {(tenants.data?.tenants ?? []).map((t) => (
                <tr key={t.id}><td><span className="swatch" style={{ background: t.brand_color }} />{t.name}</td><td>{t.kind}</td><td className="num">{t.users}</td></tr>
              ))}
            </tbody>
          </table>
          <form className="card" onSubmit={onboard}>
            <h3>Onboard an insurer</h3>
            <Field label="Company name"><input required minLength={2} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
            <Field label="Admin email"><input type="email" required value={form.adminEmail} onChange={(e) => setForm({ ...form, adminEmail: e.target.value })} /></Field>
            <ErrorNote error={err} />
            {msg && <p className="ok-text">{msg}</p>}
            <button className="btn">Create tenant</button>
          </form>
        </section>
        <section>
          <h2 className="section">Audit trail</h2>
          <ul className="audit">
            {(audit.data?.entries ?? []).map((a) => (
              <li key={a.eventId}><time>{when(a.occurredAt)}</time><span>{a.summary}</span><code>{a.type}</code></li>
            ))}
          </ul>
        </section>
      </div>
      <h2 className="section">Email inbox (nothing leaves your machine)</h2>
      <div className="inbox">
        {(emails.data?.emails ?? []).slice(0, 20).map((m) => (
          <details key={m.id}>
            <summary><span>{m.subject}</span><span className="muted">{m.to_email} · {when(m.created_at)}</span></summary>
            <pre>{m.body}</pre>
          </details>
        ))}
      </div>
    </Page>
  );
}

function System() {
  const health = useLoad<{ services: { service: string; port: number; ok: boolean; ms: number | null }[] }>('/system/health');
  const status = useLoad<{ provider: { name: 'azure' | 'ollama'; label: string; url: string; running: boolean }; models: { role: string; name: string; installed: boolean; usedFor: string }[] }>('/ai/status');
  const log = useLoad<{ calls: { id: number; feature: string; model: string; ms: number; ok: boolean; inputHash: string; createdAt: string }[] }>('/ai/log');
  usePoll(health.reload, 5000);
  const missing = (status.data?.models ?? []).filter((m) => !m.installed);
  return (
    <Page title="System and AI" lead="Each service is its own Node process with its own SQLite database. The AI service calls Azure AI Foundry (or a local Ollama).">
      <h2 className="section">Services</h2>
      <div className="services">
        {(health.data?.services ?? []).map((s) => (
          <div key={s.service} className={s.ok ? 'up' : 'down'}>
            <strong>{s.service}</strong>
            <span>:{s.port} · {s.ok ? `${s.ms} ms` : 'not responding'}</span>
          </div>
        ))}
      </div>
      <div className="grid-2">
        <section>
          <h2 className="section">AI models</h2>
          <ErrorNote error={status.error} />
          {status.data && (
            <>
              <p className={status.data.provider.running ? 'ok-text' : 'warn-text'}>
                {status.data.provider.running
                  ? `${status.data.provider.label} at ${status.data.provider.url}`
                  : `${status.data.provider.label} is not ${status.data.provider.name === 'azure' ? 'configured' : `reachable at ${status.data.provider.url}`}. AI features use rule-based fallbacks.`}
              </p>
              <table className="table">
                <thead><tr><th>Model</th><th>Used for</th><th>{status.data.provider.name === 'azure' ? 'Deployed' : 'Installed'}</th></tr></thead>
                <tbody>{status.data.models.map((m) => <tr key={m.role}><td><code>{m.name}</code></td><td>{m.usedFor}</td><td>{m.installed ? 'Yes' : 'No'}</td></tr>)}</tbody>
              </table>
              {missing.length > 0 && status.data.provider.name === 'ollama' && <pre className="cmd">{missing.map((m) => `ollama pull ${m.name}`).join('\n')}</pre>}
            </>
          )}
        </section>
        <section>
          <h2 className="section">Recent AI calls</h2>
          <table className="table">
            <thead><tr><th>When</th><th>Feature</th><th>Model</th><th className="num">ms</th><th>OK</th></tr></thead>
            <tbody>
              {(log.data?.calls ?? []).slice(0, 25).map((c) => (
                <tr key={c.id}><td>{when(c.createdAt)}</td><td>{c.feature}</td><td><code>{c.model}</code></td><td className="num">{c.ms}</td><td>{c.ok ? 'yes' : 'no'}</td></tr>
              ))}
            </tbody>
          </table>
          {!log.data?.calls.length && <p className="muted">No model calls yet. They appear here with latency and an input hash, never the raw personal data.</p>}
        </section>
      </div>
    </Page>
  );
}

export const Admin = ({ tab }: { tab: 'platform' | 'system' }) => (tab === 'platform' ? <Platform /> : <System />);
