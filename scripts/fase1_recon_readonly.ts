// Reconciliación read-only de order_intents vs venue (RevolutX).
// SOLO LECTURA: getBalance/getOrder/getHistoricalOrders (GETs firmados).
// Nunca imprime claves. Salida: estados agregados, no secretos.
import { RevolutXService } from "/app/server/services/exchanges/RevolutXService";
import pg from "pg";

const INTENTS = [
  { id: 2, clientOrderId: "0e6e489f-12e3-403c-9fdd-de2b76bb402c", exchangeOrderId: "29ff1db5-36e8-4fe4-a590-34dbff2a41d3", status: "accepted", pair: "SOL-USD", side: "sell", volume: 2.141734 },
  { id: 6855, clientOrderId: "257dd4d9-e38f-4845-b122-befae61a89b8", exchangeOrderId: null, status: "pending", pair: "TON-USD", side: "buy", volume: 95.85889571 },
  { id: 18852, clientOrderId: "bc1c3187-8dd4-4d91-a1e3-bcc6a1b1128d", exchangeOrderId: null, status: "pending", pair: "SOL-USD", side: "sell", volume: 0.59359 },
  { id: 18881, clientOrderId: "fa16a933-6d62-40e5-ad34-e2d741543ef4", exchangeOrderId: null, status: "pending", pair: "SOL-USD", side: "buy", volume: 1.42955169 },
  { id: 18907, clientOrderId: "bc20c456-4d5d-49e8-adf2-7cdde63793e0", exchangeOrderId: null, status: "pending", pair: "BTC-USD", side: "sell", volume: 0.00106332 },
  { id: 18913, clientOrderId: "b81d2038-9ea4-4d5f-963c-e3cb7e7fd8ea", exchangeOrderId: null, status: "pending", pair: "XRP-USD", side: "sell", volume: 173.4127 },
  { id: 18915, clientOrderId: "584817dc-4844-4c09-8e2b-15b07fdc41eb", exchangeOrderId: null, status: "pending", pair: "XRP-USD", side: "sell", volume: 84.54568 },
];

(async () => {
  const c = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await c.connect();
  const r = await c.query("SELECT revolutx_api_key k, revolutx_private_key p FROM api_config LIMIT 1");
  const row = r.rows[0] || {};
  console.log("KEYS_PRESENT", { apiKey_len: (row.k || "").length, privKey_len: (row.p || "").length });

  const svc = RevolutXService.getInstance();
  svc.initialize({ apiKey: row.k, privateKey: row.p } as any);

  // 1. Balances (signed read) — HOLD real
  try {
    const bal = await svc.getBalance();
    const nz = Object.fromEntries(Object.entries(bal).filter(([, v]) => (v as number) > 0));
    console.log("BALANCES_NONZERO", JSON.stringify(nz));
  } catch (e: any) { console.log("BALANCES_ERR", e.message); }

  // 2. Orden directa del intent 2 (tiene exchange_order_id)
  try {
    const o = await svc.getOrder(INTENTS[0].exchangeOrderId!);
    console.log("INTENT2_ORDER", JSON.stringify(o).slice(0, 1200));
  } catch (e: any) { console.log("INTENT2_ERR", e.message.slice(0, 200)); }

  // 3. Órdenes históricas en ventanas de los intents (open + filled + cancelled)
  const windows: Array<[string, string, string[]]> = [
    ["2026-01-20", "2026-01-27", ["open", "pending", "new", "accepted", "partially_filled", "filled", "cancelled", "canceled", "rejected", "expired"]],
    ["2026-03-05", "2026-03-25", ["open", "pending", "new", "accepted", "partially_filled", "filled", "cancelled", "canceled", "rejected", "expired"]],
  ];
  for (const [s, e, states] of windows) {
    try {
      const res = await svc.getHistoricalOrders({ startMs: Date.parse(s), endMs: Date.parse(e), states });
      console.log(`HIST ${s}..${e} n=${res.orders.length} partial=${res.partialHistory} skipped=${res.skippedWindows.length}`);
      for (const o of res.orders) {
        const match = INTENTS.find(i => i.clientOrderId === o.client_order_id || i.exchangeOrderId === o.id);
        console.log("  ORDER", o.id.slice(0, 8), o.client_order_id?.slice(0, 8), o.symbol, o.side, o.status, "qty=" + o.quantity, "filled=" + o.filled_quantity, match ? `=> INTENT#${match.id}` : "");
      }
    } catch (e: any) { console.log(`HIST_ERR ${s}`, e.message.slice(0, 200)); }
  }

  // 4. Sondas de market-data para documentar el 401 (paths que fallan)
  for (const p of ["SOL/USD"]) {
    try { const t = await svc.getTicker(p); console.log("TICKER_OK", p, t.last || t.price || ""); }
    catch (e: any) { console.log("TICKER_ERR", p, e.message.slice(0, 150)); }
  }
  await c.end();
  console.log("RECON_DONE");
})().catch(e => { console.error("FATAL", e.message); process.exit(1); });
