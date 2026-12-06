import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createReadOnlyServer } from '../../nexa-v2/bff/read-only-server.mjs';

const storage = new Map();
globalThis.location = { search: '?api=https://untrusted.invalid/api', protocol: 'https:', href: 'https://orion.synthetic/' };
globalThis.window = { Capacitor: undefined };
globalThis.localStorage = {
  getItem: k => storage.get(k) ?? null,
  setItem: (k, value) => storage.set(k, String(value)),
  removeItem: k => storage.delete(k),
};
const core = await import('../web/js/core.js');
const pairing = await import('../web/js/pair.js');
const fetchHttp = globalThis.fetch;

const syntheticCode = 'ORION-HTTP-SYNTHETIC';
const personal = { hash: crypto.createHash('sha256').update(syntheticCode).digest('hex'), roles: ['read', 'fisco:read'] };

test('cliente ORIÓN real: ID antiguo migra sin perder clave, HTTP completo, renovación y desvinculación', async t => {
  assert.equal(core.CONFIG.apiBase, '/api', '?api no puede cambiar el servidor de confianza');
  storage.set('orion.device-instance', 'old-orion-not-uuid');
  storage.set('orion.local-preference', 'preserved');
  await core.deviceKeyPair();
  const originalKey = storage.get('orion.deviceKey');
  const dir = await mkdtemp(path.join(os.tmpdir(), 'orion-client-http-'));
  const file = path.join(dir, 'devices.json');
  await writeFile(file, JSON.stringify({ version: 1, devices: {}, personal }), { mode: 0o600 });
  const gate = await createReadOnlyServer({ upstream: 'http://127.0.0.1:3020', stateDir: dir,
    fetchImpl: async () => Response.json({ cycles: [] }) });
  const server = await new Promise(resolve => {
    const running = gate.app.listen(0, '127.0.0.1', () => resolve(running));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const destination = 'https://orion.synthetic/api';
  const calls = [];
  globalThis.fetch = async (url, options) => {
    assert.equal(options.redirect, 'error');
    assert.equal(options.headers['X-Orion-Contract'], 'v1');
    assert.ok(String(url).startsWith(destination + '/'));
    calls.push({ path: String(url).slice(destination.length), headers: options.headers });
    return fetchHttp(base + '/api' + String(url).slice(destination.length), options);
  };
  t.after(async () => {
    globalThis.fetch = fetchHttp;
    await new Promise((resolve, reject) => server.close(e => e ? reject(e) : resolve()));
    await rm(dir, { recursive: true, force: true });
  });
  const unconfirmed = await pairing.pairWithPersonalCode(destination, syntheticCode);
  assert.equal(unconfirmed.ok, false);
  assert.equal(calls.length, 0);
  const result = await pairing.pairWithPersonalCode(destination, ` ${syntheticCode.toLowerCase()} `, { confirmServerChange: true });
  assert.deepEqual(result, { ok: true });
  const id = core.deviceInstanceId();
  assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(core.deviceInstanceId(), id);
  assert.equal(storage.get('orion.device-instance.legacy'), 'old-orion-not-uuid');
  assert.equal(storage.get('orion.deviceKey'), originalKey);
  assert.equal(storage.get('orion.local-preference'), 'preserved');
  assert.ok(!JSON.stringify([...storage]).includes(syntheticCode));
  assert.equal((await core.apiGet('/v2/auth/session')).data.deviceId, id);
  assert.equal((await core.apiGet('/orion/v1/idca/cycles')).state, 'ok');
  assert.equal((await pairing.pairWithPersonalCode(destination, syntheticCode)).ok, true);
  core.session.clear();
  const transport = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    const response = await transport(url, options);
    if (String(url).endsWith('/v2/pair/redeem')) throw new TypeError('synthetic response lost after durable registration');
    return response;
  };
  assert.equal((await pairing.pairWithPersonalCode(destination, syntheticCode)).ok, false);
  assert.equal(core.session.get(), null);
  globalThis.fetch = transport;
  assert.equal(await pairing.refreshSessionIfNeeded(), true);
  assert.equal(core.session.get().deviceId, id);
  assert.equal(storage.get('orion.pairing'), undefined);
  const current = core.session.get();
  core.session.set({ ...current, expiresAt: Date.now() - 1000 });
  assert.equal(await pairing.refreshSessionIfNeeded(), true);
  assert.equal(core.session.get().deviceId, id);
  assert.notEqual(core.session.get().token, current.token);
  const count = calls.length;
  core.CONFIG.apiBase = 'https://untrusted.invalid/api';
  assert.equal((await core.apiGet('/orion/v1/idca/cycles')).state, 'destination');
  assert.equal((await core.apiPost('/v2/session/challenge', { deviceId: id })).state, 'destination');
  assert.equal(calls.length, count);
  core.CONFIG.apiBase = destination;
  assert.equal((await pairing.unpair()).ok, true);
  assert.equal(core.session.get(), null);
  assert.equal(gate.devices.get(id).revoked, true);
  assert.equal(storage.get('orion.deviceKey'), originalKey);
  assert.equal(storage.get('orion.device-instance'), id);
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')).personal, personal);
});

test('identidad sin almacenamiento durable falla antes del canje, sin fallback compartido', async () => {
  const get = localStorage.getItem, set = localStorage.setItem;
  localStorage.getItem = k => k === 'orion.device-instance' ? null : get(k);
  localStorage.setItem = (k, v) => { if (k !== 'orion.device-instance') set(k, v); };
  try { assert.throws(() => core.deviceInstanceId(), /identidad del dispositivo/); }
  finally { localStorage.getItem = get; localStorage.setItem = set; }
});
