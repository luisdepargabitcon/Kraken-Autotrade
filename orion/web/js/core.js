// ORION core — configuración, sesión v2 y transporte autenticado.
// Reutiliza el contrato de pairing/sesión auditado (auth v2) sin controles de trading.
const qp = new URLSearchParams(location.search);
const native = !!window.Capacitor?.isNativePlatform?.();

export function validateApiBase(input) {
  const value = String(input || '').trim().replace(/\/+$/, '');
  if (value === '/api' && !native && location.protocol === 'https:') return value;
  let u;
  try { u = new URL(value); } catch { throw new Error('Introduce una dirección completa https://servidor/api'); }
  if (u.protocol !== 'https:' || u.username || u.password || u.search || u.hash || u.pathname !== '/api') {
    throw new Error('La conexión debe ser HTTPS y terminar exactamente en /api');
  }
  return u.href.replace(/\/+$/, '');
}

export const DEFAULT_API = 'https://nexa-5-250-184-18.nip.io/api';
let initial = native ? DEFAULT_API : '/api';
try {
  const saved = localStorage.getItem('orion.apiBase');
  if (saved) initial = validateApiBase(saved);
} catch { localStorage.removeItem('orion.apiBase'); }
if (qp.has('api')) {
  try { initial = validateApiBase(qp.get('api')); localStorage.setItem('orion.apiBase', initial); } catch { }
}

export const CONFIG = {
  apiBase: initial,
  sessionKey: 'orion.session',
  deviceKeyKey: 'orion.deviceKey',
};

// ── Sesión: token opaco en memoria+localStorage, deviceId estable de dispositivo.
export const session = {
  get() {
    try { return JSON.parse(localStorage.getItem(CONFIG.sessionKey) || 'null'); } catch { return null; }
  },
  set(s) { localStorage.setItem(CONFIG.sessionKey, JSON.stringify(s)); },
  clear() { localStorage.removeItem(CONFIG.sessionKey); },
};

function newKeyMaterial() {
  return `${Date.now().toString(36)}-${crypto.getRandomValues(new Uint32Array(2))[0].toString(36)}${crypto.getRandomValues(new Uint32Array(1))[0].toString(36)}`;
}
export function deviceInstanceId() {
  try {
    let id = localStorage.getItem('orion.device-instance');
    if (!id) { id = newKeyMaterial(); localStorage.setItem('orion.device-instance', id); }
    return localStorage.getItem('orion.device-instance') || id;
  } catch { return 'no-storage'; }
}

// ── Clave ECDSA P-256 del dispositivo (contrato pairing v2, no exportable).
let keyPairPromise = null;
export function deviceKeyPair() {
  if (!keyPairPromise) {
    keyPairPromise = (async () => {
      const stored = localStorage.getItem(CONFIG.deviceKeyKey);
      if (stored) {
        try {
          const jwk = JSON.parse(stored);
          if (jwk.x && jwk.y && jwk.d) {
            const [privateKey, publicKey] = await Promise.all([
              crypto.subtle.importKey('jwk', jwk, { name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign']),
              crypto.subtle.importKey('jwk', { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y }, { name: 'ECDSA', namedCurve: 'P-256' }, true, ['verify']),
            ]);
            return { privateKey, publicKey };
          }
        } catch { /* regenerar si corrupta */ }
      }
      const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
      const jwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
      localStorage.setItem(CONFIG.deviceKeyKey, JSON.stringify(jwk));
      return pair;
    })();
  }
  return keyPairPromise;
}
export async function devicePublicKeySpkiB64() {
  const pair = await deviceKeyPair();
  const spki = await crypto.subtle.exportKey('spki', pair.publicKey);
  return b64encode(new Uint8Array(spki));
}
export async function devicePublicKeyJwk() {
  // La clave pública se deriva del JWK privado exportado (contiene x/y).
  try {
    const jwk = JSON.parse(localStorage.getItem(CONFIG.deviceKeyKey) || 'null');
    if (jwk && jwk.x && jwk.y) return { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y };
  } catch { }
  await deviceKeyPair();
  const jwk = JSON.parse(localStorage.getItem(CONFIG.deviceKeyKey) || '{}');
  return { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y };
}
export async function signChallenge(privateKey, nonceText) {
  const data = new TextEncoder().encode(nonceText);
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, privateKey, data);
  // DER → raw r||s (64 bytes) para el contrato v2
  const der = new Uint8Array(sig);
  return derToRawB64(der);
}
function derToRawB64(der) {
  // Parseo DER mínimo: SEQ( INT r, INT s )
  let i = 2; // saltar SEQ+len (asumiendo longitud corta)
  if (der[1] & 0x80) i = 3;
  const rLen = der[i + 1];
  let r = der.slice(i + 2, i + 2 + rLen);
  i = i + 2 + rLen;
  const sLen = der[i + 1];
  let s = der.slice(i + 2, i + 2 + sLen);
  if (r.length > 32) r = r.slice(r.length - 32);
  if (s.length > 32) s = s.slice(s.length - 32);
  const raw = new Uint8Array(64);
  raw.set(r, 32 - r.length);
  raw.set(s, 64 - s.length);
  return b64encode(raw);
}
function b64encode(bytes) {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

// ── Transporte autenticado de solo lectura.
export async function apiGet(path, { timeoutMs = 12000 } = {}) {
  const s = session.get();
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(CONFIG.apiBase + path, {
      headers: {
        'Accept': 'application/json',
        ...(s?.token ? { 'Authorization': `Bearer ${s.token}` } : {}),
      },
      signal: ctrl.signal,
    });
    let data = null;
    try { data = await res.json(); } catch { }
    if (res.status === 401) return { state: 'auth', status: 401, data: null };
    if (res.status === 403) return { state: 'forbidden', status: 403, data };
    if (!res.ok) return { state: 'error', status: res.status, data };
    return { state: 'ok', status: res.status, data };
  } catch (e) {
    return { state: e?.name === 'AbortError' ? 'timeout' : 'unreachable', status: 0, data: null };
  } finally { clearTimeout(t); }
}

// Mutaciones auxiliares NO financieras: únicamente pairing, sesión, registro de dispositivo y avisos.
export async function apiPost(path, body, { timeoutMs = 12000 } = {}) {
  const s = session.get();
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(CONFIG.apiBase + path, {
      method: 'POST',
      headers: {
        'Accept': 'application/json', 'Content-Type': 'application/json',
        ...(s?.token ? { 'Authorization': `Bearer ${s.token}` } : {}),
      },
      body: JSON.stringify(body ?? {}),
      signal: ctrl.signal,
    });
    let data = null;
    try { data = await res.json(); } catch { }
    return { state: res.ok ? 'ok' : 'error', status: res.status, data };
  } catch (e) {
    return { state: e?.name === 'AbortError' ? 'timeout' : 'unreachable', status: 0, data: null };
  } finally { clearTimeout(t); }
}

// ── Formato español honesto: nunca null/undefined/NaN en pantalla.
export function fmtUsd(v, { dash = '—' } = {}) {
  if (v == null || v === '') return dash; // null/undefined/vacío jamás se muestran como 0
  const n = Number(v);
  if (!Number.isFinite(n)) return dash;
  return n.toLocaleString('es-ES', { style: 'currency', currency: 'USD' });
}
export function fmtNum(v, dec = 8, dash = '—') {
  if (v == null || v === '') return dash;
  const n = Number(v);
  if (!Number.isFinite(n)) return dash;
  return n.toLocaleString('es-ES', { maximumFractionDigits: dec });
}
export function fmtPct(v, dash = '—') {
  if (v == null || v === '') return dash;
  const n = Number(v);
  if (!Number.isFinite(n)) return dash;
  return (n >= 0 ? '+' : '') + n.toLocaleString('es-ES', { maximumFractionDigits: 2 }) + ' %';
}
export function fmtTs(ts, dash = '—') {
  if (!ts) return dash;
  const d = new Date(ts);
  if (isNaN(d)) return dash;
  return d.toLocaleString('es-ES', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}
export function fmtDate(ts, dash = '—') {
  if (!ts) return dash;
  const d = new Date(ts);
  if (isNaN(d)) return dash;
  return d.toLocaleDateString('es-ES', { day: 'numeric', month: 'long', year: 'numeric' });
}
export function esc(s) { return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
export function assetName(pair) {
  const a = String(pair || '').split('/')[0];
  return a === 'BTC' ? 'Bitcoin' : a === 'ETH' ? 'Ethereum' : a || 'Activo';
}
