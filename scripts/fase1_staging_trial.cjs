// FASE 1 — ensayo aislado de promoción staging (orden 7868379713).
// Restaura el esquema REAL de staging (--schema-only) en PG desechable,
// inserta fixtures 100% sintéticos que replican el estado protegido,
// aplica el sufijo pendiente 095→104 y verifica invariantes.
// Sin datos reales, sin VPS, sin escritores reales.
const EmbeddedPostgres = require("embedded-postgres").default || require("embedded-postgres");
const { Client } = require("pg");
const fs = require("fs");
const path = require("path");
const os = require("os");
const crypto = require("crypto");

const SCHEMA = path.resolve("AUDITORIAS/TANGO_7457906744/INTEGRAL_TRIAL/FASE1/staging_schema_sanitized.sql");
const REPORT = path.resolve("AUDITORIAS/TANGO_7457906744/INTEGRAL_TRIAL/FASE1/fase1_trial.json");

// Sufijo pendiente según matriz Fase 0 (objeto a objeto).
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

const sha = f => crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex");

async function main() {
  const dir = path.join(os.tmpdir(), `fase1-${process.pid}-${Date.now()}`);
  const port = 37000 + (process.pid % 1000);
  const pg = new EmbeddedPostgres({
    databaseDir: dir, port, user: "fase1", password: "fase1",
    persistent: false, initdbFlags: ["--encoding=UTF8", "--locale=C"],
    postgresFlags: ["-c", "timezone=UTC"],
  });
  await pg.initialise(); await pg.start();
  const c = new Client({ host: "127.0.0.1", port, user: "fase1", password: "fase1", database: "postgres" });
  c.on("error", () => {});
  await c.connect();
  const report = { started: new Date().toISOString(), steps: [] };
  const step = (name, data) => { report.steps.push({ name, ...data }); console.log(name, JSON.stringify(data).slice(0, 300)); };
  try {
    // 1. Restaurar esquema real staging
    await c.query("SET client_min_messages=warning");
    const sql = fs.readFileSync(SCHEMA, "utf8");
    await c.query(sql);
    await c.query("SET search_path TO public, pg_catalog");
    const t = await c.query("SELECT count(*)::int n FROM information_schema.tables WHERE table_schema='public'");
    step("restore_schema", { tables: t.rows[0].n, expected: 145 });
    const trg = await c.query("SELECT count(*)::int n FROM information_schema.triggers");
    const idx = await c.query("SELECT count(*)::int n FROM pg_indexes WHERE schemaname='public'");
    step("fidelity", { triggers: trg.rows[0].n, indexes: idx.rows[0].n });

    // 2. Matriz por objetos — resolución 020/021/033/038/042/086-094
    const q = async (s) => (await c.query(s)).rows;
    const cols = async (tbl) => (await q(`SELECT column_name c FROM information_schema.columns WHERE table_name='${tbl}'`)).map(r => r.c);
    const has = async (tbl) => (await q(`SELECT count(*)::int n FROM information_schema.tables WHERE table_schema='public' AND table_name='${tbl}'`))[0].n > 0;
    const matrix = {};
    matrix["002_api_config"] = await has("api_config");
    matrix["007_order_intents"] = await has("order_intents");
    matrix["007_master_backups"] = await has("master_backups");
    matrix["015_fisco"] = await has("fisco_operations") && await has("fisco_lots");
    matrix["019_idca"] = await has("institutional_dca_cycles") && await has("institutional_dca_orders");
    const cyc = await cols("institutional_dca_cycles");
    const ord = await cols("institutional_dca_orders");
    matrix["020_human_messages_cols"] = ord.includes("human_title") && ord.includes("human_message");
    matrix["020_human_messages_table"] = await has("idca_human_messages");
    matrix["021_dynamic_tp"] = cyc.includes("dynamic_tp_config_json") || ord.includes("dynamic_tp_config_json");
    matrix["033_exit_instructions"] = await has("idca_cycle_exit_instructions");
    matrix["038_execution_traceability"] = ord.includes("execution_status");
    matrix["042_fee_tracking"] = ord.includes("fee_usd") || ord.includes("order_fee_usd") || ord.includes("fees_json") || ord.some(x => /fee/i.test(x));
    matrix["063_grid_isolated"] = await has("grid_isolated_cycles") && await has("grid_isolated_configs");
    matrix["086_spot_canonical"] = cyc.includes("canonical_policy") || (await cols("bot_config")).includes("spot_shadow_capital_usd");
    matrix["087_order_intents_provenance"] = (await cols("order_intents")).some(x => /provenance|canonical|policy_version/i.test(x));
    matrix["088_forward_twin"] = await has("spot_forward_twin_snapshots");
    matrix["telegram_stack"] = await has("telegram_chats");
    matrix["095_nexa_auth_v2"] = await has("nexa_auth_devices");
    matrix["096_idempotency"] = await has("nexa_idempotency_keys");
    matrix["098_cycle_trace"] = await has("idca_cycle_trace");
    matrix["099_accounting_adj"] = await has("institutional_dca_accounting_adjustments");
    matrix["103_fill_ledger"] = await has("legacy_fill_ledger");
    matrix["add_orion"] = await has("orion_notifications");
    matrix["097_outbox"] = await has("orion_domain_events");
    step("matrix_pre", matrix);

    // 3. Fixtures sintéticos del estado protegido (100% ficticios)
    const ins = async (tbl, row) => {
      const ks = Object.keys(row).filter(k => cols_cache[tbl].includes(k));
      await c.query(`INSERT INTO ${tbl} (${ks.join(",")}) VALUES (${ks.map((_, i) => "$" + (i + 1)).join(",")})`, ks.map(k => row[k]));
    };
    const cols_cache = {};
    for (const tbl of ["institutional_dca_cycles", "institutional_dca_orders", "grid_isolated_cycles", "grid_range_versions", "grid_isolated_configs", "order_intents", "fisco_operations", "fisco_lots", "open_positions", "trades", "notifications", "bot_config", "api_config"])
      cols_cache[tbl] = await cols(tbl);
    // IDCA ciclo LIVE pausado (refleja ciclo 67 ETH/USD real — valores sintéticos)
    await ins("institutional_dca_cycles", {
      pair: "ETH/USD", status: "paused", mode: "live", anchor_price: 2000, avg_entry_price: 2050,
      total_qty: 0.5, total_invested_usd: 1025, buys_count: 3, exchange: "revolutx",
      strategy: "institutional", created_at: new Date("2026-11-01"), updated_at: new Date(),
      dynamic_tp_config_json: {}, exit_overrides_json: {},
    });
    // 2 GRID buy_filled (con range_versions padre por FK)
    for (const [rv, cyc] of [["cccccccc-0000-4000-8000-000000000001", "aaaaaaaa-0000-4000-8000-000000000001"], ["dddddddd-0000-4000-8000-000000000002", "bbbbbbbb-0000-4000-8000-000000000002"]]) {
      try {
        await ins("grid_range_versions", {
          id: rv, pair: "BTC/USD", version_number: 1, status: "active",
          mid_price: 95000, upper_price: 100000, lower_price: 90000,
          band_upper: 100000, band_middle: 95000, band_lower: 90000, band_width_pct: 10,
          atr_pct: 2.5, regime: "range", levels_count: 10, geometric_ratio: 1.05,
          capital_budget_usd: 5000, capital_per_level_usd: 500, net_profit_target_pct: 1.0,
          created_at: new Date("2026-12-01"), updated_at: new Date("2026-12-01"),
        });
        await ins("grid_isolated_cycles", {
          id: cyc, range_version_id: rv, pair: "BTC/USD", status: "buy_filled",
          cycle_number: 1, quantity: 0.001, buy_price: 95000,
          buy_filled_at: new Date("2026-12-01"),
          created_at: new Date("2026-12-01"), updated_at: new Date("2026-12-01"),
        });
      } catch (e) { step("fixture_grid_err", { rv: rv.slice(0, 8), err: String(e.message).slice(0, 200) }); }
    }
    // intents activos antiguos
    for (const [i, st] of [["accepted", "sell"], ["pending", "buy"], ["pending", "sell"]].entries()) {
      try {
        await ins("order_intents", {
          client_order_id: "fase1-synth-" + st[0] + "-" + i, pair: "SOL/USD", side: st[1], status: st[0], exchange: "kraken",
          volume: 1.5, price: 100, reason: "synthetic_fase1",
          created_at: new Date("2026-03-10"), updated_at: new Date("2026-03-10"),
        });
      } catch (e) { step("fixture_oi_err", { st: st[0], err: String(e.message).slice(0, 160) }); }
    }
    // historial FISCO sintético
    try {
      await ins("fisco_operations", { exchange: "revolutx", external_id: "fase1-synth-1", op_type: "buy", asset: "BTC", amount: 0.01, price_eur: 50000, total_eur: 500, executed_at: new Date("2026-06-01"), source: "synthetic" });
    } catch (e) { step("fixture_fisco_err", { err: String(e.message).slice(0, 160) }); }

    const invariant = async () => ({
      idca_paused: (await q("SELECT count(*)::int n FROM institutional_dca_cycles WHERE status='paused'"))[0].n,
      grid_buy_filled: (await q("SELECT count(*)::int n FROM grid_isolated_cycles WHERE status='buy_filled'"))[0].n,
      intents_active: (await q("SELECT count(*)::int n FROM order_intents WHERE status IN ('pending','accepted','executing','reserved')"))[0].n,
      fisco_ops: (await q("SELECT count(*)::int n FROM fisco_operations"))[0].n,
      open_positions: (await q("SELECT count(*)::int n FROM open_positions"))[0].n,
      trades: (await q("SELECT count(*)::int n FROM trades"))[0].n,
    });
    const pre = await invariant();
    step("invariants_pre", pre);

    // 4. Aplicar sufijo pendiente en orden
    for (const f of PENDING) {
      const sql = fs.readFileSync(f, "utf8");
      try {
        await c.query("BEGIN"); await c.query(sql); await c.query("COMMIT");
        step("migration", { file: path.basename(f), sha256: sha(f).slice(0, 16), status: "applied" });
      } catch (e) {
        await c.query("ROLLBACK");
        step("migration", { file: path.basename(f), sha256: sha(f).slice(0, 16), status: "ERROR", message: String(e.message).slice(0, 400) });
      }
    }

    // 5. Verificación post
    const post = await invariant();
    step("invariants_post", post);
    step("invariants_match", { match: JSON.stringify(pre) === JSON.stringify(post) });
    const objs = await q(`SELECT table_name t FROM information_schema.tables WHERE table_name ~ 'nexa_auth|nexa_idem|idca_cycle_trace|accounting_adjustments|writer_provenance|money_scale|legacy_fill|orion_' ORDER BY 1`);
    step("new_objects", objs.map(r => r.t));
    const trig = await q(`SELECT trigger_name t, event_object_table FROM information_schema.triggers WHERE trigger_name LIKE 'orion_%' ORDER BY 1`);
    step("orion_triggers", trig.map(r => r.t + "@" + r.event_object_table));
    const claim = await cols("orion_domain_events");
    step("104_columns", { claimed_by: claim.includes("claimed_by"), claimed_at: claim.includes("claimed_at"), consumed_at: claim.includes("consumed_at") });
    const deliveries = await cols("orion_notification_deliveries");
    step("104_delivery_cols", deliveries.filter(x => /lease|token|claim/i.test(x)));

    // 6. Registro: verificar auto-runner/collision — schema_migrations presente?
    step("registry_table", { schema_migrations: await has("schema_migrations") });
    const reg = await q("SELECT id FROM schema_migrations ORDER BY id");
    step("registry_rows", { n: reg.length, last5: reg.slice(-5).map(r => r.id) });

    // 7. Recuperación: dump → segunda instancia → verificación
    // Recovery: SIGKILL al postmaster a mitad de transaccion → WAL replay + atomicidad.
    step("recovery", await (async () => {
      const { execSync } = require("child_process");
      const c2 = new Client({ host: "127.0.0.1", port, user: "fase1", password: "fase1", database: "postgres" });
      c2.on("error", () => {});
      await c2.connect();
      // marcador committed antes del crash (event_type valido segun CHECK)
      await c2.query("INSERT INTO orion_domain_events (event_type, aggregate_id, payload) VALUES ('fiscal_persisted','fase1-pre-crash','{}'::jsonb)");
      await c2.query("BEGIN");
      for (let i=0;i<200;i++) await c2.query("INSERT INTO orion_domain_events (event_type, aggregate_id, payload) VALUES ('fiscal_persisted','fase1-tx-"+i+"','{}'::jsonb)");
      // kill duro al postmaster por su pid file
      const pid = parseInt(fs.readFileSync(path.join(dir, "postmaster.pid"), "utf8").split(/\r?\n/)[0].trim(), 10);
      execSync(`taskkill /PID ${pid} /F /T`, { stdio: "pipe" });
      await new Promise(r=>setTimeout(r,2000));
      await pg.start();
      const c3 = new Client({ host: "127.0.0.1", port, user: "fase1", password: "fase1", database: "postgres" });
      await c3.connect();
      const marker = (await c3.query("SELECT count(*)::int n FROM orion_domain_events WHERE aggregate_id='fase1-pre-crash'")).rows[0].n;
      const txrows = (await c3.query("SELECT count(*)::int n FROM orion_domain_events WHERE aggregate_id LIKE 'fase1-tx-%'")).rows[0].n;
      const idca = (await c3.query("SELECT count(*)::int n FROM institutional_dca_cycles WHERE status='paused'")).rows[0].n;
      const t3 = (await c3.query("SELECT count(*)::int n FROM information_schema.tables WHERE table_schema='public'")).rows[0].n;
      const claimCols = (await c3.query("SELECT count(*)::int n FROM information_schema.columns WHERE table_name='orion_domain_events' AND column_name='claimed_by'")).rows[0].n;
      await c3.end(); c2.end().catch(()=>{});
      return { method: "crash_wal_replay", marker_committed: marker, uncommitted_tx_rows: txrows, tables: t3, idca_paused: idca, claim_col: claimCols,
               ok: marker === 1 && txrows === 0 && idca === pre.idca_paused && claimCols === 1 };
    })());
    report.finished = new Date().toISOString();
    fs.writeFileSync(REPORT, JSON.stringify(report, null, 2));
    console.log("REPORT", REPORT);
  } finally {
    try { await Promise.race([c.end(), new Promise(r=>setTimeout(r,5000))]); } catch {}
    try { await Promise.race([pg.stop(), new Promise(r=>setTimeout(r,8000))]); } catch {}
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
    process.exit(0);
  }
}
main().catch(e => { console.error("FATAL", e); process.exit(1); });
