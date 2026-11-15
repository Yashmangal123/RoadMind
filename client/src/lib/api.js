// Thin REST client. Base URL comes from VITE_API_URL (deployed) or the Vite dev proxy (same origin).
export const API_BASE = (import.meta.env?.VITE_API_URL || '').replace(/\/$/, '');
export const SOCKET_URL = API_BASE || undefined; // undefined => same origin (dev proxy)

let token = null;
export const setToken = (t) => { token = t; };
export const getToken = () => token;

export class ApiError extends Error {
  constructor(status, body) { super(body?.message || `HTTP ${status}`); this.status = status; this.body = body; }
}

export async function api(method, url, body) {
  const res = await fetch(`${API_BASE}/api${url}`, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let data = null;
  try { data = await res.json(); } catch { /* empty body */ }
  if (!res.ok) throw new ApiError(res.status, data);
  return data;
}
export const get = (u) => api('GET', u);
export const post = (u, b = {}) => api('POST', u, b);
export const patch = (u, b = {}) => api('PATCH', u, b);
