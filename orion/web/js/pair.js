// ORION pairing — vinculación mediante el contrato auth v2 auditado del backend:
//   POST /api/v2/pair/redeem      {code, deviceId, publicKey, platform, label}
//   POST /api/v2/session/challenge {deviceId}            → {nonce}
//   POST /api/v2/session/redeem    {deviceId, nonce, signature} → {token, csrf, roles, expiresAt}
// El código personal jamás se registra ni persiste: se usa una sola vez en memoria.
import { apiPost, session, deviceKeyPair, devicePublicKeySpkiB64, signChallenge, validateApiBase, CONFIG, deviceInstanceId } from './core.js';

export async function pairWithPersonalCode(serverUrl, personalCode) {
  const base = validateApiBase(serverUrl);
  CONFIG.apiBase = base;
  try { localStorage.setItem('orion.apiBase', base); } catch { }

  await deviceKeyPair();
  const publicKey = await devicePublicKeySpkiB64();
  const deviceId = deviceInstanceId();

  // 1) Canjear el código personal: registra el dispositivo con rol de lectura.
  const redeem = await apiPost('/v2/pair/redeem', {
    code: personalCode,
    deviceId,
    publicKey,
    platform: window.Capacitor?.isNativePlatform?.() ? 'android' : 'web',
    label: 'ORIÓN',
  });
  if (redeem.state !== 'ok' || !redeem.data?.ok) {
    return { ok: false, error: redeemError(redeem) };
  }
  // 2) Abrir sesión mediante firma de challenge.
  const sess = await openSession(deviceId);
  if (!sess.ok) return sess;
  return { ok: true };
}

export async function openSession(deviceId) {
  const ch = await apiPost('/v2/session/challenge', { deviceId });
  if (ch.state !== 'ok' || !ch.data?.nonce) {
    return { ok: false, error: 'No se pudo obtener el desafío de sesión del servidor.' };
  }
  const pair = await deviceKeyPair();
  const signature = await signChallenge(pair.privateKey, ch.data.nonce);
  const fin = await apiPost('/v2/session/redeem', { deviceId, nonce: ch.data.nonce, signature });
  if (fin.state !== 'ok' || !fin.data?.token) {
    return { ok: false, error: 'La firma del dispositivo no fue aceptada. Si el dispositivo fue revocado, vuelve a vincularlo.' };
  }
  session.set({
    token: fin.data.token,
    csrf: fin.data.csrf ?? null,
    roles: fin.data.roles ?? ['read'],
    expiresAt: fin.data.expiresAt ?? null,
    deviceId,
    pairedAt: new Date().toISOString(),
  });
  return { ok: true };
}
export async function refreshSessionIfNeeded() {
  const s = session.get();
  if (!s) return false;
  if (s.expiresAt) {
    const expMs = typeof s.expiresAt === 'number' ? s.expiresAt * (s.expiresAt < 1e12 ? 1000 : 1) : Date.parse(s.expiresAt);
    if (expMs - Date.now() > 60e3) return true;
  } else if (s.token) return true;
  const r = await openSession(s.deviceId);
  return r.ok;
}

export function unpair() {
  apiPost('/v2/auth/logout', {}).catch(() => { });
  session.clear();
}

function redeemError(res) {
  if (res?.state === 'unreachable') return 'Sin conexión con el servidor. Revisa la dirección y tu red.';
  if (res?.state === 'timeout') return 'El servidor no respondió a tiempo.';
  const err = res?.data?.error;
  if (err === 'invalid_or_expired_code') return 'Código personal no válido o ya utilizado en este intento. Verifica que lo introduces exactamente.';
  if (err === 'rate_limited') return 'Demasiados intentos. Espera unos minutos antes de volver a probar.';
  if (err === 'invalid_public_key' || err === 'device_and_key_required') return 'Error interno de clave del dispositivo. Borra los datos de la app y reintenta.';
  return `El servidor rechazó la vinculación (${err || res?.status || 'error desconocido'}).`;
}
