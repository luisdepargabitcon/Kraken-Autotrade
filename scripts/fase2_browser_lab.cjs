// Laboratorio de navegador STAGING (orden 7992700121 §B — sin VPS).
// Levanta PG16.11 desechable + esquema + fixtures sintéticos DISTINGUIBLES +
// sesión QA pre-sembrada (rol ["read"], creada offline — NO login por POST, que
// safeProfileMethodGuard deniega por contrato) + app real en qa_readonly con
// rol RO no-propietario. Queda vivo y vuelca evidencia JSON.
// Uso: node scripts/fase2_browser_lab.cjs  →  imprime URL + ruta del
// session-file (en %TEMP%, modo 600 — el token NUNCA va a stdout/evidencia).
// Para navegar: node scripts/qa_stg_access.cjs --upstream <URL> --session-file <fichero>
// y abrir http://127.0.0.1:3020 en Chrome normal (§5e orden 7995319023).
const { spawn } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");

const PG16_MODULES = process.env.FASE1_PG16_MODULES || path.resolve(os.homedir(), "fase1-pg16", "node_modules");
const _EPM = require(path.join(PG16_MODULES, "embedded-postgres", "dist", "index.js"));
const EmbeddedPostgres = _EPM.default || _EPM;
let Client; try { Client = require("pg").Client; } catch { Client = require(path.join(PG16_MODULES, "pg")).Client; }

const EVID = path.resolve("AUDITORIAS/TANGO_7457906744/INTEGRAL_TRIAL/FASE2/fase2_browser_lab.json");
const SCHEMA = path.resolve("AUDITORIAS/TANGO_7457906744/INTEGRAL_TRIAL/FASE1/staging_schema_sanitized.sql");
const sleep = ms => new Promise(r => setTimeout(r, ms));
const shaHex = s => crypto.createHash("sha256").update(s).digest("hex");

async function main() {
  const evidence = { started: new Date().toISOString(), checks: [] };
  const ck = (n, d) => { evidence.checks.push({ name: n, ...d }); console.log("CK", n, JSON.stringify(d).slice(0, 400)); };

  const port = 38600 + (process.pid % 150);
  const pgDir = path.join(os.tmpdir(), `fase2lab-${process.pid}`);
  const pg = new EmbeddedPostgres({ databaseDir: pgDir, port, user: "fase2", password: "fase2", persistent: false, initdbFlags: ["--encoding=UTF8", "--locale=C"] });
  await pg.initialise(); await pg.start();
  const c = new Client({ host: "127.0.0.1", port, user: "fase2", password: "fase2", database: "postgres" });
  c.on("error", () => {}); await c.connect();
  const q = async (s, p) => (await c.query(s, p)).rows;
  await c.query(fs.readFileSync(SCHEMA, "utf8"));
  await c.query("SET search_path TO public, pg_catalog");
  ck("pg", { version: (await q("SHOW server_version"))[0].server_version });

  // Migraciones por la ruta real (cuenta de preparación, propietaria)
  const mig = spawn(process.execPath, [path.resolve("node_modules/tsx/dist/cli.mjs"), "script/migrate.ts"],
    { env: { ...process.env, DATABASE_URL: `postgres://fase2:fase2@127.0.0.1:${port}/postgres`, PORT: "39999" }, cwd: process.cwd(), stdio: "inherit" });
  const migRc = await new Promise(r => mig.on("exit", r));
  ck("migrate", { exit: migRc });
  if (migRc !== 0) throw new Error("migrate failed");

  // Migraciones pendientes por la ruta del wrapper (igual que el ensayo)
  const PENDING = [
    "db/migrations/095_nexa_auth_v2.sql", "db/migrations/096_nexa_idempotency.sql",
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
  for (const f of PENDING) {
    if (!fs.existsSync(path.resolve(f))) continue;
    const done = await q("SELECT 1 FROM schema_migrations WHERE id=$1", [mid(f)]);
    if (done.length) continue;
    await c.query("BEGIN");
    try {
      await c.query(fs.readFileSync(path.resolve(f), "utf8"));
      await c.query("INSERT INTO schema_migrations (id, checksum) VALUES ($1,$2) ON CONFLICT (id) DO NOTHING", [mid(f), shaHex(fs.readFileSync(path.resolve(f)))]);
      await c.query("COMMIT");
    } catch (e) { await c.query("ROLLBACK"); throw new Error(`migration ${mid(f)}: ${e.message}`); }
  }
  ck("pending_migrations", { applied: PENDING.length });

  // Fixtures SINTÉTICOS DISTINGUIBLES — todo marcado QA-SYN (nunca datos reales)
  const ins = async (t, row) => {
    const ks = Object.keys(row);
    if (!ks.length) { await c.query(`INSERT INTO ${t} DEFAULT VALUES`); return; }
    await c.query(`INSERT INTO ${t} (${ks.join(",")}) VALUES (${ks.map((_, i) => "$" + (i + 1)).join(",")})`, Object.values(row));
  };
  await ins("bot_config", { is_active: false });
  await ins("trading_engine_controls", {});
  await ins("institutional_dca_config", { enabled: false, mode: "disabled", execution_fees_json: { exchange: "qa_synth" } });
  await ins("api_config", { kraken_api_key: "QA-SYN-KEY", kraken_api_secret: "QA-SYN-SECRET", kraken_connected: false, telegram_connected: false });
  await ins("institutional_dca_cycles", { id: 7777, pair: "QA-SYN/USD", status: "completed", mode: "simulation", strategy: "QA-SYN-fixture",
    avg_entry_price: 50000, total_quantity: 0.002, capital_used_usd: 100, buy_count: 1, started_at: new Date("2026-12-20"), updated_at: new Date("2026-12-21") });
  await ins("institutional_dca_orders", { cycle_id: 7777, pair: "QA-SYN/USD", mode: "simulation", order_type: "base_buy", side: "buy",
    price: 50000, quantity: 0.002, gross_value_usd: 100, net_value_usd: 100, execution_status: "filled", executed_at: new Date("2026-12-20") });
  await ins("portfolio_holdings", { asset: "QA-SYN", exchange: "qa_synth", quantity: 0.002, cost_basis_usd: 100, current_value_usd: 100 });
  await ins("fisco_operations", { exchange: "qa_synth", external_id: "qa-syn-fisco-1", op_type: "buy", asset: "QA-SYN", amount: 0.002, price_eur: 50000, total_eur: 100, executed_at: new Date("2026-12-20") });
  // Sesión QA: roles MÍNIMOS ["read"] (§5b — igual que en la ventana; las
  // rutas admin quedan 403, incluido /api/environment → el banner usa el
  // campo build de /api/health). Mecanismo offline, no vía POST.
  const { seedQaSession, writeSessionFile } = require("./fase2_qa_session_seed.cjs");
  const sess = await seedQaSession(c, { ttlMin: 90, roles: ["read"] });
  const QA_TOKEN = sess.token; // solo en memoria — jamás a disco/stdout
  const SESSION_FILE = path.join(os.tmpdir(), `fase2lab-${process.pid}-session.json`);
  writeSessionFile(SESSION_FILE, sess);
  ck("session_seed", { device: sess.deviceId, roles: sess.roles, expiresAt: sess.expiresAtMs, sessionFile: SESSION_FILE });

  // Rol RO no-propietario para la app
  await c.query(`DO $$ BEGIN IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='fase2ro') THEN CREATE ROLE fase2ro LOGIN PASSWORD 'fase2ro'; END IF; END $$`);
  await c.query(`GRANT CONNECT ON DATABASE postgres TO fase2ro; GRANT USAGE ON SCHEMA public TO fase2ro; GRANT SELECT ON ALL TABLES IN SCHEMA public TO fase2ro; GRANT SELECT ON ALL SEQUENCES IN SCHEMA public TO fase2ro;`);
  const RO_URL = `postgres://fase2ro:fase2ro@127.0.0.1:${port}/postgres`;

  // App real en qa_readonly sobre el BUILD REAL (dist/index.cjs — el mismo
  // entrypoint que la imagen candidata: npm start → cross-env NODE_ENV=production
  // node dist/index.cjs). Sirve dist/public estático, sin vite dev.
  const appPort = 38900 + (process.pid % 150);
  const NB = path.resolve("scripts/fase1_netblock.cjs");
  const NBFILE = path.join(os.tmpdir(), `fase2lab-nb-${process.pid}.log`);
  const app = spawn(process.execPath, ["dist/index.cjs"], {
    env: { ...process.env, DATABASE_URL: RO_URL, PORT: String(appPort), HOST: "127.0.0.1",
      NODE_ENV: "production", NEXA_SAFE_PROFILE: "qa_readonly", SESSION_SECRET: "fase2lab-synthetic",
      TELEGRAM_BOT_TOKEN: "", TELEGRAM_CHAT_ID: "",
      NODE_OPTIONS: `--require ${NB}`, FASE1_NETBLOCK_FILE: NBFILE },
    cwd: process.cwd(), stdio: ["ignore", "inherit", "inherit"], detached: false });
  const base = `http://127.0.0.1:${appPort}`;
  let ok = false;
  for (let i = 0; i < 90 && !ok; i++) { try { const r = await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(3000) }); ok = r.ok; } catch {} if (!ok) await sleep(2000); }
  const health = ok ? await (await fetch(`${base}/api/health`)).json() : null;
  ck("boot", { healthy: ok, health });

  const auth = { Authorization: `Bearer ${QA_TOKEN}` };
  const reads = ["/api/environment", "/api/institutional-dca/cycles", "/api/spot/status", "/api/grid-isolated/status", "/api/fisco/summary", "/api/open-positions"];
  for (const p of reads) {
    const r = await fetch(base + p, { headers: auth, signal: AbortSignal.timeout(15000) });
    ck("read", { p, s: r.status });
  }
  for (const [m, p] of [["POST", "/api/config"], ["PUT", "/api/institutional-dca/config"], ["DELETE", "/api/spot/intents/1"], ["POST", "/api/v2/auth/pair/redeem"]]) {
    const r = await fetch(base + p, { method: m, headers: { ...auth, "Content-Type": "application/json" }, body: "{}", signal: AbortSignal.timeout(15000) });
    ck("mutation", { m, p, s: r.status });
  }

  evidence.base = base;
  evidence.session_localstorage_key = "nexa.authv2.session";
  evidence.session_json = "[REDACTED]"; // §5e: token/csrf solo en SESSION_FILE (%TEMP%, modo 600)
  evidence.session_file = SESSION_FILE;
  fs.mkdirSync(path.dirname(EVID), { recursive: true });
  fs.writeFileSync(EVID, JSON.stringify(evidence, null, 2));
  console.log("\n=== LAB READY ===");
  console.log("URL:", base);
  console.log("SESSION_FILE:", SESSION_FILE, "(modo 600 — fuera del repo)");
  console.log("ACCESO WEB: node scripts/qa_stg_access.cjs --upstream", base, "--session-file", SESSION_FILE);
  console.log("            luego abrir http://127.0.0.1:3020 en Chrome normal");
  console.log("EVIDENCE:", EVID);
  console.log("TOKEN: [REDACTED]");
  await new Promise(() => {}); // queda vivo
}
main().catch(e => { console.error(e); process.exit(1); });
