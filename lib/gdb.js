// gdb.js — drop-in replacement for the parts of firebase-firestore + firebase-auth 10.x that Gofta uses.
// Talks to the self-hosted backend at api.goftap.ir/db (WebSocket /db/ws + JSON /db/auth/*).
// Built from client/gdb.src.js + server/query.js by gdb/build_client.py
const Q = (() => {
// Shared Firestore-like value/query semantics (used by server; copied into client shim by build).
// Values are plain JSON. Sentinels: {__gdb:'delete'|'inc'|'union'|'remove'|'now', v}

const TYPE_ORDER = { null: 0, boolean: 1, number: 2, string: 4, array: 8, object: 9 };
function typeOf(v) { if (v === null || v === undefined) return 'null'; if (Array.isArray(v)) return 'array'; return typeof v; }
function cmp(a, b) {
  const ta = typeOf(a), tb = typeOf(b);
  if (ta !== tb) return (TYPE_ORDER[ta] ?? 10) - (TYPE_ORDER[tb] ?? 10);
  switch (ta) {
    case 'null': return 0;
    case 'boolean': return (a === b) ? 0 : (a ? 1 : -1);
    case 'number': if (Number.isNaN(a)) return Number.isNaN(b) ? 0 : -1; if (Number.isNaN(b)) return 1; return a < b ? -1 : a > b ? 1 : 0;
    case 'string': return a < b ? -1 : a > b ? 1 : 0;
    case 'array': { for (let i = 0; i < Math.min(a.length, b.length); i++) { const c = cmp(a[i], b[i]); if (c) return c; } return a.length - b.length; }
    case 'object': {
      const ka = Object.keys(a).sort(), kb = Object.keys(b).sort();
      for (let i = 0; i < Math.min(ka.length, kb.length); i++) { if (ka[i] !== kb[i]) return ka[i] < kb[i] ? -1 : 1; const c = cmp(a[ka[i]], b[kb[i]]); if (c) return c; }
      return ka.length - kb.length;
    }
  }
  return 0;
}
function eq(a, b) { return typeOf(a) === typeOf(b) && cmp(a, b) === 0; }
const MISSING = Symbol('missing');
function getField(data, path) {
  if (path === '__name__') return MISSING; // handled by caller
  let cur = data;
  for (const p of path.split('.')) {
    if (cur === null || typeof cur !== 'object' || Array.isArray(cur) || !(p in cur)) return MISSING;
    cur = cur[p];
  }
  return cur;
}
function fieldVal(id, data, path) { return path === '__name__' || path === 'documentId' ? id : getField(data, path); }
function matchWhere(id, data, [f, op, v]) {
  const x = fieldVal(id, data, f);
  if (x === MISSING) return false;
  switch (op) {
    case '==': return eq(x, v);
    case '!=': return x !== null && !eq(x, v);
    case '<': return typeOf(x) === typeOf(v) && cmp(x, v) < 0;
    case '<=': return typeOf(x) === typeOf(v) && cmp(x, v) <= 0;
    case '>': return typeOf(x) === typeOf(v) && cmp(x, v) > 0;
    case '>=': return typeOf(x) === typeOf(v) && cmp(x, v) >= 0;
    case 'in': return Array.isArray(v) && v.some(y => eq(x, y));
    case 'not-in': return x !== null && Array.isArray(v) && !v.some(y => eq(x, y));
    case 'array-contains': return Array.isArray(x) && x.some(y => eq(y, v));
    case 'array-contains-any': return Array.isArray(x) && Array.isArray(v) && x.some(y => v.some(z => eq(y, z)));
  }
  throw new Error('bad operator ' + op);
}
// q = {coll, where:[[f,op,v]], orderBy:[[f,'asc'|'desc']], limit}
function matches(q, id, data) {
  if (!data) return false;
  for (const w of q.where || []) if (!matchWhere(id, data, w)) return false;
  // Firestore: orderBy on a field excludes docs that lack it
  for (const [f] of q.orderBy || []) if (f !== '__name__' && getField(data, f) === MISSING) return false;
  return true;
}
function effectiveOrder(q) {
  const ob = (q.orderBy || []).slice();
  // inequality filter field must be ordered first (Firestore implicit order)
  const ineq = (q.where || []).find(w => ['<', '<=', '>', '>=', '!=', 'not-in'].includes(w[1]));
  if (ineq && !ob.length) ob.push([ineq[0], 'asc']);
  const lastDir = ob.length ? ob[ob.length - 1][1] : 'asc';
  if (!ob.some(o => o[0] === '__name__')) ob.push(['__name__', lastDir]);
  return ob;
}
function comparator(q) {
  const ob = effectiveOrder(q);
  return (a, b) => {
    for (const [f, dir] of ob) {
      const c = f === '__name__' ? (a.id < b.id ? -1 : a.id > b.id ? 1 : 0) : cmp(getField(a.data, f), getField(b.data, f));
      if (c) return dir === 'desc' ? -c : c;
    }
    return 0;
  };
}
// docs: [{id,data,...}] -> filtered, sorted, limited array
function runQuery(q, docs) {
  const out = docs.filter(d => matches(q, d.id, d.data));
  out.sort(comparator(q));
  if (q.limit != null && q.limit >= 0) return out.slice(0, q.limit);
  return out;
}
// ---- writes ----
const isPlain = v => v !== null && typeof v === 'object' && !Array.isArray(v) && !(v && v.__gdb);
function resolveSentinel(cur, s, now) {
  switch (s.__gdb) {
    case 'inc': return (typeof cur === 'number' ? cur : 0) + s.v;
    case 'union': { const a = Array.isArray(cur) ? cur.slice() : []; for (const x of s.v) if (!a.some(y => eq(x, y))) a.push(x); return a; }
    case 'remove': return Array.isArray(cur) ? cur.filter(y => !s.v.some(x => eq(x, y))) : [];
    case 'now': return now;
  }
  throw new Error('bad sentinel');
}
function clone(v) { return v === undefined ? undefined : JSON.parse(JSON.stringify(v)); }
// resolve sentinels inside a fresh value (set without merge)
function materialize(v, now) {
  if (v && typeof v === 'object' && v.__gdb) { if (v.__gdb === 'delete') return undefined; return resolveSentinel(undefined, v, now); }
  if (Array.isArray(v)) return v.map(x => materialize(x, now));
  if (v && typeof v === 'object') { const o = {}; for (const k in v) { const r = materialize(v[k], now); if (r !== undefined) o[k] = r; } return o; }
  return v;
}
function setPath(obj, parts, val, now) {
  let cur = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    if (!isPlain(cur[parts[i]])) cur[parts[i]] = {};
    cur = cur[parts[i]];
  }
  const k = parts[parts.length - 1];
  if (val && typeof val === 'object' && val.__gdb) {
    if (val.__gdb === 'delete') delete cur[k];
    else cur[k] = resolveSentinel(cur[k], val, now);
  } else cur[k] = materialize(val, now);
}
function deepMerge(target, src, now) {
  for (const k in src) {
    const v = src[k];
    if (v === undefined) continue;
    if (isPlain(v)) { if (!isPlain(target[k])) target[k] = {}; deepMerge(target[k], v, now); }
    else setPath(target, [k], v, now);
  }
  return target;
}
// apply one write to existing data (null = missing). returns new data or null (deleted). throws {code}
function applyWrite(existing, w, now) {
  if (w.t === 'delete') return null;
  if (w.t === 'set') {
    if (w.merge) return deepMerge(clone(existing) || {}, w.data, now);
    return materialize(w.data, now) || {};
  }
  if (w.t === 'update') {
    if (!existing) { const e = new Error('No document to update: ' + w.path); e.code = 'not-found'; throw e; }
    const d = clone(existing);
    for (const k in w.data) { if (w.data[k] === undefined) continue; setPath(d, k.split('.'), w.data[k], now); }
    return d;
  }
  throw new Error('bad write');
}
const api = { cmp, eq, getField, MISSING, matches, runQuery, comparator, applyWrite, materialize, clone, typeOf };
return api;

})();
const BASE = (typeof window !== 'undefined' && window.GDB_URL) || 'https://api.goftap.ir/db';
const WS_URL = BASE.replace(/^http/, 'ws') + '/ws';
const LS_AUTH = 'gdb_auth_v1', LS_PEND = 'gdb_pending_v1';
const dbg = (...a) => { try { if (localStorage.getItem('gdb_debug')) console.log('[gdb]', ...a); } catch (e) {} };

// ============================== errors ==============================
export class FirestoreError extends Error { constructor(code, message) { super(message || code); this.code = code; this.name = 'FirebaseError'; } }
class AuthError extends Error { constructor(code, message) { super(message || code); this.code = code; this.name = 'FirebaseError'; } }

// ============================== auth ==============================
let _token = null, _user = null;
const _authSubs = new Set(), _tokenSubs = new Set();
let _authReady = false;
function _loadAuth() {
  try { const s = JSON.parse(localStorage.getItem(LS_AUTH) || 'null'); if (s && s.token && s.user) { _token = s.token; _user = new GUser(s.user); } } catch (e) {}
  _authReady = true;
}
function _saveAuth() { try { if (_token && _user) localStorage.setItem(LS_AUTH, JSON.stringify({ token: _token, user: _user.toJSON() })); else localStorage.removeItem(LS_AUTH); } catch (e) {} }
class GUser {
  constructor(u) { this._set(u); this.providerId = 'firebase'; }
  _set(u) {
    this.uid = u.uid; this.email = u.email || null; this.displayName = u.displayName || null; this.photoURL = u.photoURL || null;
    this.isAnonymous = !!u.isAnonymous; this.emailVerified = !!u.emailVerified; this.phoneNumber = null; this.tenantId = null;
    this.providerData = u.isAnonymous ? [] : [{ providerId: 'password', uid: u.email || u.uid, email: u.email || null, displayName: u.displayName || null, photoURL: u.photoURL || null }];
    this.metadata = { creationTime: u.created ? new Date(u.created).toUTCString() : undefined, lastSignInTime: u.lastLogin ? new Date(u.lastLogin).toUTCString() : undefined };
    this._raw = u;
  }
  get refreshToken() { return _token || ''; }
  get accessToken() { return _token || ''; }
  async getIdToken() { return _token; }
  async getIdTokenResult() { return { token: _token, claims: { user_id: this.uid } }; }
  async reload() { return reload(this); }
  async delete() { return deleteUser(this); }
  toJSON() { return { ...this._raw, uid: this.uid, email: this.email, displayName: this.displayName, photoURL: this.photoURL, isAnonymous: this.isAnonymous, emailVerified: this.emailVerified }; }
}
async function _authCall(path, body, needToken) {
  let r;
  try {
    r = await fetch(BASE + '/auth/' + path, { method: 'POST', headers: Object.assign({ 'Content-Type': 'application/json' }, needToken && _token ? { Authorization: 'Bearer ' + _token } : {}), body: JSON.stringify(body || {}) });
  } catch (e) { throw new AuthError('auth/network-request-failed'); }
  let j = null; try { j = await r.json(); } catch (e) {}
  if (!r.ok || (j && j.error)) {
    const code = (j && j.error && j.error.code) || (r.status >= 500 ? 'auth/internal-error' : 'auth/network-request-failed');
    if (code === 'auth/user-token-expired' && needToken) _setSession(null, null);
    throw new AuthError(code);
  }
  return j;
}
function _fireAuth() { const u = _user; for (const f of [..._authSubs]) { f._fired = true; try { f(u); } catch (e) { console.error(e); } } }
function _setSession(token, userJson, { silent = false } = {}) {
  const prevUid = _user && _user.uid;
  _token = token || null;
  if (userJson) { if (_user && _user.uid === userJson.uid) _user._set(userJson); else _user = new GUser(userJson); } else _user = null;
  _saveAuth();
  conn.reauth();
  for (const f of [..._tokenSubs]) { try { f(_user); } catch (e) {} }
  if (!silent && (prevUid || null) !== (_user ? _user.uid : null)) _fireAuth();
  if (auth) auth.currentUser = _user;
}
export const browserLocalPersistence = { type: 'LOCAL' };
export const browserSessionPersistence = { type: 'SESSION' };
export const inMemoryPersistence = { type: 'NONE' };
let auth = null;
export function getAuth() {
  if (auth) return auth;
  _loadAuth();
  auth = { currentUser: _user, config: {}, languageCode: null, name: '[DEFAULT]', settings: {}, onAuthStateChanged: (cb) => onAuthStateChanged(auth, cb), signOut: () => signOut(auth) };
  // cut-over: no gdb session yet but a Firebase session exists in this browser -> exchange it (same uid, no re-login)
  if (!_token && !(typeof window !== 'undefined' && window.GDB_NO_HANDOFF)) _handoff();
  // validate the stored session in the background (deleted / password changed elsewhere -> signed out)
  if (_token) setTimeout(() => { _authCall('me', {}, true).then(j => { if (j && j.user && _user) { _user._set(j.user); _saveAuth(); } }).catch(() => {}); }, 1500);
  try { window.addEventListener('storage', e => { if (e.key !== LS_AUTH) return; const prev = _user && _user.uid; _loadAuth(); auth.currentUser = _user; conn.reauth(); if ((prev || null) !== (_user ? _user.uid : null)) _fireAuth(); }); } catch (e) {}
  return auth;
}
export const initializeAuth = getAuth;
function _fbRefreshToken() {
  // the app uses setPersistence(browserLocalPersistence) -> Firebase keeps the user in localStorage; default is IndexedDB
  try { for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (/^firebase:authUser:/.test(k)) { const v = JSON.parse(localStorage.getItem(k)); if (v && v.stsTokenManager && v.stsTokenManager.refreshToken) return Promise.resolve(v.stsTokenManager.refreshToken); } } } catch (e) {}
  return new Promise((res) => {
    try {
      const rq = indexedDB.open('firebaseLocalStorageDb');
      rq.onerror = () => res(null);
      rq.onupgradeneeded = () => { try { rq.transaction.abort(); } catch (e) {} res(null); };
      rq.onsuccess = () => {
        const idb = rq.result;
        try {
          const all = idb.transaction('firebaseLocalStorage', 'readonly').objectStore('firebaseLocalStorage').getAll();
          all.onsuccess = () => { const row = (all.result || []).find(r => r && /^firebase:authUser:/.test(r.fbase_key || '')); idb.close(); res(row && row.value && row.value.stsTokenManager ? row.value.stsTokenManager.refreshToken : null); };
          all.onerror = () => { idb.close(); res(null); };
        } catch (e) { idb.close(); res(null); }
      };
    } catch (e) { res(null); }
  });
}
let _handoffP = null;
function _handoff() {
  if (_handoffP) return _handoffP;
  _handoffP = (async () => {
    try {
      if (localStorage.getItem('gdb_handoff_done')) return;
      const rt = await _fbRefreshToken(); if (!rt || _token) return;
      const j = await _authCall('handoff', { refreshToken: rt });
      try { localStorage.setItem('gdb_handoff_done', '1'); } catch (e) {}
      if (!_token) _setSession(j.token, j.user);
    } catch (e) { dbg('handoff failed', e && e.code); if (e && e.code !== 'auth/network-request-failed') try { localStorage.setItem('gdb_handoff_done', '1'); } catch (x) {} }
  })();
  return _handoffP;
}
export function onAuthStateChanged(a, cb, errCb) {
  const f = typeof cb === 'function' ? cb : (cb && cb.next ? (u) => cb.next(u) : () => {});
  _authSubs.add(f);
  const first = () => { if (_authSubs.has(f) && !f._fired) { f._fired = true; try { f(_user); } catch (e) { console.error(e); } } };
  // while a Firebase->gdb session handoff is running, hold the first callback (max 4s) so the login screen doesn't flash
  if (_handoffP && !_token) Promise.race([_handoffP, new Promise(r => setTimeout(r, 4000))]).then(() => { if (!f._fired && !_token) first(); });
  else Promise.resolve().then(first);
  return () => _authSubs.delete(f);
}
export function onIdTokenChanged(a, cb) { const f = typeof cb === 'function' ? cb : () => {}; _tokenSubs.add(f); Promise.resolve().then(() => f(_user)); return () => _tokenSubs.delete(f); }
export async function setPersistence() {}
export async function signInWithEmailAndPassword(a, email, password) { const j = await _authCall('signin', { email, password }); _setSession(j.token, j.user); return { user: _user, providerId: 'password', operationType: 'signIn' }; }
export async function createUserWithEmailAndPassword(a, email, password) { const j = await _authCall('signup', { email, password }); _setSession(j.token, j.user); return { user: _user, providerId: 'password', operationType: 'signIn', _isNew: true }; }
export async function signInAnonymously() { if (_user && _user.isAnonymous) return { user: _user }; const j = await _authCall('anon', {}); _setSession(j.token, j.user); return { user: _user, operationType: 'signIn' }; }
export async function signOut() { _setSession(null, null); }
export async function updateProfile(user, p) { const b = {}; if ('displayName' in p) b.displayName = p.displayName; if ('photoURL' in p) b.photoURL = p.photoURL; const j = await _authCall('update', b, true); if (_user) { _user._set(j.user); _saveAuth(); } if (user && user !== _user && user._set) user._set(j.user); }
export async function updatePassword(user, newPassword) { const j = await _authCall('password', { newPassword }, true); _setSession(j.token, j.user, { silent: true }); }
export async function deleteUser() { await _authCall('delete', {}, true); _setSession(null, null); }
export async function reload(user) { const j = await _authCall('me', {}, true); if (_user) { _user._set(j.user); _saveAuth(); } }
export async function sendEmailVerification() { /* no outgoing mail yet */ }
export async function sendPasswordResetEmail(a, email) { await _authCall('reset-request', { email }); }
export async function confirmPasswordReset(a, codeWithEmail, newPassword) { const [email, code] = String(codeWithEmail).split('|'); const j = await _authCall('reset-confirm', { email, code, newPassword }); _setSession(j.token, j.user); }
export async function fetchSignInMethodsForEmail(a, email) { const j = await _authCall('methods', { email }); return j.methods || []; }
export class EmailAuthProvider { static PROVIDER_ID = 'password'; static credential(email, password) { return { providerId: 'password', signInMethod: 'password', email, password }; } }
export async function linkWithCredential(user, cred) {
  if (!cred || cred.providerId !== 'password') throw new AuthError('auth/operation-not-allowed');
  const j = await _authCall('link', { email: cred.email, password: cred.password }, true);
  _setSession(j.token, j.user, { silent: true });
  return { user: _user, providerId: 'password', operationType: 'link' };
}
export async function signInWithCredential(a, cred) { return signInWithEmailAndPassword(a, cred.email, cred.password); }
export async function reauthenticateWithCredential(user, cred) { return signInWithEmailAndPassword(auth, cred.email, cred.password); }
export class GoogleAuthProvider { constructor() { this.providerId = 'google.com'; } addScope() { return this; } setCustomParameters() { return this; } static credential() { return null; } }
export async function signInWithPopup() { throw new AuthError('auth/operation-not-allowed'); }
export async function signInWithRedirect() { throw new AuthError('auth/operation-not-allowed'); }
export async function getRedirectResult() { return null; }

// ============================== connection ==============================
const conn = {
  ws: null, open: false, authed: false, rid: 0, reqs: new Map(), waiters: [], backoff: 500, lastMsg: 0, timer: null, connecting: false,
  start() {
    if (this.ws || this.connecting) return;
    this.connecting = true;
    let ws;
    try { ws = new WebSocket(WS_URL); } catch (e) { this.connecting = false; return this.retry(); }
    this.ws = ws;
    const t0 = Date.now();
    const openTimeout = setTimeout(() => { if (!this.open) { try { ws.close(); } catch (e) {} } }, 10000);
    ws.onopen = () => { clearTimeout(openTimeout); this.connecting = false; this.open = true; this.backoff = 500; this.lastMsg = Date.now(); dbg('open', Date.now() - t0, 'ms'); this.sendAuth(); };
    ws.onmessage = (e) => { this.lastMsg = Date.now(); let m; try { m = JSON.parse(e.data); } catch (x) { return; } this.onMsg(m); };
    ws.onclose = ws.onerror = () => {
      clearTimeout(openTimeout);
      if (this.ws !== ws) return;
      this.ws = null; this.open = false; this.authed = false; this.connecting = false;
      for (const [rid, r] of this.reqs) { this.reqs.delete(rid); if (!r.persistent) r.reject(new FirestoreError('unavailable', 'connection lost')); }
      for (const p of pending) p.sent = false;
      _onDisconnect();
      this.retry();
    };
  },
  retry() { clearTimeout(this.timer); this.timer = setTimeout(() => this.start(), this.backoff); this.backoff = Math.min(this.backoff * 2, 8000); },
  kick() { if (!this.ws) { clearTimeout(this.timer); this.backoff = 500; this.start(); } },
  raw(m) { if (this.ws && this.open && this.ws.readyState === 1) { try { this.ws.send(JSON.stringify(m)); return true; } catch (e) {} } return false; },
  sendAuth() {
    const rid = ++this.rid; const sent = _token || null;
    this.reqs.set(rid, { resolve: (m) => {
      // update59: a reply to an OLDER auth (e.g. the signed-out auth sent when the socket opened, answered after
      // sign-in/sign-up set a new token) must not sign the user out; only a rejection of the current token does.
      if (sent !== (_token || null)) return;
      this.authed = true;
      if (!m.ok && _token) { _setSession(null, null); }
      _onReady();
      const w = this.waiters; this.waiters = []; w.forEach(f => f());
    }, reject: () => {} });
    this.raw({ op: 'auth', rid, token: _token });
  },
  reauth() { if (this.open) { this.authed = false; this.sendAuth(); } else this.kick(); },
  onMsg(m) {
    if (m.t === 'snap' || m.t === 'lerr') return _onListenMsg(m);
    if (m.rid != null && this.reqs.has(m.rid)) { const r = this.reqs.get(m.rid); this.reqs.delete(m.rid); r.resolve(m); }
  },
  ready(timeoutMs = 15000) {
    if (this.open && this.authed) return Promise.resolve();
    this.kick();
    return new Promise((res, rej) => { const t = setTimeout(() => { this.waiters = this.waiters.filter(x => x !== f); rej(new FirestoreError('unavailable', 'Failed to get document because the client is offline.')); }, timeoutMs); const f = () => { clearTimeout(t); res(); }; this.waiters.push(f); });
  },
  async request(msg, timeoutMs = 20000) {
    await this.ready(timeoutMs);
    const rid = ++this.rid; msg.rid = rid;
    return new Promise((res, rej) => {
      const t = setTimeout(() => { this.reqs.delete(rid); rej(new FirestoreError('unavailable', 'timeout')); }, timeoutMs);
      this.reqs.set(rid, { resolve: (m) => { clearTimeout(t); if (m.err) rej(new FirestoreError(m.err.code, m.err.message)); else res(m); }, reject: (e) => { clearTimeout(t); rej(e); } });
      if (!this.raw(msg)) { clearTimeout(t); this.reqs.delete(rid); rej(new FirestoreError('unavailable', 'offline')); }
    });
  },
};
// keepalive + dead-connection detection (mobile networks drop sockets silently)
setInterval(() => {
  if (conn.ws && conn.open) {
    if (Date.now() - conn.lastMsg > 50000) { try { conn.ws.close(); } catch (e) {} return; }
    if (Date.now() - conn.lastMsg > 20000) conn.raw({ op: 'ping', rid: ++conn.rid });
  }
}, 10000);
try {
  window.addEventListener('online', () => conn.kick());
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { if (!conn.ws) conn.kick(); else if (conn.open) conn.raw({ op: 'ping', rid: ++conn.rid }); } });
} catch (e) {}

// ============================== local state ==============================
const docCache = new Map();   // path -> {data|null, v}
const pending = [];           // [{wid, writes:[{t,path,data,merge}], resolve, reject, sent}]
const listeners = new Map();  // lid -> listener
let _lid = 0;
const parentOf = p => p.split('/').slice(0, -1).join('/');
const idOf = p => p.split('/').pop();
function _persistPending() {
  try {
    const arr = pending.map(p => ({ wid: p.wid, writes: p.writes, uid: p.uid }));
    if (arr.length) localStorage.setItem(LS_PEND, JSON.stringify(arr)); else localStorage.removeItem(LS_PEND);
  } catch (e) { dbg('persist pending failed', e && e.name); }
}
function _restorePending() {
  try {
    const arr = JSON.parse(localStorage.getItem(LS_PEND) || '[]');
    for (const p of arr) if (p && p.wid && Array.isArray(p.writes)) pending.push({ ...p, resolve: () => {}, reject: () => {}, sent: false });
  } catch (e) {}
}
function pendingFor(path) { const out = []; for (const p of pending) for (const w of p.writes) if (w.path === path) out.push({ w, wid: p.wid }); return out; }
function localView(path, base) { // base: {data, v} | undefined
  const pw = pendingFor(path);
  let data = base ? base.data : null;
  let sig = base ? String(base.v) : 'u';
  for (const { w, wid } of pw) {
    try { data = (w.t === 'update' && !data) ? data : Q.applyWrite(data, w, Date.now()); } catch (e) {}
    sig += ':' + wid;
  }
  return { data, pending: pw.length > 0, sig, known: !!base || pw.length > 0 };
}
function _sendPending() {
  for (const p of pending) {
    if (p.uid && _user && p.uid !== _user.uid) continue;
    const rid = ++conn.rid;
    conn.reqs.set(rid, { persistent: true, resolve: (m) => _ack(p, m), reject: () => {} });
    if (conn.raw({ op: 'write', rid, wid: p.wid, writes: p.writes })) p.sent = true; else conn.reqs.delete(rid);
  }
}
function _ack(p, m) {
  const i = pending.indexOf(p); if (i < 0) return;
  if (m.err && (m.err.code === 'unavailable' || m.err.code === 'internal' || m.err.code === 'unauthenticated')) { p.sent = false; return; } // retried on reconnect
  pending.splice(i, 1); _persistPending();
  // server state for written docs is now authoritative
  _recomputeFor(p.writes.map(w => w.path));
  if (m.err) { console.warn('[gdb] write rejected', m.err.code, p.writes.map(w => w.path).join(',')); p.reject(new FirestoreError(m.err.code, m.err.message)); }
  else p.resolve();
}
function _write(writes) {
  writes = writes.map(w => ({ ...w, data: w.data === undefined ? undefined : _enc(w.data) }));
  return new Promise((resolve, reject) => {
    const p = { wid: _autoId() + _autoId(), writes, resolve, reject, sent: false, uid: _user ? _user.uid : null };
    pending.push(p); _persistPending();
    _recomputeFor(writes.map(w => w.path));
    if (conn.open && conn.authed) {
      const rid = ++conn.rid;
      conn.reqs.set(rid, { persistent: true, resolve: (m) => _ack(p, m), reject: () => {} });
      if (conn.raw({ op: 'write', rid, wid: p.wid, writes })) p.sent = true; else conn.reqs.delete(rid);
    } else conn.kick();
  });
}
function _enc(v) { // Timestamp/Date -> millis; strip undefined; keep sentinels
  if (v === undefined) return undefined;
  if (v === null || typeof v !== 'object') return v;
  if (v instanceof Timestamp) return v.toMillis();
  if (v instanceof Date) return v.getTime();
  if (v instanceof DocumentReference) return v.path;
  if (v.__gdb) return v;
  if (Array.isArray(v)) return v.map(x => _enc(x) === undefined ? null : _enc(x));
  const o = {}; for (const k in v) { const e = _enc(v[k]); if (e !== undefined) o[k] = e; } return o;
}
function _onReady() {
  // re-subscribe all listeners and flush pending writes (in order) on every (re)connect / auth change
  for (const l of listeners.values()) l.subscribe();
  _sendPending();
}
function _onDisconnect() { for (const l of listeners.values()) l.onDisconnect(); }
function _onListenMsg(m) { const l = listeners.get(m.lid); if (l) l.onServer(m); }
function _recomputeFor(paths) {
  const ps = new Set(paths), cs = new Set(paths.map(parentOf));
  for (const l of listeners.values()) { if ((l.kind === 'doc' && ps.has(l.path)) || (l.kind === 'query' && cs.has(l.q.coll))) l.emit(); }
}

// ============================== refs & queries ==============================
let _db = null;
class Firestore { constructor(app) { this.app = app; this.type = 'firestore'; } }
export function initializeFirestore(app) { if (!_db) { _db = new Firestore(app); _restorePending(); getAuth(); conn.start(); } return _db; }
export function getFirestore(app) { return initializeFirestore(app); }
export function persistentLocalCache(o) { return { kind: 'persistent', ...o }; }
export function persistentMultipleTabManager() { return { kind: 'multi' }; }
export function persistentSingleTabManager() { return { kind: 'single' }; }
export function memoryLocalCache() { return { kind: 'memory' }; }
export async function enableIndexedDbPersistence() {}
export async function enableNetwork() { conn.kick(); }
export async function disableNetwork() {}
export async function waitForPendingWrites() { while (pending.length) await new Promise(r => setTimeout(r, 200)); }
export async function terminate() {}

const AUTO = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
function _autoId() { const b = new Uint8Array(20); crypto.getRandomValues(b); let s = ''; for (const x of b) s += AUTO[x % 62]; return s; }
const _join = (segs) => segs.flatMap(s => String(s).split('/')).filter(Boolean);
export class DocumentReference {
  constructor(path) { this.path = path; this.id = idOf(path); this.type = 'document'; this.firestore = _db; }
  get parent() { return new CollectionReference(parentOf(this.path)); }
  withConverter() { return this; }
  isEqual(o) { return o && o.path === this.path; }
}
export class Query {
  constructor(coll, q) { this._coll = coll; this._q = q || { coll, where: [], orderBy: [], limit: null }; this.type = 'query'; this.firestore = _db; }
  withConverter() { return this; }
}
export class CollectionReference extends Query {
  constructor(path) { super(path); this.path = path; this.id = idOf(path); this.type = 'collection'; }
  get parent() { const p = parentOf(this.path); return p ? new DocumentReference(p) : null; }
}
export function collection(parent, ...segs) {
  const base = (parent && parent.path && parent.type === 'document') ? _join([parent.path]) : (parent && parent.type === 'collection' ? _join([parent.path]) : []);
  const parts = base.concat(_join(segs));
  if (parts.length % 2 !== 1) throw new FirestoreError('invalid-argument', 'Invalid collection reference ' + parts.join('/'));
  return new CollectionReference(parts.join('/'));
}
export function doc(parent, ...segs) {
  const base = (parent && (parent.type === 'document' || parent.type === 'collection')) ? _join([parent.path]) : [];
  let parts = base.concat(_join(segs));
  if (parts.length % 2 === 1) parts = parts.concat([_autoId()]);
  if (parts.length < 2) throw new FirestoreError('invalid-argument', 'Invalid document reference');
  return new DocumentReference(parts.join('/'));
}
export function where(field, op, value) { return { _t: 'where', v: [String(field), op, _enc(value)] }; }
export function orderBy(field, dir) { return { _t: 'orderBy', v: [String(field), dir === 'desc' ? 'desc' : 'asc'] }; }
export function limit(n) { return { _t: 'limit', v: n }; }
export function documentId() { return '__name__'; }
export function query(base, ...cs) {
  const q = JSON.parse(JSON.stringify(base._q));
  for (const c of cs) { if (!c) continue; if (c._t === 'where') q.where.push(c.v); else if (c._t === 'orderBy') q.orderBy.push(c.v); else if (c._t === 'limit') q.limit = c.v; }
  return new Query(base._coll, q);
}
// sentinels
export function deleteField() { return { __gdb: 'delete' }; }
export function serverTimestamp() { return { __gdb: 'now' }; }
export function increment(n) { return { __gdb: 'inc', v: n }; }
export function arrayUnion(...v) { return { __gdb: 'union', v: _enc(v) }; }
export function arrayRemove(...v) { return { __gdb: 'remove', v: _enc(v) }; }
export class Timestamp {
  constructor(seconds, nanoseconds) { this.seconds = seconds; this.nanoseconds = nanoseconds || 0; }
  static now() { return Timestamp.fromMillis(Date.now()); }
  static fromMillis(ms) { return new Timestamp(Math.floor(ms / 1000), Math.round((ms % 1000) * 1e6)); }
  static fromDate(d) { return Timestamp.fromMillis(d.getTime()); }
  toMillis() { return this.seconds * 1000 + Math.floor(this.nanoseconds / 1e6); }
  toDate() { return new Date(this.toMillis()); }
  valueOf() { return this.toMillis(); }
  isEqual(o) { return o && o.toMillis && o.toMillis() === this.toMillis(); }
}

// ============================== snapshots ==============================
class DocumentSnapshot {
  constructor(path, data, meta) { this._path = path; this._data = data; this.id = idOf(path); this.ref = new DocumentReference(path); this.metadata = meta; }
  exists() { return this._data != null; }
  data() { return this._data == null ? undefined : { ...this._data }; }
  get(f) { const v = Q.getField(this._data || {}, String(f)); return v === Q.MISSING ? undefined : v; }
}
class QueryDocumentSnapshot extends DocumentSnapshot { data() { return { ...this._data }; } }
class QuerySnapshot {
  constructor(query, docs, changes, meta) { this.query = query; this.docs = docs; this._changes = changes; this.metadata = meta; this.size = docs.length; this.empty = docs.length === 0; }
  forEach(cb, thisArg) { this.docs.forEach(d => cb.call(thisArg, d)); }
  docChanges() { return this._changes; }
}
function _meta(pending, fromCache) { return { hasPendingWrites: !!pending, fromCache: !!fromCache, isEqual(o) { return o && o.hasPendingWrites === this.hasPendingWrites && o.fromCache === this.fromCache; } }; }

// ============================== reads ==============================
function _absorb(path, data, v) { docCache.set(path, { data, v }); }
export async function getDoc(ref) {
  try {
    const m = await conn.request({ op: 'get', path: ref.path }, 15000);
    _absorb(ref.path, m.doc, m.v);
    const lv = localView(ref.path, { data: m.doc, v: m.v });
    return new DocumentSnapshot(ref.path, lv.data, _meta(lv.pending, false));
  } catch (e) {
    if (e.code === 'unavailable' && docCache.has(ref.path)) { const lv = localView(ref.path, docCache.get(ref.path)); return new DocumentSnapshot(ref.path, lv.data, _meta(lv.pending, true)); }
    throw e;
  }
}
export const getDocFromServer = getDoc;
export async function getDocFromCache(ref) {
  const base = docCache.get(ref.path);
  const lv = localView(ref.path, base);
  if (!lv.known) throw new FirestoreError('unavailable', 'Failed to get document from cache.');
  return new DocumentSnapshot(ref.path, lv.data, _meta(lv.pending, true));
}
function _localQuery(q, serverDocs, fromCache) {
  // serverDocs: Map id -> {data, v}; overlay pending writes in this collection
  const cand = new Map(serverDocs);
  for (const p of pending) for (const w of p.writes) if (parentOf(w.path) === q.coll && !cand.has(idOf(w.path))) cand.set(idOf(w.path), docCache.get(w.path));
  const rows = [];
  for (const [id, base] of cand) { const lv = localView(q.coll + '/' + id, base); if (lv.data) rows.push({ id, data: lv.data, pending: lv.pending, sig: lv.sig }); }
  return Q.runQuery(q, rows);
}
export async function getDocs(qr) {
  const q = qr._q;
  try {
    const m = await conn.request({ op: 'query', q }, 20000);
    const sd = new Map(); for (const d of m.docs) { sd.set(d.id, { data: d.data, v: d.v }); _absorb(q.coll + '/' + d.id, d.data, d.v); }
    const rows = _localQuery(q, sd);
    const docs = rows.map(r => new QueryDocumentSnapshot(q.coll + '/' + r.id, r.data, _meta(r.pending, false)));
    return new QuerySnapshot(qr, docs, docs.map((d, i) => ({ type: 'added', doc: d, oldIndex: -1, newIndex: i })), _meta(rows.some(r => r.pending), false));
  } catch (e) {
    if (e.code !== 'unavailable') throw e;
    const sd = new Map(); for (const [p, v] of docCache) if (parentOf(p) === q.coll) sd.set(idOf(p), v);
    const rows = _localQuery(q, sd);
    const docs = rows.map(r => new QueryDocumentSnapshot(q.coll + '/' + r.id, r.data, _meta(r.pending, true)));
    return new QuerySnapshot(qr, docs, docs.map((d, i) => ({ type: 'added', doc: d, oldIndex: -1, newIndex: i })), _meta(rows.some(r => r.pending), true));
  }
}
export const getDocsFromServer = getDocs;
export async function getDocsFromCache(qr) { const q = qr._q; const sd = new Map(); for (const [p, v] of docCache) if (parentOf(p) === q.coll) sd.set(idOf(p), v); const rows = _localQuery(q, sd); const docs = rows.map(r => new QueryDocumentSnapshot(q.coll + '/' + r.id, r.data, _meta(r.pending, true))); return new QuerySnapshot(qr, docs, [], _meta(false, true)); }

// ============================== writes ==============================
export function setDoc(ref, data, opts) { return _write([{ t: 'set', path: ref.path, data, merge: !!(opts && (opts.merge || opts.mergeFields)) }]); }
export function updateDoc(ref, a, ...rest) {
  let data = a;
  if (typeof a === 'string') { data = { [a]: rest[0] }; for (let i = 1; i + 1 < rest.length + 1; i += 2) if (rest[i] !== undefined) data[rest[i]] = rest[i + 1]; }
  return _write([{ t: 'update', path: ref.path, data }]);
}
export function deleteDoc(ref) { return _write([{ t: 'delete', path: ref.path }]); }
export async function addDoc(coll, data) { const ref = doc(coll); await _write([{ t: 'set', path: ref.path, data, merge: false }]); return ref; }
export function writeBatch() {
  const ws = [];
  return {
    set(ref, data, opts) { ws.push({ t: 'set', path: ref.path, data, merge: !!(opts && opts.merge) }); return this; },
    update(ref, data) { ws.push({ t: 'update', path: ref.path, data }); return this; },
    delete(ref) { ws.push({ t: 'delete', path: ref.path }); return this; },
    commit() { return ws.length ? _write(ws) : Promise.resolve(); },
  };
}

// ============================== listeners ==============================
class Listener {
  constructor(target, opts, next, error) {
    this.lid = ++_lid; this.opts = opts || {}; this.next = next; this.error = error;
    this.synced = false; this.everEmitted = false; this.dead = false;
    if (target.type === 'document') { this.kind = 'doc'; this.path = target.path; this.ref = target; this.server = undefined; this.lastSig = null; this.lastPending = null; }
    else { this.kind = 'query'; this.q = target._q; this.query = target; this.server = new Map(); this.last = []; }
  }
  subscribe() {
    if (this.dead) return;
    this.synced = false;
    conn.raw({ op: 'listen', lid: this.lid, target: this.kind === 'doc' ? { doc: this.path } : { q: this.q } });
  }
  onDisconnect() { if (this.synced) { this.synced = false; if (this.opts.includeMetadataChanges) this.emit(true); } }
  onServer(m) {
    if (this.dead) return;
    if (m.t === 'lerr') { this.dead = true; listeners.delete(this.lid); if (this.error) try { this.error(new FirestoreError(m.err.code, m.err.message)); } catch (e) { console.error(e); } else console.warn('[gdb] listen error', m.err && m.err.code); return; }
    if (this.kind === 'doc') { this.server = { data: m.doc, v: m.v }; _absorb(this.path, m.doc, m.v); }
    else {
      if (m.init) { this.server = new Map(); for (const d of m.docs) { this.server.set(d.id, { data: d.data, v: d.v }); _absorb(this.q.coll + '/' + d.id, d.data, d.v); } }
      else for (const c of m.ch) { if (c.k === 'r') { this.server.delete(c.id); } else { this.server.set(c.id, { data: c.data, v: c.v }); _absorb(this.q.coll + '/' + c.id, c.data, c.v); } }
    }
    this.synced = true;
    this.emit();
  }
  emit(metaOnly) {
    if (this.dead) return;
    const fromCache = !this.synced;
    if (!this.everEmitted && fromCache && !metaOnly && !this._cacheOk) return; // first snapshot waits for the server (or the offline timer)
    if (this.kind === 'doc') {
      const lv = localView(this.path, this.server !== undefined ? this.server : docCache.get(this.path));
      const changed = (lv.data == null) !== (this.lastData == null) || (lv.sig !== this.lastSig && JSON.stringify(lv.data) !== JSON.stringify(this.lastData));
      const metaChanged = lv.pending !== this.lastPending || fromCache !== this.lastFromCache;
      if (this.everEmitted && !changed && !(metaChanged && this.opts.includeMetadataChanges)) return;
      if (this.everEmitted && !changed && !metaChanged) return;
      this.lastSig = lv.sig; this.lastData = lv.data; this.lastPending = lv.pending; this.lastFromCache = fromCache; this.everEmitted = true;
      this._call(new DocumentSnapshot(this.path, lv.data, _meta(lv.pending, fromCache)));
      return;
    }
    const rows = _localQuery(this.q, this.server.size || this.synced ? this.server : (() => { const sd = new Map(); for (const [p, v] of docCache) if (parentOf(p) === this.q.coll) sd.set(idOf(p), v); return sd; })());
    const prev = new Map(this.last.map((r, i) => [r.id, { ...r, i }]));
    const next = new Map(rows.map((r, i) => [r.id, { ...r, i }]));
    const changes = [];
    let dataChanged = false, metaChangedAny = false;
    const snaps = rows.map(r => new QueryDocumentSnapshot(this.q.coll + '/' + r.id, r.data, _meta(r.pending, fromCache)));
    // removals (indexes relative to previous list)
    let removedSoFar = 0;
    this.last.forEach((r, i) => { if (!next.has(r.id)) { changes.push({ type: 'removed', doc: new QueryDocumentSnapshot(this.q.coll + '/' + r.id, r.data, _meta(false, fromCache)), oldIndex: i - removedSoFar, newIndex: -1 }); removedSoFar++; dataChanged = true; } });
    rows.forEach((r, i) => {
      const p = prev.get(r.id);
      if (!p) { changes.push({ type: 'added', doc: snaps[i], oldIndex: -1, newIndex: i }); dataChanged = true; }
      else {
        const dc = p.sig !== r.sig && JSON.stringify(p.data) !== JSON.stringify(r.data);
        const mc = p.pending !== r.pending;
        if (dc || (mc && this.opts.includeMetadataChanges)) changes.push({ type: 'modified', doc: snaps[i], oldIndex: p.i, newIndex: i });
        if (dc || p.i !== i) dataChanged = true;
        if (mc) metaChangedAny = true;
      }
    });
    const fcChanged = fromCache !== this.lastFromCache;
    if (this.everEmitted && !dataChanged && !((metaChangedAny || fcChanged) && this.opts.includeMetadataChanges)) { this.last = rows; return; }
    this.last = rows; this.lastFromCache = fromCache; this.everEmitted = true;
    this._call(new QuerySnapshot(this.query, snaps, changes, _meta(rows.some(r => r.pending), fromCache)));
  }
  _call(snap) { try { this.next(snap); } catch (e) { console.error(e); } }
  stop() { this.dead = true; listeners.delete(this.lid); conn.raw({ op: 'unlisten', lid: this.lid }); }
}
export function onSnapshot(target, ...args) {
  let opts = {}, next, error;
  if (args[0] && typeof args[0] === 'object' && typeof args[0].next !== 'function' && typeof args[0] !== 'function') opts = args.shift();
  if (typeof args[0] === 'function') { next = args[0]; error = args[1]; }
  else if (args[0] && typeof args[0].next === 'function') { next = (s) => args[0].next(s); error = args[0].error && ((e) => args[0].error(e)); }
  const l = new Listener(target, opts, next || (() => {}), error);
  listeners.set(l.lid, l);
  if (conn.open && conn.authed) l.subscribe(); else conn.kick();
  // offline start: after 1.5s show what we have locally (fromCache), like Firestore's cache-first snapshot
  setTimeout(() => { if (!l.everEmitted && !l.dead && !l.synced) { l._cacheOk = true; l.emit(); } }, 1500);
  return () => l.stop();
}
export function onSnapshotsInSync(db, cb) { return () => {}; }
// debug / test hooks
if (typeof window !== 'undefined') window.__gdb = { conn, pending, listeners, docCache, get user() { return _user; } };
