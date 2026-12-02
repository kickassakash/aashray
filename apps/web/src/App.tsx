import { useEffect, useState } from 'react';
import { Link, Navigate, NavLink, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { api, auth, BRAND, when, type User } from './api';
import { Login } from './pages/Login';
import { Landing } from './pages/Landing';
import { Finder } from './pages/Finder';
import { Home, Documents } from './pages/Home';
import { Profile } from './pages/Profile';
import { Quotes } from './pages/Quotes';
import { Policies, PolicyDetail } from './pages/Policies';
import { Claims, ClaimDetail, NewClaim } from './pages/Claims';
import { ClaimsQueue, QueueDetail } from './pages/Queue';
import { UnderwritingQueue, UnderwritingDetail } from './pages/Underwriting';
import { Products } from './pages/Products';
import { Dashboard } from './pages/Dashboard';
import { Admin } from './pages/Admin';
import { AllDocuments, KycReviews } from './pages/AdminDocs';
import { Events } from './pages/Events';

const NAV: Record<User['role'], [string, string][]> = {
  customer: [['/home', 'Home'], ['/quotes', 'Compare plans'], ['/policies', 'Policies'], ['/claims', 'Claims'], ['/documents', 'Documents'], ['/profile', 'Profile and KYC']],
  adjuster: [['/portal/applications', 'Underwriting'], ['/portal/claims', 'Claims queue'], ['/portal/documents', 'Documents'], ['/portal/dashboard', 'Dashboard'], ['/portal/products', 'Products']],
  insurer_admin: [['/portal/applications', 'Underwriting'], ['/portal/claims', 'Claims queue'], ['/portal/documents', 'Documents'], ['/portal/dashboard', 'Dashboard'], ['/portal/products', 'Products']],
  platform_admin: [['/admin/dashboard', 'Dashboard'], ['/admin/kyc', 'KYC reviews'], ['/admin/documents', 'All documents'], ['/admin/events', 'Event explorer'], ['/admin/platform', 'Platform'], ['/admin/system', 'System and AI']],
};
export const HOME: Record<User['role'], string> = { customer: '/home', adjuster: '/portal/applications', insurer_admin: '/portal/applications', platform_admin: '/admin/dashboard' };
const ROLE_NAME: Record<User['role'], string> = { customer: 'Customer', adjuster: 'Underwriter and adjuster', insurer_admin: 'Insurer admin', platform_admin: 'Platform admin' };

interface Note { id: string; title: string; body: string; link: string | null; read: boolean; createdAt: string }

function Bell() {
  const [notes, setNotes] = useState<Note[]>([]);
  const [open, setOpen] = useState(false);
  const [flash, setFlash] = useState<Note | null>(null);
  const navigate = useNavigate();
  useEffect(() => {
    api<{ notifications: Note[] }>('/notification/notifications').then((d) => setNotes(d.notifications)).catch(() => {});
    const es = new EventSource(`/api/notification/live?token=${auth.token}`);
    es.onmessage = (m) => {
      const n = JSON.parse(m.data) as Note;
      setNotes((xs) => [n, ...xs]);
      setFlash(n);
      setTimeout(() => setFlash((f) => (f?.id === n.id ? null : f)), 6000);
    };
    return () => es.close();
  }, []);
  const unread = notes.filter((n) => !n.read).length;
  const toggle = async () => {
    setOpen(!open);
    if (!open && unread) {
      await api('/notification/notifications/read-all', {});
      setNotes((xs) => xs.map((n) => ({ ...n, read: true })));
    }
  };
  return (
    <div className="bell">
      <button className="bell-btn" onClick={toggle} aria-expanded={open} aria-label={`Notifications, ${unread} unread`}>
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><path d="M6 8a6 6 0 1 1 12 0c0 7 3 8 3 8H3s3-1 3-8M10 20a2 2 0 0 0 4 0" /></svg>
        {unread > 0 && <span className="bell-count">{unread}</span>}
      </button>
      {open && (
        <div className="bell-panel">
          {notes.length === 0 && <p className="muted">Nothing yet. Updates on your applications, policies and claims appear here as they happen.</p>}
          {notes.slice(0, 15).map((n) => (
            <button key={n.id} className="note" onClick={() => { setOpen(false); if (n.link) navigate(n.link); }}>
              <strong>{n.title}</strong><span>{n.body}</span><time>{when(n.createdAt)}</time>
            </button>
          ))}
        </div>
      )}
      {flash && !open && (
        <button className="toast" role="status" onClick={() => { setFlash(null); if (flash.link) navigate(flash.link); }}>
          <strong>{flash.title}</strong><span>{flash.body}</span>
        </button>
      )}
    </div>
  );
}

export const Logo = ({ size = 26 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
    <path d="M3 15 16 4l13 11" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinejoin="round" />
    <path d="M7 13v14h18V13" fill="currentColor" />
    <path d="m12 20 3 3 6-7" stroke="#F6F7F9" strokeWidth="2.6" fill="none" />
  </svg>
);

function Shell({ user, children }: { user: User; children: React.ReactNode }) {
  const navigate = useNavigate();
  return (
    <div className="shell">
      <aside className="side">
        <Link to="/" className="brand"><Logo /><span>{BRAND}</span></Link>
        <div className="tenant" style={{ borderColor: user.brandColor }}>
          <span className="tenant-name">{user.role === 'customer' ? user.name : user.tenantName}</span>
          <span className="tenant-role">{ROLE_NAME[user.role]}</span>
        </div>
        <nav>{NAV[user.role].map(([to, label]) => <NavLink key={to} to={to}>{label}</NavLink>)}</nav>
        <div className="side-foot">
          <span>{user.email}</span>
          <button className="link" onClick={() => { auth.clear(); navigate('/'); }}>Sign out</button>
        </div>
      </aside>
      <div className="main">
        <div className="topbar">
          <span className="demo-flag">Demo with synthetic data</span>
          <Bell />
        </div>
        {children}
      </div>
    </div>
  );
}

export function App() {
  const location = useLocation();
  const user = auth.user;
  const path = location.pathname;
  if (path === '/') return <Landing />;
  if (path === '/find') return <Finder />;
  if (path === '/login') return <Login />;
  if (!user) return <Navigate to={`/login?next=${encodeURIComponent(path + location.search)}`} replace />;
  return (
    <Shell user={user}>
      <Routes>
        <Route path="/home" element={<Home />} />
        <Route path="/profile" element={<Profile />} />
        <Route path="/documents" element={<Documents />} />
        <Route path="/quotes" element={<Quotes />} />
        <Route path="/policies" element={<Policies />} />
        <Route path="/policies/:id" element={<PolicyDetail />} />
        <Route path="/claims" element={<Claims />} />
        <Route path="/claims/new" element={<NewClaim />} />
        <Route path="/claims/:id" element={<ClaimDetail />} />
        <Route path="/portal/applications" element={<UnderwritingQueue />} />
        <Route path="/portal/applications/:id" element={<UnderwritingDetail />} />
        <Route path="/portal/claims" element={<ClaimsQueue />} />
        <Route path="/portal/claims/:id" element={<QueueDetail />} />
        <Route path="/portal/documents" element={<AllDocuments />} />
        <Route path="/portal/products" element={<Products />} />
        <Route path="/portal/dashboard" element={<Dashboard />} />
        <Route path="/admin/dashboard" element={<Dashboard />} />
        <Route path="/admin/kyc" element={<KycReviews />} />
        <Route path="/admin/documents" element={<AllDocuments />} />
        <Route path="/admin/events" element={<Events />} />
        <Route path="/admin/platform" element={<Admin tab="platform" />} />
        <Route path="/admin/system" element={<Admin tab="system" />} />
        <Route path="*" element={<Navigate to={HOME[user.role]} replace />} />
      </Routes>
    </Shell>
  );
}
