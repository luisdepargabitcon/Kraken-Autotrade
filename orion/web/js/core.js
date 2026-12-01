// ORION core — configuración, sesión v2 y transporte autenticado.
// Reutiliza el contrato de pairing/sesión auditado (auth v2) sin controles de trading.
import { nativeSecurity, showFailure } from './native-security.js';

if (nativeSecurity) {
  try { await nativeSecurity.initialize(); }
  catch (error) { showFailure(error); await new Promise(() => {}); }
}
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


export const CONFIG = {
  apiBase: initial,
  destinationConfirmed: initial === '/api' || initial === DEFAULT_API || localStorage.getItem('orion.apiBase.confirmed') === initial || nativeSecurity?.session?.apiBase === initial,
  sessionKey: 'orion.session',
  deviceKeyKey: 'orion.deviceKey',
};

// ── Sesión: token opaco en memoria+localStorage, deviceId estable de dispositivo.
export const session = {
  get() {
    if (nativeSecurity) return nativeSecurity.session;
    try { return JSON.parse(localStorage.getItem(CONFIG.sessionKey) || 'null'); } catch { return null; }
  },
  set(s) { const value = { ...s, apiBase: CONFIG.apiBase }; if (nativeSecurity) return nativeSecurity.saveSession(value); localStorage.setItem(CONFIG.sessionKey, JSON.stringify(value)); },
  clear() { if (nativeSecurity) return nativeSecurity.clearSession(); localStorage.removeItem(CONFIG.sessionKey); },
};

export async function changeApiBase(input, confirmed = false) {
  const base = validateApiBase(input);
  if (base === CONFIG.apiBase && CONFIG.destinationConfirmed) return base;
  if (!confirmed) throw new Error('Confirma el cambio de servidor antes de enviar credenciales.');
  await session.clear();
  localStorage.setItem('orion.apiBase', base);
  localStorage.setItem('orion.apiBase.confirmed', base);
  localStorage.removeItem('orion.pairing');
  CONFIG.apiBase = base;
  CONFIG.destinationConfirmed = true;
  return base;
}

function newKeyMaterial() {
  return `${Date.now().toString(36)}-${crypto.getRandomValues(new Uint32Array(2))[0].toString(36)}${crypto.getRandomValues(new Uint32Array(1))[0].toString(36)}`;
}
export function deviceInstanceId() {
  const key = 'orion.device-instance';
  const previous = localStorage.getItem(key);
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(previous || '')) return previous;
  if (previous && !localStorage.getItem(key + '.legacy')) localStorage.setItem(key + '.legacy', previous);
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = [...bytes].map(b => b.toString(16).padStart(2, '0')).join('');
  const id = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  localStorage.setItem(key, id);
  if (localStorage.getItem(key) !== id) throw new Error('No se pudo conservar la identidad del dispositivo. No se ha enviado ninguna solicitud.');
  return id;
}

// ── Clave ECDSA P-256 del dispositivo (contrato pairing v2, no exportable).
let keyPairPromise = null;
export function deviceKeyPair() {
  if (nativeSecurity) return Promise.resolve({ privateKey: { orionNative: true } });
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
  if (nativeSecurity) return nativeSecurity.publicKey;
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
  if (nativeSecurity) return nativeSecurity.sign(nonceText);
  // WebCrypto ECDSA P-256 ya produce raw IEEE-P1363 (r||s, 64 bytes) — exactamente
  // el formato que el servidor verifica con dsaEncoding:"ieee-p1363". NO convertir:
  // cualquier transformación DER corrompe la firma (defecto detectado por TANGO).
  const data = new TextEncoder().encode(nonceText);
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, privateKey, data);
  const raw = new Uint8Array(sig);
  if (raw.length !== 64) throw new Error('formato de firma inesperado');
  return b64encode(raw);
}
function b64encode(bytes) {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

// ── Transporte autenticado de solo lectura.
// Capacidad CORS del destino: si el gateway desplegado no incluye
// X-Orion-Contract en Access-Control-Allow-Headers, el preflight del WebView
// rechaza la petición antes de llegar al servidor ("Sin conexión"). La
// compatibilidad se detecta con una lectura inocua ANTES de cualquier POST:
// jamás se reenvía un POST tras un fallo de transporte, porque la primera
// petición pudo llegar al servidor y perder solo su respuesta (doble canje).
// null = capacidad desconocida; true/false = detectada.
let contractHeaderOk = null;
async function orionFetch(path, init, timeoutMs) {
  const attempt = async (withContract, override = null) => {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const headers = { ...(override?.headers ?? init.headers) };
      if (withContract) headers['X-Orion-Contract'] = 'v1';
      return await fetch(CONFIG.apiBase + path, { ...(override ?? init), headers, redirect: 'error', signal: ctrl.signal });
    } finally { clearTimeout(t); }
  };
  const isPost = (init.method || 'GET') === 'POST';
  if (isPost && contractHeaderOk === null) {
    // Sondeo inocuo: GET sin cuerpo sobre la misma ruta no tiene efectos en el
    // servidor (responderá 401/404/405) y revela si el origen admite la cabecera.
    try { await attempt(true, { headers: init.headers }); contractHeaderOk = true; }
    catch (e) { if (e?.name === 'AbortError') throw e; contractHeaderOk = false; }
  }
  if (isPost) return attempt(contractHeaderOk !== false);
  if (contractHeaderOk !== false) {
    try { return await attempt(true); }
    catch (e) {
      if (e?.name === 'AbortError') throw e;
      contractHeaderOk = false;
      try { return await attempt(false); }
      catch (e2) { contractHeaderOk = null; throw e2; } // caída de transporte real: capacidad de nuevo desconocida
    }
  }
  return attempt(false);
}

export async function apiGet(path, { timeoutMs = 12000 } = {}) {
  if (nativeSecurity?.locked) return { state: 'locked', status: 0, data: null };
  if (!CONFIG.destinationConfirmed) return { state: 'destination', status: 0, data: null };
  const s = session.get();
  if (s?.token && (s.apiBase || (native ? DEFAULT_API : '/api')) !== CONFIG.apiBase) return { state: 'destination', status: 0, data: null };
  try {
    const res = await orionFetch(path, {
      headers: {
        'Accept': 'application/json',
        ...(s?.token ? { 'Authorization': `Bearer ${s.token}` } : {}),
      },
    }, timeoutMs);
    let data = null;
    try { data = await res.json(); } catch { }
    if (res.status === 401) return { state: 'auth', status: 401, data: null };
    if (res.status === 403) return { state: data?.error === 'route_not_allowed' ? 'unavailable' : 'forbidden', status: 403, data };
    if (!res.ok) return { state: 'error', status: res.status, data };
    return { state: 'ok', status: res.status, data };
  } catch (e) {
    return { state: e?.name === 'AbortError' ? 'timeout' : 'unreachable', status: 0, data: null };
  }
}

// Mutaciones auxiliares NO financieras: únicamente pairing, sesión, registro de dispositivo y avisos.
export async function apiPost(path, body, { timeoutMs = 12000 } = {}) {
  if (nativeSecurity?.locked) return { state: 'locked', status: 0, data: null };
  if (!CONFIG.destinationConfirmed) return { state: 'destination', status: 0, data: null };
  const s = session.get();
  if (s?.token && (s.apiBase || (native ? DEFAULT_API : '/api')) !== CONFIG.apiBase) return { state: 'destination', status: 0, data: null };
  try {
    const res = await orionFetch(path, {
      method: 'POST',
      headers: {
        'Accept': 'application/json', 'Content-Type': 'application/json',
        ...(s?.csrf ? { 'X-CSRF-Token': s.csrf } : {}),
        ...(s?.token ? { 'Authorization': `Bearer ${s.token}` } : {}),
      },
      body: JSON.stringify(body ?? {}),
    }, timeoutMs);
    let data = null;
    try { data = await res.json(); } catch { }
    return { state: res.ok ? 'ok' : 'error', status: res.status, data };
  } catch (e) {
    return { state: e?.name === 'AbortError' ? 'timeout' : 'unreachable', status: 0, data: null };
  }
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
