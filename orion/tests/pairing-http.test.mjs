import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createReadOnlyServer } from '../../nexa-v2/bff/read-only-server.mjs';

const syntheticCode = 'ORION-SYNTHETIC-PERMANENT';
const personal = { hash: crypto.createHash('sha256').update(syntheticCode).digest('hex'), roles: ['read', 'fisco:read'], createdAt: '2026-01-01T00:00:00.000Z', rotatedAt: null };
const post = (base, route, body, headers = {}) => fetch(base + route, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
const start = app => new Promise(resolve => {
  const server = app.listen(0, '127.0.0.1', () => resolve({ server, base: `http://127.0.0.1:${server.address().port}` }));
});
const stop = server => new Promise((resolve, reject) => server.close(e => e ? reject(e) : resolve()));

async function fixture(t, overrides = {}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'orion-pair-http-'));
  const file = path.join(dir, 'devices.json');
  await writeFile(file, JSON.stringify({ version: 1, devices: {}, personal }), { mode: 0o600 });
  const options = { upstream: 'http://127.0.0.1:3020', stateDir: dir,
    fetchImpl: async () => Response.json({ ok: true }), ...overrides };
  const gate = await createReadOnlyServer(options);
  let running = await start(gate.app);
  t.after(async () => { await stop(running.server); await rm(dir, { recursive: true, force: true }); });
  return { gate, file, get base() { return running.base; }, async restart() {
    await stop(running.server);
    const next = await createReadOnlyServer(options);
    running = await start(next.app);
    return next;
  } };
}

async function keyMaterial() {
  const pair = await crypto.webcrypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']);
  const publicKey = Buffer.from(await crypto.webcrypto.subtle.exportKey('spki', pair.publicKey)).toString('base64');
  return { pair, publicKey };
}
async function login(base, deviceId, pair) {
  const response = await post(base, '/api/v2/session/challenge', { deviceId });
  assert.equal(response.status, 200);
  const { nonce } = await response.json();
  const signature = Buffer.from(await crypto.webcrypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, pair.privateKey, new TextEncoder().encode(nonce))).toString('base64');
  const body = { deviceId, nonce, signature };
  const session = await post(base, '/api/v2/session/redeem', body);
  assert.equal(session.status, 200);
  return { ...await session.json(), body };
}

test('reproducción aislada: rechazo del código precede al rechazo del ID no UUID', async t => {
  const f = await fixture(t);
  const { publicKey } = await keyMaterial();
  const invalid = await post(f.base, '/api/v2/pair/redeem', { code: 'SYNTHETIC-WRONG', deviceId: 'old-orion-not-a-uuid', publicKey });
  assert.equal(invalid.status, 403);
  assert.equal((await invalid.json()).error, 'pair_code_invalid_or_expired');
  const next = await post(f.base, '/api/v2/pair/redeem', { code: syntheticCode, deviceId: 'old-orion-not-a-uuid', publicKey });
  assert.equal(next.status, 400);
  assert.equal((await next.json()).error, 'invalid_device');
  assert.deepEqual(JSON.parse(await readFile(f.file, 'utf8')).personal, personal);
});

test('registro personal existente: reintento idempotente, conflicto real de clave, firma y renovación tras reinicio', async t => {
  const f = await fixture(t);
  const { pair, publicKey } = await keyMaterial();
  const deviceId = crypto.randomUUID();
  const body = { code: syntheticCode.toLowerCase(), deviceId, publicKey, label: 'ORIÓN sintética' };
  assert.equal((await post(f.base, '/api/v2/pair/redeem', body)).status, 200);
  assert.equal((await post(f.base, '/api/v2/pair/redeem', body)).status, 200);
  const conflict = await post(f.base, '/api/v2/pair/redeem', { ...body, publicKey: (await keyMaterial()).publicKey });
  assert.equal(conflict.status, 409);
  assert.equal((await conflict.json()).error, 'device_key_conflict');
  const session = await login(f.base, deviceId, pair);
  const headers = { Authorization: `Bearer ${session.token}` };
  const auth = await fetch(f.base + '/api/v2/auth/session', { headers });
  assert.equal(auth.status, 200);
  assert.equal((await auth.json()).deviceId, deviceId);
  assert.equal((await post(f.base, '/api/v2/session/redeem', session.body)).status, 401);
  assert.equal((await fetch(f.base + '/api/orion/v1/idca/cycles', { headers })).status, 200);
  assert.equal((await fetch(f.base + '/api/orion/v1/fiscal/summary', { headers })).status, 200);
  await post(f.base, '/api/v2/auth/logout', {});
  await f.restart();
  assert.equal((await fetch(f.base + '/api/v2/auth/session', { headers })).status, 401);
  const renewed = await login(f.base, deviceId, pair);
  assert.notEqual(renewed.token, session.token);
  assert.deepEqual(JSON.parse(await readFile(f.file, 'utf8')).personal, personal);
});

test('gateway aplica fisco:read a contratos ORIÓN y nunca reenvía escrituras financieras', async t => {
  const calls = [];
  const f = await fixture(t, { fetchImpl: async (url, options) => { calls.push({ url: String(url), options }); return Response.json({ source: 'candidate' }); } });
  const { pair, publicKey } = await keyMaterial();
  const deviceId = crypto.randomUUID();
  assert.equal((await post(f.base, '/api/v2/pair/redeem', { code: syntheticCode, deviceId, publicKey })).status, 200);
  f.gate.devices.get(deviceId).roles = ['read'];
  const session = await login(f.base, deviceId, pair);
  const headers = { Authorization: `Bearer ${session.token}` };
  assert.equal((await fetch(f.base + '/api/orion/v1/fiscal/summary', { headers })).status, 403);
  assert.equal(calls.length, 0);
  for (const route of ['/api/orion/v1/idca/cycles', '/api/orion/v1/market/ticker/BTC%2FUSD']) {
    assert.equal((await fetch(f.base + route, { headers })).status, 200);
    assert.equal(calls.at(-1).options.headers.Authorization, headers.Authorization);
  }
  assert.equal((await fetch(f.base + '/api/orion/v1/idca/cycles', { method: 'POST', headers })).status, 405);
  assert.equal(calls.length, 2);
});
