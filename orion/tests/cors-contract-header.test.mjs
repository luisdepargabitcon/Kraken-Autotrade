// Reproducción del fallo Pixel 9: el gateway desplegado no admite
// X-Orion-Contract en CORS → preflight rechazado → "Sin conexión".
// Regla: compatibilidad detectada con lectura inocua ANTES del POST;
// jamás se reenvía un POST tras fallo de transporte (riesgo de doble efecto).
import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.location = { search: '', protocol: 'https:', href: 'https://test/' };
globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
globalThis.window = {};

const okRes = () => new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
function corsGate(calls) {
  // Simula WebView: rechaza como TypeError si la petición lleva X-Orion-Contract.
  return async (url, init) => {
    calls.push({ method: init?.method || 'GET', headers: init?.headers || {} });
    if (init?.headers?.['X-Orion-Contract']) throw new TypeError('Failed to fetch');
    return okRes();
  };
}

test('POST contra gateway sin la cabecera en CORS: sondeo inocuo y POST directo sin cabecera', async () => {
  const calls = [];
  globalThis.fetch = corsGate(calls);
  const { apiPost } = await import('../web/js/core.js?cors-post');
  const r = await apiPost('/orion/push/subscribe', { subscription: { endpoint: 'x' } });
  assert.equal(r.state, 'ok');
  assert.equal(calls.length, 2, 'sondeo GET + POST real, sin reenvío del POST');
  assert.equal(calls[0].method, 'GET');
  assert.equal(calls[0].headers['X-Orion-Contract'], 'v1');
  assert.equal(calls[1].method, 'POST');
  assert.equal(calls[1].headers['X-Orion-Contract'], undefined);
});

test('GET contra gateway sin la cabecera en CORS: reintento sin cabecera y capacidad recordada', async () => {
  const calls = [];
  globalThis.fetch = corsGate(calls);
  const { apiGet } = await import('../web/js/core.js?cors-get');
  assert.equal((await apiGet('/orion/notifications')).state, 'ok');
  assert.equal(calls.length, 2);
  assert.equal(calls[0].headers['X-Orion-Contract'], 'v1');
  assert.equal(calls[1].headers['X-Orion-Contract'], undefined);
});

test('POST con respuesta perdida tras llegar al servidor: NUNCA se reenvía', async () => {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push(init?.method || 'GET');
    if ((init?.method || 'GET') === 'POST') throw new TypeError('response lost after server processed it');
    return okRes(); // sondeo GET siempre alcanzable
  };
  const { apiPost } = await import('../web/js/core.js?cors-lost');
  const r = await apiPost('/v2/pair/redeem', { code: 'x' });
  assert.equal(r.state, 'unreachable');
  assert.deepEqual(calls, ['GET', 'POST'], 'un solo POST: el sondeo no cuenta como reenvío');
});

test('403 route_not_allowed se distingue de forbidden: estado unavailable, no "sin permiso"', async () => {
  globalThis.fetch = async (url, init) => {
    if (url.includes('route-not-allowed')) return new Response('{"error":"route_not_allowed"}', { status: 403, headers: { 'Content-Type': 'application/json' } });
    return new Response('{"error":"fisco_read_permission_required"}', { status: 403, headers: { 'Content-Type': 'application/json' } });
  };
  const { apiGet } = await import('../web/js/core.js?route-not-allowed');
  const r = await apiGet('/orion/v1/route-not-allowed');
  assert.equal(r.state, 'unavailable');
  assert.equal(r.data.error, 'route_not_allowed');
  const f = await apiGet('/orion/v1/fiscal/summary');
  assert.equal(f.state, 'forbidden');
});

test('gateway compatible: la cabecera se sigue enviando en GET y POST', async () => {
  const calls = [];
  globalThis.fetch = async (url, init) => { calls.push(init?.headers || {}); return okRes(); };
  const { apiGet, apiPost } = await import('../web/js/core.js?cors-ok');
  assert.equal((await apiGet('/orion/notifications')).state, 'ok');
  assert.equal(calls.length, 1);
  assert.equal(calls[0]['X-Orion-Contract'], 'v1');
  assert.equal((await apiPost('/orion/push/subscribe', {})).state, 'ok');
  assert.equal(calls.length, 3, 'sondeo + POST');
  assert.equal(calls[1]['X-Orion-Contract'], 'v1');
  assert.equal(calls[2]['X-Orion-Contract'], 'v1');
});
