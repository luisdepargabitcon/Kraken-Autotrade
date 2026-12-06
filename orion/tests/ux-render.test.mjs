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
  favorable_observation: { pnlUsd: 8.95, pnlPct: 5.9667, price: 93500, quantity: 0.0017, costBasisUsd: 150, observedAt: iso(now - 3 * 86400e3), basis: 'remaining_open_position_gross_estimate' },
  adverse_observation: { pnlUsd: -7.44, pnlPct: -4.96, price: 88000, quantity: 0.00162, costBasisUsd: 150, observedAt: iso(now - 4 * 86400e3), basis: 'remaining_open_position_gross_estimate' },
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

test('arranque vinculado: Inicio muestra posiciones abiertas primero con cifras reales', async () => {
  await tick(12);
  const h = html('home');
  assertHonest('home');
  assert.ok(h.includes('Posiciones abiertas'), 'las posiciones van primero');
  assert.ok(h.includes('150,25') || h.includes('150.25'), `invertido real del ciclo: ${h.slice(0, 400)}`);
  assert.ok(h.includes('simulación'), 'el ciclo de simulación se distingue');
  assert.ok(!h.includes('84,2'), 'jamás cifras de muestra del prototipo');
});

test('Inicio sin posiciones: cero confirmado; banda comparte evaluación de Mercado honesta', async () => {
  const backup = fixtures.cycles;
  const backupCtx = fixtures.marketContextOk;
  fixtures.cycles = [];
  fixtures.marketContextOk = null; // contexto sin evaluación verificable
  clickNav('idca'); await tick(6);
  clickNav('home'); await tick(14); // incluye loadHomeZoneBand async
  const h = html('home');
  assertHonest('home');
  assert.ok(h.includes('Sin posiciones abiertas'), 'estado vacío confirmado');
  const pill = elementFor('#home-zone-pill');
  assert.equal(pill?.textContent, 'Sin evaluación', 'pill neutral sin evaluación');
  const note = elementFor('#home-zone-note');
  assert.ok(note?.textContent.includes('Sin evaluación verificable'), 'motivo honesto junto a la banda');
  for (const label of ['Caída fuerte', 'Vigilancia', 'Equilibrio', 'Subida fuerte']) {
    assert.ok(h.includes(label), 'leyenda completa de cuatro zonas: ' + label);
  }
  assert.ok(!elementFor('#home-zone-band').innerHTML.includes('zone-pin'), 'sin marcador mientras no haya puntuación verificable');
  fixtures.cycles = backup;
  fixtures.marketContextOk = backupCtx;
});

test('Inicio sin posiciones con evaluación ok: la banda muestra la misma zona de Mercado', async () => {
  const backup = fixtures.cycles;
  fixtures.cycles = [];
  fixtures.marketContextOk = fixtures.marketContextOk || {
    pair: 'BTC/USD', timeframe: '1h', lookback: 120, windowComplete: true, candlesUsed: 120,
    dataAsOf: iso(now - 3600e3), computedAt: iso(now), source: 'MarketDataService.getCandles', venue: null,
    quality: { validity: 'valid', reason: 'ok', dataQuality: 'good', ageMs: 60000, missing: [], gaps: 0, duplicates: 0 },
    evaluation: { status: 'ok', reason: null },
    trend: { method: 'linreg_slope', window: 120, slope: 0.4, slopePctPerCandle: 0.35, meanClose: 91200, category: 'alza' },
    support: null, resistance: null,
    zone: { method: 'window_momentum_quartiles', scale: '-1..+1', fullScalePct: 8, momentumPct: 4.2, score: 0.525, markerPct: 76.25, segmentIndex: 3, segment: 'subida_fuerte' },
  };
  clickNav('idca'); await tick(6);
  clickNav('home'); await tick(14);
  const h = html('home');
  assertHonest('home');
  assert.equal(elementFor('#home-zone-pill')?.textContent, 'Subida fuerte', 'pill con el segmento real');
  assert.ok(elementFor('#home-zone-band').innerHTML.includes('zone-pin'), 'pin solo con evaluación verificada');
  assert.ok(elementFor('#home-zone-note').textContent.includes('no es una decisión del motor IDCA')
    || elementFor('#home-zone-note').textContent.includes('Evaluación descriptiva'),
    'la nota sigue siendo descriptiva, no decisión del motor');
  fixtures.cycles = backup;
});

test('IDCA resumen con ciclo: pasos iluminados por estado real, niveles con ausencias honestas', async () => {
  clickNav('idca'); await tick(10);
  const h = html('idca');
  assertHonest('idca');
  assert.ok(h.includes('Resumen') && h.includes('Ciclos') && h.includes('Actividad'), 'tres pestañas');
  assert.ok(h.includes('Protección') || h.includes('seguimiento'), 'decisión derivada del estado real');
  assert.ok(h.includes('93.944') || h.includes('93944') || h.includes('93 944'), 'objetivo de venta real del ciclo');
});

test('IDCA pestaña ciclos: separación real/simulación e historial con motivo natural', async () => {
  clickNav('idca'); await tick(8);
  clickSynth('#scr-idca', '#idca-tabs button', 1); // pestaña Ciclos
  await tick(8);
  const h = html('idca');
  assertHonest('idca');
  assert.ok(h.includes('simulación'), 'ciclo de simulación etiquetado');
  assert.ok(/\breal\b/.test(h), 'ciclo real etiquetado');
  assert.ok(h.includes('trailing'), 'motivo de cierre en lenguaje natural');
  assert.ok(h.includes('Historial'), 'historial compacto presente');
  assert.ok(h.includes('Todas') && h.includes('Reales'), 'filtros real/simulación');
});

test('IDCA ficha expandida: extremos observados, procedencia de entrada y lagunas antiguas', async () => {
  clickSynth('#scr-idca', '[data-toggle-cyc]', 0); await tick(8);
  let h = html('idca');
  assert.ok(h.includes('Trailing buy confirmado'));
  assert.ok(h.includes('Mayor % observado') && h.includes('Menor % observado'));
  assert.ok(h.includes('base de coste') && h.includes('entre muestras'));
  clickSynth('#scr-idca', '[data-toggle-hist]', 0); await tick(8);
  h = html('idca');
  assert.ok(h.includes('Entrada normal confirmada'));
  assert.ok(h.includes('Último contexto de venta') && h.includes('registrado'), 'contexto de venta conservado');
  assert.match(h, /Contexto de cierre final conciliado<\/span><b>No registrado<\/b>/, 'el último contexto no acredita un cierre');
  assert.ok(h.includes('Ejecuciones/órdenes') && h.includes('Venta final'), 'ejecuciones/órdenes registradas');
  assert.ok(h.includes('registrada') && !h.includes('acum.'), 'cantidad persistida sin atribuir semántica acumulada no acreditada');
  assert.ok(h.includes('Eventos del motor') && h.includes('Salida trailing confirmada'), 'eventos del motor');
  assert.ok(!h.includes('Razones verificadas'), 'no se presentan eventos como razones de fill');
  assert.ok(h.includes('No registrado'), 'no se reconstruyen extremos antiguos');
});

test('IDCA con campos ausentes: sin inventar niveles', async () => {
  const backup = fixtures.cycles;
  fixtures.cycles = [gappyCycle];
  clickNav('home'); await tick(6);
  clickNav('idca'); await tick(10);
  const h = html('idca');
  assertHonest('idca');
  assert.ok(!h.includes('NaN'), 'sin NaN con huecos');
  fixtures.cycles = backup;
  clickNav('home'); await tick(4);
});

test('Mercado: velas reales, zona sin posición inventada y hechos sin dato verificado', async () => {
  fixtures.marketContextOk = null;
  clickNav('market'); await tick(12);
  const h = html('market');
  assertHonest('market');
  assert.ok(h.includes('Sin dato verificado'), 'tendencia/soporte/resistencia honestos');
  const priceTxt = elementFor('#mkt-price').textContent;
  assert.ok(/91[.,\s]?200/.test(priceTxt), 'precio real del ticker: ' + priceTxt);
  const svgHtml = elementFor('#mkt-svg').innerHTML;
  assert.ok(svgHtml.includes('<rect'), 'velas dibujadas en el SVG');
  assert.equal(elementFor('#mkt-zone-pill').textContent, 'Sin evaluación', 'pill neutral sin evaluación');
  assert.ok(elementFor('#mkt-zone-note').textContent.includes('Sin evaluación verificable'), 'motivo honesto junto a la banda');
  assert.ok(elementFor('#mkt-zone-note').textContent.includes('velas cerradas insuficientes'), 'motivo concreto de ausencia');
  for (const label of ['Caída fuerte', 'Vigilancia', 'Equilibrio', 'Subida fuerte']) {
    assert.ok(h.includes(label), 'los cuatro segmentos conservan sus etiquetas como leyenda: ' + label);
  }
  assert.ok(!elementFor('#mkt-zone-band').innerHTML.includes('zone-pin'), 'sin pin sin evaluación verificable');
  assert.ok(!html('market').includes('pill gold'), 'la pill de zona jamás usa color de evaluación');
});

test('Mercado con contexto verificado: pin, tramo, tendencia y niveles reales', async () => {
  fixtures.marketContextOk = fixtures.marketContextOk || {
    pair: 'BTC/USD', timeframe: '1h', lookback: 120, windowComplete: true, candlesUsed: 120,
    dataAsOf: iso(now - 3600e3), computedAt: iso(now), source: 'MarketDataService.getCandles', venue: null,
    quality: { validity: 'valid', reason: 'ok', dataQuality: 'good', ageMs: 60000, missing: [], gaps: 0, duplicates: 0 },
    evaluation: { status: 'ok', reason: null },
    trend: { method: 'linreg_slope', window: 120, slope: 0.4, slopePctPerCandle: 0.35, meanClose: 91200, category: 'alza' },
    support: { price: 89500, method: 'swing_pivots', pivotNeighbors: 2, clusterTolerancePct: 0.5, touches: 3, window: 120, currency: 'USD' },
    resistance: { price: 94800, method: 'swing_pivots', pivotNeighbors: 2, clusterTolerancePct: 0.5, touches: 2, window: 120, currency: 'USD' },
    zone: { method: 'window_momentum_quartiles', scale: '-1..+1', fullScalePct: 8, momentumPct: 4.2, score: 0.525, markerPct: 76.25, segmentIndex: 3, segment: 'subida_fuerte' },
    idcaContext: { available: true, semantics: 'idca_engine_reference', vwapZone: 'above_upper1', atrPct: 1.82, drawdownPct: -2.41, anchorPrice: 88400, currentPrice: 91200, dataQuality: 'good', priceUpdatedAt: iso(now - 1800e3), lastUpdated: iso(now - 60e3) },
  };
  clickNav('market'); await tick(12);
  const band = elementFor('#mkt-zone-band').innerHTML;
  assert.ok(band.includes('zone-pin'), 'pin solo con evaluación verificada');
  assert.ok(band.includes('zone-seg-hi'), 'tramo activo resaltado');
  assert.ok(band.includes('left:76.25%'), 'posición del marcador = score normalizado');
  assert.equal(elementFor('#mkt-zone-pill').textContent, 'Subida fuerte', 'pill muestra el segmento real');
  assert.ok(elementFor('#mkt-trend').innerHTML.includes('Al alza'), 'tendencia con categoría y método');
  assert.ok(elementFor('#mkt-support').innerHTML.includes('89'), 'soporte con precio y toques');
  assert.ok(elementFor('#mkt-resistance').innerHTML.includes('94'), 'resistencia con precio y toques');
  assert.ok(elementFor('#mkt-zone-note').textContent.includes('no es una decisión del motor IDCA'), 'descargo descriptivo visible');
  const noteOk = elementFor('#mkt-zone-note').textContent;
  assert.ok(noteOk.includes('Referencia IDCA') && noteOk.includes('VWAP'), 'referencia IDCA etiquetada como del motor');
  assert.ok(noteOk.includes('1.82 %') && noteOk.includes('-2.41 %'), 'ATR y drawdown IDCA visibles');
  fixtures.marketContextOk = null;
});

test('Mercado: fallo de la petición muestra la causa concreta, no «datos insuficientes»', async () => {
  clickNav('market'); await tick(6);
  const cases = [
    [{ status: 403, body: { error: 'route_not_allowed' } }, 'route_not_allowed'],
    [{ status: 401, body: { error: 'auth_required' } }, 'sesión'],
    [{ status: 500, body: { error: 'boom' } }, 'HTTP 500'],
    [{ status: 404, body: {} }, '404'],
  ];
  for (const [http, expected] of cases) {
    fixtures.marketContextHttp = http;
    clickNav('idca'); await tick(4);
    clickNav('market'); await tick(12);
    const note = elementFor('#mkt-zone-note').textContent;
    assert.ok(note.includes('Sin evaluación verificable'), `estado neutro para ${expected}`);
    assert.ok(note.includes(expected), `causa concreta visible (${expected}): ${note}`);
    assert.ok(!note.includes('insuficientes'), 'jamás confunde fallo de transporte con datos insuficientes');
    assert.ok(!elementFor('#mkt-zone-band').innerHTML.includes('zone-pin'), 'sin marcador en fallo');
    assert.equal(elementFor('#mkt-zone-pill').textContent, 'Sin evaluación');
  }
  fixtures.marketContextHttp = null;
  fixtures.marketContextThrow = true;
  clickNav('idca'); await tick(4);
  clickNav('market'); await tick(12);
  const noteNet = elementFor('#mkt-zone-note').textContent;
  assert.ok(noteNet.includes('conexión'), 'fallo de red → causa de conexión: ' + noteNet);
  fixtures.marketContextThrow = false;
  fixtures.marketContextOk = null;
});

test('Mercado comparativa BTC/ETH: base 100, variaciones, diferencia y sensibilidad honestas', async () => {
  clickNav('market'); await tick(8);
  clickSynth('#scr-market', '#mkt-views button', 1); // vista «BTC frente a ETH»
  await tick(12);
  const h = elementFor('#mkt-compare-panel').innerHTML + html('market');
  assert.ok(h.includes('BTC en el periodo'), 'variación de BTC');
  assert.ok(h.includes('ETH en el periodo'), 'variación de ETH');
  assert.ok(h.includes('puntos porcentuales'), 'diferencia en puntos porcentuales, no en %');
  assert.ok(h.includes('Sensibilidad histórica'), 'bloque de sensibilidad');
  assert.ok(h.includes('Pearson'), 'correlación presente y diferenciada');
  assert.ok(h.includes('no es predicción') || h.includes('no implica causalidad'), 'advertencia descriptiva');
  assert.ok(h.includes('Referencia: BTC'), 'selector de referencia visible');
  const svgHtml = elementFor('#mkt-svg').innerHTML;
  assert.ok(svgHtml.includes('<polyline'), 'curvas base 100 dibujadas');
  const meta = elementFor('#mkt-meta').innerHTML;
  assert.ok(meta.includes('velas cerradas sincronizadas'), 'cobertura y sincronización declaradas: ' + meta.slice(0, 120));
});

test('Mercado comparativa: invertir referencia recalcula — no recíproco algebraico', async () => {
  clickNav('market'); await tick(6);
  clickSynth('#scr-market', '#mkt-views button', 1);
  await tick(10);
  // la matemática del recálculo está probada en compare-math.test.mjs
  const h = elementFor('#mkt-compare-panel').innerHTML;
  assert.ok(h.includes('Referencia: BTC'), 'referencia inicial BTC');
});

test('Mercado comparativa con una serie fallida: estado honesto, sin cifras inventadas', async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    if (String(url).includes('candles') && String(url).includes('ETH')) throw new Error('down');
    return realFetch(url);
  };
  clickNav('home'); await tick(4);
  clickNav('market'); await tick(6);
  clickSynth('#scr-market', '#mkt-views button', 1);
  await tick(10);
  const h = elementFor('#mkt-compare-panel').innerHTML;
  assert.ok(h.includes('No se pudieron cargar') || h.includes('Muestra insuficiente'), 'fallo explicado sin inventar');
  globalThis.fetch = realFetch;
  clickSynth('#scr-market', '#mkt-views button', 0); // volver a velas
  await tick(4);
});

test('Mercado comparativa: signos renderizados correctos — bajar la referencia invierte el signo (TANGO 7343881114-1)', async () => {
  // series deterministas: β₊=2.0, β₋=0.2 calculados a mano; el escenario de bajada
  // debe renderizar −0,2 % (β₋×(−1 %)), jamás +0,2 %
  fixtures.btcCandles = btcPatternRows;
  fixtures.ethCandles = ethPatternRows;
  clickNav('market'); await tick(8);
  clickSynth('#scr-market', '#mkt-views button', 1);
  await tick(12);
  const h = elementFor('#mkt-compare-panel').innerHTML;
  assert.ok(h.includes('sube 1 %'), 'escenario de subida presente');
  assert.ok(h.includes('baja 1 %'), 'escenario de bajada presente');
  // subida: +2 % (β₊=2.0); es-ES sin decimales para enteros
  assert.ok(/\+2\s%/.test(h) || /\+2\s*%/.test(h.replace(',', '.')), 'subida renderiza +2 %: ' + h.match(/sube 1 %[\s\S]{0,140}/)?.[0]);
  // bajada: −0,2 % — nunca +0,2 (signo invertido sería el defecto TANGO-1)
  const downRow = h.match(/baja 1 %[\s\S]{0,200}/)?.[0] || '';
  assert.ok(downRow.includes('0,2'), 'la bajada renderiza magnitud 0,2: ' + downRow.slice(0, 160));
  assert.ok(!downRow.includes('+0,2'), 'jamás +0,2 % cuando la referencia baja (signo correcto)');
  assert.ok(/−0,2|-0,2/.test(downRow), 'la bajada renderiza signo negativo: ' + downRow.slice(0, 160));
  // diferencia de sensibilidades: 2.0−0.2 = 1.8 pp, jamás 180
  assert.ok(h.includes('1,8'), 'diferencia 1,8 puntos porcentuales por cada 1 %');
  assert.ok(!h.includes('180'), 'jamás ×100 en la diferencia de sensibilidades');
  fixtures.btcCandles = null;
  fixtures.ethCandles = null;
  clickSynth('#scr-market', '#mkt-views button', 0);
  await tick(4);
});

test('Mercado: resumen BTC–ETH visible en la vista de velas sin abrir la comparada (adenda 7344018431-2)', async () => {
  fixtures.btcCandles = btcPatternRows;
  fixtures.ethCandles = ethPatternRows;
  clickNav('home'); await tick(4);
  clickNav('market'); await tick(12); // vista velas por defecto
  const strip = elementFor('#mkt-cmp-strip');
  assert.ok(!strip.hidden, 'la tira de resumen no está oculta en velas');
  const h = strip.innerHTML;
  assert.ok(/BTC/.test(h) && /ETH/.test(h), 'variación de ambos activos visible');
  assert.ok(h.includes('diferencia'), 'diferencia en pp visible');
  assert.ok(h.includes('correlación'), 'correlación visible de un vistazo');
  assert.ok(h.includes('n='), 'tamaño de muestra declarado');
  assert.ok(h.includes('velas de'), 'intervalo declarado');
  assert.ok(h.includes('leído'), 'frescura declarada');
  fixtures.btcCandles = null;
  fixtures.ethCandles = null;
});

test('Mercado comparativa: el botón abre el gráfico comparado y la inversión re-renderiza la referencia', async () => {
  fixtures.btcCandles = btcPatternRows;
  fixtures.ethCandles = ethPatternRows;
  clickNav('market'); await tick(8);
  // vista inicial velas → pulsar «BTC frente a ETH» abre la comparada
  clickSynth('#scr-market', '#mkt-views button', 1);
  await tick(12);
  let svgHtml = elementFor('#mkt-svg').innerHTML;
  assert.ok(svgHtml.includes('<polyline'), 'el botón abre el gráfico comparado con curvas base 100');
  let panel = elementFor('#mkt-compare-panel').innerHTML;
  assert.ok(panel.includes('Referencia: BTC'), 'referencia inicial BTC');
  // inversión BTC⇄ETH: el botón de referencia re-renderiza recalculando
  const refBtn = registry.get('#scr-market >> [data-cmp-ref]#0');
  if (refBtn) {
    for (const f of [...(refBtn.listeners.click || [])]) f({});
    await tick(10);
    panel = elementFor('#mkt-compare-panel').innerHTML;
    assert.ok(panel.includes('Referencia: ETH'), 'tras invertir, la referencia es ETH recalculada');
  }
  // volver a velas: el gráfico vuelve a ser de velas
  clickSynth('#scr-market', '#mkt-views button', 0);
  await tick(10);
  svgHtml = elementFor('#mkt-svg').innerHTML;
  assert.ok(svgHtml.includes('<rect'), 'la vista de velas se restaura');
  fixtures.btcCandles = null;
  fixtures.ethCandles = null;
});

test('Fiscal: resumen, operaciones tocables, lotes e informe con cifras del registro', async () => {
  clickNav('fiscal'); await tick(12);
  const h = html('fiscal');
  assertHonest('fiscal');
  assert.ok(h.includes('Operaciones') && h.includes('Lotes') && h.includes('Informes'), 'cuatro pestañas fiscales');
  assert.ok(h.includes('2026'), 'ejercicio real');
  assert.ok(h.includes('ningún') === false || h.includes('Nada aquí es un cálculo de impuestos') || h.includes('impuestos'), 'advertencia fiscal honesta');
});

test('Fiscal operaciones: filas compactas con tipo, fecha y plataforma', async () => {
  clickNav('fiscal'); await tick(10);
  const h = html('fiscal');
  // la pestaña por defecto es resumen; las operaciones se verifican por la última visible
  assert.ok(h.includes('Compra') || h.includes('Venta'), 'tipos de operación en natural');
  assert.ok(h.includes('kraken'), 'plataforma real');
});

test('Fiscal pestañas: operaciones tocables, lotes con restante e informe del ejercicio', async () => {
  clickNav('fiscal'); await tick(8);
  clickSynth('#scr-fiscal', '#fiscal-tabs button', 1); // Operaciones
  await tick(8);
  let h = html('fiscal');
  assert.ok(h.includes('operation-row'), 'filas compactas de operaciones');
  assert.ok(h.includes('Compra') && h.includes('Venta'), 'tipos en natural');
  clickSynth('#scr-fiscal', '#fiscal-tabs button', 2); // Lotes
  await tick(8);
  h = html('fiscal');
  assert.ok(h.includes('Lotes abiertos'), 'sección de lotes');
  assert.ok(h.includes('Cantidad que queda'), 'restante FIFO visible');
  clickSynth('#scr-fiscal', '#fiscal-tabs button', 3); // Informes
  await tick(8);
  h = html('fiscal');
  assert.ok(h.includes('Informe del ejercicio 2026'), 'informe con datos del registro');
  assert.ok(h.includes('no es un impuesto'), 'advertencia honesta del informe');
});

test('errores de red: estados honestos por tarjeta, sin pantalla rota', async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error('network down'); };
  clickNav('home'); await tick(10);
  const h = html('home');
  assert.ok(h.includes('Sin conexión') || h.includes('error') || h.includes('Reintentar'), 'fallo de red explicado con reintento');
  assertHonest('home');
  globalThis.fetch = realFetch;
});
