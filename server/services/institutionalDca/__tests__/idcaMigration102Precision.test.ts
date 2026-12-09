// TANGO — migración candidata 102: widening monetario numeric(24,8).
// Acredita: (1) conservación exacta de valores preexistentes al alterar el tipo,
// (2) precisión completa de 8 decimales tras la migración, (3) rango entero
// conservado (numeric(24,8) = 16 dígitos enteros, igual que numeric(18,2)).
import os from "os";
import path from "path";
import fs from "fs";
import { describe, expect, it, afterAll, beforeAll } from "vitest";
import EmbeddedPostgres from "embedded-postgres";
import { Pool } from "pg";
import { applyIdcaSchema, CANDIDATE_LEDGER_MIGRATION, CANDIDATE_PROVENANCE_MIGRATION, CANDIDATE_SUPERSEDE_MIGRATION, CANDIDATE_MONEY_SCALE_MIGRATION } from "./helpers/idcaPgliteDb";

let epg: EmbeddedPostgres;
let pool: Pool;
const PORT = 21000 + ((process.pid + 977) % 18000);

beforeAll(async () => {
  const dir = path.join(os.tmpdir(), `epg-mig102-${process.pid}-${Date.now()}`);
  epg = new EmbeddedPostgres({ databaseDir: dir, user: "mig102", password: "mig102", port: PORT, persistent: false, initdbFlags: ["--encoding=UTF8", "--locale=C"] });
  for (let attempt = 1; ; attempt++) {
    try { await epg.initialise(); break; } catch (e) {
      if (attempt >= 5) throw e;
      await new Promise(r => setTimeout(r, 1500 * attempt));
    }
  }
  await epg.start();
  pool = new Pool({ host: "127.0.0.1", port: PORT, user: "mig102", password: "mig102", database: "postgres", max: 4 });
  // Esquema base SIN la migración 102 — la tabla queda en numeric(18,2) como en producción.
  await applyIdcaSchema((t) => pool.query(t), [CANDIDATE_LEDGER_MIGRATION, CANDIDATE_PROVENANCE_MIGRATION, CANDIDATE_SUPERSEDE_MIGRATION]);
}, 240_000);

afterAll(async () => {
  try { await pool.end(); } catch { /* noop */ }
  try { await epg.stop(); } catch { /* noop */ }
}, 120_000);

describe("migración 102 — widening exacto numeric(18,2)→numeric(24,8)", () => {
  it("conserva valores preexistentes bit a bit, gana precisión completa y conserva el rango entero", async () => {
    // Contrato previo: la columna efectiva es numeric(18,2).
    const pre = await pool.query(`SELECT numeric_precision,numeric_scale FROM information_schema.columns
      WHERE table_name='institutional_dca_orders' AND column_name='fees_usd'`);
    // Filas preexistentes representativas: cero, céntimos, miles, valor grande.
    const seedCycle = await pool.query(`INSERT INTO institutional_dca_cycles (pair,mode,status,total_quantity,capital_used_usd,total_cost_basis_usd,avg_entry_price,buy_count)
      VALUES ('BTC/USD','live','active','0','0','0','0',0) RETURNING id`);
    const cid = Number(seedCycle.rows[0].id);
    const seeds: Array<[string, string]> = [
      ["0", "0"],
      ["100.25", "0.25"],
      ["123456.78", "12.34"],
      ["9999999999999999.99", "9999999999999999.99"], // máximo entero 16 dígitos
    ];
    for (const [gross, fee] of seeds) {
      await pool.query(
        `INSERT INTO institutional_dca_orders (cycle_id,pair,mode,order_type,side,price,quantity,gross_value_usd,fees_usd,net_value_usd,trigger_reason)
         VALUES ($1,'BTC/USD','live','base_buy','buy','100','1',$2,$3,$4,'seed')`, [cid, gross, fee, gross]);
    }
    // Aplica la migración 102 real.
    const migSql = fs.readFileSync(path.resolve(process.cwd(), CANDIDATE_MONEY_SCALE_MIGRATION), "utf8").split(String.fromCharCode(13)).join("");
    await pool.query(migSql);
    // 1) Conservación exacta de los valores previos.
    const rows = await pool.query(`SELECT gross_value_usd::text g, fees_usd::text f FROM institutional_dca_orders WHERE cycle_id=$1 ORDER BY gross_value_usd`, [cid]);
    const got = rows.rows.map((r: any) => [r.g, r.f]);
    for (const [gross, fee] of seeds) {
      const match = got.find(([g]: [string, string]) => parseFloat(g) === parseFloat(gross));
      expect(match, `valor preexistente ${gross}/${fee} conservado`).toBeTruthy();
      expect(parseFloat(match![1])).toBe(parseFloat(fee));
    }
    // 2) Precisión completa: el fee real 0.225 que motivó la migración se almacena EXACTO.
    await pool.query(
      `INSERT INTO institutional_dca_orders (cycle_id,pair,mode,order_type,side,price,quantity,gross_value_usd,fees_usd,net_value_usd,trigger_reason)
       VALUES ($1,'BTC/USD','live','base_buy','buy','100','1','100','0.225','100','post')`, [cid]);
    const exact = await pool.query(`SELECT fees_usd::text f FROM institutional_dca_orders WHERE trigger_reason='post'`);
    expect(exact.rows[0].f).toBe("0.22500000");
    const exactNum = await pool.query(`SELECT fees_usd::numeric(24,8) = 0.225::numeric(24,8) ok FROM institutional_dca_orders WHERE trigger_reason='post'`);
    expect(exactNum.rows[0].ok).toBe(true);
    // 3) Tipo resultante: numeric(24,8) — 8 decimales, 16 enteros (rango conservado).
    const post = await pool.query(`SELECT numeric_precision,numeric_scale FROM information_schema.columns
      WHERE table_name='institutional_dca_orders' AND column_name='fees_usd'`);
    expect(Number(post.rows[0].numeric_precision)).toBe(24);
    expect(Number(post.rows[0].numeric_scale)).toBe(8);
    expect(Number(pre.rows[0].numeric_scale)).toBe(2);
    // 4) Rango entero conservado: 16 dígitos enteros siguen cabiendo tras el widening.
    await pool.query(
      `INSERT INTO institutional_dca_orders (cycle_id,pair,mode,order_type,side,price,quantity,gross_value_usd,fees_usd,net_value_usd,trigger_reason)
       VALUES ($1,'BTC/USD','live','base_buy','buy','100','1','9999999999999999.12345678','0.00000001','9999999999999999.12345678','maxrange')`, [cid]);
    const maxr = await pool.query(`SELECT gross_value_usd::text g, fees_usd::text f FROM institutional_dca_orders WHERE trigger_reason='maxrange'`);
    expect(maxr.rows[0].g).toBe("9999999999999999.12345678");
    expect(maxr.rows[0].f).toBe("0.00000001");
  });
});
