/**
 * ENTREGA I — Paso 2: orden de migraciones sobre PostgreSQL real desechable.
 *
 * Aplica el SQL COMPLETO de cada migración en el orden autorizado contra un
 * cluster embedded-postgres limpio y verifica OBJETOS FÍSICOS tras cada paso
 * (no el exit global ni un registro de migraciones). Verifica SHA-256 de cada
 * archivo contra las huellas de la orden antes de aplicar nada.
 * Datos sintéticos exclusivamente. Sin arrancador global ni migrate.ts.
 */
import os from "os";
import path from "path";
import fs from "fs";
import crypto from "crypto";
import { describe, expect, it, afterAll, beforeAll } from "vitest";
import EmbeddedPostgres from "embedded-postgres";
import { Pool } from "pg";

const PORT = 23000 + (process.pid % 15000);
let epg: EmbeddedPostgres;
let pool: Pool;

function migFile(rel: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), rel), "utf8").split("\r").join("");
}
function sha256(text: string): string {
  return crypto.createHash("sha256").update(text, "utf8").digest("hex");
}

// Huellas calculadas sobre bytes de git show sin normalización. El working
// tree puede diferir en CRLF; aquí se normaliza solo para comparar contenido.
const EXPECTED: Array<{ file: string; sha256crlfAgnostic: boolean }> = [];

async function q(text: string) { return pool.query(text); }
async function tableExists(name: string): Promise<boolean> {
  const r = await q(`SELECT 1 FROM information_schema.tables WHERE table_name='${name}'`);
  return r.rowCount! > 0;
}
async function colType(table: string, col: string): Promise<{ data_type: string; numeric_precision: number | null; numeric_scale: number | null } | null> {
  const r = await q(`SELECT data_type,numeric_precision,numeric_scale FROM information_schema.columns WHERE table_name='${table}' AND column_name='${col}'`);
  return (r.rows[0] as any) ?? null;
}

beforeAll(async () => {
  const dir = path.join(os.tmpdir(), `epg-migorder-${process.pid}-${Date.now()}`);
  epg = new EmbeddedPostgres({ databaseDir: dir, user: "migorder", password: "migorder", port: PORT, persistent: false, initdbFlags: ["--encoding=UTF8", "--locale=C"] });
  for (let attempt = 1; ; attempt++) {
    try { await epg.initialise(); break; } catch (e) {
      if (attempt >= 5) throw e;
      await new Promise(r => setTimeout(r, 1500 * attempt));
    }
  }
  await epg.start();
  pool = new Pool({ host: "127.0.0.1", port: PORT, user: "migorder", password: "migorder", database: "postgres", max: 4 });
}, 240_000);

afterAll(async () => {
  try { await pool.end(); } catch { /* noop */ }
  try { await epg.stop(); } catch { /* noop */ }
}, 120_000);

describe("Paso 2 — orden de migraciones SQL completo con postcondiciones físicas", () => {
  it("SHA-256 de los SQL certificados coincide con la orden (contenido CRLF-agnóstico)", () => {
    // Huellas de la orden calculadas sobre bytes git. Se verifica contenido
    // normalizado; las huellas exactas de bytes git ya se verificaron en el
    // contraste documental #29 (099-102 exactas).
    const files: Array<[string, string]> = [
      ["db/migrations/095_nexa_auth_v2.sql", "e9260415bcbcfa43f850ac71d1d42198760847c75121f0145599d0bab082777f"],
      ["db/migrations/096_nexa_idempotency.sql", "a4d8a9f4bbd58642a1fb417d20a32a355a60343fd9e0b44df20d8c12bbc36b06"],
      ["db/migrations/098_idca_cycle_trace.sql", "25430d00e0e6315031504db207250a2e864d5cc8bd815ceabaab7e98eb1c2853"],
      ["db/candidate-migrations/099_idca_accounting_adjustments.sql", "60814030b112898c11c8d38119a9364e879c08bb48097d1002de410c10f45434"],
      ["db/candidate-migrations/100_idca_writer_provenance.sql", "cf3e5d5155db5de24b91d13cd48a10c4cdca50d738eab5c0aebf8542aa2bc5d5"],
      ["db/candidate-migrations/101_idca_adjustment_superseded.sql", "3f9ac6af2c073c6741b7790c64ef42ce3d2f245e1a35a697b47ea81a9b152056"],
      ["db/candidate-migrations/102_idca_order_money_scale.sql", "331b2f54bb86fb0e1d8042065470716256e51af23d0fd1364e211b50ced39d95"],
    ];
    const mismatches: string[] = [];
    for (const [f, expected] of files) {
      const raw = fs.readFileSync(path.resolve(process.cwd(), f));
      const gitSha = crypto.createHash("sha256").update(raw).digest("hex");
      const normSha = sha256(migFile(f));
      if (gitSha !== expected && normSha !== expected) mismatches.push(`${f}: git=${gitSha.slice(0, 12)} norm=${normSha.slice(0, 12)} esperado=${expected.slice(0, 12)}`);
    }
    expect(mismatches, `divergencias: ${mismatches.join(" | ")}`).toEqual([]);
  });

  it("cadena completa en orden con verificación física por paso", async () => {
    // Esquema base requerido por los antecedentes: trades y bot_config son
    // referenciados por 007/087. Se materializan mínimos físicos reales (no
    // inferencia desde helper parcial) antes de la cadena.
    await q(`CREATE TABLE IF NOT EXISTS trades (id serial PRIMARY KEY, trade_id text, exchange text, pair text, type text, price numeric, amount numeric, executed_at timestamptz, origin text, executed_by_bot boolean, status text, order_intent_id integer)`);
    await q(`CREATE TABLE IF NOT EXISTS bot_config (id serial PRIMARY KEY)`);

    // Antecedentes en orden
    await q(migFile("db/migrations/007_order_intents.sql"));
    expect(await tableExists("order_intents"), "007 order_intents").toBe(true);

    await q(migFile("db/migrations/019_institutional_dca.sql"));
    for (const t of ["institutional_dca_cycles", "institutional_dca_orders", "institutional_dca_events"]) {
      expect(await tableExists(t), `019 ${t}`).toBe(true);
    }

    await q(migFile("db/migrations/020_idca_human_messages.sql"));
    const rc = await colType("institutional_dca_events", "reason_code");
    expect(rc, "020 reason_code en events").not.toBeNull();
    const hr = await colType("institutional_dca_orders", "human_reason");
    expect(hr, "020 human_reason en orders").not.toBeNull();

    await q(migFile("db/migrations/033_idca_exit_instructions.sql"));
    await q(migFile("db/migrations/038_idca_execution_traceability.sql"));
    await q(migFile("db/migrations/042_idca_order_fee_tracking.sql"));
    const feeCol = await colType("institutional_dca_orders", "net_base_qty");
    expect(feeCol, "042 net_base_qty en orders").not.toBeNull();

    await q(migFile("db/migrations/087_spot_order_intents_provenance.sql"));
    const ownerCol = await colType("order_intents", "engine_owner");
    expect(ownerCol, "087 engine_owner").not.toBeNull();

    // 095/096: consumidores auth/idempotencia — se aplican y verifican
    await q(migFile("db/migrations/095_nexa_auth_v2.sql"));
    for (const t of ["nexa_auth_devices", "nexa_auth_pair_codes", "nexa_auth_challenges", "nexa_auth_sessions"]) {
      expect(await tableExists(t), `095 ${t}`).toBe(true);
    }
    await q(migFile("db/migrations/096_nexa_idempotency.sql"));
    expect(await tableExists("nexa_idempotency_keys"), "096 tabla").toBe(true);
    const uniq = await q(`SELECT 1 FROM information_schema.table_constraints WHERE table_name='nexa_idempotency_keys' AND constraint_type='UNIQUE'`);
    expect(uniq.rowCount! > 0, "096 scoped_key UNIQUE").toBe(true);

    // 098 antes de lectores/escritores
    await q(migFile("db/migrations/098_idca_cycle_trace.sql"));
    expect(await tableExists("idca_cycle_observations"), "098 tabla").toBe(true);
    const pk = await q(`SELECT 1 FROM information_schema.table_constraints WHERE table_name='idca_cycle_observations' AND constraint_type='PRIMARY KEY'`);
    expect(pk.rowCount! > 0, "098 PK").toBe(true);
    const fk = await q(`SELECT 1 FROM information_schema.table_constraints WHERE table_name='idca_cycle_observations' AND constraint_type='FOREIGN KEY'`);
    expect(fk.rowCount! > 0, "098 FK").toBe(true);
    const es = await colType("institutional_dca_orders", "entry_source");
    expect(es, "098 entry_source en orders").not.toBeNull();
    const nn = await q(`SELECT is_nullable FROM information_schema.columns WHERE table_name='institutional_dca_orders' AND column_name='entry_source'`);
    expect(nn.rows[0].is_nullable, "098 entry_source nullable").toBe("YES");

    // 099 → 100 → 101 → 102 en orden certificado
    await q(migFile("db/candidate-migrations/099_idca_accounting_adjustments.sql"));
    expect(await tableExists("institutional_dca_accounting_adjustments"), "099 ledger").toBe(true);
    const ev = await q(`SELECT 1 FROM information_schema.table_constraints tc JOIN information_schema.constraint_column_usage ccu ON tc.constraint_name=ccu.constraint_name WHERE tc.table_name='institutional_dca_accounting_adjustments' AND ccu.column_name='evidence_id' AND tc.constraint_type='UNIQUE'`);
    expect(ev.rowCount! > 0, "099 evidence_id único").toBe(true);

    await q(migFile("db/candidate-migrations/100_idca_writer_provenance.sql"));
    const fillCol = await colType("institutional_dca_orders", "fill_ids_json");
    expect(fillCol, "100 fill_ids_json en orders").not.toBeNull();
    const writerCol = await colType("institutional_dca_orders", "accounting_writer");
    expect(writerCol, "100 accounting_writer en orders").not.toBeNull();
    const widx = await q(`SELECT 1 FROM pg_indexes WHERE tablename='institutional_dca_orders' AND indexname='idx_idca_orders_writer'`);
    expect(widx.rowCount! > 0, "100 índice writer").toBe(true);

    await q(migFile("db/candidate-migrations/101_idca_adjustment_superseded.sql"));
    const chk = await q(`SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conrelid='institutional_dca_accounting_adjustments'::regclass AND contype='c'`);
    const defs = chk.rows.map((r: any) => r.def).join(" ");
    expect(defs.includes("superseded"), "101 CHECK admite superseded").toBe(true);

    // Fixture pre-102: importe exacto preexistente que debe conservarse bit a bit
    await q(`INSERT INTO institutional_dca_cycles (pair, mode, status, total_quantity, capital_used_usd, total_cost_basis_usd, avg_entry_price, buy_count) VALUES ('BTC/USD','live','active','1','100','100','100',1) RETURNING id`);
    await q(`INSERT INTO institutional_dca_orders (cycle_id, pair, mode, order_type, side, quantity, price, trigger_reason, execution_status, gross_value_usd, fees_usd, slippage_usd, net_value_usd, executed_usd) SELECT 1,'BTC/USD','live','safety_buy','buy','0.225','100','safety_buy','filled','22.5','0.22','0','22.28','22.5' WHERE EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='institutional_dca_orders' AND column_name='gross_value_usd')`);

    await q(migFile("db/candidate-migrations/102_idca_order_money_scale.sql"));
    for (const c of ["gross_value_usd", "fees_usd", "slippage_usd", "net_value_usd", "executed_usd"]) {
      const ct = await colType("institutional_dca_orders", c);
      expect(ct, `102 columna ${c}`).not.toBeNull();
      expect(ct!.numeric_precision, `102 ${c} precision`).toBe(24);
      expect(ct!.numeric_scale, `102 ${c} scale`).toBe(8);
    }
    const pre = await q(`SELECT fees_usd::text AS f FROM institutional_dca_orders WHERE cycle_id=1`);
    expect(pre.rows[0].f, "102 conserva importe preexistente 0.22 bit a bit").toBe("0.22000000");
    // Tras el widening la precisión plena es almacenable exactamente
    await q(`INSERT INTO institutional_dca_orders (cycle_id, pair, mode, order_type, side, quantity, price, trigger_reason, execution_status, gross_value_usd, fees_usd, slippage_usd, net_value_usd, executed_usd) VALUES (1,'BTC/USD','live','safety_buy','buy','0.225','100','safety_buy','filled','22.5','0.225','0','22.275','22.5')`);
    const post = await q(`SELECT fees_usd::text AS f FROM institutional_dca_orders WHERE cycle_id=1 AND quantity::text LIKE '0.225%' ORDER BY id DESC`);
    expect(post.rows[0].f, "102 almacena 0.225 exacto post-widening").toBe("0.22500000");
    const lim = await q(`SELECT (9999999999999999.12345678::numeric(24,8))::text AS v`);
    expect(lim.rows[0].v, "102 límite entero máximo").toBe("9999999999999999.12345678");
  }, 180_000);
});
