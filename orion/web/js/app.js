// ORIÓN app — navegación, pantallas y ciclo de actualización. Solo lectura.
// Diseño fiel a orion/design/Orion_prototipo_v2_aprobado.html con datos reales:
// ninguna cifra del prototipo se copia; cada dato declara fuente y frescura.
import { CONFIG, session, apiGet, fmtUsd, fmtPct, fmtTs, fmtDate, fmtNum, esc, assetName, validateApiBase, changeApiBase } from './core.js';
import { R, normCycle, normTicker, normFiscoOperation } from './data.js';
import { pairWithPersonalCode, refreshSessionIfNeeded, unpair } from './pair.js';
import { visibleNotices, unreadCount, markAllRead, dismiss, clearAll, ensurePushPermission, registerPushSubscription, upsertNotice, noticeTs, getPushPreferences, savePushPreferences } from './notifications.js';

const $ = (s) => document.querySelector(s);
const screens = { home: $('#scr-home'), idca: $('#scr-idca'), market: $('#scr-market'), fiscal: $('#scr-fiscal') };
let current = 'home';
let paired = !!session.get();

// Estado de pantalla: las elecciones del usuario sobreviven a los reintentos.
let homeState = { pair: 'BTC/USD', range: '7d', custom: null };
let marketState = { pair: 'BTC/USD', tf: '1h', range: '7d', custom: null, zoom: 1 };
let idcaState = { pair: 'BTC/USD', tab: 'resumen', open: {}, histPage: 0, modeFilter: 'todas' };
let fiscalState = { year: '', asset: '', type: 'todas', page: 0, pageSize: 50, tab: 'resumen' };

// Generaciones de petición: una respuesta antigua jamás pisa la selección nueva.
const generations = { home: 0, market: 0 };

function show(name) {
  current = name;
  for (const [k, el] of Object.entries(screens)) el.classList.toggle('on', k === name);
  document.querySelectorAll('#nav button').forEach(b => b.classList.toggle('on', b.dataset.go === name));
  render();
}

// ── utilidades de render honesto ────────────────────────────────────────────
function cardState(res, label) {
  if (res.state === 'ok') return null;
  const msgs = {
    auth: 'Sesión no válida. Vuelve a vincular el dispositivo.',
    forbidden: 'Este dispositivo no tiene permiso para ver estos datos.',
    timeout: 'El servidor tardó demasiado en responder.',
    unreachable: 'Sin conexión con el servidor.',
    error: `El servidor respondió con un error${res.status ? ` (${res.status})` : ''}.`,
    partial: 'El servidor devolvió una respuesta incompleta.',
    unavailable: 'El servidor todavía no ofrece esta sección.',
    locked: 'ORIÓN está bloqueada. Desbloquéala para consultar.',
    destination: 'El destino configurado no coincide con el vínculo.',
  };
  const serverMessages = {
    route_not_allowed: 'El servidor todavía no ofrece esta sección.',
    fisco_read_permission_required: 'Este dispositivo no tiene permiso de lectura fiscal.',
    auth_required: 'El servidor no reconoce la sesión actual.',
    fiscal_unavailable: 'El registro fiscal no está disponible en este momento.',
    notifications_unavailable: 'El servidor todavía no ofrece los avisos.',
    not_found: 'No encontrado en el registro.',
  };
  const code = res.data?.error ? String(res.data.error) : null;
  const detail = code ? ` ${esc(serverMessages[code] || `Detalle: ${code}`.slice(0, 120))}` : '';
  return `<div class="surface compact"><div class="pill coral">${esc(label)}</div>
    <p class="small muted" style="margin:8px 0 0">${msgs[res.state] || msgs.error}${detail}</p>
    <div class="row" style="margin-top:10px"><small class="muted">${new Date().toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' })}</small>
    <button class="subtle" data-retry>Reintentar</button></div></div>`;
}
function freshness(ts) {
  if (!ts) return '<span class="pill coral">sin hora</span>';
  const age = Date.now() - Date.parse(ts);
  if (isNaN(age)) return '<span class="pill coral">sin hora</span>';
  if (age < 90e3) return '<span class="pill">actualizado</span>';
  if (age < 15 * 60e3) return '<span class="pill gold">hace ' + Math.round(age / 60e3) + ' min</span>';
  return '<span class="pill coral">hace ' + Math.round(age / 3600e3) + ' h</span>';
}
function fmtEur(v, dash = '—') {
  if (v == null || v === '') return dash;
  const n = Number(v);
  if (!Number.isFinite(n)) return dash;
  return n.toLocaleString('es-ES', { style: 'currency', currency: 'EUR' });
}

// ── traducción natural de códigos del motor (fallback seguro, nunca inglés crudo)
const CLOSE_REASONS = {
  trailing_exit: 'cierre por trailing (el precio retrocedió tras la protección)',
  tp_reached: 'objetivo de venta alcanzado',
  breakeven_exit: 'salida en punto de equilibrio',
  manual_close: 'cierre manual',
  emergency_close_all: 'cierre de emergencia',
  final_sell: 'venta final del ciclo',
  partial_sell: 'venta parcial',
  recovery_exit: 'salida del ciclo de recuperación',
  plus_exit: 'cierre del ciclo PLUS',
  time_stop: 'detención por tiempo',
};
const CYCLE_STATUS = {
  active: 'abierto', tp_armed: 'protección armada', trailing_active: 'trailing activo',
  paused: 'en pausa', closed: 'cerrado',
};
function closeReasonLabel(code) {
  if (!code) return 'cierre';
  return CLOSE_REASONS[code] || `cierre (${String(code).replaceAll('_', ' ')})`;
}
function cycleStatusLabel(status) {
  return CYCLE_STATUS[status] || (status ? String(status).replaceAll('_', ' ') : 'estado desconocido');
}

// Rangos temporales → ventana de fechas para la consulta de velas.
const RANGES = { '1d': 1, '7d': 7, '30d': 30, '90d': 90 };
function rangeParams(state) {
  if (state.custom) return `&from=${state.custom[0]}&to=${state.custom[1]}`;
  const days = RANGES[state.range] || 7;
  const to = new Date();
  const from = new Date(to.getTime() - days * 86400e3);
  const iso = d => d.toISOString().slice(0, 10);
  return `&from=${iso(from)}&to=${iso(to)}`;
}
function rangeLabel(state) {
  if (state.custom) return `${fmtDate(state.custom[0] + 'T12:00:00')} — ${fmtDate(state.custom[1] + 'T12:00:00')}`;
  return { '1d': 'últimas 24 h', '7d': 'últimos 7 días', '30d': 'últimos 30 días', '90d': 'últimos 90 días' }[state.range] || '';
}

// ── gráfico de velas con ejes, volumen y cruce al tocar ─────────────────────
// Devuelve el HTML del SVG; el cruce se activa con bindChartInteractions.
function candleChart(rows, { W = 720, H = 245, id = 'chart' } = {}) {
  if (rows.length < 2) return '';
  const P = { l: 38, r: 8, t: 16, b: 20 };
  const VOL_H = 38;
  const plotH = H - P.t - P.b - VOL_H - 6;
  const min = Math.min(...rows.map(r => r.l)), max = Math.max(...rows.map(r => r.h));
  const span = max - min || 1;
  const step = (W - P.l - P.r) / rows.length;
  const maxVol = Math.max(...rows.map(r => Number.isFinite(r.v) ? r.v : 0), 1e-12);
  const y = v => P.t + (max - v) / span * plotH;
  const volTop = H - P.b - VOL_H;
  let html = '';
  // rejilla horizontal + etiquetas de precio (eje izquierdo)
  for (let k = 0; k <= 3; k++) {
    const gy = P.t + (plotH * k) / 3;
    const price = max - (span * k) / 3;
    html += `<line x1="${P.l}" x2="${W - P.r}" y1="${gy}" y2="${gy}" stroke="#456375" stroke-opacity=".32" stroke-dasharray="3 6"/>` +
      `<text x="${P.l - 4}" y="${gy + 3}" fill="#87aab9" font-size="8.5" text-anchor="end">${compactPrice(price)}</text>`;
  }
  const bodyW = Math.max(1.5, Math.min(9, step * 0.66));
  rows.forEach((r, i) => {
    const x = P.l + i * step + step / 2;
    const up = r.c >= r.o;
    const col = up ? '#70e6c1' : '#f98799';
    const top = y(Math.max(r.o, r.c)), bottom = y(Math.min(r.o, r.c));
    const volH = Number.isFinite(r.v) ? (r.v / maxVol) * (VOL_H - 4) : 0;
    html += `<line x1="${x}" x2="${x}" y1="${y(r.h)}" y2="${y(r.l)}" stroke="${col}" stroke-width="1.3"/>` +
      `<rect x="${x - bodyW / 2}" y="${top}" width="${bodyW}" height="${Math.max(1.2, bottom - top)}" rx="1" fill="${col}"/>` +
      `<rect x="${x - bodyW / 2}" y="${volTop + (VOL_H - 4 - volH)}" width="${bodyW}" height="${Math.max(0, volH)}" rx="1" fill="${col}" opacity=".38"/>`;
  });
  // etiquetas de fecha (primera, mitad, última)
  const idxs = [0, Math.floor(rows.length / 2), rows.length - 1];
  for (const i of idxs) {
    const x = P.l + i * step + step / 2;
    html += `<text x="${x}" y="${H - 6}" fill="#87aab9" font-size="8.5" text-anchor="middle">${shortDate(rows[i].t)}</text>`;
  }
  html += `<line id="cross-${id}" x1="0" x2="0" y1="${P.t}" y2="${H - P.b}" stroke="#a9e9e4" stroke-dasharray="4 4" opacity="0"/>` +
    `<circle id="point-${id}" cx="0" cy="0" r="4" fill="#d7fff4" opacity="0"/>`;
  return html;
}
function compactPrice(v) {
  if (v == null || !Number.isFinite(v)) return '';
  if (v >= 1000) return (v / 1000).toLocaleString('es-ES', { maximumFractionDigits: 1 }) + 'k';
  return v.toLocaleString('es-ES', { maximumFractionDigits: v < 10 ? 2 : 0 });
}
function shortDate(t) {
  const d = new Date(t);
  return isNaN(d) ? '' : d.toLocaleDateString('es-ES', { day: 'numeric', month: 'short' });
}
function bindChartInteractions(svg, rows, tipEl, { W = 720, id = 'chart' } = {}) {
  if (!svg || rows.length < 2) return;
  const P = { l: 38, r: 8 };
  const step = (W - P.l - P.r) / rows.length;
  const move = (ev) => {
    const rect = svg.getBoundingClientRect();
    const x = (ev.clientX - rect.left) / rect.width * W;
    const i = Math.max(0, Math.min(rows.length - 1, Math.floor((x - P.l) / step)));
    const r = rows[i];
    const cx = P.l + i * step + step / 2;
    const cross = svg.querySelector(`#cross-${id}`), point = svg.querySelector(`#point-${id}`);
    if (cross) { cross.setAttribute('x1', cx); cross.setAttribute('x2', cx); cross.setAttribute('opacity', '1'); }
    if (point) { point.setAttribute('cx', cx); point.setAttribute('cy', '40'); point.setAttribute('opacity', '1'); }
    if (tipEl) {
      tipEl.style.display = 'block';
      tipEl.textContent = `${fmtTs(r.t)} · A ${fmtUsd(r.o)} · Máx ${fmtUsd(r.h)} · Mín ${fmtUsd(r.l)} · C ${fmtUsd(r.c)}` + (Number.isFinite(r.v) ? ` · Vol ${fmtNum(r.v, 4)}` : '');
    }
  };
  svg.onpointermove = move;
  svg.onpointerdown = move;
  svg.onpointerleave = () => {
    if (tipEl) tipEl.style.display = 'none';
    const cross = svg.querySelector(`#cross-${id}`), point = svg.querySelector(`#point-${id}`);
    if (cross) cross.setAttribute('opacity', '0');
    if (point) point.setAttribute('opacity', '0');
  };
}
function normalizeCandleRows(data) {
  const arr = Array.isArray(data?.candles) ? data.candles : Array.isArray(data) ? data : [];
  return arr.map(r => ({
    t: r.t ?? r.ts,
    o: Number(r.o ?? r.open), h: Number(r.h ?? r.high), l: Number(r.l ?? r.low),
    c: Number(r.c ?? r.close), v: Number(r.v ?? r.volume ?? NaN),
  })).filter(r => r.t && [r.o, r.h, r.l, r.c].every(Number.isFinite) && r.h >= r.l)
    .sort((a, b) => new Date(a.t) - new Date(b.t));
}

function rangeControlsHtml(view, state) {
  return `<div class="chips" data-range-chips="${view}">${Object.keys(RANGES).map(rk =>
    `<button class="${!state.custom && state.range === rk ? 'on' : ''}" data-range="${rk}">${{ '1d': '24 h', '7d': '7 días', '30d': '30 días', '90d': '90 días' }[rk]}</button>`).join('')}</div>`;
}
function dateControlsHtml(view, state) {
  return `<div class="date-controls">
    <label for="${view}-start">Desde</label><input id="${view}-start" type="date" value="${state.custom ? esc(state.custom[0]) : ''}">
    <label for="${view}-end">Hasta</label><input id="${view}-end" type="date" value="${state.custom ? esc(state.custom[1]) : ''}">
    <button class="subtle" data-apply-dates="${view}">Aplicar fechas</button></div>`;
}
function bindRangeAndDates(el, view, state, reload) {
  el.querySelectorAll(`[data-range-chips="${view}"] button`).forEach(b => b.addEventListener('click', () => {
    state.range = b.dataset.range; state.custom = null; reload();
  }));
  el.querySelector(`[data-apply-dates="${view}"]`)?.addEventListener('click', () => {
    const a = el.querySelector(`#${view}-start`).value, b = el.querySelector(`#${view}-end`).value;
    if (!a || !b || a > b) {
      const tip = el.querySelector(`#${view}-date-error`);
      if (tip) tip.textContent = 'Elige dos fechas válidas; la primera debe ser anterior a la última.';
      return;
    }
    state.custom = [a, b]; reload();
  });
}

// ── INICIO ──────────────────────────────────────────────────────────────────
const OPEN_STATES = ['active', 'tp_armed', 'trailing_active', 'paused'];
const PROTECTED_STATES = ['tp_armed', 'trailing_active'];

async function renderHome() {
  const el = screens.home;
  el.innerHTML = '<div class="empty"><span class="spinner"></span> Consultando…</div>';
  const cyclesRes = await apiGet(R.idcaCycles);

  let html = `<div class="headerline"><div><p class="eyebrow">Tu situación ahora</p><h1 class="title">Inicio</h1></div><span class="pill blue">Solo lectura</span></div>`;

  // ── 1) Posiciones abiertas reales primero; "sin posiciones" solo con lectura completa.
  const recognized = Array.isArray(cyclesRes.data) || Array.isArray(cyclesRes.data?.cycles);
  if (cyclesRes.state === 'ok' && recognized) {
    const raw = Array.isArray(cyclesRes.data) ? cyclesRes.data : cyclesRes.data.cycles;
    const cycles = raw.map(normCycle).filter(Boolean);
    const open = cycles.filter(c => OPEN_STATES.includes(c.status));
    if (open.length) {
      html += `<div class="section-heading"><h2>Posiciones abiertas</h2><span class="small muted">${open.length} ${open.length === 1 ? 'ciclo' : 'ciclos'}</span></div>`;
      for (const c of open) {
        const sim = c.mode !== 'live';
        const estado = PROTECTED_STATES.includes(c.status) ? 'protegida' : c.status === 'paused' ? 'en pausa' : 'abierta';
        html += `<article class="surface position" data-go-idca>
          <div class="row topalign"><div><div class="asset-name">${esc(assetName(c.pair))} <span class="small muted">· IDCA</span></div>
          <div class="small muted">${c.buyCount != null ? c.buyCount + ' compras' : 'Ciclo'} · ${estado}</div></div>
          <span class="pill ${sim ? 'gold' : ''}">${sim ? 'simulación' : estado}</span></div>
          <div class="figures">
            <div><span class="micro muted">Invertido</span><b>${fmtUsd(c.capitalUsedUsd)}</b></div>
            <div><span class="micro muted">Resultado actual</span><b class="${(c.unrealizedPnlUsd ?? 0) >= 0 ? 'mint' : 'coral'}">${fmtUsd(c.unrealizedPnlUsd)}</b></div>
          </div>
          <div class="divider"></div>
          <div class="row"><span class="small muted">Precio medio ${fmtUsd(c.avgEntryPrice)} · actual ${fmtUsd(c.currentPrice)}</span>
          <button class="outline-link" data-go-idca>Ver ciclo</button></div>
        </article>`;
      }
    } else {
      // Cero confirmado: barra de zona con explicación; pin solo si un ciclo aporta puntuación real.
      html += `<div class="section-heading"><h2>Mercado en este momento</h2><span class="small muted">Sin posiciones abiertas</span></div>
      <div class="surface"><div class="row"><div><div class="strong">Zona de vigilancia</div>
      <div class="small muted">Lectura completa: no hay posiciones abiertas</div></div><span class="pill gold">Esperando</span></div>
      <div class="zone-bar"></div>
      <div class="zone-labels"><span>Caída fuerte</span><span>Vigilancia</span><span>Equilibrio</span><span>Subida fuerte</span></div>
      <p class="small muted" style="line-height:1.45;margin:12px 0 0">IDCA espera una señal de recuperación antes de decidir si compra. Estar en esta zona no significa que vaya a ejecutar una orden. La puntuación exacta de mercado no está disponible en el contrato actual, por eso la barra no muestra posición.</p></div>`;
    }
  } else {
    html += cardState(cyclesRes.state === 'ok' ? { ...cyclesRes, state: 'partial' } : cyclesRes, 'Posiciones');
  }

  // ── 2) Evolución del precio con activo, periodo y fechas elegibles.
  html += `<section class="section"><div class="section-heading"><h2>Evolución del precio</h2><button class="subtle" data-go-market>Ver mercado</button></div>
    <div class="surface chart-card" id="home-chart-card">
      <div class="chart-head"><div class="row"><strong id="home-chart-name">${esc(assetName(homeState.pair))} <span class="muted small">· USD</span></strong><span class="micro muted" id="home-chart-src"></span></div>
      <div class="chart-value" id="home-price">—</div><div class="small muted" id="home-chart-state">Cargando velas…</div></div>
      <div class="filter" id="home-pairs">${['BTC/USD', 'ETH/USD'].map(p => `<button class="${p === homeState.pair ? 'on' : ''}" data-pair="${p}">${esc(assetName(p))}</button>`).join('')}</div>
      <div class="chart-controls">${rangeControlsHtml('home', homeState)}</div>
      <div class="chart-area" style="height:190px"><div class="tip" id="home-tip"></div><svg id="home-chart" role="img" aria-label="Velas de precio"></svg></div>
      <div class="chart-foot"><span id="home-chart-from"></span><span id="home-chart-to"></span></div>
      ${dateControlsHtml('home', homeState)}
      <div class="small coral" id="home-date-error"></div>
    </div></section>`;

  // ── 3) Qué hace IDCA (una línea honesta desde el estado real).
  html += `<section class="section"><div class="section-heading"><h2>Qué hace IDCA</h2></div><div class="surface compact" id="home-idca-strip"><span class="spinner"></span> <span class="small muted">Consultando…</span></div></section>`;

  // ── 4) Avisos recientes
  const notes = visibleNotices().slice(0, 4);
  if (notes.length) {
    html += `<div class="section"><div class="section-heading"><h2>Avisos recientes</h2><button class="subtle" id="home-seeall">Ver todos</button></div><div class="surface" style="padding:6px 12px">` +
      notes.map(n => `<div class="notif-item ${esc(n.kind)}"><span class="small strong">${esc(n.title)}</span><div class="small muted">${esc(n.body || '')}</div><small>${fmtTs(noticeTs(n))}</small></div>`).join('') + '</div></div>';
  }

  el.innerHTML = html;
  $('#home-seeall')?.addEventListener('click', openNotifications);
  el.querySelectorAll('[data-go-idca]').forEach(c => c.addEventListener('click', () => show('idca')));
  el.querySelectorAll('[data-go-market]').forEach(c => c.addEventListener('click', () => show('market')));
  el.querySelectorAll('#home-pairs button').forEach(b => b.addEventListener('click', () => { homeState.pair = b.dataset.pair; renderHome(); }));
  bindRangeAndDates(el, 'home', homeState, renderHome);
  loadHomeChart();
  loadHomeIdcaStrip();
}

async function loadHomeChart() {
  const gen = ++generations.home;
  const pair = homeState.pair;
  const [tick, candles] = await Promise.all([
    apiGet(R.marketTicker(pair)),
    apiGet(R.marketCandles(pair, '1h') + rangeParams(homeState)),
  ]);
  if (gen !== generations.home) return; // respuesta antigua descartada
  const t = tick.state === 'ok' ? normTicker(tick.data) : null;
  const rows = candles.state === 'ok' ? normalizeCandleRows(candles.data) : [];
  const priceEl = $('#home-price'), stateEl = $('#home-chart-state');
  if (priceEl) priceEl.textContent = fmtUsd(t?.price ?? rows.at(-1)?.c);
  const svg = $('#home-chart');
  if (!svg) return;
  if (!rows.length) {
    svg.innerHTML = '';
    if (stateEl) stateEl.textContent = candles.state === 'ok' ? 'Sin velas disponibles en este periodo.' : 'No se pudieron cargar las velas.';
    return;
  }
  // Ventana inicial legible: como mucho 60 velas recientes; el detalle completo está en Mercado.
  const visible = rows.slice(-60);
  svg.setAttribute('viewBox', `0 0 720 190`);
  svg.innerHTML = candleChart(visible, { W: 720, H: 190, id: 'home' });
  bindChartInteractions(svg, visible, $('#home-tip'), { W: 720, id: 'home' });
  if (stateEl) stateEl.textContent = '';
  const srcEl = $('#home-chart-src');
  if (srcEl) srcEl.textContent = t?.source ? `fuente ${t.source}` : '';
  const from = $('#home-chart-from'), to = $('#home-chart-to');
  if (from) from.textContent = shortDate(visible[0].t);
  if (to) to.textContent = shortDate(visible[visible.length - 1].t) + ' · ' + rangeLabel(homeState);
  const coverage = candles.data?.coverage;
  const meta = coverage?.historyLimited === false && coverage.availableCandles > coverage.returnedCandles ? '' : '';
  void meta;
}

async function loadHomeIdcaStrip() {
  const st = await apiGet(R.idcaStatus);
  const el = $('#home-idca-strip');
  if (!el) return;
  if (st.state !== 'ok' || !st.data) { el.innerHTML = cardState(st, 'Estado de IDCA') || ''; return; }
  const d = st.data;
  const real = d.liveOpenPositions ?? null;
  const sim = d.simulationOpenPositions ?? null;
  el.innerHTML = `<div class="row"><div><div class="strong">${real > 0 ? 'Vigila y gestiona posiciones reales' : 'Vigila el mercado'}</div>
    <div class="small muted">${real > 0 ? `${real} ${real === 1 ? 'posición real abierta' : 'posiciones reales abiertas'}` : 'Sin posiciones reales abiertas'}${sim ? ` · ${sim} en simulación` : ''}${d.lastActivityAt ? ' · última actividad ' + fmtTs(d.lastActivityAt) : ''}</div></div>
    <button class="outline-link" data-go-idca>Detalles</button></div>
    <p class="small muted" style="margin:8px 0 0">ORIÓN muestra lo que el motor hace; no puede operar ni modificar ninguna decisión.</p>`;
  el.querySelectorAll('[data-go-idca]').forEach(b => b.addEventListener('click', () => show('idca')));
}

// ── IDCA ────────────────────────────────────────────────────────────────────
async function renderIdca() {
  const el = screens.idca;
  el.innerHTML = '<div class="empty"><span class="spinner"></span> Consultando…</div>';
  const cyclesRes = await apiGet(R.idcaCycles);
  const recognized = Array.isArray(cyclesRes.data) || Array.isArray(cyclesRes.data?.cycles);
  const cycles = (cyclesRes.state === 'ok' && recognized)
    ? (Array.isArray(cyclesRes.data) ? cyclesRes.data : cyclesRes.data.cycles).map(normCycle).filter(Boolean)
    : null;

  let html = `<div class="headerline"><div><p class="eyebrow">Un motor, explicado con claridad</p><h1 class="title">IDCA</h1></div><span class="pill">Vigilando</span></div>
    <div class="filter" id="idca-pairs" aria-label="Activo de IDCA">${['BTC/USD', 'ETH/USD'].map(p => `<button class="${p === idcaState.pair ? 'on' : ''}" data-pair="${p}">${esc(assetName(p))}</button>`).join('')}</div>
    <div class="tabs" id="idca-tabs" aria-label="Secciones de IDCA">
      <button class="${idcaState.tab === 'resumen' ? 'on' : ''}" data-tab="resumen">Resumen</button>
      <button class="${idcaState.tab === 'ciclos' ? 'on' : ''}" data-tab="ciclos">Ciclos</button>
      <button class="${idcaState.tab === 'actividad' ? 'on' : ''}" data-tab="actividad">Actividad</button>
    </div>`;

  if (!cycles) {
    html += cardState(cyclesRes.state === 'ok' ? { ...cyclesRes, state: 'partial' } : cyclesRes, 'Ciclos de IDCA');
    el.innerHTML = html;
    bindIdcaChrome(el);
    return;
  }

  const pairCycles = cycles.filter(c => c.pair === idcaState.pair);
  const open = pairCycles.filter(c => OPEN_STATES.includes(c.status));
  const hist = pairCycles.filter(c => c.status === 'closed');

  if (idcaState.tab === 'resumen') {
    html += renderIdcaSummary(idcaState.pair, open, cycles);
  } else if (idcaState.tab === 'ciclos') {
    html += renderIdcaCycles(open, hist);
  } else {
    html += renderIdcaActivity(pairCycles);
  }

  el.innerHTML = html;
  bindIdcaChrome(el);
  bindIdcaContent(el, open);
}

function bindIdcaChrome(el) {
  el.querySelectorAll('#idca-pairs button').forEach(b => b.addEventListener('click', () => { idcaState.pair = b.dataset.pair; renderIdca(); }));
  el.querySelectorAll('#idca-tabs button').forEach(b => b.addEventListener('click', () => { idcaState.tab = b.dataset.tab; renderIdca(); }));
}

function renderIdcaSummary(pair, open, allCycles) {
  const c = open[0] || null;
  if (!c) {
    // Sin ciclo abierto: no inventar decisión — estado honesto.
    return `<div class="panel on section"><div class="surface">
      <div class="row topalign"><div><div class="eyebrow" style="margin-bottom:4px">${esc(pair)}</div>
      <div class="big">Sin posición abierta</div></div><span class="pill gold">Sin orden</span></div>
      <p class="small muted" style="line-height:1.5;margin:12px 0 0">No hay ningún ciclo abierto de ${esc(assetName(pair))}. El motor evalúa sus condiciones de entrada de forma continua, pero los niveles exactos de decisión no están expuestos en el contrato de lectura actual; cuando exista un ciclo, esta tarjeta mostrará sus niveles reales con fecha y fuente.</p>
      <div class="steps"><div class="step"><b>1 · Caída</b>Sin dato</div><div class="step"><b>2 · Rebote</b>Sin dato</div><div class="step"><b>3 · Compra</b>Sin decidir</div></div>
      <p class="note">Los pasos solo se iluminan cuando el estado real del motor los justifica; un precio aislado nunca implica una compra futura.</p></div></div>`;
  }
  const sim = c.mode !== 'live';
  const prot = PROTECTED_STATES.includes(c.status);
  const cur = c.currentPrice, ref = c.avgEntryPrice, next = c.nextBuyPrice, tp = c.tpTargetPrice;
  const decision = prot ? 'Protección activada' : 'Posición en seguimiento';
  const explanation = prot
    ? `El motor ya compró y la protección (${cycleStatusLabel(c.status)}) está activada. No hay recomendación: solo se describe el estado persistido.`
    : 'El motor ya compró en este ciclo y vigila el precio. Las condiciones exactas de la próxima acción dependen del estado interno del motor, no de un precio aislado.';
  return `<div class="panel on section"><div class="surface">
    <div class="row topalign"><div><div class="eyebrow" style="margin-bottom:4px">${esc(pair)}</div>
    <div class="big">${esc(decision)}</div></div>
    <span class="pill ${sim ? 'gold' : ''}">${sim ? 'simulación' : prot ? 'protegida' : 'abierta'}</span></div>
    <p class="small muted" style="line-height:1.5;margin:12px 0 0">${esc(explanation)}</p>
    <div class="steps">
      <div class="step done"><b>1 · Compra</b>Ejecutada</div>
      <div class="step ${prot ? 'done' : 'current'}"><b>2 · Seguimiento</b>${prot ? 'con protección' : 'en curso'}</div>
      <div class="step ${prot ? 'current' : ''}"><b>3 · Venta</b>${tp != null ? 'con objetivo' : 'sin objetivo verificado'}</div>
    </div>
    <div class="fact"><span class="muted">Precio observado</span><b>${fmtUsd(cur)}</b></div>
    <div class="fact"><span class="muted">Precio medio de compra</span><b>${fmtUsd(ref)}</b></div>
    <div class="fact"><span class="muted">Próxima compra si baja</span><b class="cyan">${fmtUsd(next)}</b></div>
    <div class="fact"><span class="muted">Objetivo de venta</span><b>${fmtUsd(tp)}</b></div>
    <div class="row" style="margin-top:4px"><span class="small muted">Alcanzar un nivel no garantiza ninguna operación.</span>
    <button class="outline-link" data-tab-link="actividad">Ver actividad</button></div></div>
    <div class="section mini-grid">
      <div class="mini-cell"><span class="small muted">Invertido</span><strong>${fmtUsd(c.capitalUsedUsd)}</strong></div>
      <div class="mini-cell"><span class="small muted">Resultado actual</span><strong class="${(c.unrealizedPnlUsd ?? 0) >= 0 ? 'mint' : 'coral'}">${fmtUsd(c.unrealizedPnlUsd)}</strong></div>
    </div>
    <p class="note">Niveles leídos del estado persistido del motor${c.lastBuyAt ? ' · última compra ' + fmtTs(c.lastBuyAt) : ''}. ${c.marketScore == null ? 'La puntuación de mercado no está registrada para esta posición.' : ''}</p></div>`;
}

function renderIdcaCycles(open, hist) {
  const modeFilter = idcaState.modeFilter;
  const applyFilter = list => modeFilter === 'todas' ? list : list.filter(c => (modeFilter === 'real') === (c.mode === 'live'));
  const openF = applyFilter(open), histF = applyFilter(hist);
  let html = `<div class="panel on section">
    <div class="filter" id="idca-modefilter" aria-label="Real o simulación">
      <button class="${modeFilter === 'todas' ? 'on' : ''}" data-mf="todas">Todas</button>
      <button class="${modeFilter === 'real' ? 'on' : ''}" data-mf="real">Reales</button>
      <button class="${modeFilter === 'simulacion' ? 'on' : ''}" data-mf="simulacion">Simulación</button>
    </div>`;
  if (!openF.length && !histF.length) {
    html += `<div class="surface"><div class="empty">Todavía no hay ciclos registrados con este filtro.<br>Cuando el motor abra una posición aparecerá aquí con sus datos reales.</div></div>`;
  }
  for (const c of openF) {
    const sim = c.mode !== 'live';
    const expanded = idcaState.open[c.id];
    html += `<div class="surface position" data-cyc="${esc(c.id)}">
      <div class="row topalign"><div><div class="strong">Ciclo abierto · ${esc(assetName(c.pair))}</div>
      <div class="small muted">${c.buyCount ?? '—'} compras · ${cycleStatusLabel(c.status)}</div></div>
      <span class="pill ${sim ? 'gold' : ''}">${sim ? 'simulación' : 'real'}</span></div>
      <div class="mini-grid" style="margin-top:15px">
        <div class="mini-cell"><span class="small muted">Invertido</span><strong>${fmtUsd(c.capitalUsedUsd)}</strong></div>
        <div class="mini-cell"><span class="small muted">Resultado actual</span><strong class="${(c.unrealizedPnlUsd ?? 0) >= 0 ? 'mint' : 'coral'}">${fmtUsd(c.unrealizedPnlUsd)}</strong></div>
      </div>
      <div class="divider"></div>
      <div class="fact"><span class="muted">Cantidad</span><b>${fmtNum(c.totalQuantity, 8)}</b></div>
      <div class="fact"><span class="muted">Precio medio</span><b>${fmtUsd(c.avgEntryPrice)}</b></div>
      <div class="fact"><span class="muted">Objetivo de venta</span><b>${c.tpTargetPrice != null ? fmtUsd(c.tpTargetPrice) : 'Sin dato verificado'}</b></div>
      <div class="detail" ${expanded ? '' : 'hidden'}>
        <div class="fact"><span class="muted">Próxima compra si baja</span><b>${fmtUsd(c.nextBuyPrice)}</b></div>
        <div class="fact"><span class="muted">Puntuación de mercado del motor</span><b>${c.marketScore != null ? fmtNum(c.marketScore, 0) + ' / 100' : 'Sin dato verificado'}</b></div>
        <div class="fact"><span class="muted">Máximo tras protección</span><b>${fmtUsd(c.highestPriceAfterTp)}</b></div>
        <div class="fact"><span class="muted">Abierto</span><b>${fmtTs(c.startedAt)}</b></div>
        <div class="fact"><span class="muted">Última compra</span><b>${fmtTs(c.lastBuyAt)}</b></div>
      </div>
      <button class="outline-link" data-toggle-cyc="${esc(c.id)}">${expanded ? 'Ocultar detalle' : 'Ver detalle'}</button>
      <p class="note">Las cantidades y comisiones reales requieren conciliación antes de mostrar beneficios o un precio de equilibrio.</p>
    </div>`;
  }
  if (histF.length) {
    const pageSize = 8;
    const pages = Math.max(1, Math.ceil(histF.length / pageSize));
    const page = Math.min(idcaState.histPage, pages - 1);
    const sorted = [...histF].sort((a, b) => Date.parse(b.closedAt || 0) - Date.parse(a.closedAt || 0));
    const slice = sorted.slice(page * pageSize, (page + 1) * pageSize);
    html += `<div class="section"><div class="section-heading"><h2>Historial</h2><span class="small muted">${histF.length} ciclos cerrados</span></div>` +
      slice.map(c => `<div class="surface compact hist-row" data-hist="${esc(c.id)}">
        <div class="row"><span class="strong small">${esc(assetName(c.pair))}${c.mode !== 'live' ? ' · simulación' : ''}</span><span class="small ${(c.realizedPnlUsd ?? 0) >= 0 ? 'mint' : 'coral'}">${fmtUsd(c.realizedPnlUsd)}</span></div>
        <div class="small muted" style="margin-top:5px">${fmtDate(c.startedAt)} → ${fmtDate(c.closedAt)} · ${esc(closeReasonLabel(c.closeReason))} · invertido ${fmtUsd(c.capitalUsedUsd)}</div>
      </div>`).join('');
    if (pages > 1) {
      html += `<div class="row" style="margin-top:10px"><button class="subtle" id="idca-hist-prev" ${page === 0 ? 'disabled' : ''}>← anteriores</button><span class="small muted">página ${page + 1} de ${pages}</span><button class="subtle" id="idca-hist-next" ${page >= pages - 1 ? 'disabled' : ''}>recientes →</button></div>`;
    }
    html += '</div>';
  }
  return html + '</div>';
}

function renderIdcaActivity(pairCycles) {
  const events = [];
  for (const c of pairCycles) {
    const sim = c.mode !== 'live';
    if (c.lastBuyAt) events.push({ ts: c.lastBuyAt, dot: '', title: `Compra registrada · ${assetName(c.pair)}`, body: `Ciclo ${c.status === 'closed' ? 'cerrado' : 'abierto'}${sim ? ' en simulación' : ''}. Es el importe de una compra, no una ganancia.`, sort: Date.parse(c.lastBuyAt) });
    if (c.closedAt) events.push({ ts: c.closedAt, dot: 'wait', title: `Ciclo cerrado · ${assetName(c.pair)}`, body: `${closeReasonLabel(c.closeReason)}. Resultado realizado: ${fmtUsd(c.realizedPnlUsd)}${sim ? ' (simulación)' : ''}, pendiente de verificar con comisiones y cantidades.`, sort: Date.parse(c.closedAt) });
    if (!c.closedAt && c.startedAt && c.status === 'paused') events.push({ ts: c.startedAt, dot: 'wait', title: `Ciclo en pausa · ${assetName(c.pair)}`, body: 'El motor mantiene este ciclo sin actuar. No se envió ninguna orden nueva.', sort: Date.parse(c.startedAt) });
  }
  events.sort((a, b) => (b.sort || 0) - (a.sort || 0));
  const visible = events.slice(0, 30);
  if (!visible.length) {
    return `<div class="panel section"><div class="surface"><div class="empty">Sin actividad registrada para este activo.<br>Las compras, cierres y pausas aparecerán aquí con su fecha real.</div></div></div>`;
  }
  return `<div class="panel section"><div class="surface">` + visible.map(e => `<div class="event"><i class="event-dot ${e.dot}"></i><div>
    <span class="micro muted">${fmtTs(e.ts)}</span><br><strong>${esc(e.title)}</strong><p>${esc(e.body)}</p></div></div>`).join('') +
    `</div><p class="note">La actividad describe eventos reales persistidos por el motor; no incluye recomendaciones.</p></div>`;
}

function bindIdcaContent(el) {
  el.querySelectorAll('[data-mf]').forEach(b => b.addEventListener('click', () => { idcaState.modeFilter = b.dataset.mf; renderIdca(); }));
  el.querySelectorAll('[data-toggle-cyc]').forEach(b => b.addEventListener('click', (ev) => {
    ev.stopPropagation();
    const id = b.dataset.toggleCyc;
    idcaState.open[id] = !idcaState.open[id];
    renderIdca();
  }));
  el.querySelectorAll('[data-tab-link]').forEach(b => b.addEventListener('click', () => { idcaState.tab = b.dataset.tabLink; renderIdca(); }));
  $('#idca-hist-prev')?.addEventListener('click', () => { idcaState.histPage = Math.max(0, idcaState.histPage - 1); renderIdca(); });
  $('#idca-hist-next')?.addEventListener('click', () => { idcaState.histPage += 1; renderIdca(); });
}

// ── MERCADO ─────────────────────────────────────────────────────────────────
async function renderMarket() {
  const el = screens.market;
  const pairs = ['BTC/USD', 'ETH/USD'];
  el.innerHTML = `<div class="headerline"><div><p class="eyebrow">Contexto y precios</p><h1 class="title">Mercado</h1></div><span class="pill blue">Solo lectura</span></div>
    <div class="filter" id="mkt-pairs" aria-label="Activo de mercado">${pairs.map(p => `<button class="${p === marketState.pair ? 'on' : ''}" data-pair="${p}">${esc(assetName(p))}</button>`).join('')}</div>
    <div class="market-layout section"><div class="section" style="margin-top:0">
      <div class="surface"><div class="row"><div><div class="small muted">${esc(marketState.pair)} · precio</div>
        <div class="big" id="mkt-price">—</div><div class="small" id="mkt-change"></div></div>
        <span class="pill gold" id="mkt-zone-pill">Vigilancia</span></div>
        <div id="mkt-zone"><div class="zone-bar"></div>
        <div class="zone-labels"><span>Caída fuerte</span><span>Vigilancia</span><span>Equilibrio</span><span>Subida fuerte</span></div>
        <p class="small muted" style="line-height:1.45;margin:13px 0 0" id="mkt-zone-note">La posición en la barra requiere una puntuación de mercado verificable; el contrato actual no la ofrece para el activo sin ciclo, por eso la barra no muestra posición.</p></div>
      </div></div>
    <div class="surface chart-card">
      <div class="chart-head"><div class="row"><strong id="mkt-chart-name">${esc(assetName(marketState.pair))} · gráfico de velas</strong><span class="micro muted" id="mkt-src"></span></div>
        <div class="small muted">Toca o mueve el dedo sobre el gráfico para ver el detalle de cada vela</div></div>
      <div class="chart-controls">
        <div class="chips" id="mkt-tfs">${[['15m', '15 min'], ['1h', '1 h'], ['4h', '4 h'], ['1d', '1 día']].map(([t, l]) => `<button class="${t === marketState.tf ? 'on' : ''}" data-tf="${t}">${l}</button>`).join('')}</div>
      </div>
      <div class="chart-controls">${rangeControlsHtml('market', marketState)}
        <div class="chips"><button id="mkt-zoom-out" title="Alejar">−</button><button id="mkt-zoom-reset">${marketState.zoom.toFixed(1)}×</button><button id="mkt-zoom-in" title="Acercar">+</button></div>
      </div>
      <div class="chart-area"><div class="tip" id="mkt-tip"></div><svg id="mkt-svg" role="img" aria-label="Velas con volumen"></svg></div>
      <div class="chart-foot"><span id="mkt-from-label"></span><span id="mkt-to-label"></span></div>
      ${dateControlsHtml('market', marketState)}
      <div class="small coral" id="market-date-error"></div>
      <p class="small muted" id="mkt-meta" style="margin:8px 4px 0"></p>
    </div></div>
    <div class="section surface compact">
      <div class="fact"><span class="muted">Tendencia</span><b>Sin dato verificado</b></div>
      <div class="fact"><span class="muted">Soporte</span><b>Sin dato verificado</b></div>
      <div class="fact"><span class="muted">Resistencia</span><b>Sin dato verificado</b></div>
      <div class="fact"><span class="muted">Origen y fecha</span><b id="mkt-origin">—</b></div>
    </div>`;
  el.querySelectorAll('#mkt-pairs button').forEach(b => b.addEventListener('click', () => { marketState.pair = b.dataset.pair; renderMarket(); }));
  el.querySelectorAll('#mkt-tfs button').forEach(b => b.addEventListener('click', () => { marketState.tf = b.dataset.tf; renderMarket(); }));
  bindRangeAndDates(el, 'market', marketState, renderMarket);
  $('#mkt-zoom-in')?.addEventListener('click', () => { marketState.zoom = Math.min(8, marketState.zoom * 1.5); loadChart(); });
  $('#mkt-zoom-out')?.addEventListener('click', () => { marketState.zoom = Math.max(1, marketState.zoom / 1.5); loadChart(); });
  $('#mkt-zoom-reset')?.addEventListener('click', () => { marketState.zoom = 1; loadChart(); });
  loadChart();
}

async function loadChart() {
  const gen = ++generations.market;
  const { pair, tf } = marketState;
  const [tick, candles] = await Promise.all([
    apiGet(R.marketTicker(pair)),
    apiGet(R.marketCandles(pair, tf) + rangeParams(marketState)),
  ]);
  if (gen !== generations.market) return; // el usuario cambió de activo/rango: descartar
  const t = tick.state === 'ok' ? normTicker(tick.data) : null;
  const priceEl = $('#mkt-price');
  if (priceEl) priceEl.textContent = fmtUsd(t?.price);
  const ch = $('#mkt-change');
  if (ch) ch.innerHTML = t?.change24hPct != null ? `<span class="${t.change24hPct >= 0 ? 'mint' : 'coral'}">${fmtPct(t.change24hPct)} en 24 h</span>` : '';
  const origEl = $('#mkt-origin');
  if (origEl) origEl.textContent = `${t?.source || 'fuente no indicada'}${t?.ts ? ' · ' + fmtTs(t.ts) : ''}`;
  const srcEl = $('#mkt-src');
  if (srcEl) srcEl.innerHTML = t?.ts ? freshness(t.ts) : '';
  const svg = $('#mkt-svg'), meta = $('#mkt-meta');
  if (!svg) return;
  const allRows = candles.state === 'ok' ? normalizeCandleRows(candles.data) : [];
  if (!allRows.length) {
    svg.innerHTML = '';
    if (meta) meta.textContent = candles.state === 'ok' ? 'Sin velas disponibles en este intervalo.' : 'No se pudieron cargar las velas.';
    return;
  }
  // Ventana inicial legible; el zoom aleja hasta cubrir todo el rango cargado.
  const visibleCount = Math.max(12, Math.min(allRows.length, Math.ceil(60 / marketState.zoom) + Math.ceil((marketState.zoom - 1) * 10)));
  const rows = allRows.slice(-Math.min(allRows.length, Math.ceil(visibleCount * (1 + (marketState.zoom - 1) * 0.5))));
  const W = 720, H = 245;
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.innerHTML = candleChart(rows, { W, H, id: 'market' });
  bindChartInteractions(svg, rows, $('#mkt-tip'), { W, id: 'market' });
  const from = $('#mkt-from-label'), to = $('#mkt-to-label');
  if (from) from.textContent = shortDate(rows[0].t);
  if (to) to.textContent = shortDate(rows[rows.length - 1].t);
  const coverage = candles.data?.coverage;
  if (meta) {
    const limited = coverage && coverage.availableCandles > coverage.returnedCandles ? ' · el histórico disponible del proveedor acota este rango' : '';
    meta.innerHTML = `${rows.length} de ${allRows.length} velas de ${esc(marketState.tf)} · ${rangeLabel(marketState)}${t?.ts ? ' · precio ' + fmtTs(t.ts) : ''}${limited}`;
  }
  svg.onwheel = (ev) => {
    ev.preventDefault();
    marketState.zoom = Math.max(1, Math.min(8, marketState.zoom * (ev.deltaY < 0 ? 1.25 : 0.8)));
    const label = $('#mkt-zoom-reset'); if (label) label.textContent = marketState.zoom.toFixed(1) + '×';
    loadChart();
  };
}

// ── FISCAL ──────────────────────────────────────────────────────────────────
function opTypeLabel(t) {
  const m = { trade_buy: 'Compra', trade_sell: 'Venta', buy: 'Compra', sell: 'Venta', deposit: 'Depósito', withdrawal: 'Retirada', conversion: 'Conversión', staking: 'Staking', transfer: 'Transferencia' };
  return m[t] || 'Operación';
}
function opKind(t) {
  if (t === 'trade_sell' || t === 'sell') return 'venta';
  if (t === 'trade_buy' || t === 'buy') return 'compra';
  return 'otra';
}

async function renderFiscal() {
  const el = screens.fiscal;
  el.innerHTML = '<div class="empty"><span class="spinner"></span> Consultando…</div>';
  const q = new URLSearchParams();
  if (fiscalState.year) q.set('year', fiscalState.year);
  if (fiscalState.asset) q.set('asset', fiscalState.asset);
  if (fiscalState.type && fiscalState.type !== 'todas') q.set('type', fiscalState.type);
  q.set('limit', String(fiscalState.pageSize));
  q.set('offset', String(fiscalState.page * fiscalState.pageSize));
  const [sum, ops, lotsRes, report] = await Promise.all([
    apiGet(R.fiscoSummary),
    apiGet(R.fiscoOperations('?' + q.toString())),
    apiGet(R.fiscoLots + '?closed=all&limit=200'),
    apiGet(R.fiscoReports(fiscalState.year)),
  ]);

  let html = `<div class="headerline"><div><p class="eyebrow">Tus movimientos, con contexto</p><h1 class="title">Fiscal</h1></div><span class="pill blue">Solo lectura</span></div>
    <p class="lead">Consulta las operaciones, comprueba de qué compras procede cada venta y descubre qué datos faltan antes de obtener un resultado. Nada aquí es un cálculo de impuestos.</p>`;

  if (sum.state === 'error' && sum.data?.error === 'fiscal_unavailable') {
    el.innerHTML = html + `<div class="surface"><div class="pill coral">Registro no disponible</div><p class="small muted" style="margin:8px 0 0">${esc(sum.data.detail || 'El registro fiscal no está disponible en este momento.')}</p></div>`;
    return;
  }

  // Cabecera del ejercicio seleccionado con cobertura.
  const years = sum.state === 'ok' && Array.isArray(sum.data?.years) ? sum.data.years : [];
  const yearChoices = years.map(y => String(y.year));
  const selectedYear = fiscalState.year || (yearChoices[0] ?? '');
  html += `<section class="section surface fiscal-overview" aria-label="Resumen del ejercicio">
    <div class="row"><div><span class="small muted">Ejercicio</span><div class="big">${esc(selectedYear || 'sin datos')}</div></div>
    ${years.length ? '<span class="pill gold">Por revisar</span>' : '<span class="pill blue">Sin operaciones</span>'}</div>
    <div class="row" style="margin-top:10px"><span class="small muted">Operaciones registradas</span><span class="strong small">${fmtNum(sum.state === 'ok' ? sum.data?.operationCount : null, 0)}</span></div>
    <div class="chips" id="fiscal-years" style="margin-top:10px">${yearChoices.map(y => `<button class="${y === selectedYear ? 'on' : ''}" data-year="${y}">${y}</button>`).join('')}</div>
    <p class="note">Las compras y ventas se consultan en «Operaciones». «Lotes» muestra qué compra se vincula a cada venta. El resultado fiscal solo tiene sentido con registros completos y conciliados; ningún total se presenta como impuesto a pagar.</p>
  </section>
  <div class="tabs fiscal-tabs" id="fiscal-tabs" aria-label="Secciones fiscales">
    <button class="${fiscalState.tab === 'resumen' ? 'on' : ''}" data-ftab="resumen">Resumen</button>
    <button class="${fiscalState.tab === 'operaciones' ? 'on' : ''}" data-ftab="operaciones">Operaciones</button>
    <button class="${fiscalState.tab === 'lotes' ? 'on' : ''}" data-ftab="lotes">Lotes</button>
    <button class="${fiscalState.tab === 'informes' ? 'on' : ''}" data-ftab="informes">Informes</button>
  </div>`;

  if (fiscalState.tab === 'resumen') html += renderFiscalResumen(sum, ops);
  else if (fiscalState.tab === 'operaciones') html += renderFiscalOperaciones(ops);
  else if (fiscalState.tab === 'lotes') html += renderFiscalLotes(lotsRes);
  else html += renderFiscalInformes(report, sum);

  el.innerHTML = html;
  el.querySelectorAll('#fiscal-tabs button').forEach(b => b.addEventListener('click', () => { fiscalState.tab = b.dataset.ftab; renderFiscal(); }));
  el.querySelectorAll('#fiscal-years button').forEach(b => b.addEventListener('click', () => { fiscalState.year = b.dataset.year === selectedYear ? '' : b.dataset.year; fiscalState.page = 0; renderFiscal(); }));
  bindFiscalPanels(el, ops);
}

function renderFiscalResumen(sum, ops) {
  let html = `<div class="panel on section"><div class="section-heading"><h2>Cómo leer esta sección</h2></div>
    <div class="surface compact">
      <div class="fiscal-explain"><span class="fiscal-number">1</span><div><strong>Operaciones</strong><p>Compras, ventas y comisiones, con su fecha y plataforma.</p></div></div>
      <div class="fiscal-explain"><span class="fiscal-number">2</span><div><strong>Lotes</strong><p>Las compras que se relacionan con una venta y la cantidad que queda.</p></div></div>
      <div class="fiscal-explain"><span class="fiscal-number">3</span><div><strong>Resultado e informes</strong><p>Solo cuando los registros estén completos y conciliados.</p></div></div>
    </div>
    <div class="section-heading section"><h2>Estado de la información</h2></div><div class="surface compact">`;
  if (sum.state === 'ok' && sum.data) {
    const s = sum.data;
    html += `<div class="fact"><span class="muted">Operaciones</span><b>${fmtNum(s.operationCount, 0)} registradas</b></div>`;
    for (const y of (Array.isArray(s.years) ? s.years : [])) {
      html += `<div class="fact"><span class="muted">Resultado realizado ${esc(String(y.year))}</span><b class="${(y.totalGainLossEur ?? 0) >= 0 ? 'mint' : 'coral'}">${fmtEur(y.totalGainLossEur)}</b></div>`;
    }
    html += `<div class="fact"><span class="muted">Conciliación</span><b class="gold">Verifica importes antes de usar resultados</b></div>`;
  } else {
    html += `<div class="fact"><span class="muted">Resumen</span><b class="coral">No disponible</b></div>`;
  }
  html += `</div>`;
  // Última operación visible con acceso a detalle.
  if (ops.state === 'ok') {
    const list = (Array.isArray(ops.data) ? ops.data : ops.data?.operations || []).map(normFiscoOperation).filter(Boolean);
    const last = list.sort((a, b) => Date.parse(b.ts || 0) - Date.parse(a.ts || 0))[0];
    if (last) {
      const kind = opKind(last.type);
      html += `<div class="section-heading section"><h2>Última operación</h2><button class="subtle" data-goto-ops>Ver todas</button></div>
        <button class="operation-row" data-op="${esc(last.id)}">
          <span class="operation-symbol ${kind === 'venta' ? 'sale' : 'buy'}">${kind === 'venta' ? '↗' : '↘'}</span>
          <span class="operation-main"><strong>${esc(opTypeLabel(last.type))} de ${esc(assetName((last.pair || '') ))}</strong><span>${fmtTs(last.ts)} · ${esc(last.platform || '')} · ${fmtNum(last.quantity, 8)} ${esc(last.asset || '')}</span></span>
          <span class="operation-end"><strong>${fmtEur(last.totalEur)}</strong><span>Ver detalle ›</span></span>
        </button>`;
    }
  }
  return html + '</div>';
}

function renderFiscalOperaciones(ops) {
  if (ops.state !== 'ok') return `<div class="panel section">${cardState(ops, 'Operaciones') || ''}</div>`;
  const list = (Array.isArray(ops.data) ? ops.data : ops.data?.operations || []).map(normFiscoOperation).filter(Boolean);
  const total = Number(ops.data?.total ?? list.length);
  const pages = Math.max(1, Math.ceil(total / fiscalState.pageSize));
  let html = `<div class="panel section"><div class="section-heading"><h2>Operaciones</h2><span class="small muted" id="operation-count">${fmtNum(total, 0)} ${total === 1 ? 'operación' : 'operaciones'}</span></div>
    <p class="small muted" style="line-height:1.5;margin:0 0 12px">Toca una operación para ver su precio, cantidad, comisión y relación con los lotes. El importe de una compra o venta no es por sí mismo una ganancia ni una pérdida.</p>
    <div class="filter fiscal-filter" id="fiscal-type-filter" aria-label="Filtrar operaciones">
      <button class="${!fiscalState.type || fiscalState.type === 'todas' ? 'on' : ''}" data-ftype="todas">Todas</button>
      <button class="${fiscalState.type === 'trade_buy' ? 'on' : ''}" data-ftype="trade_buy">Compras</button>
      <button class="${fiscalState.type === 'trade_sell' ? 'on' : ''}" data-ftype="trade_sell">Ventas</button>
    </div>`;
  if (!list.length) {
    html += `<div class="surface"><div class="empty">No hay operaciones que coincidan con estos filtros.</div></div>`;
  } else {
    const sorted = list.sort((a, b) => Date.parse(b.ts || 0) - Date.parse(a.ts || 0));
    html += `<div class="fiscal-list">` + sorted.map(o => {
      const kind = opKind(o.type);
      return `<button class="operation-row" data-op="${esc(o.id)}">
        <span class="operation-symbol ${kind === 'venta' ? 'sale' : 'buy'}">${kind === 'venta' ? '↗' : '↘'}</span>
        <span class="operation-main"><strong>${esc(opTypeLabel(o.type))} de ${esc(assetName(o.pair || ''))}</strong><span>${fmtTs(o.ts)} · ${esc(o.platform || '')} · ${fmtNum(o.quantity, 8)} ${esc(o.asset || '')}</span></span>
        <span class="operation-end"><strong>${fmtEur(o.totalEur)}</strong><span>Ver detalle ›</span></span>
      </button>`;
    }).join('') + '</div>';
  }
  html += `<div class="row" style="margin-top:10px"><button class="subtle" id="fiscal-prev" ${fiscalState.page === 0 ? 'disabled' : ''}>← anterior</button><span class="small muted">página ${fiscalState.page + 1} de ${pages}</span><button class="subtle" id="fiscal-next" ${fiscalState.page >= pages - 1 ? 'disabled' : ''}>siguiente →</button></div>
    <div class="surface compact" style="margin-top:12px"><div class="row">
    <input class="inp" id="fiscal-asset" placeholder="Activo" value="${esc(fiscalState.asset)}" style="text-transform:uppercase;max-width:110px">
    <button class="btn ghost" id="fiscal-apply" style="margin:0">Filtrar por activo</button></div></div></div>`;
  return html;
}

function renderFiscalLotes(lotsRes) {
  if (lotsRes.state !== 'ok') return `<div class="panel section">${cardState(lotsRes, 'Lotes') || ''}</div>`;
  const lots = Array.isArray(lotsRes.data?.lots) ? lotsRes.data.lots : [];
  const openLots = lots.filter(l => l && (l.remainingQty ?? 0) > 0);
  const closedLots = lots.filter(l => l && !(l.remainingQty > 0));
  let html = `<div class="panel section"><div class="inline-alert">Un lote es una compra concreta. Para entender una venta, hay que saber de qué lote salió la cantidad vendida y qué coste se le atribuye. La relación procede del registro FISCO; las asignaciones pendientes o ambiguas se marcarían explícitamente.</div>
    <div class="section-heading section"><h2>Lotes abiertos</h2><span class="small muted">${openLots.length}</span></div>`;
  if (!openLots.length) {
    html += `<div class="surface"><div class="empty">No hay lotes abiertos en el registro con estos filtros.</div></div>`;
  } else {
    html += openLots.slice(0, 100).map(l => `<div class="surface section compact">
      <div class="row"><div><strong>${esc(assetName((l.asset || '') + '/USD'))} · compra del ${fmtDate(l.acquiredAt)}</strong>
      <div class="small muted">${fmtNum(l.quantity, 8)} ${esc(l.asset || '')} adquiridos · coste ${fmtEur(l.unitCostEur)}/unidad</div></div>
      <span class="pill blue">${(l.remainingQty ?? 0) < (l.quantity ?? 0) ? 'Parcial' : 'Disponible'}</span></div>
      <div class="divider"></div>
      <div class="fact"><span class="muted">Cantidad que queda</span><b>${fmtNum(l.remainingQty, 8)} ${esc(l.asset || '')}</b></div>
      <div class="fact"><span class="muted">Coste total del lote</span><b>${fmtEur(l.costEur)}</b></div>
      ${l.operationId != null ? `<button class="outline-link" data-op="${esc(l.operationId)}">Ver compra</button>` : ''}
    </div>`).join('');
  }
  if (closedLots.length) {
    html += `<div class="section-heading section"><h2>Lotes agotados</h2><span class="small muted">${closedLots.length}</span></div>
      <div class="surface compact"><p class="small muted" style="margin:0">${closedLots.length} lotes completamente vendidos o cerrados. Su detalle está en las operaciones vinculadas.</p></div>`;
  }
  return html + '</div>';
}

function renderFiscalInformes(report, sum) {
  let html = `<div class="panel section">`;
  if (report.state === 'ok' && report.data?.totals) {
    const r = report.data;
    html += `<div class="surface"><div class="row"><div><strong>Informe del ejercicio ${esc(String(r.year ?? 'consolidado'))}</strong>
      <div class="small muted">Generado desde el resumen persistido${r.generatedAt ? ' · ' + fmtTs(r.generatedAt) : ''}</div></div>
      <span class="pill gold">Por revisar</span></div><div class="divider"></div>
      <div class="fact"><span class="muted">Operaciones del ejercicio</span><b>${fmtNum(r.operationCount, 0)}</b></div>
      <div class="fact"><span class="muted">Base de coste</span><b>${fmtEur(r.totals.costBasisEur)}</b></div>
      <div class="fact"><span class="muted">Valor de transmisión</span><b>${fmtEur(r.totals.proceedsEur)}</b></div>
      <div class="fact"><span class="muted">Resultado realizado</span><b class="${(r.totals.gainLossEur ?? 0) >= 0 ? 'mint' : 'coral'}">${fmtEur(r.totals.gainLossEur)}</b></div>
      <div class="fact"><span class="muted">Comisiones</span><b>${fmtEur(r.totals.feesEur)}</b></div>
      <p class="note">Resultado realizado frente a importes de compra y venta: no es un impuesto a pagar ni una recomendación. ${esc(r.note || '')}</p></div>`;
  } else if (report.state === 'ok') {
    html += `<div class="surface"><div class="empty">No hay resumen persistido para el ejercicio seleccionado. El registro lo genera al sincronizar y conciliar; un informe ausente no se sustituye por cifras estimadas.</div></div>`;
  } else {
    html += cardState(report, 'Informes');
  }
  if (sum.state === 'ok' && Array.isArray(sum.data?.years) && sum.data.years.length) {
    html += `<div class="section-heading section"><h2>Totales por ejercicio</h2></div><div class="surface compact">` +
      sum.data.years.map(y => `<div class="fact"><span class="muted">Ejercicio ${esc(String(y.year))}</span><b class="${(y.totalGainLossEur ?? 0) >= 0 ? 'mint' : 'coral'}">${fmtEur(y.totalGainLossEur)}</b></div>
        <div class="fact"><span class="muted small" style="padding-left:10px">Comisiones</span><span class="small">${fmtEur(y.totalFeesEur)}</span></div>`).join('') + '</div>';
  }
  return html + '</div>';
}

function bindFiscalPanels(el) {
  el.querySelectorAll('[data-ftype]').forEach(b => b.addEventListener('click', () => {
    fiscalState.type = b.dataset.ftype === 'todas' ? '' : b.dataset.ftype;
    fiscalState.page = 0;
    renderFiscal();
  }));
  el.querySelectorAll('[data-goto-ops]').forEach(b => b.addEventListener('click', () => { fiscalState.tab = 'operaciones'; renderFiscal(); }));
  $('#fiscal-apply')?.addEventListener('click', () => {
    fiscalState.asset = ($('#fiscal-asset')?.value || '').trim().toUpperCase();
    fiscalState.page = 0;
    renderFiscal();
  });
  $('#fiscal-prev')?.addEventListener('click', () => { fiscalState.page = Math.max(0, fiscalState.page - 1); renderFiscal(); });
  $('#fiscal-next')?.addEventListener('click', () => { fiscalState.page += 1; renderFiscal(); });
  el.querySelectorAll('[data-op]').forEach(b => b.addEventListener('click', async (ev) => {
    ev.stopPropagation();
    const detail = await apiGet(`/orion/v1/fiscal/operations/${b.dataset.op}`);
    if (detail.state === 'ok' && detail.data?.operation) openFiscalDetail(detail.data.operation, detail.data.disposals || []);
  }));
}

function openFiscalDetail(o, disposals) {
  const sheet = $('#sheet');
  const kind = opKind(o.type);
  const gainTotal = disposals.reduce((acc, d) => acc + (d.gainLossEur ?? 0), 0);
  const isSell = kind === 'venta';
  sheet.innerHTML = `<div class="fiscal-detail-head"><div><p class="eyebrow">Detalle de la operación</p><h2>${esc(opTypeLabel(o.type))} de ${esc(assetName(o.pair || ''))}</h2></div><button class="fiscal-close" id="fclose" aria-label="Cerrar detalle">×</button></div>
    <span class="pill blue">${isSell ? 'Venta registrada' : kind === 'compra' ? 'Compra registrada' : 'Operación registrada'}</span>
    <div class="fiscal-detail-total">${fmtEur(o.totalEur)}</div>
    <div class="fiscal-detail-subtitle">${fmtDate(o.ts)} · ${esc(o.platform || 'plataforma no indicada')}${o.pair ? ' · ' + esc(o.pair) : ''}</div>
    <div class="fact"><span class="muted">Cantidad</span><b>${fmtNum(o.quantity, 8)} ${esc(o.asset || '')}</b></div>
    <div class="fact"><span class="muted">Precio unitario</span><b>${fmtEur(o.priceEur)}</b></div>
    <div class="fact"><span class="muted">Comisión</span><b>${fmtEur(o.feeEur)}</b></div>
    <div class="fact"><span class="muted">Persistida</span><b>${fmtTs(o.persistedAt)}</b></div>
    <div class="fact"><span class="muted">Referencia externa</span><b class="micro">${esc(o.externalId || '—')}</b></div>
    ${disposals.length ? `<div class="divider"></div>
    <div class="small strong" style="margin-bottom:6px">Vinculación FIFO (coste real por lote)</div>` +
    disposals.map(d => `<div class="fact"><span class="muted small">lote del ${fmtTs(d.lotAcquiredAt)} a ${fmtEur(d.lotUnitCostEur)}/unidad</span><span class="small ${(d.gainLossEur ?? 0) >= 0 ? 'mint' : 'coral'}">${fmtEur(d.gainLossEur)}</span></div>`).join('') +
    `<div class="fact"><span class="muted strong">Resultado realizado</span><b class="${gainTotal >= 0 ? 'mint' : 'coral'}">${fmtEur(gainTotal)}</b></div>` :
    isSell ? `<div class="divider"></div><p class="small muted">Esta venta todavía no tiene lotes vinculados en el registro; su resultado fiscal queda pendiente de conciliación.</p>` :
    `<div class="divider"></div><p class="small muted">Es una compra: su importe no es una ganancia. El lote queda disponible para relacionarlo con una venta posterior.</p>`}
    <div class="fiscal-detail-note">Registro informativo persistido desde las plataformas, en EUR, con vinculación FIFO real cuando existe. Verifica los datos con tu asesor fiscal; ORIÓN no calcula obligaciones tributarias.</div>`;
  $('#modal').classList.add('on');
  $('#fclose').addEventListener('click', closeModal);
}

// ── avisos
function openNotifications() {
  const notes = visibleNotices();
  const sheet = $('#sheet');
  sheet.innerHTML = `<div class="fiscal-detail-head"><h2>Avisos</h2><button class="fiscal-close" id="fclose">×</button></div>` +
    (notes.length ? notes.map(n => `<div class="notif-item ${esc(n.kind)}">
      <div class="row topalign"><span class="small strong">${esc(n.title)}</span><button class="subtle" data-dismiss="${esc(n.eventKey)}">descartar</button></div>
      <div class="small muted">${esc(n.body || '')}</div><small>${fmtTs(noticeTs(n))}</small></div>`).join('') +
      `<button class="btn ghost" id="notif-clear">Descartar todos</button>`
      : '<div class="empty">No hay avisos. Los eventos relevantes de tu cuenta aparecerán aquí.</div>');
  $('#modal').classList.add('on');
  $('#fclose').addEventListener('click', closeModal);
  sheet.querySelectorAll('[data-dismiss]').forEach(b => b.addEventListener('click', () => { dismiss(b.dataset.dismiss); closeModal(); updateBadge(); }));
  $('#notif-clear')?.addEventListener('click', () => { clearAll(); closeModal(); updateBadge(); });
  markAllRead();
  updateBadge();
}
function openConfig() {
  const sheet = $('#sheet');
  sheet.innerHTML = `<div class="fiscal-detail-head"><h2>Configuración</h2><button class="fiscal-close" id="fclose">×</button></div>
    <p class="small muted">ORIÓN es una aplicación de solo lectura. No contiene ningún control capaz de operar.</p>
    <label class="fl">Servidor</label><input class="inp" id="cfg-server" value="${esc(CONFIG.apiBase)}" spellcheck="false">
    <button class="btn ghost" id="cfg-save-server">Guardar servidor</button>
    <div class="divider"></div>
    <button class="btn ghost" id="cfg-push">Activar avisos en este dispositivo</button>
    <p class="small muted" id="cfg-push-state" style="margin-top:6px"></p>
    <div class="push-prefs" id="push-prefs">
      <label class="small"><input type="checkbox" data-pref="apertura"> Aperturas</label>
      <label class="small"><input type="checkbox" data-pref="cierre"> Cierres</label>
      <label class="small"><input type="checkbox" data-pref="oportunidad"> Oportunidades</label>
      <label class="small"><input type="checkbox" data-pref="fiscal"> Registros fiscales</label>
    </div>
    <div class="divider"></div>
    <button class="btn ghost" id="cfg-unpair" style="border-color:#7a4450;color:#fa9aa8">Desvincular este dispositivo</button>
    <p class="note">Al desvincular se revoca la sesión y este dispositivo deja de recibir datos y avisos.</p>`;
  $('#modal').classList.add('on');
  $('#fclose').addEventListener('click', closeModal);
  $('#cfg-save-server').addEventListener('click', async () => {
    try {
      const v = validateApiBase($('#cfg-server').value);
      if ((v !== CONFIG.apiBase || !CONFIG.destinationConfirmed) && !window.confirm('¿Cambiar el servidor de confianza? Se cerrará la sesión local, conservando la clave y los datos. No se enviarán credenciales al destino nuevo hasta vincularlo.')) return;
      await changeApiBase(v, true);
      location.reload();
    } catch (e) { $('#cfg-push-state').textContent = String(e.message || e); }
  });
  $('#cfg-push').addEventListener('click', async () => {
    $('#cfg-push-state').innerHTML = '<span class="spinner"></span> Activando…';
    const perm = await ensurePushPermission();
    if (perm !== 'granted') { $('#cfg-push-state').textContent = 'Permiso de notificaciones no concedido por el sistema.'; return; }
    const r = await registerPushSubscription();
    $('#cfg-push-state').textContent = r.ok ? 'Avisos activados en este dispositivo.' : 'No se pudieron activar: ' + r.reason;
  });
  getPushPreferences().then(prefs => {
    const p = prefs || { apertura: true, cierre: true, oportunidad: true, fiscal: true };
    sheet.querySelectorAll('[data-pref]').forEach(box => { box.checked = p[box.dataset.pref] !== false; });
  });
  sheet.querySelectorAll('[data-pref]').forEach(box => box.addEventListener('change', async () => {
    const saved = await savePushPreferences({ [box.dataset.pref]: box.checked });
    if (saved) $('#cfg-push-state').textContent = 'Preferencias de avisos actualizadas.';
  }));
  $('#cfg-unpair').addEventListener('click', async () => {
    const result = await unpair();
    if (!result.ok) { $('#cfg-push-state').textContent = result.error; return; }
    closeModal();
    location.reload();
  });
}
function closeModal() { $('#modal').classList.remove('on'); }
function updateBadge() {
  const n = unreadCount();
  const badge = $('#notif-badge');
  badge.hidden = n === 0;
  badge.textContent = n > 9 ? '9+' : String(n);
}

// ── sondeo de avisos del backend (complemento del push)
async function pollNotices() {
  if (!paired) return;
  const r = await apiGet(R.orionNotifications);
  if (r.state === 'ok' && Array.isArray(r.data?.notifications ?? r.data)) {
    for (const raw of (r.data.notifications ?? r.data)) {
      if (upsertNotice(raw)) { /* upsert deduplicado */ }
    }
    updateBadge();
  }
}

// ── arranque
function render() {
  if (!paired) return;
  ({ home: renderHome, idca: renderIdca, market: renderMarket, fiscal: renderFiscal })[current]();
}

async function boot() {
  if (!paired) paired = await refreshSessionIfNeeded();
  document.querySelectorAll('#nav button').forEach(b => b.addEventListener('click', () => show(b.dataset.go)));
  document.addEventListener('click', e => { if (e.target.closest('[data-retry]')) { refreshSessionIfNeeded(); render(); } });
  $('#btn-notifs').addEventListener('click', openNotifications);
  $('#btn-config').addEventListener('click', openConfig);
  window.addEventListener('orion:open-notice', () => { if (paired) openNotifications(); });
  $('#modal').addEventListener('click', (e) => { if (e.target === $('#modal')) closeModal(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeModal(); });
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('sw.js').catch(() => { });
  }
  if (!paired) {
    $('#pair-server').value = CONFIG.apiBase;
    $('#pair-submit').addEventListener('click', async () => {
      const btn = $('#pair-submit');
      const err = $('#pair-error');
      err.hidden = true;
      btn.disabled = true;
      btn.innerHTML = '<span class="spinner"></span> Vinculando…';
      let r;
      try {
        const destination = validateApiBase($('#pair-server').value);
        const approved = destination === CONFIG.apiBase && CONFIG.destinationConfirmed || window.confirm('¿Confiar en este servidor para vincular ORIÓN? Introduce tu código solo en el servidor autorizado.');
        r = approved ? await pairWithPersonalCode(destination, $('#pair-code').value, { confirmServerChange: true })
          : { ok: false, error: 'Cambio de servidor cancelado. No se han enviado credenciales.' };
      } catch (e) { r = { ok: false, error: String(e.message || e) }; }
      btn.disabled = false;
      btn.textContent = 'Vincular';
      if (!r.ok) {
        err.hidden = false;
        err.textContent = r.error;
        return;
      }
      $('#pair-code').value = '';
      paired = true;
      enterApp();
    });
    return;
  }
  await refreshSessionIfNeeded();
  enterApp();
}

function enterApp() {
  $('#scr-pair').classList.remove('on');
  $('#nav').hidden = false;
  $('#btn-notifs').hidden = false;
  $('#btn-config').hidden = false;
  show('home');
  pollNotices();
  setInterval(pollNotices, 60e3);
  setInterval(() => { if (document.visibilityState === 'visible') render(); }, 90e3);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { refreshSessionIfNeeded(); render(); pollNotices(); } });
}

boot();
