// Reproducción del fallo Pixel 9: el gateway desplegado no admite
// X-Orion-Contract en CORS → preflight rechazado → "Sin conexión".
// El cliente debe reintentar sin la cabecera y recordar la capacidad.
import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.location = { search: '', protocol: 'https:', href: 'https://test/' };
globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
globalThis.window = {};

function corsGate(calls) {
  // Simula WebView: rechaza como TypeError si la petición lleva X-Orion-Contract.
  return async (url, init) => {
    calls.push({ url, headers: init?.headers || {} });
    if (init?.headers?.['X-Orion-Contract']) throw new TypeError('Failed to fetch');
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
}

test('gateway sin X-Orion-Contract en CORS: reintento sin cabecera y capacidad recordada', async () => {
  const calls = [];
  globalThis.fetch = corsGate(calls);
  const { apiGet, apiPost } = await import('../web/js/core.js?cors-fallback');
  const r1 = await apiGet('/orion/notifications');
  assert.equal(r1.state, 'ok');
  assert.equal(calls.length, 2, 'intento con cabecera + reintento sin cabecera');
  assert.equal(calls[0].headers['X-Orion-Contract'], 'v1');
  assert.equal(calls[1].headers['X-Orion-Contract'], undefined);
  const r2 = await apiPost('/orion/push/subscribe', { subscription: { endpoint: 'x' } });
  assert.equal(r2.state, 'ok');
  assert.equal(calls.length, 3, 'segunda petición ya va directamente sin cabecera');
  assert.equal(calls[2].headers['X-Orion-Contract'], undefined);
});

test('gateway compatible: la cabecera se sigue enviando y no hay reintento', async () => {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push(init?.headers || {});
    return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  const { apiGet } = await import('../web/js/core.js?cors-ok');
  const r = await apiGet('/orion/notifications');
  assert.equal(r.state, 'ok');
  assert.equal(calls.length, 1);
  assert.equal(calls[0]['X-Orion-Contract'], 'v1');
});
