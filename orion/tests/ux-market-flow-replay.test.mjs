// Reproduce, contra el renderizador REAL del cliente (app.js), las respuestas HTTP
// capturadas del recorrido real BFF→ruta (fixtures/market-flow-responses.json,
// generado por server/services/orion/__tests__/orionMarketContextFlow.test.ts).
// Archivo aparte: aísla el estado del arnés de ux-render.test.mjs (comparativa).
// Smoke test de renderizado UX — monta las cuatro pantallas con un shim de DOM
// y verifica: (1) no se rompe en runtime con datos reales ni con huecos, (2) el
// contenido sigue el diseño aprobado, (3) jamás aparecen null/NaN/undefined ni
// cifras de muestra del prototipo, (4) REAL y simulación se separan visualmente.
// Ejecuta con: node --test tests/ux-render.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';

// ── plataforma navegador simulada ───────────────────────────────────────────
const __store = new Map();
globalThis.localStorage = {
  getItem: (k) => __store.get(k) ?? null,
  setItem: (k, v) => __store.set(k, String(v)),
  removeItem: (k) => __store.delete(k),
};
const API = 'https://nexa-5-250-184-18.nip.io/api';
// Sesión válida y destino confirmado antes de importar los módulos.
__store.set('orion.apiBase', API);
__store.set('orion.apiBase.confirmed', API);
__store.set('orion.session', JSON.stringify({
  token: 'smoke-token', csrf: null, roles: ['read'],
  expiresAt: new Date(Date.now() + 3600e3).toISOString(),
  apiBase: API, deviceId: 'smoke-device', pairedAt: new Date().toISOString(),
}));

class El {
  constructor(sel) {
    this.sel = sel;
    this._html = '';
    this.dataset = {};
    this.style = {};
    this.hidden = false;
    this.disabled = false;
    this.value = '';
    this.textContent = '';
    this.listeners = {};
    const classes = new Set();
    this.classList = {
      add: (...c) => c.forEach(x => classes.add(x)),
      remove: (...c) => c.forEach(x => classes.delete(x)),
      toggle: (c, force) => { const on = force ?? !classes.has(c); on ? classes.add(c) : classes.delete(c); return on; },
      contains: (c) => classes.has(c),
    };
  }
  set innerHTML(v) { this._html = String(v); }
  get innerHTML() { return this._html; }
  addEventListener(t, f) { (this.listeners[t] ||= []).push(f); }
  removeEventListener() { }
  setAttribute() { }
  getAttribute() { return null; }
  querySelector(s) { return elementFor(this.sel + ' ' + s); }
  querySelectorAll(s) { return synthGroup(this.sel, s); }
  closest() { return null; }
  focus() { }
  getBoundingClientRect() { return { left: 0, width: 300 }; }
}
const registry = new Map();
function elementFor(sel) {
  if (!registry.has(sel)) registry.set(sel, new El(sel));
  return registry.get(sel);
}
// Grupos sintéticos persistentes: simulan los controles que app.js crea en el
// HTML renderizado para poder ejercitar las interacciones reales (clic → listener).
const SYNTH = {
  '#idca-tabs button': [{ tab: 'resumen' }, { tab: 'ciclos' }, { tab: 'actividad' }],
  '#idca-pairs button': [{ pair: 'BTC/USD' }, { pair: 'ETH/USD' }],
  '#home-pairs button': [{ pair: 'BTC/USD' }, { pair: 'ETH/USD' }],
  '#mkt-pairs button': [{ pair: 'BTC/USD' }, { pair: 'ETH/USD' }],
  '#mkt-tfs button': [{ tf: '15m' }, { tf: '1h' }, { tf: '4h' }, { tf: '1d' }],
  '#mkt-views button': [{ view: 'velas' }, { view: 'compare' }],
  '#fiscal-tabs button': [{ ftab: 'resumen' }, { ftab: 'operaciones' }, { ftab: 'lotes' }, { ftab: 'informes' }],
  '#fiscal-years button': [{ year: '2026' }],
  '[data-ftype]': [{ ftype: 'todas' }, { ftype: 'trade_buy' }, { ftype: 'trade_sell' }],
  '[data-mf]': [{ mf: 'todas' }, { mf: 'real' }, { mf: 'simulacion' }],
  '[data-goto-ops]': [{}],
  '[data-op]': [{ op: '12' }, { op: '11' }],
  '[data-toggle-cyc]': [{ toggleCyc: '41' }],
  '[data-cmp-ref]': [{}],
  '[data-toggle-hist]': [{ toggleHist: '33' }],
};
function synthGroup(containerSel, childSel) {
  const spec = SYNTH[childSel];
  if (!spec) return [];
  return spec.map((ds, i) => {
    const key = containerSel + ' >> ' + childSel + '#' + i;
    if (!registry.has(key)) {
      const el = new El(key);
      for (const [k, v] of Object.entries(ds)) el.dataset[k] = v;
      registry.set(key, el);
    }
    return registry.get(key);
  });
}
function clickSynth(containerSel, childSel, index) {
  const el = registry.get(containerSel + ' >> ' + childSel + '#' + index);
  if (!el) throw new Error('control no renderizado: ' + childSel + '#' + index);
  for (const f of [...(el.listeners.click || [])]) f({ stopPropagation() { } }); // copia: los listeners del nuevo render pertenecen al siguiente ciclo
}

// Botones de navegación reales para poder cambiar de pantalla en el test.
const navButtons = ['home', 'idca', 'market', 'fiscal'].map(go => {
  const b = new El('#nav button[data-go=' + go + ']');
  b.dataset.go = go;
  return b;
});

globalThis.document = {
  querySelector: (s) => elementFor(s),
  querySelectorAll: (s) => (s === '#nav button' ? navButtons : []),
  addEventListener() { },
  visibilityState: 'visible',
  hidden: false,
};
globalThis.window = {
  Capacitor: undefined,
  addEventListener() { },
  confirm: () => true,
  dispatchEvent() { },
};
globalThis.location = { search: '', protocol: 'https:', href: 'https://test/', reload() { } };
try { Object.defineProperty(globalThis, "navigator", { value: {}, configurable: true }); } catch { }
// Los intervalos de refresco no deben mantener vivo el proceso de test.
const realSetInterval = globalThis.setInterval;
globalThis.setInterval = () => 0;

// ── fixtures realistas (ninguna cifra procede del prototipo) ────────────────
const now = Date.now();
const iso = (ms) => new Date(ms).toISOString();
function candleSeries(days = 8) {
  const rows = [];
  let price = 91200;
  for (let i = 0; i < days * 24; i++) {
    const t = iso(now - (days * 24 - i) * 3600e3);
    const o = price; price = price * (1 + (Math.sin(i / 5) * 0.004));
    const c = price;
    rows.push({ t, o, h: Math.max(o, c) * 1.002, l: Math.min(o, c) * 0.998, c, v: 12.5 + i % 7 });
  }
  return rows;
}
const openLiveCycle = {
  id: 41, pair: 'BTC/USD', status: 'active', mode: 'live',
  started_at: iso(now - 5 * 86400e3), buy_count: 3, capital_used_usd: 150.25,
  avg_entry_price: 90100.5, current_price: 91200, total_quantity: 0.00166804,
  unrealized_pnl_usd: 1.83, tp_target_price: 93944.52, next_buy_price: 87397.49,
  last_buy_at: iso(now - 2 * 86400e3), market_score: 34,
  entry_source: 'trailing_buy',
  favorable_observation: { pnlUsd: 12.5, pnlPct: 8.33, price: 93500, quantity: 0.0017, costBasisUsd: 150, observedAt: iso(now - 3 * 86400e3), basis: 'remaining_open_position_gross_estimate' },
  adverse_observation: { pnlUsd: -7.5, pnlPct: -5, price: 88000, quantity: 0.00162, costBasisUsd: 150, observedAt: iso(now - 4 * 86400e3), basis: 'remaining_open_position_gross_estimate' },
};
const openSimCycle = {
  id: 77, pair: 'BTC/USD', status: 'tp_armed', mode: 'simulation',
  started_at: iso(now - 9 * 86400e3), buy_count: 2, capital_used_usd: 80,
  avg_entry_price: 88000, current_price: 91200, total_quantity: 0.0009,
  unrealized_pnl_usd: 2.9, tp_target_price: 91300, last_buy_at: iso(now - 6 * 86400e3),
};
const closedCycle = {
  id: 33, pair: 'BTC/USD', status: 'closed', mode: 'live',
  started_at: iso(now - 40 * 86400e3), closed_at: iso(now - 12 * 86400e3),
  close_reason: 'trailing_exit', buy_count: 4, capital_used_usd: 120,
  realized_pnl_usd: -2.14, last_buy_at: iso(now - 30 * 86400e3),
  entry_source: 'normal',
  exit_context: { qualityStatus: 'ok', vwapZone: 'above_vwap', drawdownPct: 3.2, atrPct: 1.1, anchorSource: 'vwap_24h', anchorAgeHours: 24, effectiveReferenceSource: 'cycle_reference', capturedAt: iso(now - 12 * 86400e3) },
  executions: [
    { id: 101, order_type: 'base_buy', side: 'buy', execution_status: 'filled', price: '90000', quantity: '0.0013', executed_quantity: '0.0013', avg_fill_price: '90000', gross_value_usd: '117', fees_usd: '0.1', net_value_usd: '116.9', trigger_reason: 'initial_buy', human_reason: 'Compra base', exchange_order_id: 'X-1', entry_source: 'normal', executed_at: iso(now - 40 * 86400e3) },
    { id: 102, order_type: 'final_sell', side: 'sell', execution_status: 'filled', price: '91200', quantity: '0.0013', executed_quantity: '0.0013', avg_fill_price: '91200', gross_value_usd: '118.56', fees_usd: '0.1', net_value_usd: '118.46', trigger_reason: 'trailing_exit', human_reason: 'Venta final', exchange_order_id: 'X-2', executed_at: iso(now - 12 * 86400e3) },
  ],
  reasons: [
    { event_type: 'cycle_started', severity: 'info', human_message: 'Ciclo iniciado con entrada normal', created_at: iso(now - 40 * 86400e3) },
    { event_type: 'trailing_exit', severity: 'info', human_message: 'Salida trailing confirmada', created_at: iso(now - 12 * 86400e3) },
  ],
};
// Ciclo con huecos: el servidor no conoce campos — deben mostrarse como ausentes.
const gappyCycle = { id: 90, pair: 'BTC/USD', status: 'active', mode: 'live' };

function candleSeriesEth(days = 8) {
  const rows = [];
  let price = 3100;
  for (let i = 0; i < days * 24; i++) {
    const t = iso(now - (days * 24 - i) * 3600e3);
    const o = price; price = price * (1 + (Math.sin(i / 5) * 0.006));
    const c = price;
    rows.push({ t, o, h: Math.max(o, c) * 1.002, l: Math.min(o, c) * 0.998, c, v: 90 + i % 5 });
  }
  return rows;
}
// Series deterministas con retornos controlados: BTC repite [+1%,+2%,−1%,−2%],
// ETH [+2%,+4%,−1%,0%] → β₊=2.0 y β₋=0.2 calculables a mano (ver compare-math).
function patternCandles(basePrice, pattern, count = 96) {
  const rows = [];
  let price = basePrice;
  for (let i = 0; i < count; i++) {
    const t = iso(now - (count - i) * 3600e3);
    const o = price;
    price = price * (1 + pattern[i % pattern.length]);
    rows.push({ t, o, h: Math.max(o, price) * 1.001, l: Math.min(o, price) * 0.999, c: price, v: 10 });
  }
  return rows;
}
const BTC_PATTERN = [0.01, 0.02, -0.01, -0.02];
const ETH_PATTERN = [0.02, 0.04, -0.01, 0];
const btcPatternRows = patternCandles(90000, BTC_PATTERN);
const ethPatternRows = patternCandles(3000, ETH_PATTERN);

let fixtures = {
  cycles: [openLiveCycle, openSimCycle, closedCycle],
  status: { liveOpenPositions: 1, simulationOpenPositions: 1, lastActivityAt: iso(now - 3600e3) },
  ticker: { pair: 'BTC/USD', price: 91200.5, pct24h: 1.4, source: 'kraken', ts: iso(now - 20e3) },
  candles: { candles: candleSeries(8), coverage: { availableCandles: 192, returnedCandles: 192, historyLimited: true }, serverTime: iso(now) },
  // Contexto de Mercado por defecto: sin evaluación verificable (honesto).
  marketContext: {
    pair: 'BTC/USD', timeframe: '1h', lookback: 120, windowComplete: false, candlesUsed: 0,
    dataAsOf: null, computedAt: iso(now), source: null, venue: null,
    quality: { validity: 'unknown', reason: 'insufficient_closed_candles', dataQuality: 'unknown', ageMs: null, missing: ['warmup'], gaps: 0, duplicates: 0 },
    evaluation: { status: 'unavailable', reason: 'insufficient_closed_candles' },
    trend: null, support: null, resistance: null, zone: null,
  },
  marketContextOk: {
    pair: 'BTC/USD', timeframe: '1h', lookback: 120, windowComplete: true, candlesUsed: 120,
    dataAsOf: iso(now - 3600e3), computedAt: iso(now), source: 'MarketDataService.getCandles', venue: null,
    quality: { validity: 'valid', reason: 'ok', dataQuality: 'good', ageMs: 60000, missing: [], gaps: 0, duplicates: 0 },
    evaluation: { status: 'ok', reason: null },
    trend: { method: 'linreg_slope', window: 120, slope: 0.4, slopePctPerCandle: 0.35, meanClose: 91200, category: 'alza' },
    support: { price: 89500, method: 'swing_pivots', pivotNeighbors: 2, clusterTolerancePct: 0.5, touches: 3, window: 120, currency: 'USD' },
    resistance: { price: 94800, method: 'swing_pivots', pivotNeighbors: 2, clusterTolerancePct: 0.5, touches: 2, window: 120, currency: 'USD' },
    zone: { method: 'window_momentum_quartiles', scale: '-1..+1', fullScalePct: 8, momentumPct: 4.2, score: 0.525, markerPct: 76.25, segmentIndex: 3, segment: 'subida_fuerte' },
    idcaContext: { available: true, semantics: 'idca_engine_reference', vwapZone: 'above_upper1', atrPct: 1.82, drawdownPct: -2.41, anchorPrice: 88400, currentPrice: 91200, dataQuality: 'good', priceUpdatedAt: iso(now - 1800e3), lastUpdated: iso(now - 60e3) },
  },
  fiscalSummary: { operationCount: 3, years: [{ year: 2026, totalGainLossEur: -2.14, totalFeesEur: 0.32 }] },
  operations: {
    total: 2, operations: [
      { id: 11, type: 'trade_buy', pair: 'BTC/USD', asset: 'BTC', quantity: 0.001, priceEur: 83200.4, totalEur: 83.2, feeEur: 0.21, platform: 'kraken', ts: iso(now - 20 * 86400e3), externalId: 'KRX-1' },
      { id: 12, type: 'trade_sell', pair: 'BTC/USD', asset: 'BTC', quantity: 0.0004, priceEur: 84100.9, totalEur: 33.64, feeEur: 0.09, platform: 'kraken', ts: iso(now - 3 * 86400e3), externalId: 'KRX-2' },
    ],
  },
  lots: { total: 1, lots: [{ id: 5, operationId: 11, asset: 'BTC', quantity: 0.001, remainingQty: 0.0006, costEur: 83.2, unitCostEur: 83200.4, feeEur: 0.21, acquiredAt: iso(now - 20 * 86400e3), isClosed: false }] },
  report: { year: 2026, operationCount: 3, totals: { costBasisEur: 83.2, proceedsEur: 33.64, gainLossEur: -0.9, feesEur: 0.3 }, generatedAt: iso(now - 7200e3), note: 'Resumen persistido.' },
  notifications: { notifications: [] },
};

// ── fetch simulado por ruta ─────────────────────────────────────────────────
globalThis.fetch = async (url) => {
  const u = String(url);
  // Fallos de transporte/permiso inyectables para /market/context (evidencia
  // física 7362037934: la causa concreta debe verse, no «datos insuficientes»).
  if (u.includes('/orion/v1/market/context') && fixtures.marketContextHttp) {
    const f = fixtures.marketContextHttp;
    return { ok: f.status < 400, status: f.status, headers: { get: () => null }, json: async () => f.body ?? {} };
  }
  if (u.includes('/orion/v1/market/context') && fixtures.marketContextThrow) {
    throw new TypeError('fetch failed');
  }
  const pick = () => {
    if (u.includes('/orion/v1/idca/cycles')) return { cycles: fixtures.cycles };
    if (u.includes('/orion/v1/idca/status')) return fixtures.status;
    if (u.includes('/orion/v1/market/ticker')) return fixtures.ticker;
    if (u.includes('/orion/v1/market/candles') && u.includes('ETH')) return { ...fixtures.candles, candles: fixtures.ethCandles || candleSeriesEth(8) };
    if (u.includes('/orion/v1/market/candles')) return { ...fixtures.candles, candles: fixtures.btcCandles || fixtures.candles.candles };
    if (u.includes('/orion/v1/market/context')) return fixtures.marketContextOk || fixtures.marketContext;
    if (u.includes('/orion/v1/fiscal/summary')) return fixtures.fiscalSummary;
    if (u.includes('/orion/v1/fiscal/operations')) return fixtures.operations;
    if (u.includes('/orion/v1/fiscal/lots')) return fixtures.lots;
    if (u.includes('/orion/v1/fiscal/reports')) return fixtures.report;
    if (u.includes('/orion/notifications')) return fixtures.notifications;
    return {};
  };
  return { ok: true, status: 200, headers: { get: () => null }, json: async () => pick() };
};

globalThis.AbortController = globalThis.AbortController ?? class { constructor() { this.signal = {}; } abort() { } };

await import('../web/js/app.js');
const tick = async (n = 8) => { for (let i = 0; i < n; i++) await new Promise(r => realSetInterval ? setTimeout(r, 12) : 0); };
function html(screen) { return elementFor('#scr-' + screen).innerHTML; }
function assertHonest(screen) {
  const h = html(screen);
  assert.ok(h.length > 100, `${screen}: debe renderizar contenido`);
  assert.ok(!/\bnull\b/.test(h), `${screen}: jamás la palabra null`);
  assert.ok(!/NaN/.test(h), `${screen}: jamás NaN`);
  assert.ok(!/\bundefined\b/.test(h), `${screen}: jamás undefined`);
}
function clickNav(go) {
  const b = navButtons.find(x => x.dataset.go === go);
  for (const f of b.listeners.click || []) f();
}

test('Mercado BTC y ETH: respuestas REALES capturadas del recorrido BFF→ruta se muestran con su causa exacta (regresión Pixel 9)', async () => {
  const { readFileSync } = await import('node:fs');
  const rec = JSON.parse(readFileSync(new URL('./fixtures/market-flow-responses.json', import.meta.url), 'utf8'));
  const { BUILD } = await import('../web/js/build-info.js');
  clickNav('market'); await tick(8);
  clickSynth('#scr-market', '#mkt-views button', 0); await tick(8); // vista de velas (tests previos dejan «comparar»)
  const scenarios = [
    ['bff_instalado_403', ['Causa:', 'route_not_allowed', BUILD.versionName], 'sin marcador'],
    ['ruta_inexistente_502', ['Causa:', 'non_json_upstream'], 'sin marcador'],
    ['ok_200', ['Evaluación descriptiva', 'Referencia IDCA'], 'con marcador'],
  ];
  for (const [idx, key] of [[0, 'BTC'], [1, 'ETH']]) {
    for (const [name, expected, pin] of scenarios) {
      const r = rec[`${key}.${name}`];
      assert.ok(r, `captura ${key}.${name} presente`);
      fixtures.marketContextHttp = { status: r.status, body: r.body };
      clickSynth('#scr-market', '#mkt-pairs button', idx); await tick(12);
      const note = elementFor('#mkt-zone-note').textContent;
      for (const e of expected) assert.ok(note.includes(e), `${key}/${name}: «${e}» en la nota: ${note}`);
      assert.ok(!note.includes('insuficientes'), `${key}/${name}: no se confunde con datos insuficientes`);
      assert.equal(elementFor('#mkt-zone-band').innerHTML.includes('zone-pin'), pin === 'con marcador', `${key}/${name}: marcador ${pin}`);
    }
    // Datos insuficientes REALES (200 con evaluación no disponible): motivo, no causa de transporte.
    const ins = rec['ETH.datos_insuficientes_200'];
    fixtures.marketContextHttp = { status: ins.status, body: ins.body };
    clickSynth('#scr-market', '#mkt-pairs button', idx); await tick(12);
    const n2 = elementFor('#mkt-zone-note').textContent;
    assert.ok(n2.includes('Motivo:') && n2.includes('velas cerradas insuficientes') && !n2.includes('Causa:'), `${key}: datos insuficientes = Motivo, no Causa: ${n2}`);
    assert.ok(!elementFor('#mkt-zone-band').innerHTML.includes('zone-pin'), `${key}: sin marcador con datos insuficientes`);
  }
  // Cuerpo 200 sin contexto válido: causa concreta, no silencio.
  const emptyBodies = [['{}', {}], ['[]', []], ['evaluation vacío', { evaluation: {} }], ['estado desconocido', { evaluation: { status: 'raro' } }],
    ['ok sin zona', { evaluation: { status: 'ok' } }], ['unavailable sin motivo', { evaluation: { status: 'unavailable' } }], ['null', null]];
  for (const [idx, key] of [[0, 'BTC'], [1, 'ETH']]) {
    for (const [label, body] of emptyBodies.filter((_, i) => String(i) === process.env.ONLY)) {
      fixtures.marketContextHttp = { status: 200, body };
      clickSynth('#scr-market', '#mkt-pairs button', idx); await tick(12);
      const nn = elementFor('#mkt-zone-note').textContent;
      assert.ok(/Causa: [a-z]/.test(nn), `${key}/200 ${label}: causa visible, no nota vacía: ${nn}`);
      assert.ok(!elementFor('#mkt-zone-band').innerHTML.includes('zone-pin'), `${key}/200 ${label}: sin marcador`);
    }
  }
  fixtures.marketContextHttp = { status: 200, body: 'no-es-un-objeto' };
  clickSynth('#scr-market', '#mkt-pairs button', 0); await tick(12);
  assert.ok(elementFor('#mkt-zone-note').textContent.includes('no contiene un contexto de mercado válido'), 'respuesta 200 sin contexto: causa visible');
  clickSynth('#scr-market', '#mkt-pairs button', 0); await tick(8); // restaurar BTC para los tests siguientes
  fixtures.marketContextHttp = null;
  fixtures.marketContextOk = null;
});

// Cada cuerpo 200 inválido se ejercita en un proceso propio: acumular las 14
// navegaciones del arnés DOM simulado en un único proceso agota la memoria.
test('Mercado BTC y ETH: ningún 200 inválido deja la nota vacía (7 cuerpos × 2 pares, un proceso por cuerpo)', async () => {
  if (process.env.ONLY !== undefined) return;
  const { spawnSync } = await import('node:child_process');
  const { fileURLToPath } = await import('node:url');
  for (let i = 0; i < 7; i++) {
    const childEnv = { ...process.env, ONLY: String(i) };
    delete childEnv.NODE_TEST_CONTEXT;   // con él los hijos salen 0 sin ejecutar nada (TANGO 7421084256-1)
    const r = spawnSync(process.execPath, ['--test', fileURLToPath(import.meta.url)], { env: childEnv, encoding: 'utf8', timeout: 120000 });
    assert.equal(r.status, 0, `cuerpo inválido #${i}: ${r.stdout?.slice(-800)}`);
    assert.match(r.stdout, /(?:ℹ|#) pass [1-9]/, `cuerpo inválido #${i}: el hijo debe evidenciar pruebas ejecutadas, no solo exit 0: ${r.stdout?.slice(-300)}`);
  }
});
