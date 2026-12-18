// Tests del cliente ORIÓN — contratos, formato honesto, deduplicación de avisos.
// Ejecuta con: node --test tests/orion-client.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';

// Shim mínimo de plataforma navegador para importar los módulos en Node.
globalThis.location = { search: '', protocol: 'https:', href: 'https://test/' };
globalThis.window = { Capacitor: undefined };
const __store = new Map();
globalThis.localStorage = {
  getItem: (k) => __store.get(k) ?? null,
  setItem: (k, v) => __store.set(k, String(v)),
  removeItem: (k) => __store.delete(k),
};

// ── formato honesto: nunca null/undefined/NaN en pantalla
const core = await import('../web/js/core.js').catch(() => null);

test('módulos del cliente existen y exportan lo esperado', async () => {
  assert.ok(core, 'core.js debe importarse');
  assert.equal(typeof core.fmtUsd, 'function');
  assert.equal(typeof core.validateApiBase, 'function');
  const data = await import('../web/js/data.js');
  assert.equal(typeof data.normCycle, 'function');
  assert.equal(typeof data.normCandle, 'function');
  const notif = await import('../web/js/notifications.js');
  assert.equal(typeof notif.upsertNotice, 'function');
});

test('fmtUsd jamás devuelve null/undefined/NaN en texto', () => {
  assert.equal(core.fmtUsd(null), '—');
  assert.equal(core.fmtUsd(undefined), '—');
  assert.equal(core.fmtUsd(NaN), '—');
  assert.equal(core.fmtUsd('abc'), '—');
  const v = core.fmtUsd(1234.5);
  assert.ok(v.includes('1') && v.includes('3'), 'debe formatear el número');
  assert.ok(!v.includes('null') && !v.includes('NaN') && !v.includes('undefined'));
});

test('validateApiBase exige HTTPS terminado en /api', () => {
  assert.equal(core.validateApiBase('https://example.com/api'), 'https://example.com/api');
  assert.equal(core.validateApiBase('https://example.com/api/'), 'https://example.com/api');
  assert.throws(() => core.validateApiBase('http://example.com/api'), /HTTPS/);
  assert.throws(() => core.validateApiBase('https://example.com/otra'), /api/);
  assert.throws(() => core.validateApiBase('no-es-url'), /dirección/);
  assert.throws(() => core.validateApiBase('https://user:pass@example.com/api'));
});

test('normCycle: lo ausente queda ausente, jamás inventado', async () => {
  const { normCycle } = await import('../web/js/data.js');
  const c = normCycle({ id: 5, pair: 'BTC/USD', status: 'active' });
  assert.equal(c.id, 5);
  assert.equal(c.capitalUsedUsd, null);
  assert.equal(c.avgEntryPrice, null);
  assert.equal(normCycle(null), null);
  assert.equal(normCycle('garbage'), null);
});

test('normObservation conserva evidencia coherente y rechaza extremos inventados', async () => {
  const { normObservation } = await import('../web/js/data.js');
  const valid = {
    pnlUsd: 4, pnlPct: 4, price: 104, quantity: 1, costBasisUsd: 100,
    observedAt: '2026-12-02T10:00:00Z', source: 'engine_price_sample',
    qualityStatus: 'sampled', basis: 'remaining_open_position_gross_estimate',
  };
  const observation = normObservation(valid);
  assert.equal(observation.pnlUsd, 4);
  assert.equal(observation.pnlPct, 4);
  assert.equal(observation.source, 'engine_price_sample');
  assert.equal(observation.qualityStatus, 'sampled');
  assert.equal(observation.basis, valid.basis);
  for (const patch of [
    { price: 0 }, { price: -1 }, { pnlUsd: 8 }, { pnlPct: 8 },
    { pnlUsd: NaN }, { quantity: Infinity }, { costBasisUsd: 0 },
    { observedAt: 'invalid' }, { observedAt: -1 }, { observedAt: '' },
    { observedAt: true }, { quantity: true }, { price: [104] },
  ]) {
    assert.equal(normObservation({ ...valid, ...patch }), null, JSON.stringify(patch));
  }
  assert.equal(normObservation({ ...valid, pnlUsd: 4.00004, pnlPct: 4.00004 }).pnlUsd, 4.00004);
  assert.equal(normObservation(null), null);
});

test('normCandle: valida OHLC coherente, rechaza corruptas', async () => {
  const { normCandle } = await import('../web/js/data.js');
  const good = normCandle({ t: '2026-11-28T10:00:00Z', o: 100, h: 110, l: 95, c: 105, v: 12 });
  assert.ok(good);
  assert.equal(good.c, 105);
  assert.equal(normCandle({ t: '2026-11-28T10:00:00Z', o: 100, h: 90, l: 95, c: 105 }), null, 'high < low es corrupto');
  assert.equal(normCandle({ o: 100, h: 110, l: 95, c: 105 }), null, 'sin timestamp');
  assert.equal(normCandle({ t: '2026-11-28T10:00:00Z', o: 100, h: 110, l: 95, c: NaN }), null);
});

test('deduplicación de avisos: mismo eventKey jamás duplica', async () => {
  const { upsertNotice, visibleNotices, dismiss } = await import('../web/js/notifications.js');
  const store = new Map();
  globalThis.localStorage = {
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  };
  const n = { eventKey: 'test:k1', kind: 'apertura', title: 't', ts: new Date().toISOString() };
  assert.equal(upsertNotice(n), true);
  assert.equal(upsertNotice(n), false, 'duplicado exacto no inserta');
  assert.equal(upsertNotice({ ...n }), false, 'duplicado copia no inserta');
  assert.equal(visibleNotices().length, 1);
});

test('vigencia: oportunidad caduca, fiscal no caduca', async () => {
  const { upsertNotice, visibleNotices } = await import('../web/js/notifications.js');
  const store = new Map();
  globalThis.localStorage = {
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  };
  const old = new Date(Date.now() - 13 * 3600e3).toISOString();
  upsertNotice({ eventKey: 'op:old', kind: 'oportunidad', title: 'x', ts: old });
  upsertNotice({ eventKey: 'fi:old', kind: 'fiscal', title: 'x', ts: old });
  const visible = visibleNotices();
  assert.equal(visible.find(n => n.eventKey === 'op:old'), undefined, 'oportunidad de hace 13 h caducada');
  assert.ok(visible.find(n => n.eventKey === 'fi:old'), 'fiscal permanece');
});

test('avisos descartados no vuelven a aparecer', async () => {
  const { upsertNotice, visibleNotices, dismiss } = await import('../web/js/notifications.js');
  const store = new Map();
  globalThis.localStorage = {
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  };
  upsertNotice({ eventKey: 'k:dismiss', kind: 'cierre', title: 'x', ts: new Date().toISOString() });
  assert.equal(visibleNotices().length, 1);
  dismiss('k:dismiss');
  assert.equal(visibleNotices().length, 0);
  // y si el evento vuelve a llegar del servidor, sigue descartado
  upsertNotice({ eventKey: 'k:dismiss', kind: 'cierre', title: 'x', ts: new Date().toISOString() });
  assert.equal(visibleNotices().length, 0);
});
