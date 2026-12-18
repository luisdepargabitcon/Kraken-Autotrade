// ORION pairing — vinculación mediante el contrato auth v2 auditado del backend:
//   POST /api/v2/pair/redeem      {code, deviceId, publicKey, platform, label}
//   POST /api/v2/session/challenge {deviceId}            → {nonce}
//   POST /api/v2/session/redeem    {deviceId, nonce, signature} → {token, csrf, roles, expiresAt}
// El código personal jamás se registra ni persiste: se usa una sola vez en memoria.
import { apiPost, session, deviceKeyPair, devicePublicKeySpkiB64, signChallenge, changeApiBase, CONFIG, deviceInstanceId } from './core.js';

export async function pairWithPersonalCode(serverUrl, personalCode, { confirmServerChange = false } = {}) {
  let deviceId, publicKey;
  try {
    await changeApiBase(serverUrl, confirmServerChange);
    await deviceKeyPair();
    publicKey = await devicePublicKeySpkiB64();
    deviceId = deviceInstanceId();
    localStorage.setItem('orion.pairing', JSON.stringify({ deviceId, apiBase: CONFIG.apiBase }));
  } catch (e) { return { ok: false, error: String(e.message || e) }; }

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
  await session.set({
    token: fin.data.token,
    csrf: fin.data.csrf ?? null,
    roles: fin.data.roles ?? ['read'],
    expiresAt: fin.data.expiresAt ?? null,
    deviceId,
    pairedAt: new Date().toISOString(),
  });
  localStorage.removeItem('orion.pairing');
  return { ok: true };
}
export async function refreshSessionIfNeeded() {
  const s = session.get();
  if (!s) {
    try {
      const pending = JSON.parse(localStorage.getItem('orion.pairing') || 'null');
      if (pending?.deviceId && pending.apiBase === CONFIG.apiBase) return (await openSession(pending.deviceId)).ok;
    } catch { }
    return false;
  }
  if (s.expiresAt) {
    const expMs = typeof s.expiresAt === 'number' ? s.expiresAt * (s.expiresAt < 1e12 ? 1000 : 1) : Date.parse(s.expiresAt);
    if (expMs - Date.now() > 60e3) return true;
  } else if (s.token) return true;
  const r = await openSession(s.deviceId);
  return r.ok;
}

export async function unpair() {
  const result = await apiPost('/v2/auth/unpair', {});
  if (result.state !== 'ok' && result.status !== 401) return { ok: false, error: 'No se pudo confirmar la desvinculación en el servidor. Reintenta cuando haya conexión.' };
  await session.clear();
  localStorage.removeItem('orion.pairing');
  return { ok: true };
}

function redeemError(res) {
  if (res?.state === 'unreachable') return 'Sin conexión con el servidor. Revisa la dirección y tu red.';
  if (res?.state === 'timeout') return 'El servidor no respondió a tiempo.';
  const err = res?.data?.error;
  if (err === 'invalid_or_expired_code' || err === 'pair_code_invalid_or_expired') return 'La autoridad del servidor no ha aceptado el código presentado. Tu código personal permanente no se consume al utilizarlo. Comprueba el destino y la escritura; no borres los datos de la aplicación.';
  if (err === 'rate_limited' || err === 'too_many_requests') return 'Demasiados intentos. Espera unos minutos antes de volver a probar.';
  if (err === 'device_key_conflict') return 'El servidor ya conoce este identificador con otra clave. Se conserva tu instalación; hace falta revisar el vínculo existente.';
  if (err === 'pairing_authority_unavailable') return 'La autoridad de vinculación no está disponible. El código no se ha consumido. Reintenta más tarde.';
  if (err === 'invalid_public_key' || err === 'device_and_key_required' || err === 'invalid_device') return 'El servidor no acepta la identidad de esta instalación. Conserva sus datos para revisar la compatibilidad del vínculo.';
  return `El servidor rechazó la vinculación (${err || res?.status || 'error desconocido'}).`;
}
