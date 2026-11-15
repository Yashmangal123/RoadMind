import { createContext, useContext, useEffect, useState, useCallback } from 'react';
import { api, setToken } from './api.js';
import { connect, disconnect } from './store.js';
import { indexCity } from './city.js';

const Ctx = createContext(null);
export const useAuth = () => useContext(Ctx);

const KEY = 'roadmind.session';
export const CAN = {
  dispatch: (r) => ['ADMIN', 'DISPATCHER'].includes(r),
  admin: (r) => r === 'ADMIN',
  ops: (r) => ['ADMIN', 'DISPATCHER', 'OBSERVER'].includes(r),
  metrics: (r) => ['ADMIN', 'DISPATCHER', 'OBSERVER'].includes(r),
};

export function AuthProvider({ children }) {
  const [session, setSession] = useState(null);
  const [city, setCity] = useState(null);
  const [booting, setBooting] = useState(true);

  const start = useCallback(async (token, user) => {
    setToken(token);
    const c = indexCity(await api('GET', '/city'));
    setCity(c); setSession({ token, user });
    await connect(user, c);
  }, []);

  useEffect(() => { // restore a previous session (token validated by /auth/me)
    (async () => {
      try {
        const saved = JSON.parse(sessionStorage.getItem(KEY) || 'null');
        if (saved?.token) { setToken(saved.token); const { user } = await api('GET', '/auth/me'); await start(saved.token, { ...saved.user, ...user }); }
      } catch { sessionStorage.removeItem(KEY); setToken(null); } finally { setBooting(false); }
    })();
  }, [start]);

  const login = async (email, password) => {
    const { token, user } = await api('POST', '/auth/login', { email, password });
    try { sessionStorage.setItem(KEY, JSON.stringify({ token, user })); } catch { /* storage unavailable */ }
    await start(token, user);
    return user;
  };
  const logout = () => { disconnect(); setToken(null); setSession(null); try { sessionStorage.removeItem(KEY); } catch { /* ignore */ } };

  return <Ctx.Provider value={{ user: session?.user, city, booting, login, logout }}>{children}</Ctx.Provider>;
}
