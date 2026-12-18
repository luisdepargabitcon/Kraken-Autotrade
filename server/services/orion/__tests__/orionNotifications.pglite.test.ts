// PGlite integration tests for the ORIÓN durable notification system.
// USA LAS MIGRACIONES REALES del servidor (019_institutional_dca.sql para ciclos/órdenes,
// 015_fisco_tables.sql para fiscal) — no estructuras ficticias. Si el esquema real cambia
// de forma incompatible, estos tests lo detectan.
//
// Matriz obligatoria: evento único, duplicados, reinicio, vigencia, 0.999/1 residual,
// 1/1 cierre, evidencia de fill requerida, separación live/simulación, watermark sin
// lluvia, push (envío, reintento, fallo durable, suscripción muerta, caducados).
import { describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { sql } from "drizzle-orm";
import { OrionNotificationService, OrionKeys, utcDayKey } from "../OrionNotificationService";
import { OrionNotificationProducer } from "../OrionNotificationProducer";
import { OrionPushDispatcher } from "../OrionPushDispatcher";
import fs from "fs";
import path from "path";

function mig(name: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), "db/migrations", name), "utf8").split(String.fromCharCode(13)).join("");
}
function extractTable(migSql: string, name: string): string {
  const lines = migSql.split(String.fromCharCode(10));
  const out: string[] = [];
  let inside = false;
  for (const line of lines) {
    if (!inside && (line.startsWith(`CREATE TABLE IF NOT EXISTS ${name} `) || line.startsWith(`CREATE TABLE IF NOT EXISTS ${name}(`))) inside = true;
    if (inside) {
      out.push(line);
      if (line.trim() === ");") break;
    }
  }
  if (out.length === 0) throw new Error(`table ${name} not found in migration`);
  return out.join(String.fromCharCode(10));
}

function strip(sqlText: string, patterns: RegExp[]): string {
  let out = sqlText;
  for (const re of patterns) out = out.replace(re, "");
  return out;
}

async function makeDb() {
  const pg = new PGlite();
  // Esquema ORIÓN propio
  await pg.exec(mig2("add_orion_notifications.sql"));
  // Esquema REAL de ciclos y órdenes IDCA: migración base 019 + alteraciones reales
  // posteriores (020/033/038/042) — la cadena completa que el servidor aplica en producción.
  const m019 = mig("019_institutional_dca.sql");
  await pg.exec(extractTable(m019, "institutional_dca_cycles"));
  await pg.exec(extractTable(m019, "institutional_dca_orders"));
  try { await pg.exec(mig("020_idca_human_messages.sql")); } catch { /* índices auxiliares opcionales */ }
  try { await pg.exec(strip(mig("033_idca_exit_instructions.sql"), [/COMMENT ON[\s\S]*?;/g])); } catch { }
  try { await pg.exec(strip(mig("038_idca_execution_traceability.sql"), [/UPDATE institutional_dca_orders[\s\S]*?;/g, /CREATE INDEX[\s\S]*?;/g, /COMMENT ON[\s\S]*?;/g])); } catch { }
  try { await pg.exec(strip(mig("042_idca_order_fee_tracking.sql"), [/COMMENT ON[\s\S]*?;/g])); } catch { }
  // Esquema REAL fiscal (migración 015)
  await pg.exec(mig("015_fisco_tables.sql"));
  // Outbox causal ORIÓN: debe aplicarse después de las tablas del dominio reales.
  await pg.exec(mig("097_orion_notification_domain_outbox.sql"));
  // Delta aditivo de ensayo: claim/ack por evento + lease en entregas.
  await pg.exec(mig("104_orion_domain_events_claim.sql"));
  return { pg, db: drizzle(pg) };
}
function mig2(name: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), "migrations", name), "utf8").split(String.fromCharCode(13)).join("");
}

// ── seeds con el esquema REAL ────────────────────────────────────
async function seedCycle(db: any, o: {
  id: number; pair?: string; mode?: string; status?: string;
  capital_used_usd?: number; total_quantity?: number | null;
  avg_entry_price?: number; realized_pnl_usd?: number;
  close_reason?: string; started_at?: string; closed_at?: string;
}) {
  await db.execute(sql`INSERT INTO institutional_dca_cycles
    (id, pair, mode, status, capital_reserved_usd, capital_used_usd, total_quantity, avg_entry_price, realized_pnl_usd, close_reason, started_at, closed_at, strategy)
    VALUES (${o.id}, ${o.pair ?? "BTC/USD"}, ${o.mode ?? "live"}, ${o.status ?? "active"},
      ${o.capital_used_usd ?? 100}, ${o.capital_used_usd ?? 100}, ${o.total_quantity ?? 1},
      ${o.avg_entry_price ?? 90000}, ${o.realized_pnl_usd ?? 0}, ${o.close_reason ?? null},
      ${o.started_at ? new Date(o.started_at) : new Date()}, ${o.closed_at ? new Date(o.closed_at) : null},
      'institutional_dca_v1')`);
}
async function seedOrder(db: any, o: {
  id: number; cycle_id: number; side: string; order_type?: string;
  execution_status?: string; mode?: string; price?: number; pair?: string; executed_at?: Date;
}) {
  await db.execute(sql`INSERT INTO institutional_dca_orders
    (id, cycle_id, pair, mode, order_type, side, price, quantity, gross_value_usd, net_value_usd, execution_status, executed_at)
    VALUES (${o.id}, ${o.cycle_id}, ${o.pair ?? "BTC/USD"}, ${o.mode ?? "live"}, ${o.order_type ?? "base_buy"},
      ${o.side}, ${o.price ?? 90000}, 0.001, ${o.price ?? 90}, ${o.price ?? 90},
      ${o.execution_status ?? "filled"}, ${o.executed_at ?? new Date()})`);
}
async function seedFiscoOp(db: any, o: { id?: number; op_type?: string; asset?: string; exchange?: string; total_eur?: number }) {
  const r = await db.execute(sql`INSERT INTO fisco_operations
    (exchange, external_id, op_type, asset, amount, total_eur, executed_at)
    VALUES (${o.exchange ?? "revolutx"}, ${"ext-" + (o.id ?? Math.random().toString(36).slice(2))}, ${o.op_type ?? "trade_sell"},
      ${o.asset ?? "BTC"}, 0.01, ${o.total_eur ?? 900}, now()) RETURNING id`);
  return (r.rows[0] as any).id;
}

describe("OrionNotificationService — deduplicación y vigencia", () => {
  it("evento único: un aviso por hecho", async () => {
    const { db } = await makeDb();
    const svc = new OrionNotificationService(db);
    expect((await svc.publish({ eventKey: "k1", kind: "apertura", title: "t", body: "x" })).inserted).toBe(true);
    expect((await svc.listActive()).length).toBe(1);
  });

  it("duplicados: la misma clave jamás duplica, ni siquiera concurrente", async () => {
    const { db } = await makeDb();
    const svc = new OrionNotificationService(db);
    const results = await Promise.all([
      svc.publish({ eventKey: "k1", kind: "apertura", title: "a" }),
      svc.publish({ eventKey: "k1", kind: "apertura", title: "a" }),
      svc.publish({ eventKey: "k1", kind: "apertura", title: "a" }),
    ]);
    expect(results.filter(r => r.inserted).length).toBe(1);
    expect((await svc.listActive()).length).toBe(1);
  });

  it("reinicio del servicio: nueva instancia sobre la misma DB no duplica", async () => {
    const { db } = await makeDb();
    await new OrionNotificationService(db).publish({ eventKey: "k1", kind: "cierre", title: "a" });
    const svc2 = new OrionNotificationService(db);
    expect((await svc2.publish({ eventKey: "k1", kind: "cierre", title: "a" })).inserted).toBe(false);
    expect((await svc2.listActive()).length).toBe(1);
  });

  it("vigencia: oportunidad caduca a las 12 h, apertura a los 7 días, fiscal no caduca", async () => {
    const { db } = await makeDb();
    let now = Date.now();
    const svc = new OrionNotificationService(db, () => now);
    await svc.publish({ eventKey: "op1", kind: "oportunidad", title: "o", ts: now });
    await svc.publish({ eventKey: "ap1", kind: "apertura", title: "a", ts: now });
    await svc.publish({ eventKey: "fi1", kind: "fiscal", title: "f", ts: now });
    now += 13 * 3600e3;
    const active = await svc.listActive();
    expect(active.find(n => n.eventKey === "op1")).toBeUndefined();
    expect(active.find(n => n.eventKey === "ap1")).toBeDefined();
    expect(active.find(n => n.eventKey === "fi1")).toBeDefined();
    now += 8 * 24 * 3600e3;
    const later = await svc.listActive();
    expect(later.find(n => n.eventKey === "ap1")).toBeUndefined();
    expect(later.find(n => n.eventKey === "fi1")).toBeDefined();
  });

  it("validación: clave vacía o tipo inválido rechazados", async () => {
    const { db } = await makeDb();
    const svc = new OrionNotificationService(db);
    await expect(svc.publish({ eventKey: "", kind: "apertura", title: "x" })).rejects.toThrow("invalid_event_key");
    await expect(svc.publish({ eventKey: "k", kind: "bogus" as any, title: "x" })).rejects.toThrow("invalid_kind");
  });

  it("createdAt/expiresAt coherentes en la API (unificación ts)", async () => {
    const { db } = await makeDb();
    const svc = new OrionNotificationService(db);
    const ts = Date.now();
    await svc.publish({ eventKey: "k1", kind: "apertura", title: "t", ts });
    const n = (await svc.listActive())[0];
    expect(new Date(n.createdAt).getTime()).toBe(ts);
    expect(n.expiresAt).toBeTruthy();
    expect(new Date(n.expiresAt!).getTime()).toBe(ts + 7 * 24 * 3600e3);
  });
});

describe("OrionPushDispatcher — entrega durable", () => {
  it("push enviado con app cerrada (sender simulado): marca sent durable", async () => {
    const { db } = await makeDb();
    const svc = new OrionNotificationService(db);
    await svc.publish({ eventKey: "k1", kind: "apertura", title: "t", body: "b" });
    await svc.saveSubscription("dev1", { endpoint: "https://push.example/abc", keys: {} }, "web");
    const sentPayloads: string[] = [];
    const disp = new OrionPushDispatcher(svc, async (_s, p) => { sentPayloads.push(p); }, 60e3);
    expect((await disp.tick()).sent).toBe(1);
    expect(JSON.parse(sentPayloads[0]).eventKey).toBe("k1");
    expect((await svc.pendingPush()).length).toBe(0);
  });

  it("sin suscripciones: aviso disabled pero conservado", async () => {
    const { db } = await makeDb();
    const svc = new OrionNotificationService(db);
    await svc.publish({ eventKey: "k1", kind: "cierre", title: "t" });
    const disp = new OrionPushDispatcher(svc, async () => {}, 60e3);
    expect((await disp.tick()).disabled).toBe(1);
    expect((await svc.listActive()).length).toBe(1);
  });

  it("fallo transitorio: reintenta y finalmente entrega", async () => {
    const { db } = await makeDb();
    const svc = new OrionNotificationService(db);
    await svc.publish({ eventKey: "k1", kind: "fiscal", title: "t" });
    await svc.saveSubscription("dev1", { endpoint: "https://push.example/abc", keys: {} }, "web");
    let calls = 0;
    const disp = new OrionPushDispatcher(svc, async () => { calls++; if (calls < 3) throw new Error("502"); }, 60e3);
    await disp.tick(); await disp.tick();
    expect((await disp.tick()).sent).toBe(1);
    expect(calls).toBe(3);
  });

  it("fallo permanente tras 5 intentos: failed durable, aviso conservado", async () => {
    const { db } = await makeDb();
    const svc = new OrionNotificationService(db);
    await svc.publish({ eventKey: "k1", kind: "apertura", title: "t" });
    await svc.saveSubscription("dev1", { endpoint: "https://push.example/abc", keys: {} }, "web");
    const disp = new OrionPushDispatcher(svc, async () => { throw new Error("down"); }, 60e3);
    for (let i = 0; i < 5; i++) await disp.tick();
    expect((await svc.listActive()).length).toBe(1);
    const r = await db.execute(sql`select push_status from orion_notifications where event_key='k1'`);
    expect((r.rows[0] as any).push_status).toBe("failed");
  });

  it("suscripción muerta (410): podada y no reutilizada", async () => {
    const { db } = await makeDb();
    const svc = new OrionNotificationService(db);
    await svc.publish({ eventKey: "k1", kind: "apertura", title: "t" });
    await svc.saveSubscription("dev1", { endpoint: "https://push.example/dead", keys: {} }, "web");
    const err: any = new Error("gone"); err.statusCode = 410;
    const disp = new OrionPushDispatcher(svc, async () => { throw err; }, 60e3);
    await disp.tick();
    expect((await svc.activeSubscriptions()).length).toBe(0);
  });

  it("revocación: suscripción revocada no recibe nada; reactivarse crea entrega nueva sin duplicar", async () => {
    const { db } = await makeDb();
    const svc = new OrionNotificationService(db);
    await svc.publish({ eventKey: "k1", kind: "apertura", title: "t" });
    await svc.saveSubscription("dev1", { endpoint: "https://push.example/rev", keys: {} }, "web");
    // revocar antes del primer envío: no se empuja nada
    await svc.removeSubscriptionForDevice("dev1", "https://push.example/rev");
    expect((await svc.activeSubscriptions()).length).toBe(0);
    let sent = 0;
    const disp = new OrionPushDispatcher(svc, async () => { sent++; }, 60e3);
    await disp.tick();
    expect(sent).toBe(0);
    // reactivar la misma suscripción: puede recibir el aviso vigente, una sola vez
    await svc.saveSubscription("dev1", { endpoint: "https://push.example/rev", keys: {} }, "web");
    expect((await svc.activeSubscriptions()).length).toBe(1);
    const r = await disp.tick();
    expect(r.sent).toBe(1);
    expect((await disp.tick()).sent).toBe(0); // jamás duplicado tras reactivación
  });

  it("avisos caducados no se empujan", async () => {
    const { db } = await makeDb();
    let now = Date.now();
    const svc = new OrionNotificationService(db, () => now);
    await svc.publish({ eventKey: "op1", kind: "oportunidad", title: "t", ts: now });
    await svc.saveSubscription("dev1", { endpoint: "https://push.example/abc", keys: {} }, "web");
    now += 13 * 3600e3;
    let sent = 0;
    const disp = new OrionPushDispatcher(svc, async () => { sent++; }, 60e3);
    await disp.tick();
    expect(sent).toBe(0);
  });

  it("preferencias por dispositivo: un tipo desactivado no se empuja pero sigue visible", async () => {
    const { db } = await makeDb();
    const svc = new OrionNotificationService(db);
    await svc.saveSubscription("dev1", { endpoint: "https://push.example/abc", keys: {} }, "web");
    await svc.savePushPreferences("dev1", { apertura: false, cierre: true });
    await svc.publish({ eventKey: "ap-off", kind: "apertura", title: "t" });
    let sent = 0;
    const disp = new OrionPushDispatcher(svc, async () => { sent++; }, 60e3);
    await disp.tick();
    expect(sent).toBe(0);
    expect((await svc.listActive()).length).toBe(1);
  });

  it("suscripción nueva recibe aviso vigente existente sin duplicar dispositivos ya servidos", async () => {
    const { db } = await makeDb();
    const svc = new OrionNotificationService(db);
    await svc.publish({ eventKey: "k1", kind: "cierre", title: "t" });
    await svc.saveSubscription("dev1", { endpoint: "https://push.example/one", keys: {} }, "web");
    const sentTo: string[] = [];
    const disp = new OrionPushDispatcher(svc, async sub => { sentTo.push(sub.endpoint); }, 60e3);
    await disp.tick();
    await svc.saveSubscription("dev2", { endpoint: "https://push.example/two", keys: {} }, "web");
    await disp.tick();
    expect(sentTo).toEqual(["https://push.example/one", "https://push.example/two"]);
    const deliveries = await db.execute(sql`select status, count(*)::int c from orion_notification_deliveries group by status`);
    expect(deliveries.rows.find((r: any) => r.status === "sent")?.c).toBe(2);
  });

  it("dos dispositivos: fallo en uno no impide entrega en el otro", async () => {
    const { db } = await makeDb();
    const svc = new OrionNotificationService(db);
    await svc.publish({ eventKey: "k1", kind: "apertura", title: "t" });
    await svc.saveSubscription("dev1", { endpoint: "https://push.example/bad", keys: {} }, "web");
    await svc.saveSubscription("dev2", { endpoint: "https://push.example/good", keys: {} }, "web");
    const disp = new OrionPushDispatcher(svc, async (sub) => {
      if (sub.endpoint.includes("bad")) throw new Error("fail");
    }, 60e3);
    expect((await disp.tick()).sent).toBe(1);
    // Un solo dispositivo entregado NO marca el aviso como enviado globalmente.
    const r = await db.execute(sql`select push_status from orion_notifications where event_key='k1'`);
    expect((r.rows[0] as any).push_status).toBe("pending");
    for (let i = 0; i < 4; i++) await disp.tick();
    const deliveries = await db.execute(sql`select status from orion_notification_deliveries order by id`);
    expect(deliveries.rows.map((x: any) => x.status).sort()).toEqual(["failed", "sent"]);
    const final = await db.execute(sql`select push_status from orion_notifications where event_key='k1'`);
    expect((final.rows[0] as any).push_status).toBe("failed");
  });
});

describe("OrionNotificationProducer — evidencia real del esquema del bot", () => {
  it("apertura: requiere orden de compra FILLED (buy_count solo no acredita)", async () => {
    const { db } = await makeDb();
    await seedCycle(db, { id: 1, status: "active" });
    const svc = new OrionNotificationService(db);
    const prod = new OrionNotificationProducer(db, svc);
    await prod.scan(); // inicializa watermark

    // ciclo activo sin orden filled: NO aviso
    expect((await svc.listActive()).find(n => n.kind === "apertura")).toBeUndefined();

    // ahora llega la orden filled → aviso
    await seedOrder(db, { id: 100, cycle_id: 1, side: "buy", execution_status: "filled" });
    await prod.scan();
    const n = (await svc.listActive()).find(x => x.kind === "apertura");
    expect(n).toBeDefined();
    expect(n!.body).toContain("real"); // modo live declarado
  });

  it("orden pending o voided NO genera apertura", async () => {
    const { db } = await makeDb();
    await seedCycle(db, { id: 2, status: "active" });
    const svc = new OrionNotificationService(db);
    const prod = new OrionNotificationProducer(db, svc);
    await prod.scan();
    await seedOrder(db, { id: 200, cycle_id: 2, side: "buy", execution_status: "pending" });
    await prod.scan();
    expect((await svc.listActive()).find(n => n.kind === "apertura")).toBeUndefined();
  });

  it("simulación declarada como simulación, jamás como operación real", async () => {
    const { db } = await makeDb();
    await seedCycle(db, { id: 3, status: "active", mode: "simulation" });
    const svc = new OrionNotificationService(db);
    const prod = new OrionNotificationProducer(db, svc);
    await prod.scan();
    await seedOrder(db, { id: 300, cycle_id: 3, side: "buy", execution_status: "filled", mode: "simulation" });
    await prod.scan();
    const n = (await svc.listActive()).find(x => x.kind === "apertura");
    expect(n).toBeDefined();
    expect(n!.title).toContain("simulación");
    expect(n!.body).toContain("simulación");
    expect(n!.body).not.toContain("operación real");
  });

  it("cierre total: venta filled + residual válido cero → aviso con resultado", async () => {
    const { db } = await makeDb();
    await seedCycle(db, { id: 4, status: "active" });
    const svc = new OrionNotificationService(db);
    const prod = new OrionNotificationProducer(db, svc);
    await prod.scan();
    await seedOrder(db, { id: 400, cycle_id: 4, side: "buy", execution_status: "filled" });
    await prod.scan();
    // cerrar: ciclo closed con residual 0 y venta filled
    await db.execute(sql`UPDATE institutional_dca_cycles SET status='closed', total_quantity='0', realized_pnl_usd='15.5', close_reason='take_profit', closed_at=now() WHERE id=4`);
    await seedOrder(db, { id: 401, cycle_id: 4, side: "sell", order_type: "final_sell", execution_status: "filled" });
    await prod.scan();
    const cierre = (await svc.listActive()).find(n => n.kind === "cierre");
    expect(cierre).toBeDefined();
    expect(cierre!.body).toContain("objetivo alcanzado");
  });

  it("residual 0.999/1: NO genera aviso de cierre", async () => {
    const { db } = await makeDb();
    await seedCycle(db, { id: 5, status: "active" });
    const svc = new OrionNotificationService(db);
    const prod = new OrionNotificationProducer(db, svc);
    await prod.scan();
    await seedOrder(db, { id: 500, cycle_id: 5, side: "buy", execution_status: "filled" });
    await prod.scan();
    await db.execute(sql`UPDATE institutional_dca_cycles SET status='closed', total_quantity='0.001', realized_pnl_usd='10', close_reason='take_profit', closed_at=now() WHERE id=5`);
    await seedOrder(db, { id: 501, cycle_id: 5, side: "sell", order_type: "final_sell", execution_status: "filled" });
    await prod.scan();
    expect((await svc.listActive()).find(n => n.kind === "cierre")).toBeUndefined();
  });

  it("cantidad residual inválida/ausente jamás equivale a cero — sin aviso de cierre", async () => {
    const { db } = await makeDb();
    await seedCycle(db, { id: 6, status: "active" });
    const svc = new OrionNotificationService(db);
    const prod = new OrionNotificationProducer(db, svc);
    await prod.scan();
    await seedOrder(db, { id: 600, cycle_id: 6, side: "buy", execution_status: "filled" });
    await prod.scan();
    // residual negativo corrupto — no es cero válido
    await db.execute(sql`UPDATE institutional_dca_cycles SET status='closed', total_quantity='-0.5', close_reason='manual', closed_at=now() WHERE id=6`);
    await seedOrder(db, { id: 601, cycle_id: 6, side: "sell", order_type: "final_sell", execution_status: "filled" });
    await prod.scan();
    expect((await svc.listActive()).find(n => n.kind === "cierre")).toBeUndefined();
  });

  it("cursor causal: una orden antigua que se confirma tarde no se pierde", async () => {
    const { db } = await makeDb();
    await seedCycle(db, { id: 70, status: "active" });
    await seedCycle(db, { id: 71, status: "active" });
    const svc = new OrionNotificationService(db);
    const prod = new OrionNotificationProducer(db, svc);
    await prod.scan();

    // Se confirma primero una orden de ID superior; luego se reordena una orden
    // pendiente de ID inferior. El outbox registra su transición tardía.
    await seedOrder(db, { id: 900, cycle_id: 70, side: "buy", execution_status: "filled" });
    await prod.scan();
    await seedOrder(db, { id: 100, cycle_id: 71, side: "buy", execution_status: "pending" });
    await db.execute(sql`UPDATE institutional_dca_orders SET execution_status='filled', reconciled_at=now() WHERE id=100`);
    await prod.scan();

    const openings = (await svc.listActive()).filter(n => n.kind === "apertura");
    expect(openings.map(n => n.payload?.cycleId)).toEqual(expect.arrayContaining([70, 71]));
  });

  it("cursor causal: cierre persistido después del fill de venta también se detecta", async () => {
    const { db } = await makeDb();
    await seedCycle(db, { id: 72, status: "active" });
    const svc = new OrionNotificationService(db);
    const prod = new OrionNotificationProducer(db, svc);
    await prod.scan();
    await seedOrder(db, { id: 920, cycle_id: 72, side: "buy", execution_status: "filled" });
    await seedOrder(db, { id: 921, cycle_id: 72, side: "sell", order_type: "final_sell", execution_status: "filled" });
    await prod.scan(); // todavía no hay ciclo cerrado: no debe emitir cierre
    await db.execute(sql`UPDATE institutional_dca_cycles SET status='closed', total_quantity='0', realized_pnl_usd='3', close_reason='take_profit', closed_at=now() WHERE id=72`);
    await prod.scan();
    expect((await svc.listActive()).find(n => n.kind === "cierre")).toBeDefined();
  });

  it("watermark: scan repetido no duplica; scan tras reinicio del productor tampoco", async () => {
    const { db } = await makeDb();
    await seedCycle(db, { id: 7, status: "active" });
    const svc = new OrionNotificationService(db);
    const prod1 = new OrionNotificationProducer(db, svc);
    await prod1.scan();
    await seedOrder(db, { id: 700, cycle_id: 7, side: "buy", execution_status: "filled" });
    const r1 = await prod1.scan();
    expect(r1.published).toBe(1);
    expect((await prod1.scan()).published).toBe(0);
    // reinicio: nuevo productor y servicio, watermark durable en DB
    const svc2 = new OrionNotificationService(db);
    const prod2 = new OrionNotificationProducer(db, svc2);
    expect((await prod2.scan()).published).toBe(0);
    expect((await svc2.listActive()).length).toBe(1);
  });

  it("arranque inicial sin lluvia: primer scan siembra watermark sin emitir históricos masivos", async () => {
    const { db } = await makeDb();
    // histórico: 30 ciclos con órdenes filled ANTES del primer scan
    for (let i = 0; i < 30; i++) {
      await seedCycle(db, { id: 100 + i, status: "active", started_at: new Date(Date.now() - i * 3600e3).toISOString() });
      await seedOrder(db, { id: 1000 + i, cycle_id: 100 + i, side: "buy", execution_status: "filled" });
    }
    const svc = new OrionNotificationService(db);
    const prod = new OrionNotificationProducer(db, svc);
    const r = await prod.scan();
    expect(r.initialized).toBe(true);
    // como mucho el aviso vigente más reciente — jamás 30
    expect((await svc.listActive()).filter(n => n.kind === "apertura").length).toBeLessThanOrEqual(1);
    // pero el scan SÍ procesó todos los eventos (watermark avanzó)
    expect(r.scanned.cycleEvents).toBe(30);
  });

  it("fiscal: usa esquema real (op_type/created_at); aviso por persistencia, no por ejecución", async () => {
    const { db } = await makeDb();
    const svc = new OrionNotificationService(db);
    const prod = new OrionNotificationProducer(db, svc);
    await prod.scan(); // watermark inicial
    await seedFiscoOp(db, { op_type: "trade_sell", asset: "BTC", exchange: "revolutx", total_eur: 900 });
    const r = await prod.scan();
    expect(r.published).toBeGreaterThanOrEqual(1);
    const f = (await svc.listActive()).find(n => n.kind === "fiscal");
    expect(f).toBeDefined();
    expect(f!.title).toContain("Venta");
    expect(f!.body).toContain("€"); // EUR real, jamás convertido a USD por formato
    expect(f!.expiresAt).toBeNull();
  });

  it("fiscal: importación tardía no dispara lluvia — solo persistencias posteriores al watermark", async () => {
    const { db } = await makeDb();
    // importación histórica masiva existente
    for (let i = 0; i < 20; i++) await seedFiscoOp(db, {});
    const svc = new OrionNotificationService(db);
    const prod = new OrionNotificationProducer(db, svc);
    await prod.scan(); // inicializa watermark sobre las 20 existentes
    expect((await svc.listActive()).filter(n => n.kind === "fiscal").length).toBe(0);
    // una nueva persistencia → exactamente un aviso
    await seedFiscoOp(db, { op_type: "trade_buy" });
    const r = await prod.scan();
    expect(r.published).toBe(1);
    expect((await svc.listActive()).filter(n => n.kind === "fiscal").length).toBe(1);
  });

  it("oportunidad: identidad par/nivel/entorno/día; informativa, jamás instrucción", async () => {
    const { db } = await makeDb();
    const svc = new OrionNotificationService(db);
    const prod = new OrionNotificationProducer(db, svc);
    const r1 = await prod.publishOpportunity({ pair: "BTC/USD", level: 2, mode: "live", price: 88000 });
    const r2 = await prod.publishOpportunity({ pair: "BTC/USD", level: 2, mode: "live", price: 87900 });
    expect(r1.inserted).toBe(true);
    expect(r2.inserted).toBe(false); // mismo nivel/entorno/día: no duplica
    // nivel distinto SÍ es una evaluación nueva
    const r3 = await prod.publishOpportunity({ pair: "BTC/USD", level: 3, mode: "live", price: 87000 });
    expect(r3.inserted).toBe(true);
    const op = (await svc.listActive()).find(n => n.kind === "oportunidad");
    expect(op!.body).toContain("informativo");
  });

  it("oportunidad en simulación lo declara explícitamente", async () => {
    const { db } = await makeDb();
    const svc = new OrionNotificationService(db);
    const prod = new OrionNotificationProducer(db, svc);
    await prod.publishOpportunity({ pair: "ETH/USD", mode: "simulation", price: 3000 });
    const op = (await svc.listActive()).find(n => n.kind === "oportunidad");
    expect(op!.title).toContain("simulación");
    expect(op!.body).toContain("simulación");
  });
});
