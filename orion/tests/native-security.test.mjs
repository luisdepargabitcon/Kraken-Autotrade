import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

const storage = new Map();
globalThis.localStorage = {
  getItem: key => storage.get(key) ?? null,
  setItem: (key, value) => storage.set(key, value),
  removeItem: key => storage.delete(key),
};
let plugin;
globalThis.window = { Capacitor: { isNativePlatform: () => true, registerPlugin: () => plugin } };

async function fixture({ mismatch = false, failWrite = false } = {}) {
  storage.clear();
  const pair = await crypto.webcrypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const jwk = await crypto.webcrypto.subtle.exportKey('jwk', pair.privateKey);
  const publicKey = Buffer.from(await crypto.webcrypto.subtle.exportKey('spki', pair.publicKey)).toString('base64');
  const legacy = JSON.stringify(jwk);
  const session = JSON.stringify({ token: 'synthetic-opaque-token-not-real', deviceId: crypto.randomUUID(), apiBase: 'https://orion.synthetic/api' });
  storage.set('orion.deviceKey', legacy);
  storage.set('orion.session', session);
  storage.set('orion.preference', 'preserved');
  let vault;
  plugin = {
    state: async () => ({ unlocked: true, hasPin: true }),
    ensureKey: async ({ legacy: imported }) => { assert.deepEqual(imported, jwk); return { nonExportable: true, publicKey: mismatch ? 'different-key' : publicKey }; },
    writeSession: async ({ value }) => { if (failWrite) throw new Error('synthetic storage failure'); vault = value; },
    readSession: async () => ({ value: vault }),
    clearSession: async () => { vault = null; },
    addListener: async () => {},
    sign: async ({ nonce }) => ({ signature: Buffer.from(await crypto.webcrypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, pair.privateKey, new TextEncoder().encode(nonce))).toString('base64') }),
  };
  const { nativeSecurity } = await import(`../web/js/native-security.js?test=${crypto.randomUUID()}`);
  return { nativeSecurity, legacy, session, pair };
}

test('migración Android verifica clave y sesión antes de retirar copias locales antiguas', async () => {
  const f = await fixture();
  await f.nativeSecurity.initialize();
  assert.equal(storage.get('orion.deviceKey'), undefined);
  assert.equal(storage.get('orion.session'), undefined);
  assert.equal(storage.get('orion.preference'), 'preserved');
  assert.deepEqual(f.nativeSecurity.session, JSON.parse(f.session));
  const nonce = 'ab'.repeat(32);
  const signature = await f.nativeSecurity.sign(nonce);
  assert.equal(Buffer.from(signature, 'base64').length, 64);
  assert.equal(await crypto.webcrypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, f.pair.publicKey, Buffer.from(signature, 'base64'), new TextEncoder().encode(nonce)), true);
  f.nativeSecurity.locked = true;
  await assert.rejects(f.nativeSecurity.sign(nonce), /Desbloquea/);
  await assert.rejects(f.nativeSecurity.saveSession({ token: 'not-persisted' }), /Desbloquea/);
});

test('clave nativa distinta conserva todos los datos de la instalación previa', async () => {
  const f = await fixture({ mismatch: true });
  await assert.rejects(f.nativeSecurity.initialize(), /no coincide/);
  assert.equal(storage.get('orion.deviceKey'), f.legacy);
  assert.equal(storage.get('orion.session'), f.session);
});

test('fallo de persistencia durante migración conserva clave y sesión previas para recuperar', async () => {
  const f = await fixture({ failWrite: true });
  await assert.rejects(f.nativeSecurity.initialize(), /synthetic storage failure/);
  assert.equal(storage.get('orion.deviceKey'), f.legacy);
  assert.equal(storage.get('orion.session'), f.session);
});
