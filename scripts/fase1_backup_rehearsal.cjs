// FASE 1 §2 — ensayo de backup/restauración NATIVO (pg_dump -Fc + pg_restore)
// sobre PG16.11 aislado, con estado PRE-migración, y arranque de la versión
// anterior desplegada en staging (3ae18319, worktree detached).
// Orden 7875636547. Fail-closed: assertions → exit != 0.
const path = require("path");
const fs = require("fs");
const os = require("os");
const crypto = require("crypto");
const assert = require("assert/strict");
const { spawn, spawnSync } = require("child_process");

const PG16_MODULES = process.env.FASE1_PG16_MODULES || path.resolve(os.homedir(), "fase1-pg16", "node_modules");
const EP = require(path.join(PG16_MODULES, "embedded-postgres", "dist", "index.js"));
const { Client } = require(path.join(PG16_MODULES, "pg"));
const EmbeddedPostgres = EP.default || EP;
const PGBIN = process.env.FASE1_PG16_BIN || (fs.existsSync("C:/tmp/pg16bins/pgsql/bin/pg_dump.exe") ? "C:/tmp/pg16bins/pgsql/bin" : path.resolve(os.tmpdir(), "pg16bins", "pgsql", "bin"));
const PREV_REPO = process.env.FASE1_PREV_REPO || path.resolve(os.homedir(), "nexa-prev-3ae18319");

const SCHEMA = path.resolve("AUDITORIAS/TANGO_7457906744/INTEGRAL_TRIAL/FASE1/staging_schema_sanitized.sql");
const DUMP = path.resolve("AUDITORIAS/TANGO_7457906744/INTEGRAL_TRIAL/FASE1/fase1_premigration_backup.dump");
const REPORT = path.resolve("AUDITORIAS/TANGO_7457906744/INTEGRAL_TRIAL/FASE1/fase1_backup_rehearsal.json");
const PREVLOG = path.resolve("AUDITORIAS/TANGO_7457906744/INTEGRAL_TRIAL/FASE1/fase1_prev_app.log");

const mid = f => path.basename(f).replace(/\.sql$/, "");
const PATRIMONIAL = ["institutional_dca_cycles", "institutional_dca_orders", "grid_range_versions",
  "grid_isolated_cycles", "order_intents", "fisco_operations", "portfolio_holdings",
  "portfolio_reservations", "strategy_capital_reservations", "trade_fills"];

const report = { started: new Date().toISOString(), steps: [], failures: [] };
const step = (n, d) => { report.steps.push({ name: n, ...d }); console.log("STEP", n, JSON.stringify(d).slice(0, 400)); };
const fail = (n, e) => { report.failures.push({ name: n, error: String(e && e.message || e).slice(0, 400) }); console.error("FAIL", n, e.message); };

const dec = v => {
  if (typeof v !== "string" || !/^-?\d+(\.\d+)?$/.test(v)) return v;
  const n = v.replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "");
  return n === "-0" ? "0" : n;
};
const norm = v => (typeof v === "string" ? dec(v) : v);

async function startPG(tag, port) {
  const dir = path.join(os.tmpdir(), `fase1bak-${tag}-${process.pid}`);
  const pg = new EmbeddedPostgres({ databaseDir: dir, port, user: "fase1", password: "fase1", persistent: false,
    initdbFlags: ["--encoding=UTF8", "--locale=C"], postgresFlags: ["-c", "timezone=UTC"] });
  await pg.initialise(); await pg.start();
  const c = new Client({ host: "127.0.0.1", port, user: "fase1", password: "fase1", database: "postgres" });
  c.on("error", () => {});
  await c.connect();
  return { pg, c, dir, port };
}

const run = (bin, args, env) => {
  const r = spawnSync(path.join(PGBIN, bin), args, { env: { ...process.env, ...env }, encoding: "utf8", maxBuffer: 32 << 20 });
  return { code: r.status, out: (r.stdout || "") + (r.stderr || "") };
};

async function main() {
  const p0 = 38600 + (process.pid % 150), p1 = p0 + 50;
  const I0 = await startPG("src", p0);
  const I1 = await startPG("dst", p1);
  const c = I0.c, c2 = I1.c;
  const q = async s => (await c.query(s)).rows;
  const q2 = async s => (await c2.query(s)).rows;
  const cols = async t => (await q(`SELECT column_name c FROM information_schema.columns WHERE table_schema='public' AND table_name='${t}'`)).map(r => r.c);
  let app = null;
  try {
    // ===== 1. Estado PRE-migración (esquema real + fixtures, SIN sufijo 095-104) =====
    await c.query("SET client_min_messages=warning");
    await c.query(fs.readFileSync(SCHEMA, "utf8"));
    await c.query("SET search_path TO public, pg_catalog");
    const colsCache = {}; for (const t of PATRIMONIAL) colsCache[t] = await cols(t);
    const ins = async (t, row) => {
      const ks = Object.keys(row).filter(k => colsCache[t].includes(k));
      await c.query(`INSERT INTO ${t} (${ks.join(",")}) VALUES (${ks.map((_, i) => "$" + (i + 1)).join(",")})`, ks.map(k => row[k]));
    };
    await ins("institutional_dca_cycles", { id: 9001, pair: "ETH/USD", status: "paused", mode: "live", strategy: "institutional_dca_v1",
      anchor_price: 2000, avg_entry_price: 2050, total_quantity: 0.5, capital_used_usd: 1025, buy_count: 3, exchange: "revolutx", created_at: new Date("2026-11-01"), updated_at: new Date() });
    for (const [i, px, qy] of [[1, 2100, 0.2], [2, 2050, 0.2], [3, 2000, 0.1]]) {
      await ins("institutional_dca_orders", { cycle_id: 9001, pair: "ETH/USD", mode: "live", order_type: "safety_buy", side: "buy",
        buy_index: i, price: px, quantity: qy, gross_value_usd: px * qy, fees_usd: 0.5, net_value_usd: px * qy - 0.5,
        execution_status: "filled", executed_quantity: qy, executed_usd: px * qy, avg_fill_price: px, executed_at: new Date("2026-11-0" + (i + 1)) });
      await ins("trade_fills", { txid: "fase1-fill-" + i, order_id: "fase1-order-" + i, pair: "ETH/USD", type: "buy",
        price: px, amount: qy, cost: px * qy, fee: 0.5, matched: true, exchange: "revolutx", executed_at: new Date("2026-11-0" + (i + 1)) });
    }
    for (const n of [1, 2]) {
      const rv = "cccccccc-0000-4000-8000-00000000000" + n, gc = "aaaaaaaa-0000-4000-8000-00000000000" + n;
      await ins("grid_range_versions", { id: rv, pair: "BTC/USD", version_number: 1, status: "active", mid_price: 95000, upper_price: 100000,
        lower_price: 90000, band_upper: 100000, band_middle: 95000, band_lower: 90000, band_width_pct: 10, atr_pct: 2.5, regime: "range",
        levels_count: 10, geometric_ratio: 1.05, capital_budget_usd: 5000, capital_per_level_usd: 500, net_profit_target_pct: 1.0, created_at: new Date("2026-12-01") });
      await ins("grid_isolated_cycles", { id: gc, range_version_id: rv, pair: "BTC/USD", status: "buy_filled", cycle_number: n,
        quantity: 0.001, buy_price: 95000, buy_filled_at: new Date("2026-12-01"), created_at: new Date("2026-12-01") });
    }
    const intents = [["accepted","sell","SOL/USD"],["pending","buy","SOL/USD"],["pending","sell","TON/USD"],["pending","buy","BTC/USD"],["pending","sell","XRP/USD"],["pending","buy","ETH/USD"],["pending","sell","BTC/USD"]];
    for (const [i, it] of intents.entries())
      await ins("order_intents", { client_order_id: "fase1-synth-" + i, pair: it[2], side: it[1], status: it[0], exchange: "kraken",
        volume: 1.5, price: 100, reason: "synthetic_fase1", created_at: new Date("2026-03-10"), updated_at: new Date("2026-03-10") });
    for (const [asset, qty, cb] of [["ETH", 0.68228577, 1400], ["BTC", 0.02090845, 2000], ["TON", 0.65407, 5]])
      await ins("portfolio_holdings", { asset, exchange: "revolutx", quantity: qty, cost_basis_usd: cb, current_value_usd: cb });
    await ins("fisco_operations", { exchange: "revolutx", external_id: "fase1-fisco-1", op_type: "buy", asset: "BTC", amount: 0.01, price_eur: 50000, total_eur: 500, executed_at: new Date("2026-06-01") });
    await ins("fisco_operations", { exchange: "revolutx", external_id: "fase1-fisco-2", op_type: "sell", asset: "ETH", amount: 0.5, price_eur: 1800, total_eur: 900, executed_at: new Date("2026-07-01") });
    await ins("portfolio_reservations", { reservation_id: "fase1-res-1", idempotency_key: "fase1-idem-1", mode: "IDCA", exchange: "revolutx", asset: "USDC", amount_usd: 500, status: "CONFIRMED" });
    await ins("strategy_capital_reservations", { id: "fase1-stratres-1", strategy_type: "grid_isolated", pair: "BTC/USD", reserved_usd: 5000, available_usd: 5000, reason: "grid_range_v1" });
    // avanzar un serial para comprobar que la secuencia se preserva
    await q("SELECT nextval('institutional_dca_cycles_id_seq')").catch(() => {});
    const seqs = Object.fromEntries((await q("SELECT sequencename s, last_value v FROM pg_sequences WHERE schemaname='public'")).map(r => [r.s, r.v]));
    step("premigration_state", { tables: (await q("SELECT count(*)::int n FROM information_schema.tables WHERE table_schema='public'"))[0].n, seqs: Object.keys(seqs).length });

    // ===== 2. pg_dump -Fc nativo =====
    const d = run("pg_dump.exe", ["-Fc", "-h", "127.0.0.1", "-p", String(p0), "-U", "fase1", "-d", "postgres", "-f", DUMP], { PGPASSWORD: "fase1" });
    assert.equal(d.code, 0, `pg_dump failed: ${d.out.slice(0, 400)}`);
    const dumpSha = crypto.createHash("sha256").update(fs.readFileSync(DUMP)).digest("hex");
    step("pg_dump_fc", { bytes: fs.statSync(DUMP).size, sha256: dumpSha.slice(0, 16) });

    // ===== 3. pg_restore en instancia aislada =====
    const rr = run("pg_restore.exe", ["--no-owner", "--no-privileges", "-h", "127.0.0.1", "-p", String(p1), "-U", "fase1", "-d", "postgres", DUMP], { PGPASSWORD: "fase1" });
    // pg_restore devuelve !=0 si hay warnings de extensión ya existente; exigir ausencia de errores reales
    const errs = rr.out.split("\n").filter(l => /ERROR/i.test(l) && !/already exists/i.test(l));
    assert.equal(errs.length, 0, `pg_restore errors: ${errs.join(" | ").slice(0, 400)}`);
    await c2.query("SET search_path TO public, pg_catalog");
    step("pg_restore", { exit: rr.code, warnings: rr.out.split("\n").filter(l => /WARNING|ERROR/i.test(l)).slice(0, 6) });

    // ===== 4. Verificación: objetos + filas + secuencias =====
    const t0n = (await q("SELECT count(*)::int n FROM information_schema.tables WHERE table_schema='public'"))[0].n;
    const t1n = (await q2("SELECT count(*)::int n FROM information_schema.tables WHERE table_schema='public'"))[0].n;
    assert.equal(t1n, t0n, `table count mismatch ${t1n} != ${t0n}`);
    const seqs2 = Object.fromEntries((await q2("SELECT sequencename s, last_value v FROM pg_sequences WHERE schemaname='public'")).map(r => [r.s, r.v]));
    const seqDiff = Object.keys(seqs).filter(k => String(seqs[k]) !== String(seqs2[k]));
    const rowDiffs = [];
    const tables = (await q("SELECT table_name t FROM information_schema.tables WHERE table_schema='public'")).map(r => r.t);
    for (const t of tables) {
      const n1 = (await q(`SELECT count(*)::int n FROM "${t}"`))[0].n;
      const n2 = (await q2(`SELECT count(*)::int n FROM "${t}"`))[0].n;
      if (n1 !== n2) rowDiffs.push(`${t}:${n1}->${n2}`);
    }
    const patDiffs = [];
    for (const t of PATRIMONIAL) {
      const pk = (await q(`SELECT a.attname c FROM pg_index i JOIN pg_attribute a ON a.attrelid=i.indrelid AND a.attnum=ANY(i.indkey) WHERE i.indrelid='${t}'::regclass AND i.indisprimary LIMIT 1`))[0]?.c || "1";
      const proj = rows => rows.map(r => { const o = {}; for (const k of Object.keys(r)) o[k] = norm(r[k]); return o; });
      const sa = JSON.stringify(proj(await q(`SELECT * FROM ${t} ORDER BY ${pk}`)));
      const sb = JSON.stringify(proj(await q2(`SELECT * FROM ${t} ORDER BY ${pk}`)));
      if (sa !== sb) patDiffs.push(t);
    }
    assert.equal(seqDiff.length, 0, `sequences differ: ${seqDiff}`);
    assert.equal(rowDiffs.length, 0, `row counts differ: ${rowDiffs}`);
    assert.equal(patDiffs.length, 0, `patrimonial content differs: ${patDiffs}`);
    step("restore_verify", { tables: t1n, seq_diffs: seqDiff, row_diffs: rowDiffs, patrimonial_diffs: patDiffs });

    // ===== 5. Arranque de la versión anterior (3ae18319) contra la restauración =====
    const appPort = 38700 + (process.pid % 150);
    const prevLog = fs.createWriteStream(PREVLOG);
    const env = { ...process.env, DATABASE_URL: `postgres://fase1:fase1@127.0.0.1:${p1}/postgres`,
      PORT: String(appPort), HOST: "127.0.0.1", NODE_ENV: "development", ORION_NOTIFICATIONS: "0",
      SESSION_SECRET: "fase1-synthetic-session-secret", TELEGRAM_BOT_TOKEN: "", TELEGRAM_CHAT_ID: "" };
    app = spawn(process.execPath, [path.join(PREV_REPO, "node_modules", "tsx", "dist", "cli.mjs"), "server/index.ts"],
      { env, cwd: PREV_REPO, stdio: ["ignore", "pipe", "pipe"] });
    app.stdout.pipe(prevLog); app.stderr.pipe(prevLog);
    let appExit = null; app.on("exit", code => { appExit = code; });
    const base = `http://127.0.0.1:${appPort}`;
    let healthy = false, healthCode = null;
    const t0 = Date.now();
    while (Date.now() - t0 < 180000) {
      if (appExit !== null) break;
      try {
        const r = await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(5000) });
        healthCode = r.status;
        if (r.ok) { healthy = true; break; }
      } catch { }
      await new Promise(r => setTimeout(r, 2000));
    }
    step("prev_boot", { healthy, health_code: healthCode, elapsed_s: Math.round((Date.now() - t0) / 1000), app_exit: appExit, repo: "3ae18319" });
    assert.equal(healthy, true, "previous version did not boot on restored PRE-migration backup");

    // smoke GETs de la versión anterior
    const prevGets = [];
    for (const p of ["/api/health", "/api/institutional-dca/cycles/active", "/api/spot/status", "/api/grid-isolated/status", "/api/fisco/summary", "/api/open-positions"]) {
      try { const r = await fetch(base + p, { signal: AbortSignal.timeout(15000) }); prevGets.push({ path: p, status: r.status }); }
      catch (e) { prevGets.push({ path: p, status: "ERR", error: String(e.message).slice(0, 80) }); }
    }
    // patrimonio intacto tras boot de la versión anterior
    const postDiffs = [];
    for (const t of PATRIMONIAL) {
      const pk = (await q(`SELECT a.attname c FROM pg_index i JOIN pg_attribute a ON a.attrelid=i.indrelid AND a.attnum=ANY(i.indkey) WHERE i.indrelid='${t}'::regclass AND i.indisprimary LIMIT 1`))[0]?.c || "1";
      const proj = rows => rows.map(r => { const o = {}; for (const k of Object.keys(r)) o[k] = norm(r[k]); return o; });
      const sa = JSON.stringify(proj(await q(`SELECT * FROM ${t} ORDER BY ${pk}`)));
      const sb = JSON.stringify(proj(await q2(`SELECT * FROM ${t} ORDER BY ${pk}`)));
      if (sa !== sb) postDiffs.push(t);
    }
    step("prev_contract", { gets: prevGets, patrimonial_diffs_after_prev_boot: postDiffs });
    assert.equal(postDiffs.length, 0, `previous version modified patrimonial data: ${postDiffs}`);

    report.result = "PASS";
  } catch (e) { fail("backup_rehearsal", e); report.result = "FAIL"; }
  finally {
    if (app) { try { app.kill("SIGTERM"); } catch {} await new Promise(r => setTimeout(r, 3000)); try { app.kill("SIGKILL"); } catch {} }
    for (const I of [I0, I1]) { try { await I.c.end(); } catch {} try { await I.pg.stop(); } catch {} try { fs.rmSync(I.dir, { recursive: true, force: true }); } catch {} }
    fs.writeFileSync(REPORT, JSON.stringify(report, null, 2));
    console.log("REPORT", REPORT);
    if (report.result === "FAIL") process.exit(1);
  }
}
main().catch(e => { console.error(e); process.exit(1); });
