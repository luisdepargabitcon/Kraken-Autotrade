// PGlite integration tests for the ORIÓN durable notification system.
// Covers the mandatory matrix of order #24:
//  - evento único (un aviso por hecho)
//  - duplicados (misma clave repetida, incluso "tras reinicio" del servicio)
//  - vigencia/expiración por tipo
//  - push: envío con app cerrada (simulado), reintentos, fallo durable, suscripción muerta
//  - cierre 0.999/1 NO genera aviso de cierre; 1/1 sí
//  - scan idempotente tras reinicio
import { describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { sql } from "drizzle-orm";
import { OrionNotificationService, OrionKeys, utcDayKey } from "../OrionNotificationService";
import { OrionNotificationProducer } from "../OrionNotificationProducer";
import { OrionPushDispatcher } from "../OrionPushDispatcher";
import fs from "fs";
import path from "path";

async function makeDb() {
  const pg = new PGlite();
  const migSql = fs.readFileSync(path.resolve(process.cwd(), "migrations", "add_orion_notifications.sql"), "utf8");
  await pg.exec(migSql);
  // Tablas mínimas de origen para el productor
  await pg.exec(`
    CREATE TABLE institutional_dca_cycles (
      id SERIAL PRIMARY KEY,
      pair TEXT, mode TEXT, status TEXT,
      capital_used_usd DECIMAL, buy_count INTEGER,
      avg_entry_price DECIMAL, started_at TIMESTAMP,
      closed_at TIMESTAMP, close_reason TEXT,
      realized_pnl_usd DECIMAL, total_quantity DECIMAL
    );
    CREATE TABLE fisco_operations (
      id SERIAL PRIMARY KEY,
      type TEXT, asset TEXT, platform TEXT,
      quantity DECIMAL, price DECIMAL, gross DECIMAL, ts TIMESTAMP
    );
  `);
  return { pg, db: drizzle(pg) };
}

describe("OrionNotificationService — deduplicación y vigencia", () => {
  it("evento único: un aviso por hecho", async () => {
    const { db } = await makeDb();
    const svc = new OrionNotificationService(db);
    const r = await svc.publish({ eventKey: "k1", kind: "apertura", title: "Posición abierta", body: "x" });
    expect(r.inserted).toBe(true);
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
    const svc1 = new OrionNotificationService(db);
    await svc1.publish({ eventKey: "k1", kind: "cierre", title: "a" });
    // "reinicio": instancia completamente nueva
    const svc2 = new OrionNotificationService(db);
    const r = await svc2.publish({ eventKey: "k1", kind: "cierre", title: "a" });
    expect(r.inserted).toBe(false);
    expect((await svc2.listActive()).length).toBe(1);
  });

  it("vigencia: oportunidad caduca a las 12 h, apertura a los 7 días, fiscal no caduca", async () => {
    const { db } = await makeDb();
    let now = Date.now();
    const svc = new OrionNotificationService(db, () => now);
    await svc.publish({ eventKey: "op1", kind: "oportunidad", title: "o", ts: now });
    await svc.publish({ eventKey: "ap1", kind: "apertura", title: "a", ts: now });
    await svc.publish({ eventKey: "fi1", kind: "fiscal", title: "f", ts: now });
    expect((await svc.listActive()).length).toBe(3);
    now += 13 * 3600e3; // +13 h
    const active = await svc.listActive();
    expect(active.find(n => n.eventKey === "op1")).toBeUndefined();
    expect(active.find(n => n.eventKey === "ap1")).toBeDefined();
    expect(active.find(n => n.eventKey === "fi1")).toBeDefined();
    now += 8 * 24 * 3600e3; // +8 días
    const later = await svc.listActive();
    expect(later.find(n => n.eventKey === "ap1")).toBeUndefined();
    expect(later.find(n => n.eventKey === "fi1")).toBeDefined();
  });

  it("oportunidad: clave por par y día UTC — no se repite en el mismo día", async () => {
    expect(OrionKeys.oportunidad("BTC/USD", "2026-11-28")).toBe("oportunidad:BTC/USD:2026-11-28");
    expect(utcDayKey(Date.UTC(2026, 10, 28, 15, 30))).toBe("2026-11-28");
  });

  it("validación: clave vacía o tipo inválido rechazados", async () => {
    const { db } = await makeDb();
    const svc = new OrionNotificationService(db);
    await expect(svc.publish({ eventKey: "", kind: "apertura", title: "x" })).rejects.toThrow("invalid_event_key");
    await expect(svc.publish({ eventKey: "k", kind: "bogus" as any, title: "x" })).rejects.toThrow("invalid_kind");
  });
});

describe("OrionPushDispatcher — entrega durable", () => {
  it("push enviado con app cerrada (sender simulado): marca sent durable", async () => {
    const { db } = await makeDb();
    const svc = new OrionNotificationService(db);
    await svc.publish({ eventKey: "k1", kind: "apertura", title: "t", body: "b" });
    await svc.saveSubscription("dev1", { endpoint: "https://push.example/abc", keys: {} }, "web");
    const sentPayloads: string[] = [];
    const disp = new OrionPushDispatcher(svc, async (_sub, payload) => { sentPayloads.push(payload); }, 60e3);
    const out = await disp.tick();
    expect(out.sent).toBe(1);
    expect(sentPayloads.length).toBe(1);
    const parsed = JSON.parse(sentPayloads[0]);
    expect(parsed.eventKey).toBe("k1");
    expect(parsed.kind).toBe("apertura");
    // no queda pendiente
    expect((await svc.pendingPush()).length).toBe(0);
  });

  it("sin suscripciones: aviso disabled pero conservado (visible al abrir la app)", async () => {
    const { db } = await makeDb();
    const svc = new OrionNotificationService(db);
    await svc.publish({ eventKey: "k1", kind: "cierre", title: "t" });
    const disp = new OrionPushDispatcher(svc, async () => {}, 60e3);
    const out = await disp.tick();
    expect(out.disabled).toBe(1);
    expect((await svc.listActive()).length).toBe(1); // jamás se descarta
  });

  it("fallo transitorio: reintenta y finalmente entrega", async () => {
    const { db } = await makeDb();
    const svc = new OrionNotificationService(db);
    await svc.publish({ eventKey: "k1", kind: "fiscal", title: "t" });
    await svc.saveSubscription("dev1", { endpoint: "https://push.example/abc", keys: {} }, "web");
    let calls = 0;
    const disp = new OrionPushDispatcher(svc, async () => { calls++; if (calls < 3) throw new Error("gateway 502"); }, 60e3);
    await disp.tick(); // fallo 1
    await disp.tick(); // fallo 2
    const out = await disp.tick(); // éxito
    expect(out.sent).toBe(1);
    expect(calls).toBe(3);
  });

  it("fallo permanente tras 5 intentos: failed durable, aviso conservado", async () => {
    const { db } = await makeDb();
    const svc = new OrionNotificationService(db);
    await svc.publish({ eventKey: "k1", kind: "apertura", title: "t" });
    await svc.saveSubscription("dev1", { endpoint: "https://push.example/abc", keys: {} }, "web");
    const disp = new OrionPushDispatcher(svc, async () => { throw new Error("down"); }, 60e3);
    for (let i = 0; i < 5; i++) await disp.tick();
    const out = await disp.tick();
    expect(out.sent + out.disabled).toBe(0);
    expect((await svc.listActive()).length).toBe(1);
    const rows = await db.execute(sql`select push_status, push_attempts from orion_notifications where event_key='k1'`);
    expect((rows.rows[0] as any).push_status).toBe("failed");
    expect(Number((rows.rows[0] as any).push_attempts)).toBeGreaterThanOrEqual(5);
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

  it("avisos caducados no se empujan", async () => {
    const { db } = await makeDb();
    let now = Date.now();
    const svc = new OrionNotificationService(db, () => now);
    await svc.publish({ eventKey: "op1", kind: "oportunidad", title: "t", ts: now });
    await svc.saveSubscription("dev1", { endpoint: "https://push.example/abc", keys: {} }, "web");
    now += 13 * 3600e3; // caducada antes del ciclo push
    let sent = 0;
    const disp = new OrionPushDispatcher(svc, async () => { sent++; }, 60e3);
    await disp.tick();
    expect(sent).toBe(0);
  });
});

describe("OrionNotificationProducer — los 4 avisos obligatorios", () => {
  async function seedCycle(db: any, o: Record<string, unknown>) {
    const cols = Object.keys(o).join(",");
    const vals = Object.values(o).map(v => typeof v === "string" ? `'${v}'` : v === null ? "NULL" : String(v)).join(",");
    await db.execute(sql.raw(`INSERT INTO institutional_dca_cycles (${cols}) VALUES (${vals})`));
  }

  it("apertura reconciliada → aviso de apertura, una sola vez", async () => {
    const { db } = await makeDb();
    await seedCycle(db, { id: 1, pair: "BTC/USD", mode: "live", status: "active", capital_used_usd: 100, buy_count: 1, avg_entry_price: 90000, started_at: new Date().toISOString() });
    const svc = new OrionNotificationService(db);
    const prod = new OrionNotificationProducer(db, svc);
    const r1 = await prod.scan();
    expect(r1.published).toBe(1);
    const r2 = await prod.scan(); // repetición del scan
    expect(r2.published).toBe(0);
    const active = await svc.listActive();
    expect(active[0].kind).toBe("apertura");
    expect(active[0].title).toContain("Bitcoin");
  });

  it("cierre total confirmado (residual 0) → aviso de cierre con resultado", async () => {
    const { db } = await makeDb();
    await seedCycle(db, { id: 2, pair: "ETH/USD", mode: "live", status: "closed", capital_used_usd: 100, buy_count: 2, total_quantity: 0, realized_pnl_usd: 15.5, close_reason: "take_profit", closed_at: new Date().toISOString(), started_at: new Date(Date.now() - 86400e3).toISOString() });
    const svc = new OrionNotificationService(db);
    const prod = new OrionNotificationProducer(db, svc);
    await prod.scan();
    const cierre = (await svc.listActive()).find(n => n.kind === "cierre");
    expect(cierre).toBeDefined();
    expect(cierre!.body).toContain("objetivo alcanzado");
    expect(cierre!.body).toContain("15");
  });

  it("residual 0.999/1: NO genera aviso de cierre (no es cierre total)", async () => {
    const { db } = await makeDb();
    // ciclo "closed" por error histórico pero con cantidad residual → no es cierre total confirmado
    await seedCycle(db, { id: 3, pair: "BTC/USD", mode: "live", status: "closed", capital_used_usd: 100, buy_count: 1, total_quantity: 0.001, realized_pnl_usd: 10, close_reason: "take_profit", closed_at: new Date().toISOString(), started_at: new Date(Date.now() - 86400e3).toISOString() });
    const svc = new OrionNotificationService(db);
    const prod = new OrionNotificationProducer(db, svc);
    await prod.scan();
    expect((await svc.listActive()).find(n => n.kind === "cierre")).toBeUndefined();
  });

  it("cierre 1/1 exacto: sí genera aviso", async () => {
    const { db } = await makeDb();
    await seedCycle(db, { id: 4, pair: "BTC/USD", mode: "live", status: "closed", capital_used_usd: 100, buy_count: 1, total_quantity: 0, realized_pnl_usd: 10, close_reason: "manual", closed_at: new Date().toISOString(), started_at: new Date(Date.now() - 86400e3).toISOString() });
    const svc = new OrionNotificationService(db);
    const prod = new OrionNotificationProducer(db, svc);
    await prod.scan();
    expect((await svc.listActive()).find(n => n.kind === "cierre")).toBeDefined();
  });

  it("operación fiscal persistida → aviso fiscal permanente", async () => {
    const { db } = await makeDb();
    await db.execute(sql`INSERT INTO fisco_operations (id, type, asset, platform, quantity, price, gross, ts) VALUES (1, 'sell', 'BTC', 'revolutx', 0.01, 90000, 900, now())`);
    const svc = new OrionNotificationService(db);
    const prod = new OrionNotificationProducer(db, svc);
    await prod.scan();
    const f = (await svc.listActive()).find(n => n.kind === "fiscal");
    expect(f).toBeDefined();
    expect(f!.title).toContain("Venta");
    expect(f!.expiresAt).toBeNull();
    // repetición no duplica
    expect((await prod.scan()).published).toBe(0);
  });

  it("oportunidad: publicación directa deduplicada por día", async () => {
    const { db } = await makeDb();
    const svc = new OrionNotificationService(db);
    const prod = new OrionNotificationProducer(db, svc);
    const r1 = await prod.publishOpportunity({ pair: "BTC/USD", price: 88000 });
    const r2 = await prod.publishOpportunity({ pair: "BTC/USD", price: 87900 });
    expect(r1.inserted).toBe(true);
    expect(r2.inserted).toBe(false);
    const op = (await svc.listActive()).find(n => n.kind === "oportunidad");
    expect(op).toBeDefined();
    expect(op!.body).toContain("informativo"); // jamás una instrucción de operar
  });

  it("scan completo tras reinicio del productor: cero duplicados", async () => {
    const { db } = await makeDb();
    await seedCycle(db, { id: 5, pair: "BTC/USD", mode: "live", status: "active", capital_used_usd: 100, buy_count: 1, avg_entry_price: 90000, started_at: new Date().toISOString() });
    const svc = new OrionNotificationService(db);
    const prod1 = new OrionNotificationProducer(db, svc);
    await prod1.scan();
    // reinicio: nuevo productor y nuevo servicio sobre la misma DB
    const svc2 = new OrionNotificationService(db);
    const prod2 = new OrionNotificationProducer(db, svc2);
    const r = await prod2.scan();
    expect(r.published).toBe(0);
    expect((await svc2.listActive()).length).toBe(1);
  });
});
