import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Radio, X } from 'lucide-react';
import { useAuth } from '../lib/auth.jsx';
import { get } from '../lib/api.js';

export default function Login() {
  const { login } = useAuth(); const nav = useNavigate();
  const [email, setEmail] = useState(''); const [password, setPassword] = useState('');
  const [open, setOpen] = useState(false); const emailRef = useRef(null); const openRef = useRef(null);
  const [err, setErr] = useState(''); const [busy, setBusy] = useState(false); const [accts, setAccts] = useState([]);
  useEffect(() => { get('/auth/demo-accounts').then((r) => setAccts(r.accounts)).catch(() => {}); }, []);
  useEffect(() => {
    if (!open) return undefined;
    emailRef.current?.focus();
    const esc = (e) => { if (e.key === 'Escape') { setOpen(false); openRef.current?.focus(); } };
    window.addEventListener('keydown', esc); return () => window.removeEventListener('keydown', esc);
  }, [open]);
  const go = async (e, p) => {
    setBusy(true); setErr('');
    try { const u = await login(e, p); nav(u.role === 'RESPONDER' ? '/hud' : '/', { replace: true }); } catch (x) { setErr(x.message || 'Sign-in failed'); } finally { setBusy(false); }
  };
  return (
    <div className={`login poster ${open ? 'is-open' : ''}`}>
      <h1 className="sr-only">RoadMind RescueGrid — sign in</h1>
      {/* the illustration IS the page; the "Sign In" pill drawn in the picture is a real, focusable button */}
      <div className="stage" role="img" aria-label="Illustration of a busy city intersection with connected vehicles and traffic signals">
        <img src="/login-hero@2x.jpg" alt="" draggable="false" />
        <button type="button" ref={openRef} className="hit-signin" onClick={() => setOpen(true)} aria-label="Sign in" aria-haspopup="dialog" />
      </div>
      <button type="button" className="btn primary big fab-signin" onClick={() => setOpen(true)}>Sign in</button>
      <span className="tag-sim poster-tag">Simulation — no real dispatch or signal control</span>
      <div className="scrim" onClick={() => setOpen(false)} aria-hidden="true" />
      <div className="box sheet" role="dialog" aria-label="Sign in" aria-modal="true" hidden={!open}>
        <button type="button" className="ibtn sheet-x" onClick={() => { setOpen(false); openRef.current?.focus(); }} aria-label="Close sign in"><X size={16} aria-hidden="true" /></button>
        <form className="form" onSubmit={(e) => { e.preventDefault(); go(email, password); }}>
          <div className="brand" style={{ marginBottom: 4 }}><span className="logo"><Radio size={16} aria-hidden="true" /></span><span className="word">RoadMind<small>RescueGrid</small></span></div>
          <h2>Welcome back</h2>
          <p className="muted" style={{ margin: 0 }}>Sign in to the real-time road intelligence and emergency dispatch platform.</p>
          <label className="fld">Email<input className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" required ref={emailRef} /></label>
          <label className="fld">Password<input className="input" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required /></label>
          {err && <div role="alert" style={{ color: 'var(--red)' }}>{err}</div>}
          <button className="btn primary big" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
          {accts.length > 0 && (
            <div className="col" style={{ marginTop: 6 }}>
              <span className="small faint">DEMO ACCOUNTS — one click</span>
              {accts.map((a) => (
                <button type="button" key={a.email} className="acct" onClick={() => go(a.email, a.password)} disabled={busy}>
                  <b>{a.name}</b><span className="pill" style={{ color: 'var(--cyan)' }}>{a.role.replace('_', ' ')}</span>
                  <span className="small muted" style={{ gridColumn: '1 / 3' }}>{a.blurb}</span>
                </button>
              ))}
            </div>
          )}
        </form>
      </div>
    </div>
  );
}
