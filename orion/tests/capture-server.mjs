// Servidor de capturas QA: sirve orion/web estático + API simulada con fixtures
// realistas (mismas cifras que ux-render.test.mjs). Solo para capturas locales.
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';

const ROOT = new URL('../web/', import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1');
const now = Date.now();
const iso = (ms) => new Date(ms).toISOString();
function candleSeries(days = 8, base = 91200) {
  const rows = []; let price = base;
  for (let i = 0; i < days * 24; i++) {
    const t = iso(now - (days * 24 - i) * 3600e3);
    const o = price; price = price * (1 + (Math.sin(i / 5) * 0.004));
    rows.push({ t, o, h: Math.max(o, price) * 1.002, l: Math.min(o, price) * 0.998, c: price, v: 12.5 + i % 7 });
  }
  return rows;
}
const btcCandles = candleSeries(8, 91200);
const ethCandles = candleSeries(8, 3100);

function api(url, res) {
  const json = (obj) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); return true; };
  if (url.startsWith('/orion/v1/idca/status')) return json({ liveOpenPositions: 1, simulationOpenPositions: 1, lastActivityAt: iso(now - 3600e3) });
  if (url.startsWith('/orion/v1/idca/cycles')) return json({ cycles: [
    { id: 41, pair: 'BTC/USD', status: 'active', mode: 'live', started_at: iso(now - 5 * 86400e3), buy_count: 3, capital_used_usd: 150.25, avg_entry_price: 90100.5, current_price: 91200, total_quantity: 0.00166804, unrealized_pnl_usd: 1.83, tp_target_price: 93944.52, next_buy_price: 87397.49, last_buy_at: iso(now - 2 * 86400e3), market_score: 34 },
    { id: 77, pair: 'BTC/USD', status: 'tp_armed', mode: 'simulation', started_at: iso(now - 9 * 86400e3), buy_count: 2, capital_used_usd: 80, avg_entry_price: 88000, current_price: 91200, total_quantity: 0.0009, unrealized_pnl_usd: 2.9, tp_target_price: 91300, last_buy_at: iso(now - 6 * 86400e3) },
    { id: 33, pair: 'BTC/USD', status: 'closed', mode: 'live', started_at: iso(now - 40 * 86400e3), closed_at: iso(now - 12 * 86400e3), close_reason: 'trailing_exit', buy_count: 4, capital_used_usd: 120, realized_pnl_usd: -2.14, last_buy_at: iso(now - 30 * 86400e3) },
  ]});
  if (url.startsWith('/orion/v1/market/ticker')) return json({ pair: 'BTC/USD', price: 91200.5, pct24h: 1.4, source: 'kraken', ts: iso(now - 20e3) });
  if (url.startsWith('/orion/v1/market/candles/ETH')) return json({ candles: ethCandles, coverage: { availableCandles: 192, returnedCandles: 192, historyLimited: true }, serverTime: iso(now) });
  if (url.startsWith('/orion/v1/market/candles')) return json({ candles: btcCandles, coverage: { availableCandles: 192, returnedCandles: 192, historyLimited: true }, serverTime: iso(now) });
  if (url.startsWith('/orion/v1/fiscal/summary')) return json({ operationCount: 3, years: [{ year: 2026, totalGainLossEur: -2.14, totalFeesEur: 0.32 }] });
  if (url.startsWith('/orion/v1/fiscal/operations')) return json({ total: 2, operations: [
    { id: 11, type: 'trade_buy', pair: 'BTC/USD', asset: 'BTC', quantity: 0.001, priceEur: 83200.4, totalEur: 83.2, feeEur: 0.21, platform: 'kraken', ts: iso(now - 20 * 86400e3), externalId: 'KRX-1' },
    { id: 12, type: 'trade_sell', pair: 'BTC/USD', asset: 'BTC', quantity: 0.0004, priceEur: 84100.9, totalEur: 33.64, feeEur: 0.09, platform: 'kraken', ts: iso(now - 3 * 86400e3), externalId: 'KRX-2' },
  ]});
  if (url.startsWith('/orion/v1/fiscal/lots')) return json({ total: 1, lots: [{ id: 5, operationId: 11, asset: 'BTC', quantity: 0.001, remainingQty: 0.0006, costEur: 83.2, unitCostEur: 83200.4, feeEur: 0.21, acquiredAt: iso(now - 20 * 86400e3), isClosed: false }] });
  if (url.startsWith('/orion/v1/fiscal/reports')) return json({ year: 2026, operationCount: 3, totals: { costBasisEur: 83.2, proceedsEur: 33.64, gainLossEur: -0.9, feesEur: 0.3 }, generatedAt: iso(now - 7200e3), note: 'Resumen persistido.' });
  if (url.startsWith('/orion/v1/notifications')) return json({ notifications: [] });
  res.writeHead(404); res.end('{}'); return true;
}

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json' };
const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  if (u.pathname === '/seed') {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(`<script>
      var sess = { token: 'capture-token', csrf: null, roles: ['read'], expiresAt: new Date(Date.now() + 3600e3).toISOString(), apiBase: '/api', deviceId: 'capture-device', pairedAt: new Date().toISOString() };
      localStorage.removeItem('orion.apiBase');
      localStorage.removeItem('orion.apiBase.confirmed');
      localStorage.setItem('orion.session', JSON.stringify(sess));
      location.replace('/index.html' + (location.hash || ''));
    </script>`);
    return;
  }
  if (u.pathname === '/emulate') {
    // Marco de emulación: el iframe de exactamente 412×915 px (Pixel 9) es el
    // viewport de la app; la ventana de Chrome es más ancha por su mínimo de 500
    // y la captura se recorta después al tamaño exacto del iframe.
    const target = (u.searchParams.get('screen') || 'home') + (u.searchParams.get('view') ? '&view=' + u.searchParams.get('view') : '');
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(`<!DOCTYPE html><html><head><style>html,body{margin:0;padding:0;background:#333}iframe{border:0;display:block;width:412px;height:915px}</style></head>
<body><script>
      var sess = { token: 'capture-token', csrf: null, roles: ['read'], expiresAt: new Date(Date.now() + 3600e3).toISOString(), apiBase: '/api', deviceId: 'capture-device', pairedAt: new Date().toISOString() };
      localStorage.removeItem('orion.apiBase');
      localStorage.removeItem('orion.apiBase.confirmed');
      localStorage.setItem('orion.session', JSON.stringify(sess));
      var page = '${u.searchParams.get('page') || 'index'}';
      document.write('<iframe src="/' + page + '.html' + (page === 'index' ? '#screen=${target}' : '') + '"></iframe>');
    </script></body></html>`);
    return;
  }
  if (u.pathname.startsWith('/api/orion/v1/')) { api(u.pathname.slice(4) + u.search, res); return; }
  let p = u.pathname === '/' ? '/index.html' : u.pathname;
  try {
    const data = await readFile(join(ROOT, p));
    res.writeHead(200, { 'content-type': MIME[extname(p)] || 'application/octet-stream', 'cache-control': 'no-store' });
    res.end(data);
  } catch { res.writeHead(404); res.end('nf'); }
});
server.listen(4399, '127.0.0.1', () => console.log('capture server on 4399'));
