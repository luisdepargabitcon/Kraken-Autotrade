// Reconciliación read-only de order_intents vs venue (RevolutX).
// SOLO LECTURA: getBalance/getOrder/getHistoricalOrders (GETs firmados).
// Nunca imprime claves ni montos exactos: salida agregada/redactada.
//
// CONTENCIÓN (orden 7889914837): los identificadores reales de órdenes NO
// viven en el repo. Se inyectan en runtime vía FASE1_INTENTS_JSON:
//   FASE1_INTENTS_JSON='[{"id":2,"clientOrderId":"<uuid>",...}]'
// Los valores por defecto son placeholders ficticios.
import { RevolutXService } from "/app/server/services/exchanges/RevolutXService";
import pg from "pg";

const DEFAULT_INTENTS = [
  { id: 0, clientOrderId: "<client_order_id>", exchangeOrderId: "<exchange_order_id_or_null>", status: "<db_status>", pair: "SOL-USD", side: "sell", volume: 0 },
];
const INTENTS: any[] = process.env.FASE1_INTENTS_JSON ? JSON.parse(process.env.FASE1_INTENTS_JSON) : DEFAULT_INTENTS;

// Redacta ids: prefijo de 4 + "…" (nunca el identificador completo).
const mask = (v?: string | null) => (v ? v.slice(0, 4) + "…" : v);

(async () => {
  const c = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await c.connect();
  const r = await c.query("SELECT revolutx_api_key k, revolutx_private_key p FROM api_config LIMIT 1");
  const row = r.rows[0] || {};
  console.log("KEYS_PRESENT", { apiKey_len: (row.k || "").length, privKey_len: (row.p || "").length });

  const svc = RevolutXService.getInstance();
  svc.initialize({ apiKey: row.k, privateKey: row.p } as any);

  // 1. Balances (signed read) — solo presencia por activo, sin cantidades.
  try {
    const bal = await svc.getBalance();
    const nz = Object.keys(bal).filter(k => (bal as any)[k] > 0);
    console.log("BALANCES_ASSETS_NONZERO", JSON.stringify(nz));
  } catch (e: any) { console.log("BALANCES_ERR", e.message); }

  // 2. Órdenes directas por exchange_order_id conocido
  for (const it of INTENTS.filter(i => i.exchangeOrderId)) {
    try {
      const o: any = await svc.getOrder(it.exchangeOrderId);
      console.log(`INTENT#${it.id} ORDER`, o ? JSON.stringify({ id: mask(o.id || o.order_id), status: o.status || o.state, symbol: o.symbol, side: o.side }) : "null");
    } catch (e: any) { console.log(`INTENT#${it.id} ERR`, e.message.slice(0, 160)); }
  }

  // 3. Órdenes históricas por ventana (estados abiertos + cerrados)
  const windows: Array<[string, string]> = [
    [process.env.FASE1_W1_START || "2026-01-01", process.env.FASE1_W1_END || "2026-02-01"],
  ];
  const STATES = ["open", "pending", "new", "accepted", "partially_filled", "filled", "cancelled", "canceled", "rejected", "expired"];
  for (const [s, e] of windows) {
    try {
      const res = await svc.getHistoricalOrders({ startMs: Date.parse(s), endMs: Date.parse(e), states: STATES });
      console.log(`HIST ${s}..${e} n=${res.orders.length} partial=${res.partialHistory} skipped=${res.skippedWindows.length}`);
      for (const o of res.orders) {
        const match = INTENTS.find(i => i.clientOrderId === o.client_order_id || i.exchangeOrderId === o.id);
        console.log("  ORDER", mask(o.id), mask(o.client_order_id), o.symbol, o.side, o.status, match ? `=> INTENT#${match.id}` : "");
      }
    } catch (e: any) { console.log(`HIST_ERR ${s}`, e.message.slice(0, 200)); }
  }

  // 4. Inventario de órdenes ABIERTAS en el venue (ventana completa)
  try {
    const open = await svc.getHistoricalOrders({
      startMs: Date.parse("2020-01-01"), endMs: Date.now(),
      states: ["open", "pending", "new", "accepted", "partially_filled", "active"],
    });
    console.log(`OPEN_ORDERS n=${open.orders.length} partial=${open.partialHistory}`);
    for (const o of open.orders) console.log("  OPEN", mask(o.id), mask(o.client_order_id), o.symbol, o.side, o.status);
  } catch (e: any) { console.log("OPEN_ERR", e.message.slice(0, 200)); }

  await c.end();
  console.log("RECON_DONE");
})().catch(e => { console.error("FATAL", e.message); process.exit(1); });
