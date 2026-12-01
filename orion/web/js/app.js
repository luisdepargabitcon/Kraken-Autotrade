// ORIÓN app — navegación, pantallas y ciclo de actualización. Solo lectura.
import { CONFIG, session, apiGet, fmtUsd, fmtPct, fmtTs, fmtDate, fmtNum, esc, assetName, validateApiBase, changeApiBase } from './core.js';
import { R, loadAll, normCycle, normTicker, normFiscoOperation } from './data.js';
import { pairWithPersonalCode, refreshSessionIfNeeded, unpair } from './pair.js';
import { visibleNotices, unreadCount, markAllRead, dismiss, clearAll, ensurePushPermission, registerPushSubscription, upsertNotice, noticeTs, getPushPreferences, savePushPreferences } from './notifications.js';

const $ = (s) => document.querySelector(s);
const screens = { home: $('#scr-home'), idca: $('#scr-idca'), market: $('#scr-market'), fiscal: $('#scr-fiscal') };
let current = 'home';
let paired = !!session.get();
let marketState = { pair: 'BTC/USD', tf: '1h', range: null, zoom: 1 };
let idcaState = { open: {}, historyShown: false, pair: 'all', tab: 'summary' };
let fiscalState = { year: '', asset: '', type: '', page: 0, pageSize: 50 };

function show(name) {
  current = name;
  for (const [k, el] of Object.entries(screens)) el.classList.toggle('on', k === name);
  document.querySelectorAll('#nav button').forEach(b => b.classList.toggle('on', b.dataset.go === name));
  render();
}

// ── utilidades de render honesto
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

// ── INICIO — fiel al prototipo: posiciones abiertas primero, gráfica después.
const OPEN_STATES = ['active', 'tp_armed', 'trailing_active', 'paused'];
const PROTECTED_STATES = ['tp_armed', 'trailing_active'];

async function renderHome() {
  const el = screens.home;
  el.innerHTML = '<div class="empty"><span class="spinner"></span> Consultando…</div>';
  const [cyclesRes, snapshot] = await Promise.all([
    apiGet(R.idcaCycles),
    apiGet('/orion/market/snapshot'),
  ]);

  let html = `<p class="eyebrow">Inicio</p><h1 class="title">Tus posiciones</h1>`;

  // ── 1) POSICIONES ABIERTAS primero (protagonistas del prototipo)
  // "Sin posiciones" solo se declara con cobertura completa verificada:
  // respuesta ok Y forma de contrato reconocida (array u objeto con cycles).
  const recognized = Array.isArray(cyclesRes.data) || Array.isArray(cyclesRes.data?.cycles);
  if (cyclesRes.state === 'ok' && recognized) {
    const raw = Array.isArray(cyclesRes.data) ? cyclesRes.data : cyclesRes.data.cycles;
    const cycles = raw.map(normCycle).filter(Boolean);
    const open = cycles.filter(c => OPEN_STATES.includes(c.status));
    if (!open.length) {
      html += `<div class="surface"><div class="empty">No hay posiciones abiertas en este momento.<br>Cuando el motor abra una, aparecerá aquí con sus datos reales.</div></div>`;
    }
    for (const c of open) {
      const sim = c.mode !== 'live';
      const estado = PROTECTED_STATES.includes(c.status) ? 'protegida' : c.status === 'paused' ? 'en pausa' : 'abierta';
      html += `<div class="surface position" data-go-idca>
        <div class="row topalign"><div><span class="asset-name">${esc(assetName(c.pair))}</span> <span class="muted small">${esc(c.pair || '')}</span></div>
        <span class="pill ${sim ? 'gold' : ''}">${sim ? 'simulación' : estado}</span></div>
        <div class="figures">
          <div><span class="small muted">Invertido</span><b>${fmtUsd(c.capitalUsedUsd)}</b></div>
          <div><span class="small muted">Resultado actual</span><b class="${(c.unrealizedPnlUsd ?? 0) >= 0 ? 'mint' : 'coral'}">${fmtUsd(c.unrealizedPnlUsd)}</b></div>
        </div>
        <div class="row small muted"><span>Medio ${fmtUsd(c.avgEntryPrice)}</span><span>Actual ${fmtUsd(c.currentPrice)}</span><span>Objetivo ${fmtUsd(c.tpTargetPrice)}</span></div>
      </div>`;
    }
  } else {
    html += cardState(cyclesRes.state === 'ok' ? { ...cyclesRes, state: 'partial' } : cyclesRes, 'Posiciones');
  }

  // ── 2) GRÁFICA DE PRECIOS después (segunda protagonista del prototipo)
  html += `<div class="section"><div class="section-heading"><h2>Mercado</h2><button class="subtle" data-go-market>Ver en detalle</button></div><div id="home-chart"><div class="surface compact"><span class="spinner"></span> <span class="small muted">Cargando precios…</span></div></div></div>`;

  // ── 3) Avisos recientes
  const notes = visibleNotices().slice(0, 4);
  if (notes.length) {
    html += `<div class="section"><div class="section-heading"><h2>Avisos recientes</h2><button class="subtle" id="home-seeall">Ver todos</button></div><div class="surface" style="padding:6px 12px">` +
      notes.map(n => `<div class="notif-item ${esc(n.kind)}"><span class="small strong">${esc(n.title)}</span><div class="small muted">${esc(n.body || '')}</div><small>${fmtTs(noticeTs(n))}</small></div>`).join('') + '</div></div>';
  }

  el.innerHTML = html;
  $('#home-seeall')?.addEventListener('click', openNotifications);
  el.querySelectorAll('[data-go-idca]').forEach(c => c.addEventListener('click', () => show('idca')));
  el.querySelectorAll('[data-go-market]').forEach(c => c.addEventListener('click', () => show('market')));
  renderHomeChart();

  // snapshot agregado (live separado de simulación) — información, no protagonista
  if (snapshot.state === 'ok' && snapshot.data && snapshot.data.investedUsd != null) {
    const p = snapshot.data;
    const sim = p.simulation;
    const agg = `<div class="surface compact" style="margin-top:16px">
      <div class="row"><span class="small muted">Resultado no realizado (real)</span><span class="strong ${(p.unrealizedPnlUsd ?? 0) >= 0 ? 'mint' : 'coral'}">${fmtUsd(p.unrealizedPnlUsd)} (${fmtPct(p.unrealizedPnlPct)})</span></div>
      ${sim && sim.investedUsd ? `<div class="row small muted" style="margin-top:6px"><span>Simulación</span><span>${fmtUsd(sim.unrealizedPnlUsd)}</span></div>` : ''}
      <p class="small muted" style="margin:8px 0 0">${esc(p.scopeNote || '')}</p>
    </div>`;
    el.insertAdjacentHTML('beforeend', agg);
  }
}

async function renderHomeChart() {
  const box = $('#home-chart');
  if (!box) return;
  const pair = 'BTC/USD';
  const [tick, candles] = await Promise.all([
    apiGet(R.marketTicker(pair)),
    apiGet(R.marketCandles(pair, '1h', 72)),
  ]);
  const t = tick.state === 'ok' ? normTicker(tick.data) : null;
  const rows = candles.state === 'ok' ? normalizeCandles(candles.data) : [];
  if (!rows.length) {
    box.innerHTML = `<div class="surface compact"><span class="small muted">No se pudieron cargar las velas de Bitcoin en este momento.</span></div>`;
    return;
  }
  const svg = sparkline(rows, 600, 130);
  const last = rows[rows.length - 1].c;
  const first = rows[0].c;
  const chg = first ? ((last - first) / first) * 100 : null;
  const src = t?.ts ? fmtTs(t.ts) : null;
  box.innerHTML = `<div class="surface chart-card">
    <div class="chart-head"><strong>Bitcoin</strong> <span class="muted small">${esc(pair)}</span>
      <div class="chart-value">${fmtUsd(t?.price ?? last)}</div>
      <div class="small ${chg != null && chg >= 0 ? 'mint' : 'coral'}">${chg != null ? fmtPct(chg) + ' en 72 h' : ''}</div>
    </div>
    <div class="chart-area" style="height:130px">${svg}</div>
    <p class="small muted" style="margin:6px 4px 0">${rows.length} velas de 1 h${src ? ' · precio de las ' + src : ''}</p>
  </div>`;
}

function normalizeCandles(data) {
  const arr = Array.isArray(data?.candles) ? data.candles : Array.isArray(data) ? data : [];
  return arr.map(r => ({ t: r.t ?? r.ts, c: Number(r.c ?? r.close) }))
    .filter(r => r.t && Number.isFinite(r.c))
    .sort((a, b) => new Date(a.t) - new Date(b.t));
}
function sparkline(rows, W, H) {
  if (rows.length < 2) return '';
  const P = 4;
  const min = Math.min(...rows.map(r => r.c)), max = Math.max(...rows.map(r => r.c));
  const span = max - min || 1;
  const step = (W - P * 2) / (rows.length - 1);
  const xy = rows.map((r, i) => [P + i * step, H - P - ((r.c - min) / span) * (H - P * 2)]);
  const path = xy.map((p, i) => (i ? 'L' : 'M') + p[0].toFixed(1) + ',' + p[1].toFixed(1)).join(' ');
  const up = rows[rows.length - 1].c >= rows[0].c;
  const col = up ? '#5bd4ad' : '#fa8494';
  return `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none"><path d="${path} L${xy[xy.length-1][0].toFixed(1)},${H} L${xy[0][0].toFixed(1)},${H} Z" fill="${col}22"/><path d="${path}" fill="none" stroke="${col}" stroke-width="2"/></svg>`;
}

// ── IDCA
async function renderIdca() {
  const el = screens.idca;
  el.innerHTML = '<div class="empty"><span class="spinner"></span> Consultando…</div>';
  const [cyclesRes, statusRes] = await Promise.all([apiGet(R.idcaCycles), apiGet(R.idcaStatus)]);
  let html = `<div class="headerline"><div><p class="eyebrow">Inversión programada</p><h1 class="title">IDCA</h1></div></div>
    <div class="chips" id="idca-pairs">${[['all','Todos'],['BTC/USD','Bitcoin'],['ETH/USD','Ethereum']].map(([v,l]) => `<button class="${idcaState.pair===v?'on':''}" data-pair="${v}">${l}</button>`).join('')}</div>
    <div class="chips" id="idca-tabs" style="margin-top:8px">${[['summary','Resumen'],['cycles','Ciclos'],['activity','Actividad']].map(([v,l]) => `<button class="${idcaState.tab===v?'on':''}" data-tab="${v}">${l}</button>`).join('')}</div>`;
  const recognizedCycles = Array.isArray(cyclesRes.data) || Array.isArray(cyclesRes.data?.cycles);
  if (cyclesRes.state !== 'ok' || !recognizedCycles) {
    el.innerHTML = html + cardState(cyclesRes.state === 'ok' ? { ...cyclesRes, state: 'partial' } : cyclesRes, 'Posiciones');
    return;
  }
  const allCycles = (Array.isArray(cyclesRes.data) ? cyclesRes.data : cyclesRes.data.cycles).map(normCycle).filter(Boolean);
  const cycles = idcaState.pair === 'all' ? allCycles : allCycles.filter(c => c.pair === idcaState.pair);
  // Los estados de protección son posiciones abiertas reales, no historial.
  const active = cycles.filter(c => OPEN_STATES.includes(c.status));
  const hist = cycles.filter(c => !OPEN_STATES.includes(c.status) && c.status !== 'idle' && c.status !== 'waiting_entry');
  if (idcaState.tab === 'summary') {
    const st = statusRes.state === 'ok' ? statusRes.data : null;
    html += `<div class="surface">
      <div class="fact"><span class="muted">Posiciones abiertas</span><span class="strong">${fmtNum(st?.openPositions ?? active.length, 0)}</span></div>
      <div class="fact"><span class="muted">Operación real</span><span>${fmtNum(st?.liveOpenPositions ?? active.filter(c => c.mode === 'live').length, 0)}</span></div>
      <div class="fact"><span class="muted">Simulación</span><span>${fmtNum(st?.simulationOpenPositions ?? active.filter(c => c.mode !== 'live').length, 0)}</span></div>
      <div class="fact"><span class="muted">Última actividad</span><span>${fmtTs(st?.lastActivityAt)}</span></div>
      <p class="small muted" style="margin:10px 0 0">La decisión mostrada usa estados y objetivos persistidos por el motor; no hay recomendaciones ni controles de trading.</p>
    </div>`;
  } else if (idcaState.tab === 'activity') {
    const recent = [...cycles].sort((a, b) => Date.parse(b.lastBuyAt || b.startedAt || 0) - Date.parse(a.lastBuyAt || a.startedAt || 0)).slice(0, 20);
    html += recent.length ? `<div class="surface" style="padding:4px 14px">` + recent.map(c => `<div class="fact"><span class="small">${esc(assetName(c.pair))} · ${esc(c.status || '')}</span><span class="small muted">${fmtTs(c.lastBuyAt || c.startedAt)}</span></div>`).join('') + '</div>'
      : `<div class="surface"><div class="empty">Sin actividad registrada para este filtro.</div></div>`;
  } else {
  if (!active.length && !hist.length) {
    html += `<div class="surface"><div class="empty">Todavía no hay posiciones registradas.<br>Cuando el motor abra una posición aparecerá aquí con sus datos reales.</div></div>`;
  }
  for (const c of active) {
    const open = idcaState.open[c.id];
    html += `<div class="surface position" data-cyc="${esc(c.id)}">
      <div class="row topalign"><div><span class="asset-name">${esc(assetName(c.pair))}</span> <span class="muted small">${esc(c.pair || '')}</span></div>
      <span class="pill">${(c.mode === 'live' ? 'real' : 'simulación') + (c.status === 'tp_armed' ? ' · protección' : c.status === 'trailing_active' ? ' · trailing' : '')}</span></div>
      <div class="figures">
        <div><span class="small muted">Invertido</span><b>${fmtUsd(c.capitalUsedUsd)}</b></div>
        <div><span class="small muted">Resultado actual</span><b class="${(c.unrealizedPnlUsd ?? 0) >= 0 ? 'mint' : 'coral'}">${fmtUsd(c.unrealizedPnlUsd)}</b></div>
      </div>
      <div class="row small muted"><span>Precio medio ${fmtUsd(c.avgEntryPrice)}</span><span>Actual ${fmtUsd(c.currentPrice)}</span></div>
      <div class="small muted" style="margin-top:6px">${c.buyCount ?? '—'} compras · abierta ${fmtDate(c.startedAt)}${c.lastBuyAt ? ' · última compra ' + fmtTs(c.lastBuyAt) : ''}</div>
      <div class="detail" ${open ? '' : 'hidden'}></div>
    </div>`;
  }
  if (hist.length) {
    html += `<div class="section"><div class="section-heading"><h2>Historial</h2><button class="subtle" id="idca-hist">${idcaState.historyShown ? 'Ocultar' : 'Mostrar'} (${hist.length})</button></div>`;
    if (idcaState.historyShown) {
      html += hist.sort((a, b) => Date.parse(b.closedAt || 0) - Date.parse(a.closedAt || 0)).map(c => `<div class="surface compact">
        <div class="row"><span class="strong">${esc(assetName(c.pair))}</span><span class="small ${(c.realizedPnlUsd ?? 0) >= 0 ? 'mint' : 'coral'}">${fmtUsd(c.realizedPnlUsd)}</span></div>
        <div class="small muted" style="margin-top:5px">${fmtDate(c.startedAt)} → ${fmtDate(c.closedAt)} · ${esc(c.closeReason || 'cierre')} · invertido ${fmtUsd(c.capitalUsedUsd)}</div>
      </div>`).join('');
    }
    html += '</div>';
  }
  }
  el.innerHTML = html;
  el.querySelectorAll('#idca-pairs button').forEach(b => b.addEventListener('click', () => { idcaState.pair = b.dataset.pair; renderIdca(); }));
  el.querySelectorAll('#idca-tabs button').forEach(b => b.addEventListener('click', () => { idcaState.tab = b.dataset.tab; renderIdca(); }));
  $('#idca-hist')?.addEventListener('click', () => { idcaState.historyShown = !idcaState.historyShown; renderIdca(); });
  el.querySelectorAll('.position').forEach(card => card.addEventListener('click', async () => {
    const id = card.dataset.cyc;
    idcaState.open[id] = !idcaState.open[id];
    const detail = card.querySelector('.detail');
    if (!idcaState.open[id]) { detail.hidden = true; return; }
    detail.hidden = false;
    detail.innerHTML = '<p class="small muted"><span class="spinner"></span> Consultando detalle…</p>';
    const c = active.find(x => String(x.id) === String(id));
    const ctx = c?.pair ? await apiGet(R.idcaPairContext(c.pair)) : { state: 'error' };
    const zone = zoneInfo(c, ctx.state === 'ok' ? ctx.data : null);
    detail.innerHTML = `<div class="divider"></div>
      <div class="small muted" style="margin-bottom:4px">Zona de mercado según el motor</div>
      <div class="zone-bar">${zone.pct != null ? `<div class="zone-pin" style="left:${zone.pct}%"></div>` : ""}</div>
      <div class="zone-labels"><span>fría</span><span>templada</span><span>caliente</span><span>euforia</span></div>
      <div class="mini-grid" style="margin-top:12px">
        <div class="mini-cell"><span class="small muted">Próxima compra en</span><strong>${fmtUsd(c?.nextBuyPrice)}</strong></div>
        <div class="mini-cell"><span class="small muted">Objetivo de venta</span><strong>${fmtUsd(c?.tpTargetPrice)}</strong></div>
        <div class="mini-cell"><span class="small muted">Cantidad acumulada</span><strong>${fmtNum(c?.totalQuantity, 8)}</strong></div>
        <div class="mini-cell"><span class="small muted">Distancia al objetivo</span><strong>${fmtPct(zone.distPct)}</strong></div>
      </div>
      <p class="small muted" style="margin-top:10px">${esc(zone.note)}</p>`;
  }));
}
function zoneInfo(c, ctx) {
  // La barra usa el marketScore real del motor (0-100) cuando existe.
  // Sin dato real NO se dibuja un pin ficticio: la barra se muestra vacía con explicación.
  if (!c) return { pct: null, distPct: null, note: 'Datos de contexto no disponibles en este momento.' };
  const cur = c.currentPrice, tp = c.tpTargetPrice;
  const score = c.marketScore;
  const pct = score != null && Number.isFinite(score) ? Math.max(2, Math.min(98, score)) : null;
  const distPct = (cur && tp) ? ((tp - cur) / cur) * 100 : null;
  const note = pct != null
    ? 'La barra refleja la puntuación de mercado que el motor calcula para esta posición (0 = fría, 100 = euforia). Es el contexto real de su decisión, no una recomendación.'
    : 'El motor no tiene puntuación de mercado registrada para esta posición en este momento.';
  return { pct, distPct, note };
}

// ── MERCADO
async function renderMarket() {
  const el = screens.market;
  const pairs = ['BTC/USD', 'ETH/USD'];
  el.innerHTML = `<div class="headerline"><div><p class="eyebrow">Mercado</p><h1 class="title">Precios</h1></div></div>
    <div class="chips" id="mkt-pairs">${pairs.map(p => `<button class="${p === marketState.pair ? 'on' : ''}" data-pair="${p}">${esc(assetName(p))}</button>`).join('')}</div>
    <div class="surface chart-card" style="margin-top:12px">
      <div class="chart-head"><strong>${esc(assetName(marketState.pair))}</strong> <span class="muted small">${esc(marketState.pair)}</span>
        <div class="chart-value" id="mkt-price">—</div>
        <div class="small" id="mkt-change"></div>
      </div>
      <div class="chart-controls">
        <div class="chips" id="mkt-tfs">${['15m', '1h', '4h', '1d'].map(t => `<button class="${t === marketState.tf ? 'on' : ''}" data-tf="${t}">${t}</button>`).join('')}</div>
        <div class="date-range"><input type="date" id="mkt-from"><span>→</span><input type="date" id="mkt-to"><button class="subtle" id="mkt-clear-range">restablecer</button></div>
        <div class="chips"><button id="mkt-zoom-out" title="Alejar">−</button><button id="mkt-zoom-reset">${marketState.zoom.toFixed(1)}×</button><button id="mkt-zoom-in" title="Acercar">+</button></div>
      </div>
      <div class="chart-area"><div class="tip" id="mkt-tip"></div><svg id="mkt-svg" preserveAspectRatio="none"></svg></div>
      <p class="small muted" id="mkt-meta" style="margin:8px 4px 0"></p>
    </div>`;
  el.querySelectorAll('#mkt-pairs button').forEach(b => b.addEventListener('click', () => { marketState.pair = b.dataset.pair; renderMarket(); }));
  el.querySelectorAll('#mkt-tfs button').forEach(b => b.addEventListener('click', () => { marketState.tf = b.dataset.tf; renderMarket(); }));
  if (marketState.range) { $('#mkt-from').value = marketState.range.from; $('#mkt-to').value = marketState.range.to; }
  $('#mkt-clear-range')?.addEventListener('click', () => { marketState.range = null; marketState.zoom = 1; renderMarket(); });
  $('#mkt-zoom-in')?.addEventListener('click', () => { marketState.zoom = Math.min(8, marketState.zoom * 1.5); renderMarket(); });
  $('#mkt-zoom-out')?.addEventListener('click', () => { marketState.zoom = Math.max(1, marketState.zoom / 1.5); renderMarket(); });
  $('#mkt-zoom-reset')?.addEventListener('click', () => { marketState.zoom = 1; renderMarket(); });
  const applyRange = () => {
    const f = $('#mkt-from').value, t = $('#mkt-to').value;
    marketState.range = (f && t) ? { from: f, to: t } : null;
    loadChart();
  };
  $('#mkt-from')?.addEventListener('change', applyRange);
  $('#mkt-to')?.addEventListener('change', applyRange);
  loadChart();
}
async function loadChart() {
  const { pair, tf } = marketState;
  const [tick, candles] = await Promise.all([
    apiGet(R.marketTicker(pair)),
    apiGet(R.marketCandles(pair, tf, 300) + (marketState.range ? `&from=${marketState.range.from}&to=${marketState.range.to}` : '')),
  ]);
  const t = tick.state === 'ok' ? normTicker(tick.data) : null;
  $('#mkt-price').textContent = fmtUsd(t?.price);
  const ch = $('#mkt-change');
  if (t?.change24hPct != null) {
    ch.innerHTML = `<span class="${t.change24hPct >= 0 ? 'mint' : 'coral'}">${fmtPct(t.change24hPct)} en 24 h</span>`;
  } else ch.textContent = '';
  const svg = $('#mkt-svg');
  const meta = $('#mkt-meta');
  if (candles.state !== 'ok' || !Array.isArray(candles.data?.candles ?? candles.data)) {
    svg.innerHTML = '';
    meta.textContent = candles.state === 'ok' ? 'Sin velas disponibles en este intervalo.' : 'No se pudieron cargar las velas.';
    return;
  }
  const allRows = (candles.data.candles ?? candles.data).map(r => ({
    t: r.t ?? r.ts,
    o: Number(r.o ?? r.open), h: Number(r.h ?? r.high), l: Number(r.l ?? r.low),
    c: Number(r.c ?? r.close), v: Number(r.v ?? r.volume ?? 0),
  })).filter(r => r.t && [r.o, r.h, r.l, r.c].every(Number.isFinite));
  if (allRows.length < 2) { svg.innerHTML = ''; meta.textContent = 'Sin datos suficientes para este intervalo.'; return; }
  allRows.sort((a, b) => new Date(a.t) - new Date(b.t));
  const visibleCount = Math.max(12, Math.ceil(allRows.length / marketState.zoom));
  const rows = allRows.slice(-visibleCount);
  const W = 600, H = 245, P = 8, VOL_H = 42;
  const min = Math.min(...rows.map(r => r.l)), max = Math.max(...rows.map(r => r.h));
  const maxVol = Math.max(...rows.map(r => Number.isFinite(r.v) ? r.v : 0), 1);
  const span = max - min || 1;
  const step = (W - P * 2) / rows.length;
  const y = v => P + (max - v) / span * (H - VOL_H - P * 2);
  const bodyW = Math.max(1.5, Math.min(7, step * 0.68));
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  const candlesSvg = rows.map((r, i) => {
    const x = P + i * step + step / 2;
    const up = r.c >= r.o;
    const col = up ? '#5bd4ad' : '#fa8494';
    const top = y(Math.max(r.o, r.c)), bottom = y(Math.min(r.o, r.c));
    const volH = Number.isFinite(r.v) ? (r.v / maxVol) * (VOL_H - 6) : 0;
    return `<line x1="${x}" y1="${y(r.h)}" x2="${x}" y2="${y(r.l)}" stroke="${col}" stroke-width="1"/>` +
      `<rect x="${x - bodyW / 2}" y="${top}" width="${bodyW}" height="${Math.max(1, bottom - top)}" fill="${col}" opacity=".9"/>` +
      `<rect x="${x - bodyW / 2}" y="${H - 4 - volH}" width="${bodyW}" height="${volH}" fill="${col}" opacity=".28"/>`;
  }).join('');
  svg.innerHTML = candlesSvg + `<line x1="${P}" y1="${H - VOL_H - 3}" x2="${W - P}" y2="${H - VOL_H - 3}" stroke="#ffffff18"/>`;
  const first = rows[0].t, last = rows[rows.length - 1].t;
  const coverage = candles.data?.coverage;
  meta.innerHTML = `${rows.length} de ${allRows.length} velas · ${fmtDate(first)} — ${fmtDate(last)} ${t?.ts ? '· ' + freshness(t.ts) : ''}${coverage?.historyLimited ? ' · histórico disponible limitado por el proveedor' : ''}`;
  const tip = $('#mkt-tip');
  svg.onpointermove = (ev) => {
    const rect = svg.getBoundingClientRect();
    const x = (ev.clientX - rect.left) / rect.width * W;
    const i = Math.max(0, Math.min(rows.length - 1, Math.floor((x - P) / step)));
    const r = rows[i];
    tip.style.display = 'block';
    tip.textContent = `A ${fmtUsd(r.o)} · Máx ${fmtUsd(r.h)} · Mín ${fmtUsd(r.l)} · C ${fmtUsd(r.c)} · Vol ${fmtNum(r.v, 4)} · ${fmtTs(r.t)}`;
  };
  svg.onwheel = (ev) => {
    ev.preventDefault();
    marketState.zoom = Math.max(1, Math.min(8, marketState.zoom * (ev.deltaY < 0 ? 1.25 : 0.8)));
    const label = $('#mkt-zoom-reset'); if (label) label.textContent = marketState.zoom.toFixed(1) + '×';
    loadChart();
  };
  svg.onpointerleave = () => { tip.style.display = 'none'; };
}

// ── FISCAL — esquema real: EUR nativo, matching FIFO persistido por el motor.
function fmtEur(v, dash = '—') {
  if (v == null || v === '') return dash;
  const n = Number(v);
  if (!Number.isFinite(n)) return dash;
  return n.toLocaleString('es-ES', { style: 'currency', currency: 'EUR' });
}
function opTypeLabel(t) {
  const m = { trade_buy: 'Compra', trade_sell: 'Venta', buy: 'Compra', sell: 'Venta', deposit: 'Depósito', withdrawal: 'Retirada', conversion: 'Conversión', staking: 'Staking', transfer: 'Transferencia' };
  return m[t] || 'Operación';
}

async function renderFiscal() {
  const el = screens.fiscal;
  el.innerHTML = '<div class="empty"><span class="spinner"></span> Consultando…</div>';
  const q = new URLSearchParams();
  if (fiscalState.year) q.set('year', fiscalState.year);
  if (fiscalState.asset) q.set('asset', fiscalState.asset);
  if (fiscalState.type) q.set('type', fiscalState.type);
  q.set('limit', String(fiscalState.pageSize));
  q.set('offset', String(fiscalState.page * fiscalState.pageSize));
  const [sum, ops, lotsRes, report] = await Promise.all([apiGet(R.fiscoSummary), apiGet(R.fiscoOperations('?' + q.toString())), apiGet(R.fiscoLots + (fiscalState.asset ? `?asset=${encodeURIComponent(fiscalState.asset)}&closed=all` : '?closed=open')), apiGet(R.fiscoReports(fiscalState.year))]);
  let html = `<div class="headerline"><div><p class="eyebrow">Registro</p><h1 class="title">Fiscal</h1></div></div>`;

  // Error de consulta = explícito, jamás lista vacía disfrazada
  if (sum.state === 'error' && sum.data?.error === 'fiscal_unavailable') {
    el.innerHTML = html + `<div class="surface"><div class="pill coral">Registro no disponible</div><p class="small muted" style="margin:8px 0 0">${esc(sum.data.detail || 'El registro fiscal no está disponible en este momento.')}</p></div>`;
    return;
  }

  if (sum.state === 'ok' && sum.data) {
    const s = sum.data;
    const years = Array.isArray(s.years) ? s.years : [];
    if (!years.length && !(s.operationCount > 0)) {
      html += `<div class="surface"><div class="empty">Todavía no hay operaciones registradas.<br>Cuando el motor las sincronice desde las plataformas aparecerán aquí con su detalle real.</div></div>`;
    } else {
      html += `<div class="surface">
        <div class="row"><span class="small muted">Operaciones registradas</span><span class="strong">${fmtNum(s.operationCount, 0)}</span></div>`;
      for (const y of years) {
        html += `<div class="divider"></div>
        <div class="fact"><span class="muted small">Ejercicio ${esc(String(y.year))}</span><span class="strong small ${(y.totalGainLossEur ?? 0) >= 0 ? 'mint' : 'coral'}">${fmtEur(y.totalGainLossEur)}</span></div>
        <div class="fact"><span class="muted small">Comisiones ${esc(String(y.year))}</span><span class="small">${fmtEur(y.totalFeesEur)}</span></div>` +
        (Array.isArray(y.assets) ? y.assets.map(a => `<div class="fact"><span class="muted small" style="padding-left:10px">${esc(a.asset || '')}</span><span class="small ${(a.gainLossEur ?? 0) >= 0 ? 'mint' : 'coral'}">${fmtEur(a.gainLossEur)}</span></div>`).join('') : '');
      }
      html += `<p class="small muted" style="margin:10px 0 0">${esc(s.note || '')}</p></div>`;
    }
  } else if (sum.state !== 'ok') {
    html += cardState(sum, 'Resumen fiscal');
  }

  if (report.state === 'ok' && report.data) {
    const r = report.data;
    if (r.totals) {
      html += `<div class="surface"><div class="section-heading"><h2>Informe ${esc(String(r.year ?? 'consolidado'))}</h2>${freshness(r.updatedAt)}</div>
        <div class="fact"><span class="muted small">Operaciones del ejercicio</span><span class="small">${fmtNum(r.operationCount, 0)}</span></div>
        <div class="fact"><span class="muted small">Base de coste</span><span class="small">${fmtEur(r.totals.costBasisEur)}</span></div>
        <div class="fact"><span class="muted small">Valor de transmisión</span><span class="small">${fmtEur(r.totals.proceedsEur)}</span></div>
        <div class="fact"><span class="muted small">Resultado realizado</span><span class="small ${(r.totals.gainLossEur ?? 0) >= 0 ? 'mint' : 'coral'}">${fmtEur(r.totals.gainLossEur)}</span></div>
        <div class="fact"><span class="muted small">Comisiones</span><span class="small">${fmtEur(r.totals.feesEur)}</span></div>
        <p class="small muted" style="margin:10px 0 0">${esc(r.note || '')}</p></div>`;
    } else {
      html += `<div class="surface"><div class="empty">No hay resumen persistido para el ejercicio ${esc(String(r.year ?? ''))}. El motor lo genera al sincronizar el registro.</div></div>`;
    }
  } else {
    html += cardState(report, 'Informe anual');
  }

  if (lotsRes.state === 'ok') {
    const lots = (Array.isArray(lotsRes.data?.lots) ? lotsRes.data.lots : []).filter(l => l && (l.remainingQty ?? 0) > 0);
    html += `<div class="section"><div class="section-heading"><h2>Lotes abiertos (FIFO)</h2><span class="small muted">${fmtNum(lotsRes.data?.total ?? lots.length, 0)}</span></div>`;
    if (lots.length) {
      html += `<div class="surface" style="padding:4px 14px">` + lots.map(l => `<div class="row" style="padding:8px 0">
        <div><span class="strong small">${esc(l.asset || '')}</span><div class="small muted">${fmtTs(l.acquiredAt)} · coste ${fmtEur(l.unitCostEur)}/u</div></div>
        <span class="strong small">${fmtNum(l.remainingQty)}</span></div>`).join('') + '</div>';
    } else html += `<div class="surface"><div class="empty">No hay lotes abiertos con estos filtros.</div></div>`;
    html += `</div>`;
  } else if (lotsRes.state !== 'ok') {
    html += cardState(lotsRes, 'Lotes');
  }

  html += `<div class="surface compact" style="margin-top:12px">
    <div class="row"><input class="inp" id="fiscal-year" type="number" min="1900" max="2200" placeholder="Ejercicio" value="${esc(fiscalState.year)}">
    <input class="inp" id="fiscal-asset" placeholder="Activo" value="${esc(fiscalState.asset)}" style="text-transform:uppercase">
    <select class="inp" id="fiscal-type">
      <option value="">Todos</option>
      ${[['trade_buy','Compras'],['trade_sell','Ventas'],['deposit','Depósitos'],['withdrawal','Retiradas'],['conversion','Conversiones'],['staking','Staking']].map(([v,l]) => `<option value="${v}" ${fiscalState.type===v?'selected':''}>${l}</option>`).join('')}
    </select></div>
    <button class="btn ghost" id="fiscal-apply" style="margin-top:8px">Aplicar filtros</button>
  </div>`;

  if (ops.state === 'ok') {
    const list = (Array.isArray(ops.data) ? ops.data : ops.data?.operations || []).map(normFiscoOperation).filter(Boolean);
    const total = Number(ops.data?.total ?? list.length);
    const pages = Math.max(1, Math.ceil(total / fiscalState.pageSize));
    html += `<div class="section"><div class="section-heading"><h2>Operaciones</h2><span class="small muted">${fmtNum(total, 0)} registros</span></div>`;
    if (list.length) {
      html += `<div class="surface" style="padding:4px 14px">` +
        list.sort((a, b) => Date.parse(b.ts || 0) - Date.parse(a.ts || 0)).map(o => `<button class="list-btn" data-op="${esc(o.id)}">
          <div class="row"><div><span class="strong small">${esc(opTypeLabel(o.type))} · ${esc(o.asset || '')}</span>
          <div class="small muted">${fmtTs(o.ts)} · ${esc(o.platform || '')}</div></div>
          <span class="strong small">${fmtEur(o.totalEur)}</span></div>
        </button>`).join('') + '</div>';
    } else html += `<div class="surface"><div class="empty">No hay operaciones que coincidan con estos filtros.</div></div>`;
    html += `<div class="row" style="margin-top:10px"><button class="subtle" id="fiscal-prev" ${fiscalState.page===0?'disabled':''}>← anterior</button><span class="small muted">página ${fiscalState.page+1} de ${pages}</span><button class="subtle" id="fiscal-next" ${fiscalState.page>=pages-1?'disabled':''}>siguiente →</button></div></div>`;
    el.innerHTML = html;
    $('#fiscal-apply')?.addEventListener('click', () => {
      fiscalState = { ...fiscalState, year: $('#fiscal-year').value.trim(), asset: $('#fiscal-asset').value.trim().toUpperCase(), type: $('#fiscal-type').value, page: 0 };
      renderFiscal();
    });
    $('#fiscal-prev')?.addEventListener('click', () => { fiscalState.page = Math.max(0, fiscalState.page - 1); renderFiscal(); });
    $('#fiscal-next')?.addEventListener('click', () => { fiscalState.page += 1; renderFiscal(); });
    el.querySelectorAll('.list-btn').forEach(b => b.addEventListener('click', async () => {
      const detail = await apiGet(`/orion/v1/fiscal/operations/${b.dataset.op}`);
      if (detail.state === 'ok' && detail.data?.operation) openFiscalDetail(detail.data.operation, detail.data.disposals || []);
    }));
    return;
  }
  if (ops.state !== 'ok' && sum.state === 'ok') html += cardState(ops, 'Operaciones');
  el.innerHTML = html;
}

function openFiscalDetail(o, disposals) {
  const sheet = $('#sheet');
  const gainTotal = disposals.reduce((acc, d) => acc + (d.gainLossEur ?? 0), 0);
  sheet.innerHTML = `<div class="fiscal-detail-head"><h2>${esc(opTypeLabel(o.type))} · ${esc(o.asset || '')}</h2><button class="fiscal-close" id="fclose">✕</button></div>
    <div class="fiscal-detail-total">${fmtEur(o.totalEur)}</div>
    <div class="fiscal-detail-subtitle">${fmtDate(o.ts)} · ${esc(o.platform || 'plataforma no indicada')}${o.pair ? ' · ' + esc(o.pair) : ''}</div>
    <div class="fact"><span class="muted">Cantidad</span><span>${fmtNum(o.quantity, 8)}</span></div>
    <div class="fact"><span class="muted">Precio unitario</span><span>${fmtEur(o.priceEur)}</span></div>
    <div class="fact"><span class="muted">Comisión</span><span>${fmtEur(o.feeEur)}</span></div>
    <div class="fact"><span class="muted">Persistida</span><span>${fmtTs(o.persistedAt)}</span></div>
    <div class="fact"><span class="muted">Referencia externa</span><span class="micro">${esc(o.externalId || '—')}</span></div>
    ${disposals.length ? `<div class="divider"></div>
    <div class="small strong" style="margin-bottom:6px">Casación FIFO (coste real por lote)</div>` +
    disposals.map(d => `<div class="fact"><span class="muted small">lote del ${fmtTs(d.lotAcquiredAt)} a ${fmtEur(d.lotUnitCostEur)}</span><span class="small ${(d.gainLossEur ?? 0) >= 0 ? 'mint' : 'coral'}">${fmtEur(d.gainLossEur)}</span></div>`).join('') +
    `<div class="fact"><span class="muted strong">Ganancia/pérdida realizada</span><span class="strong ${gainTotal >= 0 ? 'mint' : 'coral'}">${fmtEur(gainTotal)}</span></div>` : ''}
    <div class="fiscal-detail-note">Registro informativo persistido por el sistema desde las plataformas, en EUR, con casación FIFO real. Verifica los datos con tu asesor fiscal; ORIÓN no calcula obligaciones tributarias.</div>`;
  $('#modal').classList.add('on');
  $('#fclose').addEventListener('click', closeModal);
}

// ── avisos
function openNotifications() {
  const notes = visibleNotices();
  const sheet = $('#sheet');
  sheet.innerHTML = `<div class="fiscal-detail-head"><h2>Avisos</h2><button class="fiscal-close" id="fclose">✕</button></div>` +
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
  sheet.innerHTML = `<div class="fiscal-detail-head"><h2>Configuración</h2><button class="fiscal-close" id="fclose">✕</button></div>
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
  // Reintento genérico de tarjetas de error (delegado: los botones se recrean).
  document.addEventListener('click', e => { if (e.target.closest('[data-retry]')) { refreshSessionIfNeeded(); render(); } });
  $('#btn-notifs').addEventListener('click', openNotifications);
  $('#btn-config').addEventListener('click', openConfig);
  window.addEventListener('orion:open-notice', () => { if (paired) openNotifications(); });
  $('#modal').addEventListener('click', (e) => { if (e.target === $('#modal')) closeModal(); });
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
