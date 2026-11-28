// ORIÓN app — navegación, pantallas y ciclo de actualización. Solo lectura.
import { CONFIG, session, apiGet, fmtUsd, fmtPct, fmtTs, fmtDate, fmtNum, esc, assetName } from './core.js';
import { R, loadAll, normCycle, normTicker, normFiscoOperation } from './data.js';
import { pairWithPersonalCode, refreshSessionIfNeeded, unpair } from './pair.js';
import { visibleNotices, unreadCount, markAllRead, dismiss, clearAll, ensurePushPermission, registerPushSubscription, upsertNotice } from './notifications.js';

const $ = (s) => document.querySelector(s);
const screens = { home: $('#scr-home'), idca: $('#scr-idca'), market: $('#scr-market'), fiscal: $('#scr-fiscal') };
let current = 'home';
let paired = !!session.get();
let marketState = { pair: 'BTC/USD', tf: '1h', range: null };
let idcaState = { open: {}, historyShown: false };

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
    error: `El servidor respondió con un error (${res.status}).`,
  };
  return `<div class="surface compact"><div class="pill coral">${esc(label)}</div><p class="small muted" style="margin:8px 0 0">${msgs[res.state] || msgs.error}</p></div>`;
}
function freshness(ts) {
  if (!ts) return '<span class="pill coral">sin hora</span>';
  const age = Date.now() - Date.parse(ts);
  if (isNaN(age)) return '<span class="pill coral">sin hora</span>';
  if (age < 90e3) return '<span class="pill">actualizado</span>';
  if (age < 15 * 60e3) return '<span class="pill gold">hace ' + Math.round(age / 60e3) + ' min</span>';
  return '<span class="pill coral">hace ' + Math.round(age / 3600e3) + ' h</span>';
}

// ── INICIO
async function renderHome() {
  const el = screens.home;
  el.innerHTML = '<div class="empty"><span class="spinner"></span> Consultando…</div>';
  const [status, cycles, tickers] = await Promise.all([
    apiGet(R.idcaStatus),
    apiGet(R.idcaCycles),
    apiGet('/orion/market/snapshot'),
  ]);
  let html = `<p class="eyebrow">Resumen</p><h1 class="title">Tu observación</h1>`;
  // Cartera consolidada
  if (tickers.state === 'ok' && tickers.data) {
    const p = tickers.data;
    html += `<div class="surface">
      <div class="row"><span class="muted small">Valor estimado de la cartera</span>${freshness(p.ts)}</div>
      <div class="big cyan" style="margin-top:8px">${fmtUsd(p.totalValueUsd)}</div>
      <div class="small muted" style="margin-top:4px">${p.totalValueEur != null ? '≈ ' + fmtUsd(p.totalValueEur).replace('US$', '').trim() + ' €' : ''}</div>
      <div class="divider"></div>
      <div class="row"><span class="small muted">Resultado no realizado</span><span class="strong ${(p.unrealizedPnlUsd ?? 0) >= 0 ? 'mint' : 'coral'}">${fmtUsd(p.unrealizedPnlUsd)} (${fmtPct(p.unrealizedPnlPct)})</span></div>
      ${p.note ? `<p class="small muted" style="margin:8px 0 0">${esc(p.note)}</p>` : ''}
    </div>`;
  } else {
    html += cardState(tickers, 'Cartera') || '';
  }
  // IDCA resumen
  if (status.state === 'ok' && status.data) {
    const s = status.data;
    const active = Array.isArray(cycles.data) ? cycles.data.filter(c => c.status === 'active').length : null;
    html += `<div class="surface compact">
      <div class="row"><span class="strong">Inversión programada (IDCA)</span><span class="pill ${s.running ? '' : 'coral'}">${s.running ? 'en marcha' : 'detenido'}</span></div>
      <p class="small muted" style="margin:8px 0 0">${active != null ? active + (active === 1 ? ' posición abierta' : ' posiciones abiertas') : 'Estado de posiciones no disponible'}</p>
    </div>`;
  } else {
    html += cardState(status, 'IDCA');
  }
  // Avisos recientes
  const notes = visibleNotices().slice(0, 4);
  if (notes.length) {
    html += `<div class="section"><div class="section-heading"><h2>Avisos recientes</h2><button class="subtle" id="home-seeall">Ver todos</button></div><div class="surface" style="padding:6px 12px">` +
      notes.map(n => `<div class="notif-item ${esc(n.kind)}"><span class="small strong">${esc(n.title)}</span><div class="small muted">${esc(n.body || '')}</div><small>${fmtTs(n.ts)}</small></div>`).join('') + '</div></div>';
  }
  el.innerHTML = html;
  $('#home-seeall')?.addEventListener('click', openNotifications);
}

// ── IDCA
async function renderIdca() {
  const el = screens.idca;
  el.innerHTML = '<div class="empty"><span class="spinner"></span> Consultando…</div>';
  const [cyclesRes, statusRes] = await Promise.all([apiGet(R.idcaCycles), apiGet(R.idcaStatus)]);
  let html = `<div class="headerline"><div><p class="eyebrow">Inversión programada</p><h1 class="title">IDCA</h1></div></div>`;
  if (cyclesRes.state !== 'ok') { el.innerHTML = html + cardState(cyclesRes, 'Posiciones'); return; }
  const cycles = (Array.isArray(cyclesRes.data) ? cyclesRes.data : cyclesRes.data?.cycles || []).map(normCycle).filter(Boolean);
  const active = cycles.filter(c => c.status === 'active');
  const hist = cycles.filter(c => c.status !== 'active');
  if (!active.length && !hist.length) {
    html += `<div class="surface"><div class="empty">Todavía no hay posiciones registradas.<br>Cuando el motor abra una posición aparecerá aquí con sus datos reales.</div></div>`;
  }
  for (const c of active) {
    const open = idcaState.open[c.id];
    html += `<div class="surface position" data-cyc="${esc(c.id)}">
      <div class="row topalign"><div><span class="asset-name">${esc(assetName(c.pair))}</span> <span class="muted small">${esc(c.pair || '')}</span></div>
      <span class="pill">${c.mode === 'live' ? 'real' : esc(c.mode || 'simulado')}</span></div>
      <div class="figures">
        <div><span class="small muted">Invertido</span><b>${fmtUsd(c.capitalUsedUsd)}</b></div>
        <div><span class="small muted">Resultado actual</span><b class="${(c.unrealizedPnlUsd ?? 0) >= 0 ? 'mint' : 'coral'}">${fmtUsd(c.unrealizedPnlUsd)}</b></div>
      </div>
      <div class="row small muted"><span>Precio medio ${fmtUsd(c.avgEntryPrice)}</span><span>Actual ${fmtUsd(c.currentPrice)}</span></div>
      <div class="small muted" style="margin-top:6px">${c.buyCount ?? '—'} compras · abierta ${fmtDate(c.startedAt)}</div>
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
  el.innerHTML = html;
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
      <div class="zone-bar"><div class="zone-pin" style="left:${zone.pct}%"></div></div>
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
  if (!c) return { pct: 50, distPct: null, note: 'Datos de contexto no disponibles en este momento.' };
  const avg = c.avgEntryPrice, cur = c.currentPrice, tp = c.tpTargetPrice;
  let pct = 50;
  if (avg && cur) {
    const ratio = cur / avg;
    pct = Math.max(2, Math.min(98, 50 + (ratio - 1) * 250));
  }
  const distPct = (cur && tp) ? ((tp - cur) / cur) * 100 : null;
  const note = ctx?.regimeNote || 'La barra sitúa el precio actual respecto a tu precio medio. No es una recomendación: solo contexto de lo que el motor está observando.';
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
      </div>
      <div class="chart-area"><div class="tip" id="mkt-tip"></div><svg id="mkt-svg" preserveAspectRatio="none"></svg></div>
      <p class="small muted" id="mkt-meta" style="margin:8px 4px 0"></p>
    </div>`;
  el.querySelectorAll('#mkt-pairs button').forEach(b => b.addEventListener('click', () => { marketState.pair = b.dataset.pair; renderMarket(); }));
  el.querySelectorAll('#mkt-tfs button').forEach(b => b.addEventListener('click', () => { marketState.tf = b.dataset.tf; renderMarket(); }));
  $('#mkt-clear-range')?.addEventListener('click', () => { marketState.range = null; renderMarket(); });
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
  const rows = (candles.data.candles ?? candles.data).map(r => ({ t: r.t ?? r.ts, c: Number(r.c ?? r.close) })).filter(r => r.t && Number.isFinite(r.c));
  if (rows.length < 2) { svg.innerHTML = ''; meta.textContent = 'Sin datos suficientes para este intervalo.'; return; }
  rows.sort((a, b) => new Date(a.t) - new Date(b.t));
  const W = 600, H = 225, P = 8;
  const min = Math.min(...rows.map(r => r.c)), max = Math.max(...rows.map(r => r.c));
  const span = max - min || 1;
  const step = (W - P * 2) / (rows.length - 1);
  const xy = rows.map((r, i) => [P + i * step, H - P - ((r.c - min) / span) * (H - P * 2)]);
  const path = xy.map((p, i) => (i ? 'L' : 'M') + p[0].toFixed(1) + ',' + p[1].toFixed(1)).join(' ');
  const area = path + ` L${xy[xy.length - 1][0].toFixed(1)},${H} L${xy[0][0].toFixed(1)},${H} Z`;
  const up = rows[rows.length - 1].c >= rows[0].c;
  const col = up ? '#5bd4ad' : '#fa8494';
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.innerHTML = `<path d="${area}" fill="${col}22"/><path d="${path}" fill="none" stroke="${col}" stroke-width="2"/>`;
  const first = rows[0].t, last = rows[rows.length - 1].t;
  meta.innerHTML = `${rows.length} velas · ${fmtDate(first)} — ${fmtDate(last)} ${t?.ts ? '· ' + freshness(t.ts) : ''}`;
  // interacción: sonda táctil
  const tip = $('#mkt-tip');
  svg.onpointermove = (ev) => {
    const rect = svg.getBoundingClientRect();
    const x = (ev.clientX - rect.left) / rect.width * W;
    const i = Math.max(0, Math.min(rows.length - 1, Math.round((x - P) / step)));
    const r = rows[i];
    tip.style.display = 'block';
    tip.textContent = `${fmtUsd(r.c)} · ${fmtTs(r.t)}`;
  };
  svg.onpointerleave = () => { tip.style.display = 'none'; };
}

// ── FISCAL
async function renderFiscal() {
  const el = screens.fiscal;
  el.innerHTML = '<div class="empty"><span class="spinner"></span> Consultando…</div>';
  const [sum, ops] = await Promise.all([apiGet(R.fiscoSummary), apiGet(R.fiscoOperations)]);
  let html = `<div class="headerline"><div><p class="eyebrow">Registro</p><h1 class="title">Fiscal</h1></div></div>`;
  if (sum.state === 'ok' && sum.data) {
    const s = sum.data;
    html += `<div class="surface">
      <div class="row"><span class="small muted">Operaciones registradas</span><span class="strong">${fmtNum(s.operationCount, 0)}</span></div>
      <div class="divider"></div>
      <div class="fact"><span class="muted small">Resultado realizado acumulado</span><span class="strong ${(s.realizedPnlUsd ?? 0) >= 0 ? 'mint' : 'coral'}">${fmtUsd(s.realizedPnlUsd)}</span></div>
      <div class="fact"><span class="muted small">Comisiones registradas</span><span class="strong">${fmtUsd(s.totalFeesUsd)}</span></div>
      ${s.note ? `<p class="small muted" style="margin:10px 0 0">${esc(s.note)}</p>` : ''}
      <p class="small muted" style="margin:10px 0 0">Registro informativo de operaciones persistidas. No constituye asesoramiento fiscal.</p>
    </div>`;
  } else html += cardState(sum, 'Resumen fiscal');
  if (ops.state === 'ok') {
    const list = (Array.isArray(ops.data) ? ops.data : ops.data?.operations || []).map(normFiscoOperation).filter(Boolean);
    if (!list.length) html += `<div class="surface"><div class="empty">Sin operaciones registradas todavía.</div></div>`;
    else {
      html += `<div class="section"><div class="section-heading"><h2>Operaciones</h2></div><div class="surface" style="padding:4px 14px">` +
        list.sort((a, b) => Date.parse(b.ts || 0) - Date.parse(a.ts || 0)).slice(0, 100).map(o => `<button class="list-btn" data-op="${esc(o.id)}">
          <div class="row"><div><span class="strong small">${esc(o.type === 'sell' ? 'Venta' : o.type === 'buy' ? 'Compra' : o.type || 'Operación')} · ${esc(o.asset || '')}</span>
          <div class="small muted">${fmtTs(o.ts)} · ${esc(o.platform || '')}</div></div>
          <span class="strong small">${fmtUsd(o.net ?? o.gross)}</span></div>
        </button>`).join('') + '</div></div>';
    }
    el.innerHTML = html;
    el.querySelectorAll('.list-btn').forEach(b => b.addEventListener('click', () => {
      const list2 = (Array.isArray(ops.data) ? ops.data : ops.data?.operations || []).map(normFiscoOperation).filter(Boolean);
      const o = list2.find(x => String(x.id) === b.dataset.op);
      if (o) openFiscalDetail(o);
    }));
    return;
  }
  html += cardState(ops, 'Operaciones');
  el.innerHTML = html;
}
function openFiscalDetail(o) {
  const sheet = $('#sheet');
  sheet.innerHTML = `<div class="fiscal-detail-head"><h2>${esc(o.type === 'sell' ? 'Venta' : o.type === 'buy' ? 'Compra' : 'Operación')} · ${esc(o.asset || '')}</h2><button class="fiscal-close" id="fclose">✕</button></div>
    <div class="fiscal-detail-total">${fmtUsd(o.net ?? o.gross)}</div>
    <div class="fiscal-detail-subtitle">${fmtDate(o.ts)} · ${esc(o.platform || 'plataforma no indicada')}</div>
    <div class="fact"><span class="muted">Cantidad</span><span>${fmtNum(o.quantity, 8)}</span></div>
    <div class="fact"><span class="muted">Precio unitario</span><span>${fmtUsd(o.price)}</span></div>
    <div class="fact"><span class="muted">Importe bruto</span><span>${fmtUsd(o.gross)}</span></div>
    <div class="fact"><span class="muted">Comisión</span><span>${fmtUsd(o.fee)}</span></div>
    <div class="fact"><span class="muted">Importe neto</span><span class="strong">${fmtUsd(o.net)}</span></div>
    <div class="fact"><span class="muted">Estado</span><span>${esc(o.status || '—')}</span></div>
    <div class="fact"><span class="muted">Sincronizada</span><span>${fmtTs(o.syncTs)}</span></div>
    <div class="fiscal-detail-note">Registro informativo persistido por el sistema. Verifica los datos con tu asesor fiscal; ORIÓN no calcula obligaciones tributarias.</div>`;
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
      <div class="small muted">${esc(n.body || '')}</div><small>${fmtTs(n.ts)}</small></div>`).join('') +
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
    <div class="divider"></div>
    <button class="btn ghost" id="cfg-unpair" style="border-color:#7a4450;color:#fa9aa8">Desvincular este dispositivo</button>
    <p class="note">Al desvincular se revoca la sesión y este dispositivo deja de recibir datos y avisos.</p>`;
  $('#modal').classList.add('on');
  $('#fclose').addEventListener('click', closeModal);
  $('#cfg-save-server').addEventListener('click', () => {
    try {
      const v = $('#cfg-server').value;
      localStorage.setItem('orion.apiBase', v);
      CONFIG.apiBase = v;
      $('#cfg-push-state').textContent = 'Servidor actualizado.';
    } catch (e) { $('#cfg-push-state').textContent = String(e.message || e); }
  });
  $('#cfg-push').addEventListener('click', async () => {
    $('#cfg-push-state').innerHTML = '<span class="spinner"></span> Activando…';
    const perm = await ensurePushPermission();
    if (perm !== 'granted') { $('#cfg-push-state').textContent = 'Permiso de notificaciones no concedido por el sistema.'; return; }
    const r = await registerPushSubscription();
    $('#cfg-push-state').textContent = r.ok ? 'Avisos activados en este dispositivo.' : 'No se pudieron activar: ' + r.reason;
  });
  $('#cfg-unpair').addEventListener('click', () => {
    unpair();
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
  document.querySelectorAll('#nav button').forEach(b => b.addEventListener('click', () => show(b.dataset.go)));
  $('#btn-notifs').addEventListener('click', openNotifications);
  $('#btn-config').addEventListener('click', openConfig);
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
      const r = await pairWithPersonalCode($('#pair-server').value, $('#pair-code').value);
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
  const ok = await refreshSessionIfNeeded();
  if (!ok) {
    session.clear();
    location.reload();
    return;
  }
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
