#!/usr/bin/env node
// Construye la copia desechable SINTÉTICA para la ventana :3020
// (orden 7995319023 §5a) — SIN dump real: esquema sanitizado + migraciones
// pendientes + fixtures 100% ficticios + rol RO no-propietario + sesión QA
// pre-sembrada + baseline canónico (count+md5 por tabla) en JSON.
//
//   Local (ensayo):    node scripts/fase2_synthetic_db_build.cjs --local
//   VPS (en ventana):  node scripts/fase2_synthetic_db_build.cjs \
//                        --db postgres://postgres:$DBPW@10.203.77.2:5432/copydb \
//                        --ro-password $RO_PW \
//                        --session-out /run/nexa-qa/session.json \
//                        --out /run/nexa-qa/fase2_synthetic_db_baseline.json
//
// Cero secretos reales: api_config queda sin credenciales; nexa_auth_* solo
// contiene la sesión QA sembrada ANTES del baseline (incluida en él — el
// diff post-ventana debe ser vacío salvo cambios declarados).
"use strict";
const fs = require("fs");
const path = require("path");
const os = require("os");
const crypto = require("crypto");
const assert = require("assert/strict");
const { seedQaSession, writeSessionFile } = require("./fase2_qa_session_seed.cjs");

const PG16_MODULES = process.env.FASE1_PG16_MODULES || path.resolve(os.homedir(), "fase1-pg16", "node_modules");
function loadClient() {
  try { return require("pg").Client; } catch { return require(path.join(PG16_MODULES, "pg")).Client; }
}
const SCHEMA = path.resolve("AUDITORIAS/TANGO_7457906744/INTEGRAL_TRIAL/FASE1/staging_schema_sanitized.sql");
const sha = s => crypto.createHash("sha256").update(s).digest("hex");
// Mantener sincronizado con fase2_safe_boot_trial.cjs / fase2_seed_db.cjs.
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
  "db/migrations/105_idca_execution_traceability_schema.sql",
];
const mid = f => path.basename(f).replace(/\.sql$/, "");

/** Baseline canónico: por cada tabla pública {count, md5(rows)} + secuencias. */
async function canonicalSnapshot(c) {
  const tables = (await c.query(
    `SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE' ORDER BY 1`)).rows.map(r => r.table_name);
  const out = {};
  for (const t of tables) {
    const pk = (await c.query(
      `SELECT a.attname c FROM pg_index i JOIN pg_attribute a ON a.attrelid=i.indrelid AND a.attnum=ANY(i.indkey)
       WHERE i.indrelid='${t}'::regclass AND i.indisprimary ORDER BY a.attnum LIMIT 1`)).rows[0]?.c;
    const order = pk ? `"${pk}"` : "1";
    const rows = (await c.query(`SELECT * FROM "${t}" ORDER BY ${order}`)).rows;
    out[t] = { count: rows.length, md5: sha(JSON.stringify(rows)) };
  }
  out.__sequences = (await c.query(`SELECT sequencename s, last_value::text v FROM pg_sequences WHERE schemaname='public' ORDER BY 1`)).rows;
  return out;
}

/** Diff canónico entre dos baselines: lista de tablas que difieren. */
function diffBaseline(a, b) {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  return [...keys].filter(k => JSON.stringify(a[k]) !== JSON.stringify(b[k]));
}

// Núcleo reutilizable (orden 8013600848): el lanzador qa_local_view.cjs lo
// importa con una dbUrl externa en vez de duplicar lógica.
async function buildSyntheticDb({ dbUrl, outFile, sessionOut, roName, roPw, ttlMin }) {
  const report = { started: new Date().toISOString(), steps: [] };
  const step = (n, d) => { report.steps.push({ name: n, ...d }); console.log("STEP", n, JSON.stringify(d).slice(0, 400)); };
  const Client = loadClient();
  let c;
  try {
    c = new Client({ connectionString: dbUrl });
    c.on("error", () => {});
    await c.connect();
    const q = async (s, p) => (await c.query(s, p)).rows;
    assert.match((await q("SHOW server_version"))[0].server_version, /^16\./, "PG16 required");

    // 1) Esquema sanitizado + migraciones pendientes (ruta del wrapper —
    //    sin migrate.ts: no requiere tsx en el host de la ventana).
    await c.query("SET client_min_messages=warning");
    await c.query(fs.readFileSync(SCHEMA, "utf8"));
    await c.query("SET search_path TO public, pg_catalog");
    let applied = 0;
    for (const f of PENDING) {
      if (!fs.existsSync(path.resolve(f))) continue;
      const done = await q("SELECT 1 FROM schema_migrations WHERE id=$1", [mid(f)]);
      if (done.length) continue;
      await c.query("BEGIN");
      try {
        await c.query(fs.readFileSync(path.resolve(f), "utf8"));
        await c.query("INSERT INTO schema_migrations (id, checksum) VALUES ($1,$2) ON CONFLICT (id) DO NOTHING", [mid(f), sha(fs.readFileSync(path.resolve(f)))]);
        await c.query("COMMIT"); applied++;
      } catch (e) { await c.query("ROLLBACK"); throw new Error(`migration ${mid(f)}: ${e.message}`); }
    }
    step("schema_migrations", { applied_pending: applied });

    // 2) Rol RO no-propietario (el que usará el candidato).
    await c.query(`DO $$ BEGIN IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='${roName}') THEN CREATE ROLE ${roName} LOGIN; END IF; END $$`);
    await c.query(`ALTER ROLE ${roName} WITH LOGIN PASSWORD '${roPw}'`);
    await c.query(`GRANT CONNECT ON DATABASE ${(await q("SELECT current_database() d"))[0].d} TO ${roName};
      GRANT USAGE ON SCHEMA public TO ${roName};
      GRANT SELECT ON ALL TABLES IN SCHEMA public TO ${roName};
      GRANT SELECT ON ALL SEQUENCES IN SCHEMA public TO ${roName};
      ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO ${roName};`);
    step("ro_role", { role: roName });

    // 3) Fixtures 100% sintéticos DISTINGUIBLES (marca QA-SYN).
    const ins = async (t, row) => {
      const ks = Object.keys(row);
      if (!ks.length) { await c.query(`INSERT INTO ${t} DEFAULT VALUES`); return; }
      await c.query(`INSERT INTO ${t} (${ks.join(",")}) VALUES (${ks.map((_, i) => "$" + (i + 1)).join(",")})`, Object.values(row));
    };
    await ins("bot_config", { is_active: false });
    await ins("trading_engine_controls", {});
    // execution_fees_json POBLADO (caso canónico). El caso NULL se ensaya en
    // la ventana (runbook A-matriz: UPDATE ...=NULL por owner → GET 200 con
    // default en memoria → restore) y ya cubierto por el boot2c del trial.
    await ins("institutional_dca_config", { enabled: false, mode: "disabled", execution_fees_json: { exchange: "qa_synth", makerFeePct: 0, takerFeePct: 0.09 } });
    await ins("grid_isolated_configs", { id: 42, pair: "QA-SYN/USD", mode: "OFF" });
    await ins("api_config", { kraken_connected: false, revolutx_connected: false, telegram_connected: false });
    await ins("institutional_dca_cycles", { id: 7777, pair: "QA-SYN/USD", status: "completed", mode: "simulation", strategy: "QA-SYN-fixture",
      avg_entry_price: 50000, total_quantity: 0.002, capital_used_usd: 100, buy_count: 1, started_at: new Date("2026-12-20"), updated_at: new Date("2026-12-21") });
    await ins("institutional_dca_orders", { cycle_id: 7777, pair: "QA-SYN/USD", mode: "simulation", order_type: "base_buy", side: "buy",
      price: 50000, quantity: 0.002, gross_value_usd: 100, net_value_usd: 100, execution_status: "filled", executed_at: new Date("2026-12-20") });
    await ins("portfolio_holdings", { asset: "QA-SYN", exchange: "qa_synth", quantity: 0.002, cost_basis_usd: 100, current_value_usd: 100 });
    await ins("fisco_operations", { exchange: "qa_synth", external_id: "qa-syn-fisco-1", op_type: "buy", asset: "QA-SYN", amount: 0.002, price_eur: 50000, total_eur: 100, executed_at: new Date("2026-12-20") });
    step("fixtures", { seeded: "QA-SYN synthetic" });

    // 4) Cero secretos/credenciales/dispositivos reales — aserción dura.
    const credRows = await q(`SELECT count(*)::int n FROM api_config WHERE
      coalesce(kraken_api_key,'')<>'' OR coalesce(kraken_api_secret,'')<>'' OR
      coalesce(revolutx_api_key,'')<>'' OR coalesce(revolutx_private_key,'')<>'' OR
      coalesce(telegram_token,'')<>'' OR coalesce(telegram_chat_id,'')<>''`);
    assert.equal(credRows[0].n, 0, "api_config must have NO credentials in synthetic copy");
    const authCounts = (await q(`SELECT (SELECT count(*)::int FROM nexa_auth_devices) d,
      (SELECT count(*)::int FROM nexa_auth_sessions) s,
      (SELECT count(*)::int FROM nexa_auth_pair_codes) p,
      (SELECT count(*)::int FROM nexa_auth_challenges) ch`))[0];
    assert.deepEqual(authCounts, { d: 0, s: 0, p: 0, ch: 0 }, "nexa_auth_* must be empty before QA seed");

    // 5) Sesión QA ANTES del baseline (incluida en él; roles mínimos ["read"]).
    const sess = await seedQaSession(c, { ttlMin, roles: ["read"] });
    writeSessionFile(sessionOut, sess);
    step("qa_session", { deviceId: sess.deviceId, roles: sess.roles, expiresAt: new Date(sess.expiresAtMs).toISOString(), sessionFile: sessionOut });

    // 6) Baseline canónico (count+md5 por tabla + secuencias).
    const baseline = await canonicalSnapshot(c);
    report.baseline = baseline;
    step("baseline", { tables: Object.keys(baseline).length - 1, session_rows: baseline.nexa_auth_sessions?.count });

    fs.mkdirSync(path.dirname(outFile), { recursive: true });
    fs.writeFileSync(outFile, JSON.stringify(report, null, 2));
    report.result = "PASS";
    fs.writeFileSync(outFile, JSON.stringify(report, null, 2));
    console.log("SYNTHETIC_DB_BUILD PASS — baseline:", outFile);
    const roUrl = dbUrl.replace(/^(postgres(?:ql)?:\/\/)[^@]+@/, `$1${roName}:${roPw}@`);
    return { ok: true, report, roUrl };
  } catch (e) {
    report.result = "FAIL"; report.error = String(e && e.message || e).slice(0, 500);
    try { fs.mkdirSync(path.dirname(outFile), { recursive: true }); fs.writeFileSync(outFile, JSON.stringify(report, null, 2)); } catch {}
    console.error("SYNTHETIC_DB_BUILD FAIL:", e.message);
    return { ok: false, report };
  } finally {
    try { c && (await c.end()); } catch {}
  }
}

async function main() {
  const args = process.argv.slice(2);
  const opt = (n, d) => { const i = args.indexOf(n); return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : d; };
  const isLocal = args.includes("--local");
  const dbUrl = opt("--db", "");
  const outFile = opt("--out", path.resolve("AUDITORIAS/TANGO_7457906744/INTEGRAL_TRIAL/FASE2/fase2_synthetic_db_baseline.json"));
  const sessionOut = opt("--session-out", path.join(os.tmpdir(), "nexa-qa-session.json"));
  const roName = opt("--ro-role", "nexa_qa_ro");
  // Password del rol RO: se genera en runtime (openssl rand -hex 16) y se
  // pasa por parámetro — nunca en el repo/logs (el print la enmascara).
  const roPw = opt("--ro-password", `${roName}_qa`);
  assert.match(roName, /^[A-Za-z_][A-Za-z0-9_]*$/, "--ro-role inválido");
  assert.match(roPw, /^[A-Za-z0-9_]+$/, "--ro-password debe ser alfanumérica/_ (se interpola en SQL)");
  const ttlMin = parseFloat(opt("--ttl-min", "85"));

  let pg = null, pgDir = null, dbUrlEff = dbUrl;
  try {
    if (isLocal) {
      const _EPM = require(path.join(PG16_MODULES, "embedded-postgres", "dist", "index.js"));
      const EmbeddedPostgres = _EPM.default || _EPM;
      const port = 38600 + (process.pid % 150);
      pgDir = path.join(os.tmpdir(), `fase2syn-${process.pid}`);
      pg = new EmbeddedPostgres({ databaseDir: pgDir, port, user: "fase2", password: "fase2", persistent: false, initdbFlags: ["--encoding=UTF8", "--locale=C"] });
      await pg.initialise(); await pg.start();
      dbUrlEff = `postgres://fase2:fase2@127.0.0.1:${port}/postgres`;
    }
    if (!dbUrlEff) { console.error("--db <url> o --local requerido"); process.exit(1); }
    const r = await buildSyntheticDb({ dbUrl: dbUrlEff, outFile, sessionOut, roName, roPw, ttlMin });
    if (!r.ok) { process.exitCode = 1; return; }
    console.log("RO_URL:", r.roUrl.replace(`${roName}:${roPw}@`, `${roName}:***@`));
  } finally {
    if (pg) { try { await pg.stop(); } catch {} try { fs.rmSync(pgDir, { recursive: true, force: true }); } catch {} }
  }
}

if (require.main === module) main();
module.exports = { canonicalSnapshot, diffBaseline, buildSyntheticDb };
