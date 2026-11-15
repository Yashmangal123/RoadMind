import { useEffect, useState } from 'react';
import { get } from './api.js';
import { ui } from './ui.js';

const TERMINAL = new Set(['RESOLVED', 'CANCELLED']);

/**
 * Loads GET /dispatch/candidates for the selected incident. Once a unit is dispatched (or the incident closed) the last
 * recommendation stays on screen as the "decision at dispatch time"; it is never shown for a different incident.
 */
export function useCandidates(em, active) {
  const [st, setSt] = useState({ id: null, cand: null, err: null });
  const id = em?.id ?? null; const terminal = em ? TERMINAL.has(em.status) : true;
  useEffect(() => { setSt({ id, cand: null, err: null }); ui.set({ pickedUnit: null }); }, [id]);
  useEffect(() => {
    if (!id || terminal || active) return undefined;
    let alive = true;
    get(`/dispatch/candidates?emergencyId=${id}`)
      .then((r) => { if (alive) { setSt({ id, cand: r, err: null }); ui.set({ pickedUnit: r.recommendedId }); } })
      .catch((e) => { if (alive) setSt((s) => ({ ...s, id, err: e })); });
    return () => { alive = false; };
  }, [id, em?.status, !!active, terminal]); // eslint-disable-line react-hooks/exhaustive-deps
  return st.id === id ? st : { id, cand: null, err: null };
}
