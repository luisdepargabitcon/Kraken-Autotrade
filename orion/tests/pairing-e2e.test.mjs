// E2E criptográfico del contrato de vinculación: la firma producida por el cliente
// ORIÓN (WebCrypto) debe verificar con el algoritmo exacto del servidor auth v2
// (Node cryptoVerify sha256 ieee-p1363 sobre UTF-8 del nonce). Si esta prueba falla,
// la vinculación real jamás funcionaría — es el defecto que TANGO detectó por análisis.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, verify as cryptoVerify, createPublicKey, sign as cryptoSign } from 'node:crypto';

globalThis.location = { search: '', protocol: 'https:', href: 'https://test/' };
globalThis.window = { Capacitor: undefined };
const store = new Map();
globalThis.localStorage = {
  getItem: (k) => store.get(k) ?? null,
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
};

test('firma WebCrypto del cliente verifica con el algoritmo del servidor', async () => {
  const core = await import('../web/js/core.js');
  // clave del dispositivo generada por el cliente
  const pair = await core.deviceKeyPair();
  const spkiB64 = await core.devicePublicKeySpkiB64();

  // el servidor crea un nonce hex de 32 bytes (contrato real)
  const nonce = 'a1b2c3d4e5f6071829304a5b6c7d8e9f0123456789abcdef0123456789abcdef';

  // el cliente firma el nonce
  const signatureB64 = await core.signChallenge(pair.privateKey, nonce);

  // verificación exactamente como lo hace authV2Service.verifyDeviceSignature
  const serverKey = createPublicKey({ key: Buffer.from(spkiB64, 'base64'), format: 'der', type: 'spki' });
  const ok = cryptoVerify(
    'sha256',
    Buffer.from(nonce, 'utf8'),
    { key: serverKey, dsaEncoding: 'ieee-p1363' },
    Buffer.from(signatureB64, 'base64'),
  );
  assert.equal(ok, true, 'la firma del cliente debe verificar en el servidor');
});

test('la firma tiene exactamente 64 bytes raw (ieee-p1363), no DER', async () => {
  const core = await import('../web/js/core.js');
  const pair = await core.deviceKeyPair();
  const sig = await core.signChallenge(pair.privateKey, 'nonce');
  const raw = Buffer.from(sig, 'base64');
  assert.equal(raw.length, 64, 'raw r||s = 64 bytes; DER sería 70-72');
  assert.equal(await crypto.subtle.verify(
    { name: 'ECDSA', hash: 'SHA-256' }, pair.publicKey, raw, new TextEncoder().encode('nonce'),
  ), true);
});

test('firma inválida (nonce distinto) es rechazada', async () => {
  const core = await import('../web/js/core.js');
  const pair = await core.deviceKeyPair();
  const spkiB64 = await core.devicePublicKeySpkiB64();
  const sig = await core.signChallenge(pair.privateKey, 'nonce-correcto');
  const serverKey = createPublicKey({ key: Buffer.from(spkiB64, 'base64'), format: 'der', type: 'spki' });
  const ok = cryptoVerify(
    'sha256',
    Buffer.from('nonce-INCORRECTO', 'utf8'),
    { key: serverKey, dsaEncoding: 'ieee-p1363' },
    Buffer.from(sig, 'base64'),
  );
  assert.equal(ok, false);
});

test('compatibilidad cruzada: firma Node del servidor verifica en WebCrypto del cliente', async () => {
  // El flujo inverso no se usa en producción, pero valida la interoperabilidad del formato.
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const nonce = 'deadbeef'.repeat(8);
  const sigNode = cryptoSign('sha256', Buffer.from(nonce, 'utf8'), { key: privateKey, dsaEncoding: 'ieee-p1363' });
  assert.equal(sigNode.length, 64, 'Node ieee-p1363 también produce 64 bytes raw');
  const spkiDer = publicKey.export({ format: 'der', type: 'spki' });
  const webKey = await crypto.subtle.importKey('spki', spkiDer, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  const ok = await crypto.subtle.verify(
    { name: 'ECDSA', hash: 'SHA-256' }, webKey, sigNode, new TextEncoder().encode(nonce),
  );
  assert.equal(ok, true, 'raw 64 bytes es interoperable Node↔WebCrypto');
});
