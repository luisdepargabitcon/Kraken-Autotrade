// Orden 7850007060 §II — defecto P0 de integración: BIGSERIAL se asigna en
// INSERT dentro de la transacción, NO en commit. Un cursor numérico
// (id > watermark) pierde el evento de una transacción que confirma tarde.
// RED→GREEN sobre DOS conexiones PG reales (embedded, desechable) llamando al
// productor real inicializado: A toma id=1 y queda abierta; B toma id=2 y
// confirma; el scan procesa 2; A confirma → el nuevo scan DEBE procesar 1.
import { beforeAll, afterAll, describe, expect, it } from "vitest";
import { Client, Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { sql } from "drizzle-orm";
import fs from "fs";
import path from "path";
import { startP1Database } from "../../__tests__/p1IsolatedPostgres";
import { OrionNotificationService } from "../OrionNotificationService";
import { OrionNotificationProducer } from "../OrionNotificationProducer";

let h: Awaited<ReturnType<typeof startP1Database>>;
let db: any;
let svc: OrionNotificationService;
let connA: Client;
let connB: Client;
let svcPool: Pool;
const connStr = () => ({ host: "127.0.0.1", port: (h.raw as any).options.port, user: "p1synthetic", password: "p1synthetic", database: "postgres" });

function migSql(file: string): string {
  return fs.readFileSync(path.resolve("db/migrations", file), "utf8").replace(/\r/g, "");
}
function extractTable(migText: string, name: string): string {
  const lines = migText.split("\n"); const out: string[] = []; let inside = false;
  for (const line of lines) {
    if (!inside && (line.startsWith(`CREATE TABLE IF NOT EXISTS ${name} `) || line.startsWith(`CREATE TABLE IF NOT EXISTS ${name}(`))) inside = true;
    if (inside) { out.push(line); if (line.trim() === ");") break; }
  }
  if (!out.length) throw new Error(`table ${name} not found`);
  return out.join("\n");
}

beforeAll(async () => {
  h = await startP1Database();
  const raw = h.raw;
  // Esquema ORIÓN real (notificaciones) + outbox real 097 (tablas) + delta 104.
  await raw.query(fs.readFileSync(path.resolve("migrations/add_orion_notifications.sql"), "utf8"));
  const m097 = migSql("097_orion_notification_domain_outbox.sql");
  await raw.query(extractTable(m097, "orion_domain_events"));
  await raw.query(extractTable(m097, "orion_notification_deliveries"));
  await raw.query(extractTable(m097, "orion_push_preferences"));
  await raw.query(migSql("104_orion_domain_events_claim.sql"));
  // El esquema IDCA REAL ya está aplicado por startP1Database (019+alters) —
  // las seeds usan las columnas reales NOT NULL (gross_value_usd/net_value_usd).
  svcPool = new Pool({ ...connStr(), max: 2 });
  db = drizzle(svcPool);
  svc = new OrionNotificationService(db);
  connA = new Client(connStr()); connB = new Client(connStr());
  await connA.connect(); await connB.connect();
}, 180_000);

afterAll(async () => {
  await connA?.end().catch(() => {}); await connB?.end().catch(() => {});
  await svcPool?.end().catch(() => {});
  await h?.close();
});

async function seedCycleOrder(cycleId: number, orderId: number, o: { status?: string; side?: string; orderType?: string; qty?: string; totalQty?: string | null } = {}) {
  await h.raw.query(`INSERT INTO institutional_dca_cycles
    (id, pair, status, mode, capital_used_usd, avg_entry_price, realized_pnl_usd, close_reason, total_quantity, started_at, closed_at, updated_at)
    VALUES ($1,'BTC/USD',$2,'simulation',100,90000,0,NULL,$3,now(),$4,now())`,
    [cycleId, o.status ?? "active", o.totalQty ?? "0.001", o.status === "closed" ? new Date() : null]);
  await h.raw.query(`INSERT INTO institutional_dca_orders
    (id, cycle_id, pair, side, order_type, mode, price, quantity, gross_value_usd, net_value_usd, execution_status, voided_at, executed_at)
    VALUES ($1,$2,'BTC/USD',$3,$4,'simulation',90000,$5,90,90,'filled',NULL,now())`,
    [orderId, cycleId, o.side ?? "buy", o.orderType ?? "base_buy", o.qty ?? "0.001"]);
}

const notices = async () => (await h.raw.query("SELECT event_key, kind, expires_at FROM orion_notifications ORDER BY id")).rows;

describe("OrionNotificationProducer — commit inverso BIGSERIAL (dos conexiones reales)", () => {
  it("evento con id bajo que confirma tarde NO se pierde (RED en cursor numérico)", async () => {
    const producer = new OrionNotificationProducer(db, svc);
    // Productor inicializado: primer scan siembra sin emitir.
    const first = await producer.scan();
    expect(first.initialized).toBe(true);
    await seedCycleOrder(1, 101); await seedCycleOrder(2, 102);
    // Tx A toma id=1 y queda ABIERTA; tx B toma id=2 y confirma.
    await connA.query("BEGIN");
    await connA.query(`INSERT INTO orion_domain_events (event_type, aggregate_id, payload) VALUES ('order_filled','101','{}')`);
    await connB.query(`INSERT INTO orion_domain_events (event_type, aggregate_id, payload) VALUES ('order_filled','102','{}')`);
    const s1 = await producer.scan();
    expect(s1.published).toBe(1); // solo el evento id=2 visible
    await connA.query("COMMIT"); // id=1 confirma TARDE
    const s2 = await producer.scan();
    expect(s2.published).toBe(1); // el evento id=1 se procesa — no se pierde
    const n = await notices();
    expect(n.filter(x => x.event_key === "apertura:ciclo:1").length).toBe(1);
    expect(n.filter(x => x.event_key === "apertura:ciclo:2").length).toBe(1);
    expect(n.length).toBe(2);
  }, 120_000);

  it("dos productores concurrentes: claim + dedup → un aviso por evento", async () => {
    await seedCycleOrder(3, 103);
    await h.raw.query(`INSERT INTO orion_domain_events (event_type, aggregate_id) VALUES ('order_filled','103')`);
    const p1 = new OrionNotificationProducer(db, svc);
    const p2 = new OrionNotificationProducer(db, svc);
    await Promise.all([p1.scan(), p2.scan()]);
    expect((await notices()).filter(x => x.event_key === "apertura:ciclo:3").length).toBe(1);
  }, 120_000);

  it("crash tras publicar antes del ack: re-claim deduplica y asienta", async () => {
    await seedCycleOrder(4, 104);
    const r = await h.raw.query(`INSERT INTO orion_domain_events (event_type, aggregate_id) VALUES ('order_filled','104') RETURNING id`);
    const evId = r.rows[0].id;
    const p = new OrionNotificationProducer(db, svc);
    await p.scan();
    expect((await notices()).filter(x => x.event_key === "apertura:ciclo:4").length).toBe(1);
    // Simular crash: evento vuelve a pendiente con claim expirado, sin ack.
    await h.raw.query(`UPDATE orion_domain_events SET consumed_at=NULL, consumed_by=NULL, claimed_by='dead-worker', claimed_at=now()-interval '10 minutes' WHERE id=$1`, [evId]);
    await p.scan();
    const rowsN = (await notices()).filter(x => x.event_key === "apertura:ciclo:4");
    expect(rowsN.length).toBe(1);
    const st = await h.raw.query(`SELECT consumed_at FROM orion_domain_events WHERE id=$1`, [evId]);
    expect(st.rows[0].consumed_at).not.toBeNull();
  }, 120_000);

  it("residual canónico: fills aplicados mandan — parcial/void/discrepancia no cierran; ajuste tardío sí", async () => {
    const p = new OrionNotificationProducer(db, svc);
    // Parcial: buy 0.01 + sell 0.005 → residual aplicado 0.005 → sin cierre.
    await seedCycleOrder(5, 105, { status: "closed", qty: "0.01", totalQty: "0.005" });
    await h.raw.query(`INSERT INTO institutional_dca_orders (id, cycle_id, pair, side, order_type, mode, price, quantity, gross_value_usd, net_value_usd, execution_status, voided_at, executed_at)
      VALUES (106,5,'BTC/USD','sell','take_profit','simulation',95000,'0.005',475,475,'filled',NULL,now())`);
    await h.raw.query(`INSERT INTO orion_domain_events (event_type, aggregate_id) VALUES ('cycle_closed','5')`);
    // Discrepancia: fills dicen 0 pero total_quantity=0.4 → sin cierre.
    await seedCycleOrder(6, 107, { status: "closed", qty: "0.01", totalQty: "0.4" });
    await h.raw.query(`INSERT INTO institutional_dca_orders (id, cycle_id, pair, side, order_type, mode, price, quantity, gross_value_usd, net_value_usd, execution_status, voided_at, executed_at)
      VALUES (108,6,'BTC/USD','sell','take_profit','simulation',95000,'0.01',950,950,'filled',NULL,now())`);
    await h.raw.query(`INSERT INTO orion_domain_events (event_type, aggregate_id) VALUES ('cycle_closed','6')`);
    // Void: venta anulada → residual aplicado 0.01 → sin cierre.
    await seedCycleOrder(7, 109, { status: "closed", qty: "0.01", totalQty: "0" });
    await h.raw.query(`INSERT INTO institutional_dca_orders (id, cycle_id, pair, side, order_type, mode, price, quantity, gross_value_usd, net_value_usd, execution_status, voided_at, executed_at)
      VALUES (110,7,'BTC/USD','sell','take_profit','simulation',95000,'0.01',950,950,'filled',now(),now())`);
    await h.raw.query(`INSERT INTO orion_domain_events (event_type, aggregate_id) VALUES ('cycle_closed','7')`);
    await p.scan();
    const n = await notices();
    expect(n.filter(x => x.event_key === "cierre:ciclo:5").length).toBe(0);
    expect(n.filter(x => x.event_key === "cierre:ciclo:6").length).toBe(0);
    expect(n.filter(x => x.event_key === "cierre:ciclo:7").length).toBe(0);
    // Ajuste tardío real: fills venden todo y total_quantity corrige a 0 → cierre.
    await h.raw.query(`UPDATE institutional_dca_cycles SET total_quantity='0' WHERE id=6`);
    await h.raw.query(`INSERT INTO orion_domain_events (event_type, aggregate_id) VALUES ('cycle_closed','6')`);
    await p.scan();
    expect((await notices()).filter(x => x.event_key === "cierre:ciclo:6").length).toBe(1);
  }, 120_000);

  it("oportunidad: revocación inmediata por identidad + reelegibilidad vía upsert", async () => {
    const p = new OrionNotificationProducer(db, svc);
    await p.publishOpportunity({ pair: "BTC/USD", level: 2, mode: "simulation", price: 84000 });
    await p.publishOpportunity({ pair: "ETH/USD", level: 2, mode: "simulation", price: 3000 });
    expect((await svc.listActive()).filter(n => n.kind === "oportunidad").length).toBe(2);
    // Revocación SOLO de la identidad BTC/n2/sim:
    expect(await p.revokeOpportunity({ pair: "BTC/USD", level: 2, mode: "simulation" })).toBe(1);
    const act = await svc.listActive();
    expect(act.filter(n => n.kind === "oportunidad").length).toBe(1);
    expect(act[0].payload?.pair).toBe("ETH/USD");
    // Reelegibilidad: nueva evaluación del mismo nivel revive la oportunidad.
    const r = await p.publishOpportunity({ pair: "BTC/USD", level: 2, mode: "simulation", price: 83000 });
    expect(r.inserted).toBe(true);
    expect((await svc.listActive()).filter(n => n.kind === "oportunidad").length).toBe(2);
    const all = await notices();
    expect(all.filter(x => x.kind === "oportunidad").length).toBe(2); // sin duplicados por event_key
  }, 60_000);

  it("lease de entrega: worker obsoleto no completa; entrega revocada/expirada/preferencia-off no se envía", async () => {
    const r = await svc.publish({ eventKey: "push:test:1", kind: "fiscal", title: "t" });
    expect(r.inserted).toBe(true);
    const sub = await h.raw.query(`INSERT INTO orion_push_subscriptions (device_id, endpoint, subscription, platform) VALUES ('dev1','https://push.example/x','{}','web') RETURNING id`);
    const nid = await h.raw.query(`SELECT id FROM orion_notifications WHERE event_key='push:test:1'`);
    const d = await h.raw.query(`INSERT INTO orion_notification_deliveries (notification_id, subscription_id) VALUES ($1,$2) RETURNING id`, [nid.rows[0].id, sub.rows[0].id]);
    const did = d.rows[0].id;
    const jobs = await svc.claimPushDeliveries("dsp-A", 10);
    expect(jobs.map(j => j.delivery_id)).toContain(did);
    // Worker ajeno no puede completar el claim de dsp-A:
    await svc.markDeliverySent(did, "dsp-B");
    expect((await h.raw.query(`SELECT status FROM orion_notification_deliveries WHERE id=$1`, [did])).rows[0].status).toBe("sending");
    // Preferencia deshabilitada → stillDeliverable=false → no push:
    await h.raw.query(`INSERT INTO orion_push_preferences (device_id, kind, enabled) VALUES ('dev1','fiscal',false)`);
    expect(await svc.stillDeliverable(did, "dsp-A")).toBe(false);
    await h.raw.query(`DELETE FROM orion_push_preferences WHERE device_id='dev1'`);
    expect(await svc.stillDeliverable(did, "dsp-A")).toBe(true);
    await svc.markDeliverySent(did, "dsp-A");
    expect((await h.raw.query(`SELECT status FROM orion_notification_deliveries WHERE id=$1`, [did])).rows[0].status).toBe("sent");
  }, 60_000);
});
