// ORION avisos — centro local persistente, deduplicación, vigencia y push.
// Solo lectura de operaciones: ningún aviso propone ni ejecuta operaciones.
import { apiPost, session } from './core.js';

const KEY = 'orion.notices.v1';
const DISMISS_KEY = 'orion.notices.dismissed';

export const VALIDITY_MS = {
  apertura: 7 * 24 * 3600e3,
  cierre: 30 * 24 * 3600e3,
  oportunidad: 12 * 3600e3,
  fiscal: 0, // permanente hasta descarte explícito
};

export function loadNotices() {
  try { return JSON.parse(localStorage.getItem(KEY) || '[]'); } catch { return []; }
}
function saveNotices(list) {
  try { localStorage.setItem(KEY, JSON.stringify(list.slice(-200))); } catch { }
}
export function loadDismissed() {
  try { return new Set(JSON.parse(localStorage.getItem(DISMISS_KEY) || '[]')); } catch { return new Set(); }
}
function saveDismissed(set) {
  try { localStorage.setItem(DISMISS_KEY, JSON.stringify([...set].slice(-500))); } catch { }
}

// Upsert deduplicado por eventKey: llegadas duplicadas no duplican aviso.
export function upsertNotice(notice) {
  if (!notice || !notice.eventKey || !notice.kind) return false;
  const list = loadNotices();
  const i = list.findIndex(n => n.eventKey === notice.eventKey);
  if (i >= 0) {
    // Duplicado: conservar el más completo (estado posterior gana), sin duplicar.
    const prev = list[i];
    if ((notice.seq ?? 0) <= (prev.seq ?? 0) && JSON.stringify(notice) === JSON.stringify(prev)) return false;
    list[i] = { ...prev, ...notice };
    saveNotices(list);
    return true;
  }
  list.push(notice);
  saveNotices(list);
  return true;
}

// Instante del aviso: el servidor expone createdAt (única fuente de verdad);
// se acepta ts solo por compatibilidad con avisos antiguos ya almacenados.
export function noticeTs(n) {
  return n?.createdAt || n?.ts || null;
}

export function noticeVisible(n) {
  if (!n) return false;
  const dismissed = loadDismissed();
  if (dismissed.has(n.eventKey)) return false;
  // Vigencia: el servidor envía expiresAt calculado; si está presente manda él.
  if (n.expiresAt) {
    const exp = Date.parse(n.expiresAt);
    if (!isNaN(exp) && Date.now() > exp) return false;
    return true;
  }
  const ttl = VALIDITY_MS[n.kind];
  if (ttl > 0) {
    const t = Date.parse(noticeTs(n) || '');
    if (!isNaN(t) && Date.now() - t > ttl) return false;
  }
  return true;
}

export function visibleNotices() {
  return loadNotices().filter(noticeVisible).sort((a, b) => Date.parse(noticeTs(b) || 0) - Date.parse(noticeTs(a) || 0));
}
export function unreadCount() {
  return visibleNotices().filter(n => !n.read).length;
}
export function markAllRead() {
  const list = loadNotices();
  list.forEach(n => { if (noticeVisible(n)) n.read = true; });
  saveNotices(list);
}
export function dismiss(eventKey) {
  const d = loadDismissed();
  d.add(eventKey);
  saveDismissed(d);
}
export function clearAll() {
  const d = loadDismissed();
  visibleNotices().forEach(n => d.add(n.eventKey));
  saveDismissed(d);
}

// ── Push con la app cerrada: Web Push en navegador; canal nativo en Android vía Capacitor.
export async function ensurePushPermission() {
  try {
    if (!('Notification' in window)) return 'unsupported';
    if (Notification.permission === 'granted') return 'granted';
    if (Notification.permission === 'denied') return 'denied';
    return await Notification.requestPermission();
  } catch { return 'unsupported'; }
}

// Registro de suscripción push en backend (duradero, asociado al dispositivo vinculado).
export async function registerPushSubscription() {
  const s = session.get();
  if (!s?.token) return { ok: false, reason: 'sin sesión' };
  try {
    if (!('serviceWorker' in navigator) || !('PushManager' in window)) return { ok: false, reason: 'push no soportado en esta plataforma' };
    const reg = await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    if (!sub) {
      const keyRes = await apiPost('/orion/push/vapid-key', {});
      const vapid = keyRes?.data?.publicKey;
      if (!vapid) return { ok: false, reason: 'clave VAPID no disponible' };
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlB64ToUint8Array(vapid),
      });
    }
    const payload = sub.toJSON();
    const r = await apiPost('/orion/push/subscribe', { subscription: payload, platform: platformTag() });
    return r.state === 'ok' ? { ok: true } : { ok: false, reason: `servidor ${r.status}` };
  } catch (e) {
    return { ok: false, reason: String(e?.message || e) };
  }
}
export async function unregisterPush() {
  try {
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    if (sub) {
      await apiPost('/orion/push/unsubscribe', { endpoint: sub.endpoint });
      await sub.unsubscribe();
    }
    return { ok: true };
  } catch (e) { return { ok: false, reason: String(e?.message || e) }; }
}
function platformTag() {
  return window.Capacitor?.isNativePlatform?.() ? 'android-capacitor' : 'web';
}
function urlB64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - base64String.length % 4) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  return Uint8Array.from(raw, c => c.charCodeAt(0));
}

// Aviso inmediato en primer plano (Service Worker gestiona los push en segundo plano).
export function foregroundNotify(n) {
  try {
    if (!('Notification' in window) || Notification.permission !== 'granted') return;
    if (document.visibilityState === 'visible') return; // la UI ya lo muestra
    const reg = navigator.serviceWorker?.controller;
    const title = n.title || 'ORIÓN';
    const body = n.body || '';
    if (navigator.serviceWorker) {
      navigator.serviceWorker.ready.then(r => r.showNotification(title, {
        body, tag: n.eventKey, data: { eventKey: n.eventKey, kind: n.kind }, icon: '/icons/icon-192.png', badge: '/icons/icon-192.png',
      })).catch(() => { });
    } else {
      new Notification(title, { body, tag: n.eventKey });
    }
    void reg;
  } catch { }
}
