// FASE 1 v2 — ensayo aislado fail-closed sobre PostgreSQL 16.11 (versión exacta staging).
// Orden 7873209913. Sin process.exit incondicional: cualquier assertion fallida
// propaga → exit != 0. --inject-fail demuestra que una migración rota aborta.
const path = require("path");
const fs = require("fs");
const os = require("os");
const crypto = require("crypto");
const assert = require("assert/strict");
// Reproducible: PG16.11 modules resolved via FASE1_PG16_MODULES or ~/fase1-pg16.
const PG16_MODULES = process.env.FASE1_PG16_MODULES || path.resolve(os.homedir(), "fase1-pg16", "node_modules");
const EP = require(path.join(PG16_MODULES, "embedded-postgres", "dist", "index.js"));
const { Client } = require(path.join(PG16_MODULES, "pg"));
const EmbeddedPostgres = EP.default || EP;

const SCHEMA = path.resolve("AUDITORIAS/TANGO_7457906744/INTEGRAL_TRIAL/FASE1/staging_schema_sanitized.sql");
const REPORT = path.resolve("AUDITORIAS/TANGO_7457906744/INTEGRAL_TRIAL/FASE1/fase1_trial_v2.json");
const BACKUP = path.resolve("AUDITORIAS/TANGO_7457906744/INTEGRAL_TRIAL/FASE1/fase1_logical_backup.json");
const INJECT_FAIL = process.argv.includes("--inject-fail");

const sha = f => crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex");

const PENDING = [
  "db/migrations/095_nexa_auth_v2.sql",
  "db/migrations/096_nexa_idempotency.sql",
  "db/migrations/098_idca_cycle_trace.sql",
  "db/candidate-migrations/099_idca_accounting_adjustments.sql",
  "db/candidate-migrations/100_idca_writer_provenance.sql",
  "db/candidate-migrations/101_idca_adjustment_superseded.sql",
  "db/candidate-migrations/102_idca_order_money_scale.sql",
  "db/candidate-migrations/103_legacy_fill_ledger.sql",
  "migrations/add_orion_notifications.sql",
  "db/migrations/097_orion_notification_domain_outbox.sql",
  "db/migrations/104_orion_domain_events_claim.sql",
];
// Ids de registro (convención: nombre de archivo sin .sql)
const mid = f => path.basename(f).replace(/\.sql$/, "");

const report = { started: new Date().toISOString(), pg_version: "16.11", steps: [], failures: [] };
const step = (name, data) => { report.steps.push({ name, ...data }); console.log("STEP", name, JSON.stringify(data).slice(0, 500)); };
const fail = (name, e) => { report.failures.push({ name, error: String(e && e.message || e).slice(0, 400) }); console.error("FAIL", name, e.message); };

async function startPG(tag, port) {
  const dir = path.join(os.tmpdir(), `fase1v2-${tag}-${process.pid}`);
  const pg = new EmbeddedPostgres({ databaseDir: dir, port, user: "fase1", password: "fase1", persistent: false,
    initdbFlags: ["--encoding=UTF8", "--locale=C"], postgresFlags: ["-c", "timezone=UTC"] });
  await pg.initialise(); await pg.start();
  const c = new Client({ host: "127.0.0.1", port, user: "fase1", password: "fase1", database: "postgres" });
  c.on("error", () => {});
  await c.connect();
  return { pg, c, dir, port };
}

async function main() {
  const port = 38100 + (process.pid % 200);
  const I1 = await startPG("main", port);
  const c = I1.c;
  const q = async s => (await c.query(s)).rows;
  const cols = async t => (await q(`SELECT column_name c FROM information_schema.columns WHERE table_schema='public' AND table_name='${t}'`)).map(r => r.c);
  const has = async t => (await q(`SELECT count(*)::int n FROM information_schema.tables WHERE table_schema='public' AND table_name='${t}'`))[0].n > 0;
  try {
    // ===== 1. Restauración + fidelidad completa contra el dump =====
    await c.query("SET client_min_messages=warning");
    const sql = fs.readFileSync(SCHEMA, "utf8");
    await c.query(sql);
    await c.query("SET search_path TO public, pg_catalog");
    const pgv = (await q("SHOW server_version"))[0].server_version;
    // fidelidad por CONJUNTOS DE NOMBRES (declaraciones del dump vs catálogo real)
    const declTables = [...sql.matchAll(/^CREATE TABLE public\.(\w+)/gm)].map(m=>m[1]).sort();
    const declIdx    = new Set([...sql.matchAll(/^CREATE (?:UNIQUE )?INDEX (\w+)/gm)].map(m=>m[1]));
    const declCon    = new Set([...sql.matchAll(/(?:ADD CONSTRAINT|CONSTRAINT) (\w+)/g)].map(m=>m[1]));
    const declTrig   = new Set([...sql.matchAll(/^CREATE TRIGGER (\w+)/gm)].map(m=>m[1]));
    const declFunc   = new Set([...sql.matchAll(/^CREATE FUNCTION public\.(\w+)/gm)].map(m=>m[1]));
    const realTables = (await q("SELECT table_name t FROM information_schema.tables WHERE table_schema='public' ORDER BY 1")).map(r=>r.t);
    const realIdx    = new Set((await q("SELECT indexname i FROM pg_indexes WHERE schemaname='public'")).map(r=>r.i));
    const realCon    = new Set((await q(`SELECT c.conname n FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid JOIN pg_namespace ns ON ns.oid=t.relnamespace WHERE ns.nspname='public'`)).map(r=>r.n));
    const realTrig   = new Set((await q("SELECT DISTINCT trigger_name t FROM information_schema.triggers WHERE trigger_schema='public'")).map(r=>r.t));
    const realFunc   = new Set((await q("SELECT routine_name n FROM information_schema.routines WHERE routine_schema='public'")).map(r=>r.n));
    const extFuncs   = new Set((await q(`SELECT p.proname n FROM pg_proc p JOIN pg_depend d ON d.objid=p.oid JOIN pg_extension e ON e.oid=d.refobjid WHERE e.extname='pgcrypto'`)).map(r=>r.n));
    const miss = (decl, real) => [...decl].filter(x => !real.has(x));
    const extra = (real, decl) => [...real].filter(x => !decl.has(x));
    const fid = {
      tables: { decl: declTables.length, real: realTables.length, missing: miss(declTables, new Set(realTables)) },
      indexes: { decl: declIdx.size, missing: miss(declIdx, realIdx), extra_implicit: extra(realIdx, declIdx).length },
      constraints: { decl: declCon.size, missing: miss(declCon, realCon), extra_inferred: extra(realCon, declCon).length },
      triggers: { decl: declTrig.size, missing: miss(declTrig, realTrig) },
      functions: { decl: declFunc.size, missing: miss(declFunc, realFunc), extra: extra(realFunc, declFunc).filter(f=>!extFuncs.has(f)) },
    };
    step("restore_fidelity", { pgv, ...fid });
    assert.equal(pgv.split(" ")[0], "16.11", "PG version must match staging 16.11");
    assert.equal(fid.tables.missing.length, 0, `tables missing: ${fid.tables.missing}`);
    assert.equal(fid.indexes.missing.length, 0, `indexes missing: ${fid.indexes.missing}`);
    assert.equal(fid.constraints.missing.length, 0, `constraints missing: ${fid.constraints.missing}`);
    assert.equal(fid.triggers.missing.length, 0, `triggers missing: ${fid.triggers.missing}`);
    assert.equal(fid.functions.missing.length, 0, `functions missing: ${fid.functions.missing}`);
    assert.equal(fid.functions.extra.length, 0, `unexpected non-pgcrypto functions: ${fid.functions.extra}`);

    // ===== 2. Matriz 020/021 con evidencia de tabla correcta =====
    const evCols = await cols("institutional_dca_events");
    const cfgCols = await cols("institutional_dca_config");
    const matrix = {
      m020_human_cols_in_events: evCols.includes("human_title") && evCols.includes("human_message"),
      m021_dynamic_tp_in_config: cfgCols.includes("dynamic_tp_config_json"),
      m033_exit_instructions: await has("idca_cycle_exit_instructions"),
      m038_execution_status: (await cols("institutional_dca_orders")).includes("execution_status"),
      m063_grid: await has("grid_isolated_cycles") && await has("grid_range_versions"),
      telegram_stack: await has("telegram_chats") && await has("telegram_bot_tokens") && await has("telegram_alert_rules"),
    };
    step("matrix_corrected", matrix);
    for (const [k, v] of Object.entries(matrix)) assert.equal(v, true, `matrix precondition ${k}`);

    // ===== 3. Registry sintético representativo =====
    // registry representativo del estado real: numeración NO contigua + DUPLICADOS
    // (staging real mostró numeración histórica no contigua/duplicada en Fase 0)
    const REG_HIST = ["001_init", "002_api_config", "007_order_intents_master", "015_fisco_base", "019_idca_base",
      "020_human_messages", "021_dynamic_tp", "033_exit_instructions", "038_execution_traceability",
      "042_fee_tracking", "063_grid_isolated", "086_spot_canonical", "087_intents_provenance", "088_forward_twin",
      "051_telegram_chat", "051_telegram_chat_dup"];
    for (const id of REG_HIST)
      await c.query("INSERT INTO schema_migrations (id, checksum) VALUES ($1,$2)", [id, crypto.createHash("sha256").update("synthetic-" + id).digest("hex")]);
    const regN = (await q("SELECT count(*)::int n FROM schema_migrations"))[0].n;
    step("registry_synthetic", { rows: regN, sample: REG_HIST.slice(0, 3) });
    assert.equal(regN, REG_HIST.length);


    // ===== 4. Fixtures sintéticos completos (assert cada INSERT) =====
    const colsCache = {}; for (const t of ["institutional_dca_cycles","institutional_dca_orders","grid_range_versions","grid_isolated_cycles","order_intents","fisco_operations","portfolio_holdings","portfolio_reservations","strategy_capital_reservations","trade_fills","open_positions","trades"]) colsCache[t] = await cols(t);
    const ins = async (t, row) => {
      const ks = Object.keys(row).filter(k => colsCache[t].includes(k));
      assert.ok(ks.length > 0, `no insertable columns for ${t}`);
      await c.query(`INSERT INTO ${t} (${ks.join(",")}) VALUES (${ks.map((_, i) => "$" + (i + 1)).join(",")})`, ks.map(k => row[k]));
    };
    // IDCA paused-live con 3 órdenes ejecutadas + fills
    await ins("institutional_dca_cycles", { id: 9001, pair: "ETH/USD", status: "paused", mode: "live", strategy: "institutional_dca_v1",
      anchor_price: 2000, avg_entry_price: 2050, total_quantity: 0.5, capital_used_usd: 1025, buy_count: 3,
      exchange: "revolutx", created_at: new Date("2026-11-01"), updated_at: new Date() });
    for (const [i, px, qy] of [[1, 2100, 0.2], [2, 2050, 0.2], [3, 2000, 0.1]]) {
      await ins("institutional_dca_orders", { cycle_id: 9001, pair: "ETH/USD", mode: "live", order_type: "safety_buy", side: "buy",
        buy_index: i, price: px, quantity: qy, gross_value_usd: px * qy, fees_usd: 0.5, net_value_usd: px * qy - 0.5,
        execution_status: "filled", executed_quantity: qy, executed_usd: px * qy, avg_fill_price: px, executed_at: new Date("2026-11-0" + (i + 1)) });
      await ins("trade_fills", { txid: "fase1-fill-" + i, order_id: "fase1-order-" + i, pair: "ETH/USD", type: "buy",
        price: px, amount: qy, cost: px * qy, fee: 0.5, matched: true, exchange: "revolutx", executed_at: new Date("2026-11-0" + (i + 1)) });
    }
    // 2 GRID buy_filled
    for (const n of [1, 2]) {
      const rv = "cccccccc-0000-4000-8000-00000000000" + n, gc = "aaaaaaaa-0000-4000-8000-00000000000" + n;
      await ins("grid_range_versions", { id: rv, pair: "BTC/USD", version_number: 1, status: "active", mid_price: 95000, upper_price: 100000,
        lower_price: 90000, band_upper: 100000, band_middle: 95000, band_lower: 90000, band_width_pct: 10, atr_pct: 2.5, regime: "range",
        levels_count: 10, geometric_ratio: 1.05, capital_budget_usd: 5000, capital_per_level_usd: 500, net_profit_target_pct: 1.0, created_at: new Date("2026-12-01") });
      await ins("grid_isolated_cycles", { id: gc, range_version_id: rv, pair: "BTC/USD", status: "buy_filled", cycle_number: n,
        quantity: 0.001, buy_price: 95000, buy_filled_at: new Date("2026-12-01"), created_at: new Date("2026-12-01") });
    }
    // 7 intents: 1 accepted + 6 pending (réplica del estado real)
    const intents = [["accepted","sell","SOL/USD"],["pending","buy","SOL/USD"],["pending","sell","TON/USD"],["pending","buy","BTC/USD"],["pending","sell","XRP/USD"],["pending","buy","ETH/USD"],["pending","sell","BTC/USD"]];
    for (const [i, it] of intents.entries())
      await ins("order_intents", { client_order_id: "fase1-synth-" + i, pair: it[2], side: it[1], status: it[0], exchange: "kraken",
        volume: 1.5, price: 100, reason: "synthetic_fase1", created_at: new Date("2026-03-10"), updated_at: new Date("2026-03-10") });
    // HOLD externo (saldos en exchange no espejados en ledger — se representa y se protege)
    for (const [asset, qty, cb] of [["ETH", 0.68228577, 1400], ["BTC", 0.02090845, 2000], ["TON", 0.65407, 5]])
      await ins("portfolio_holdings", { asset, exchange: "revolutx", quantity: qty, cost_basis_usd: cb, current_value_usd: cb });
    // FISCO histórico (la UNIQUE real (exchange,external_id) impide duplicados — verificado)
    await ins("fisco_operations", { exchange: "revolutx", external_id: "fase1-fisco-1", op_type: "buy", asset: "BTC", amount: 0.01, price_eur: 50000, total_eur: 500, executed_at: new Date("2026-06-01") });
    await ins("fisco_operations", { exchange: "revolutx", external_id: "fase1-fisco-2", op_type: "sell", asset: "ETH", amount: 0.5, price_eur: 1800, total_eur: 900, executed_at: new Date("2026-07-01") });
    // duplicados de intents históricos (mismo client_order_id permitido? se intenta; si UNIQUE lo impide, dos intent_id distintos con mismo par/lado = duplicado lógico)
    await ins("order_intents", { client_order_id: "fase1-dup-sol-a", pair: "SOL/USD", side: "buy", status: "failed", exchange: "kraken", volume: 1.5, price: 100, reason: "dup_a", created_at: new Date("2026-03-11"), updated_at: new Date("2026-03-11") });
    await ins("order_intents", { client_order_id: "fase1-dup-sol-b", pair: "SOL/USD", side: "buy", status: "failed", exchange: "kraken", volume: 1.5, price: 100, reason: "dup_b_logical_duplicate", created_at: new Date("2026-03-11"), updated_at: new Date("2026-03-11") });
    // Reservas
    await ins("portfolio_reservations", { reservation_id: "fase1-res-1", idempotency_key: "fase1-idem-1", mode: "IDCA", exchange: "revolutx", asset: "USDC", amount_usd: 500, status: "CONFIRMED" });
    await ins("strategy_capital_reservations", { id: "fase1-stratres-1", strategy_type: "grid_isolated", pair: "BTC/USD", reserved_usd: 5000, available_usd: 5000, reason: "grid_range_v1" });

    // ===== 5. Snapshot completo pre-migración (filas, no solo conteos) =====
    const snapshot = async () => {
      const out = {};
      for (const t of ["institutional_dca_cycles","institutional_dca_orders","grid_range_versions","grid_isolated_cycles","order_intents","fisco_operations","portfolio_holdings","portfolio_reservations","strategy_capital_reservations","trade_fills"]) {
        const pk = (await q(`SELECT a.attname c FROM pg_index i JOIN pg_attribute a ON a.attrelid=i.indrelid AND a.attnum=ANY(i.indkey) WHERE i.indrelid='${t}'::regclass AND i.indisprimary LIMIT 1`))[0]?.c || "1";
        out[t] = await q(`SELECT * FROM ${t} ORDER BY ${pk}`);
      }
      return out;
    };
    const pre = await snapshot();
    const preHash = crypto.createHash("sha256").update(JSON.stringify(pre)).digest("hex");
    step("snapshot_pre", { tables: Object.keys(pre).length, rows: Object.values(pre).reduce((a, r) => a + r.length, 0), sha256: preHash.slice(0, 16) });
    assert.ok(pre.institutional_dca_cycles.length === 1 && pre.institutional_dca_orders.length === 3 && pre.order_intents.length === 9
      && pre.grid_isolated_cycles.length === 2 && pre.portfolio_holdings.length === 3 && pre.fisco_operations.length === 2
      && pre.portfolio_reservations.length === 1 && pre.strategy_capital_reservations.length === 1 && pre.trade_fills.length === 3,
      "fixture row counts must be exact (7 active intents + 2 logical dups)");

    // Riesgo 102: capturar (precisión,escala) previa de las columnas reescaladas
    const MONEY_COLS = ["gross_value_usd", "fees_usd", "slippage_usd", "net_value_usd", "executed_usd"];
    const numMeta = async () => Object.fromEntries((await q(
      `SELECT column_name c, numeric_precision p, numeric_scale s FROM information_schema.columns
       WHERE table_schema='public' AND table_name='institutional_dca_orders'
         AND column_name IN (${MONEY_COLS.map(x => `'${x}'`).join(",")})`
    )).map(r => [r.c, `${r.p},${r.s}`]));
    const preScale = await numMeta();

    // ===== 6. Aplicación fail-closed del sufijo =====
    const results = [];
    const applyOne = async (f) => {
      const migId = mid(f), fileSha = sha(f);
      const already = (await q(`SELECT checksum FROM schema_migrations WHERE id='${migId}'`))[0];
      if (already) {
        // checksum completo al omitir una registrada: mismatch aborta.
        assert.equal(already.checksum, fileSha, `checksum mismatch on registered migration ${migId}`);
        results.push({ file: migId, status: "skipped_registered", sha256: fileSha }); return;
      }
      if (INJECT_FAIL && migId === "100_idca_writer_provenance") {
        results.push({ file: migId, status: "INJECTED_FAIL" });
        throw new Error("INJECTED_FAIL at " + migId + " — harness must abort here");
      }
      await c.query("BEGIN");
      try {
        await c.query(fs.readFileSync(f, "utf8"));
        await c.query("INSERT INTO schema_migrations (id, checksum) VALUES ($1,$2) ON CONFLICT (id) DO NOTHING", [migId, fileSha]);
        await c.query("COMMIT");
        results.push({ file: migId, status: "applied", sha256: fileSha });
      } catch (e) {
        await c.query("ROLLBACK");
        results.push({ file: migId, status: "ERROR", sha256: fileSha, message: String(e.message).slice(0, 300) });
        throw new Error(`migration ${migId} failed: ${e.message} — FAIL-CLOSED abort`);
      }
    };
    // Fase A: apply the first 4 only — simulates a run cut short mid-chain.
    for (const f of PENDING.slice(0, 4)) await applyOne(f);
    const phaseA = results.filter(r => r.status === "applied").length;
    assert.equal(phaseA, 4, "phase A must apply exactly the first 4");
    // Reanudación: rerun the full pending list — registered ones skip, rest apply.
    for (const f of PENDING) await applyOne(f);
    step("migrations", results.map(r => ({ f: r.file.slice(0, 40), s: r.status, h: r.sha256.slice(0, 12) })));
    const applied = results.filter(r => r.status === "applied").length;
    const skipped = results.filter(r => r.status === "skipped_registered").length;
    assert.equal(applied, PENDING.length, "all 11 pending must apply across phase A + resume");
    assert.equal(skipped, 4, "resume must skip the 4 already-registered");

    // Riesgo 102 numeric(24,8): la escala solo puede ampliarse (18,2 → 24,8),
    // nunca reducirse — si bajara, datos existentes perderían decimales.
    const postScale = await numMeta();
    for (const col of Object.keys(preScale)) {
      const [pp, ps] = preScale[col].split(",").map(Number);
      const [qp, qs] = (postScale[col] || "0,0").split(",").map(Number);
      assert.ok(qs >= ps && qp - qs >= pp - ps, `numeric scale/precision must not shrink on ${col}: ${preScale[col]} -> ${postScale[col]}`);
    }
    step("money_scale_102", { pre: preScale, post: postScale, verdict: "widening_only_no_precision_loss" });

    // ===== 7. Post-verificación: invariantes profundas + objetos =====
    const post = await snapshot();
    // comparar solo columnas pre-existentes, con valores normalizados
    // (las migraciones pueden añadir columnas o reescalar numéricos: 102 numeric→numeric(24,8))
    // comparación decimal-exacta: los numéricos se normalizan como cadena
    // canónica (sin Number → sin redondeo binario) recortando ceros a la derecha.
    const dec = v => {
      if (typeof v !== "string" || !/^-?\d+(\.\d+)?$/.test(v)) return v;
      const n = v.replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "");
      return n === "-0" ? "0" : n;
    };
    const norm = v => (typeof v === "string" ? dec(v) : v);
    const proj = (rows, ks) => rows.map(r => { const o = {}; for (const k of ks) o[k] = norm(r[k]); return o; });
    const diffs = [];
    for (const t of Object.keys(pre)) {
      const ks = Object.keys(pre[t][0] || {});
      if (JSON.stringify(proj(pre[t], ks)) !== JSON.stringify(proj(post[t], ks))) diffs.push(t);
    }
    const postHash = crypto.createHash("sha256").update(JSON.stringify(post)).digest("hex");
    step("invariants_deep", { pre: preHash.slice(0, 16), post: postHash.slice(0, 16), diffs, match: diffs.length === 0 });
    assert.equal(diffs.length, 0, `protected rows changed: ${diffs}`);
    // verificación por valores: suma monetaria IDCA
    const sumPre = pre.institutional_dca_orders.reduce((a, r) => a + Number(r.net_value_usd), 0);
    const sumPost = post.institutional_dca_orders.reduce((a, r) => a + Number(r.net_value_usd), 0);
    assert.equal(sumPre, sumPost, "IDCA net_value_usd sum must be preserved");
    step("monetary_check", { idca_net_usd: sumPost });

    const objs = (await q(`SELECT table_name t FROM information_schema.tables WHERE table_name ~ 'nexa_auth|nexa_idem|idca_cycle_obs|accounting_adjust|legacy_fill|orion_' ORDER BY 1`)).map(r => r.t);
    step("new_objects", objs);
    for (const t of ["nexa_auth_devices","nexa_idempotency_keys","idca_cycle_observations","institutional_dca_accounting_adjustments","legacy_fill_ledger","orion_domain_events","orion_notification_deliveries","orion_notifications","orion_push_subscriptions"]) {
      assert.ok(objs.includes(t), `missing created object ${t}`);
    }
    const claimCols = await cols("orion_domain_events");
    for (const cc of ["claimed_by","claimed_at","consumed_at"]) assert.ok(claimCols.includes(cc), `104 col ${cc}`);
    const trigNames = (await q(`SELECT DISTINCT trigger_name t FROM information_schema.triggers WHERE trigger_name LIKE 'orion_%'`)).map(r => r.t);
    for (const t of ["orion_cycle_closed_outbox","orion_order_filled_outbox","orion_fisco_persisted_outbox"]) assert.ok(trigNames.includes(t), `trigger ${t}`);
    const regPost = (await q("SELECT count(*)::int n FROM schema_migrations"))[0].n;
    step("registry_post", { rows: regPost });
    assert.equal(regPost, REG_HIST.length + applied, "registry must gain exactly the applied migrations");

    // ===== 8. Backup lógico real → 2ª instancia → restauración → igualdad =====
    step("backup_restore", await (async () => {
      const all = {};
      const tabs = (await q("SELECT table_name t FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE' ORDER BY 1")).map(r => r.t);
      for (const t of tabs) all[t] = await q(`SELECT * FROM "${t}"`);
      fs.writeFileSync(BACKUP, JSON.stringify(all));
      const backupSha = crypto.createHash("sha256").update(fs.readFileSync(BACKUP)).digest("hex");
      // segunda instancia PG16
      const I2 = await startPG("restore", port + 500);
      try {
        const c2 = I2.c;
        await c2.query("SET client_min_messages=warning");
        await c2.query(sql);
        await c2.query("SET search_path TO public, pg_catalog");
        const q2 = async s => (await c2.query(s)).rows;
        // aplicar el mismo sufijo migratorio (el backup es post-migración)
        for (const f of PENDING) {
          await c2.query("BEGIN");
          try {
            await c2.query(fs.readFileSync(f, "utf8"));
            await c2.query("INSERT INTO schema_migrations (id, checksum) VALUES ($1,$2) ON CONFLICT DO NOTHING", [mid(f), sha(f)]);
            await c2.query("COMMIT");
          } catch (e) { await c2.query("ROLLBACK"); throw new Error("I2 migration " + mid(f) + ": " + e.message); }
        }
        // ordenar por dependencias FK (padres primero) — topológico
        const fks = await q2(`SELECT tc.table_name child, ccu.table_name parent FROM information_schema.table_constraints tc JOIN information_schema.constraint_column_usage ccu ON ccu.constraint_name=tc.constraint_name WHERE tc.constraint_type='FOREIGN KEY' AND tc.table_schema='public'`);
        const order = [...tabs];
        for (let pass = 0; pass < tabs.length; pass++) {
          let moved = false;
          for (const { child, parent } of fks) {
            const ci = order.indexOf(child), pi = order.indexOf(parent);
            if (ci !== -1 && pi !== -1 && ci < pi) { order.splice(pi, 0, order.splice(ci, 1)[0]); moved = true; }
          }
          if (!moved) break;
        }
        // session_replication_role=replica disables triggers during the load —
        // same mechanism pg_restore uses; otherwise the new ORIÓN outbox
        // triggers fire on INSERT and pollute orion_domain_events.
        await c2.query("SET session_replication_role='replica'");
        let restored = 0;
        for (const t of order) {
          const rows = all[t];
          if (!rows.length) continue;
          const tinfo = await q2(`SELECT column_name c, data_type d FROM information_schema.columns WHERE table_schema='public' AND table_name='${t}'`);
          const tcols = tinfo.map(r => r.c);
          const jsonCols = new Set(tinfo.filter(r => r.d === "jsonb" || r.d === "json").map(r => r.c));
          for (const row of rows) {
            const ks = Object.keys(row).filter(k => tcols.includes(k));
            // jsonb columns: node-pg serializes JS arrays/objects as PG array
            // literals ('{}'), corrupting the value — send JSON text instead
            const vals = ks.map(k => (jsonCols.has(k) && row[k] !== null && typeof row[k] === "object") ? JSON.stringify(row[k]) : row[k]);
            // schema_migrations rows for 095-104 were already written by I2's own
            // migration pass above (identical checksums) — conflict is expected.
            let conflict = "";
            if (t === "schema_migrations") { conflict = " ON CONFLICT (id) DO NOTHING"; }
            await c2.query(`INSERT INTO "${t}" (${ks.map(k => '"' + k + '"').join(",")}) VALUES (${ks.map((_, i) => "$" + (i + 1)).join(",")})`+conflict, vals)
          }
          restored += rows.length;
        }
        await c2.query("SET session_replication_role='origin'");
        // comparación por tabla: filas ordenadas, applied_at excluido (lo fija
        // el reloj de cada instancia), numéricos normalizados
        const diffs = [];
        for (const t of tabs) {
          const strip = r => { const o = { ...r }; delete o.applied_at; return o; };
          const normRows = rows => rows.map(strip).map(r => { const o = {}; for (const k of Object.keys(r)) o[k] = norm(r[k]); return o; });
          const sa = JSON.stringify(normRows(all[t]).sort((x, y) => JSON.stringify(x).localeCompare(JSON.stringify(y))));
          const sb = JSON.stringify(normRows(await q2(`SELECT * FROM "${t}"`)).sort((x, y) => JSON.stringify(x).localeCompare(JSON.stringify(y))));
          if (sa !== sb) {
            diffs.push(t);
            const ra = normRows(all[t]), rb = normRows(await q2(`SELECT * FROM "${t}"`));
            for (let i = 0; i < Math.max(ra.length, rb.length); i++) {
              const a2 = ra[i] || {}, b2 = rb[i] || {};
              for (const k of new Set([...Object.keys(a2), ...Object.keys(b2)]))
                if (JSON.stringify(a2[k]) !== JSON.stringify(b2[k])) console.log("COL_DIFF", t, i, k, JSON.stringify(a2[k]), "!=", JSON.stringify(b2[k]));
            }
          }
        }
        step("backup_verify", { tables: tabs.length, restored_rows: restored, diffs, backup_sha256: backupSha.slice(0, 16) });
        assert.equal(diffs.length, 0, `restored tables must be identical, diffs: ${diffs}`);
        return { ok: true, tables: tabs.length, rows: restored, backup_sha256: backupSha };
      } finally { await I2.c.end(); await I2.pg.stop(); try { fs.rmSync(I2.dir, { recursive: true, force: true }); } catch {} }
    })());

    // ===== 9. Informe =====
    report.finished = new Date().toISOString();
    report.result = "PASS";
    fs.writeFileSync(REPORT, JSON.stringify(report, null, 2));
    console.log("REPORT_WRITTEN", REPORT);
  } catch (e) {
    fail("main", e);
    report.finished = new Date().toISOString();
    report.result = "FAIL";
    fs.writeFileSync(REPORT, JSON.stringify(report, null, 2));
    throw e;
  } finally {
    try { await Promise.race([I1.c.end(), new Promise(r => setTimeout(r, 5000))]); } catch {}
    try { await Promise.race([I1.pg.stop(), new Promise(r => setTimeout(r, 10000))]); } catch {}
    try { fs.rmSync(I1.dir, { recursive: true, force: true }); } catch {}
  }
}
main().then(() => { console.log("TRIAL_DONE"); }).catch(e => { console.error("TRIAL_FAILED", e.message); process.exit(1); });
