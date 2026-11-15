import { NavLink } from 'react-router-dom';
import { LogOut, Radio } from 'lucide-react';
import { useAuth } from '../lib/auth.jsx';
import { useStore } from '../lib/store.js';
import { navFor } from '../lib/nav.js';

/** Classic left navigation: brand, grouped pages, and the signed-in user. */
export default function Sidebar() {
  const { user, logout } = useAuth();
  const active = useStore((v) => v.emergencies).filter((e) => !['RESOLVED', 'CANCELLED'].includes(e.status)).length;
  const items = navFor(user.role); const groups = [...new Set(items.map((i) => i.group))];
  return (
    <nav className="sidebar" aria-label="Main">
      <div className="brand"><span className="logo"><Radio size={17} aria-hidden="true" /></span><span className="word">RoadMind<small>RescueGrid</small></span></div>
      <div className="navgroups">
        {groups.map((g) => (
          <div key={g} className="navgroup">
            <div className="grp">{g}</div>
            {items.filter((i) => i.group === g).map((n) => (
              <NavLink key={n.to} to={n.to} end={n.to === '/'} className="navitem" title={n.label}>
                <n.icon size={18} aria-hidden="true" /><span className="lbl">{n.label}</span>
                {n.to === '/dispatch' && active > 0 && <span className="badge" aria-label={`${active} active incidents`}>{active}</span>}
              </NavLink>
            ))}
          </div>
        ))}
      </div>
      <div className="usercard">
        <div className="avatar" aria-hidden="true">{user.name?.[0] || '?'}</div>
        <div className="who"><b>{user.name}</b><span>{user.role.replace('_', ' ').toLowerCase()}</span></div>
        <button type="button" className="ibtn" onClick={logout} aria-label="Sign out" title="Sign out"><LogOut size={16} aria-hidden="true" /></button>
      </div>
    </nav>
  );
}
