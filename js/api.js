/* Hometown Happenings — API client and session storage
 *
 * Like Rounds, no Worker URL is built in: each browser stores its own, so the
 * same GitHub Pages site can point at anyone's Worker. Every key starts with
 * "hh_" because several apps can share one github.io origin.
 */
'use strict';

const HH_KEYS = {
  worker:  'hh_worker_url',
  session: 'hh_session',
  user:    'hh_user',
  account: 'hh_account_token',   // token accounts only; lets Settings show it again
  lastTown:'hh_last_town',
  view:    'hh_view',
};

const store = {
  get: k => { try { return localStorage.getItem(HH_KEYS[k]); } catch { return null; } },
  set: (k, v) => { try { v === null || v === undefined ? localStorage.removeItem(HH_KEYS[k]) : localStorage.setItem(HH_KEYS[k], v); } catch {} },
  json: k => { try { return JSON.parse(store.get(k) || 'null'); } catch { return null; } },
};

class ApiError extends Error {
  constructor(status, body) { super(body?.error || `Request failed (${status})`); this.status = status; this.body = body; }
}

const api = {
  base() { return (store.get('worker') || '').replace(/\/+$/, ''); },

  async call(method, path, body) {
    const base = api.base();
    if (!base) throw new ApiError(0, { error: 'No Worker URL set' });
    const headers = {};
    const session = store.get('session');
    if (session) headers.Authorization = 'Bearer ' + session;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    let res;
    try {
      res = await fetch(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    } catch {
      throw new ApiError(0, { error: "Can't reach the server. Check your connection or the Worker URL." });
    }
    let data = null;
    try { data = await res.json(); } catch {}
    if (res.status === 401 && session && !path.startsWith('/auth/')) {
      api.clearSession();
      window.dispatchEvent(new Event('hh-signed-out'));
    }
    if (!res.ok) throw new ApiError(res.status, data);
    return data;
  },

  get:  p      => api.call('GET', p),
  post: (p, b) => api.call('POST', p, b ?? {}),
  patch:(p, b) => api.call('PATCH', p, b),
  put:  (p, b) => api.call('PUT', p, b),
  del:  p      => api.call('DELETE', p),

  saveSession({ session, user, accountToken }) {
    store.set('session', session);
    store.set('user', JSON.stringify(user));
    if (accountToken) store.set('account', accountToken);
  },
  clearSession() {
    store.set('session', null);
    store.set('user', null);
    store.set('account', null);
    store.set('lastTown', null);
  },
  signedIn: () => !!store.get('session'),
};

window.api = api;
window.store = store;
window.ApiError = ApiError;
