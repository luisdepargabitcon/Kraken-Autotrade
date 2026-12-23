#!/usr/bin/env node
// Matriz de navegador REAL contra el candidato qa_readonly (orden 7995319023 §6).
// - Build real: dist/index.cjs NODE_ENV=production (reconstruir antes con
//   `npm run build`; VERSION = env VERSION || sha7(+"-dirty") — se escribe el
//   fichero VERSION que lee environment.getGitCommit, igual que la imagen).
// - Chrome limpio vía puppeteer-core SOLO para lanzar/observar: PROHIBIDO
//   evaluateOnNewDocument/evaluate que siembre sesión — la sesión llega
//   ÚNICAMENTE por el proxy qa_stg_access.cjs (inyección <head> en HTML).
// - PG16.11 desechable + fixtures QA-SYN + sesión QA roles ["read"] (mínimos).
// - Navegación por waitUntil:"domcontentloaded" + settle fijo: NUNCA
//   networkidle0 (las páginas usan refetchInterval → la red nunca queda
//   ociosa → era la causa del timeout de 45 s en /backups del ensayo previo).
// - Evidencia: fase2_browser_matrix.json SIN tokens + browser_matrix_*.png.
// Uso: node scripts/fase2_browser_matrix.cjs [--version X] [--proxy-port 3020]
"use strict";
const { spawn, spawnSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const assert = require("assert/strict");
const { seedQaSession, revokeQaSession, sweepAdminRoutes, writeSessionFile, shaHex } = require("./fase2_qa_session_seed.cjs");

const PG16_MODULES = process.env.FASE1_PG16_MODULES || path.resolve(os.homedir(), "fase1-pg16", "node_modules");
const _EPM = require(path.join(PG16_MODULES, "embedded-postgres", "dist", "index.js"));
const EmbeddedPostgres = _EPM.default || _EPM;
let Client; try { Client = require("pg").Client; } catch { Client = require(path.join(PG16_MODULES, "pg")).Client; }
const PPTR = process.env.QA_PPTR_MODULES || "C:/Users/JSLUI/AppData/Local/Temp/qa-pptr/node_modules";
const puppeteer = require(path.join(PPTR, "puppeteer-core"));
const CHROME = process.env.QA_CHROME || "C:/Program Files/Google/Chrome/Application/chrome.exe";

const EVID_DIR = path.resolve("AUDITORIAS/TANGO_7457906744/INTEGRAL_TRIAL/FASE2");
const EVID = path.join(EVID_DIR, "fase2_browser_matrix.json");
const SCHEMA = path.resolve("AUDITORIAS/TANGO_7457906744/INTEGRAL_TRIAL/FASE1/staging_schema_sanitized.sql");
const PENDING = [
  "db/migrations/095_nexa_auth_v2.sql", "db/migrations/096_nexa_idempotency.sql",
  "db/migrations/098_idca_cycle_trace.sql", "db/candidate-migrations/099_idca_accounting_adjustments.sql",
  "db/candidate-migrations/100_idca_writer_provenance.sql", "db/candidate-migrations/101_idca_adjustment_superseded.sql",
  "db/candidate-migrations/102_idca_order_money_scale.sql", "db/candidate-migrations/103_legacy_fill_ledger.sql",
  "migrations/add_orion_notifications.sql", "db/migrations/097_orion_notification_domain_outbox.sql",
  "db/migrations/104_orion_domain_events_claim.sql", "db/migrations/105_idca_execution_traceability_schema.sql",
];
const mid = f => path.basename(f).replace(/\.sql$/, "");
const sleep = ms => new Promise(r => setTimeout(r, ms));

// Rutas SPA reales del router (client/src/App.tsx — /orion,/dashboard,/sistema,
// /apis NO existen como ruta: son 404 del router; solo hay API, no UI ORIÓN).
// La navegación real se hace sobre los hrefs descubiertos en el DOM.
const EXPECTED_ROUTES = ["/", "/dca", "/spot", "/grid-isolated", "/ama", "/monitor", "/wallet", "/ai", "/fiscal", "/telegram", "/backups", "/guide"];

async function main() {
  const args = process.argv.slice(2);
  const opt = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d; };
  const PROXY_PORT = parseInt(opt("--proxy-port", "3020"), 10);
  const ev = { started: new Date().toISOString(), checks: [], apiInventory: {}, pages: [], mutations: [], limitations: [] };
  const ck = (n, d) => { ev.checks.push({ name: n, ...d }); console.log("CK", n, JSON.stringify(d).slice(0, 350)); };

  // ── 1) VERSION (build-arg GIT_COMMIT equivalente) ────────────────────
  const sha = spawnSync("git", ["rev-parse", "--short", "HEAD"], { encoding: "utf-8" }).stdout?.trim() || "unknown";
  const dirty = spawnSync("git", ["diff", "--quiet", "HEAD"], { encoding: "utf-8" }).status !== 0;
  const version = opt("--version", process.env.VERSION || `${sha}${dirty ? "-dirty" : ""}`);
  fs.writeFileSync("VERSION", version + "\n");
  ck("version", { version, sha, dirty });

  // ── 2) PG16.11 desechable + esquema + migraciones + fixtures ─────────
  const port = 38600 + (process.pid % 150);
  const pgDir = path.join(os.tmpdir(), `fase2mx-${process.pid}`);
  const pg = new EmbeddedPostgres({ databaseDir: pgDir, port, user: "fase2", password: "fase2", persistent: false, initdbFlags: ["--encoding=UTF8", "--locale=C"] });
  let pgStarted = false, app = null, proxy = null, browser = null, c = null;
  try {
    await pg.initialise(); await pg.start(); pgStarted = true;
    c = new Client({ host: "127.0.0.1", port, user: "fase2", password: "fase2", database: "postgres" });
    c.on("error", () => {}); await c.connect();
    const q = async (s, p) => (await c.query(s, p)).rows;
    await c.query(fs.readFileSync(SCHEMA, "utf8"));
    await c.query("SET search_path TO public, pg_catalog");
    let applied = 0;
    for (const f of PENDING) {
      if (!(await q("SELECT 1 FROM schema_migrations WHERE id=$1", [mid(f)])).length) {
        await c.query("BEGIN");
        try {
          await c.query(fs.readFileSync(path.resolve(f), "utf8"));
          await c.query("INSERT INTO schema_migrations (id, checksum) VALUES ($1,$2) ON CONFLICT (id) DO NOTHING", [mid(f), shaHex(fs.readFileSync(path.resolve(f)))]);
          await c.query("COMMIT"); applied++;
        } catch (e) { await c.query("ROLLBACK"); throw new Error(`migration ${mid(f)}: ${e.message}`); }
      }
    }
    const ins = async (t, row) => {
      const ks = Object.keys(row);
      if (!ks.length) return c.query(`INSERT INTO ${t} DEFAULT VALUES`);
      return c.query(`INSERT INTO ${t} (${ks.join(",")}) VALUES (${ks.map((_, i) => "$" + (i + 1)).join(",")})`, Object.values(row));
    };
    await ins("bot_config", { is_active: false });
    await ins("trading_engine_controls", {});
    await ins("institutional_dca_config", { enabled: false, mode: "disabled", execution_fees_json: { exchange: "qa_synth", makerFeePct: 0, takerFeePct: 0.09 } });
    await ins("grid_isolated_configs", { id: 42, pair: "QA-SYN/USD", mode: "OFF" });
    await ins("api_config", { kraken_connected: false, revolutx_connected: false, telegram_connected: false });
    await ins("institutional_dca_cycles", { id: 7777, pair: "QA-SYN/USD", status: "completed", mode: "simulation", strategy: "QA-SYN-fixture", avg_entry_price: 50000, total_quantity: 0.002, capital_used_usd: 100, buy_count: 1, started_at: new Date("2026-12-20"), updated_at: new Date("2026-12-21") });
    await ins("portfolio_holdings", { asset: "QA-SYN", exchange: "qa_synth", quantity: 0.002, cost_basis_usd: 100, current_value_usd: 100 });
    await ins("fisco_operations", { exchange: "qa_synth", external_id: "qa-syn-fisco-1", op_type: "buy", asset: "QA-SYN", amount: 0.002, price_eur: 50000, total_eur: 100, executed_at: new Date("2026-12-20") });
    ck("db", { migrations: applied, fixtures: "QA-SYN" });

    // ── 3) Sesión QA roles ["read"] (mínimos) + rol RO ─────────────────
    const sess = await seedQaSession(c, { ttlMin: 90, roles: ["read"] });
    const SESSION_FILE = path.join(os.tmpdir(), `fase2mx-${process.pid}-session.json`);
    writeSessionFile(SESSION_FILE, sess);
    const QA_TOKEN = sess.token, QA_CSRF = sess.csrf;
    ck("session_seed", { roles: sess.roles, expiresAt: new Date(sess.expiresAtMs).toISOString(), sessionFile: SESSION_FILE });
    await c.query(`DO $$ BEGIN IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='fase2ro') THEN CREATE ROLE fase2ro LOGIN PASSWORD 'fase2ro'; END IF; END $$`);
    await c.query(`GRANT CONNECT ON DATABASE postgres TO fase2ro; GRANT USAGE ON SCHEMA public TO fase2ro; GRANT SELECT ON ALL TABLES IN SCHEMA public TO fase2ro; GRANT SELECT ON ALL SEQUENCES IN SCHEMA public TO fase2ro;`);
    const RO_URL = `postgres://fase2ro:fase2ro@127.0.0.1:${port}/postgres`;

    // ── 4) App real (build dist/index.cjs, prod, qa_readonly, netblock) ──
    const appPort = 39100 + (process.pid % 150);
    const NB = path.resolve("scripts/fase1_netblock.cjs");
    const NBFILE = path.join(os.tmpdir(), `fase2mx-nb-${process.pid}.log`);
    app = spawn(process.execPath, ["dist/index.cjs"], {
      env: { ...process.env, DATABASE_URL: RO_URL, PORT: String(appPort), HOST: "127.0.0.1",
        NODE_ENV: "production", NEXA_SAFE_PROFILE: "qa_readonly", SESSION_SECRET: "fase2mx-synthetic",
        TELEGRAM_BOT_TOKEN: "", TELEGRAM_CHAT_ID: "",
        NODE_OPTIONS: `--require ${NB}`, FASE1_NETBLOCK_FILE: NBFILE },
      cwd: process.cwd(), stdio: ["ignore", "inherit", "inherit"], detached: false });
    const base = `http://127.0.0.1:${appPort}`;
    let ok = false;
    for (let i = 0; i < 90 && !ok; i++) { try { const r = await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(3000) }); ok = r.ok; } catch {} if (!ok) await sleep(2000); }
    const health = ok ? await (await fetch(`${base}/api/health`)).json() : null;
    ck("app_boot", { healthy: ok, profile: health?.profile, build: health?.build, env: health?.env });
    assert.equal(health?.build?.endsWith(version), true, `/api/health build debe terminar en ${version}`);

    // ── 5) Preflight API sin sesión: 401 directo ───────────────────────
    const unauth = [];
    for (const p of ["/api/institutional-dca/cycles", "/api/environment", "/api/grid-isolated/config"]) {
      const r = await fetch(base + p, { signal: AbortSignal.timeout(10000) });
      unauth.push({ p, s: r.status });
    }
    ck("unauth_api", unauth);
    assert.ok(unauth.every(u => u.s === 401), "API sin sesión debe ser 401");

    // ── 6) Proxy qa_stg_access (la sesión llega SOLO por aquí) ─────────
    proxy = spawn(process.execPath, [path.resolve("scripts/qa_stg_access.cjs"),
      "--upstream", base, "--session-file", SESSION_FILE, "--listen", String(PROXY_PORT)],
      { stdio: ["ignore", "inherit", "inherit"], detached: false });
    const proxyBase = `http://127.0.0.1:${PROXY_PORT}`;
    await sleep(1500);
    const st = await (await fetch(proxyBase + "/__qa_access_status")).json().catch(() => null);
    ck("proxy", { status: st?.session?.seeded, valid: st?.session?.validNow });
    assert.equal(st?.session?.validNow, true, "proxy debe tener sesión válida");

    // ── 7) Chrome limpio (puppeteer-core solo lanza/observa) ───────────
    browser = await puppeteer.launch({ executablePath: CHROME, headless: true,
      args: ["--no-first-run", "--no-default-browser-check", "--disable-extensions", "--window-size=1400,900"] });
    const apiLog = {}; // path -> {status:count}
    const clientErrors = []; // crashes JS del bundle (error boundary los oculta)
    let currentRoute = "boot";
    const page = await browser.newPage();
    await page.setViewport({ width: 1400, height: 900 });
    page.on("pageerror", e => clientErrors.push({ route: currentRoute, pageerror: String(e && e.message || e).slice(0, 500) }));
    page.on("console", m => { // React loguea el error capturado por el boundary
      if (m.type() === "error") clientErrors.push({ route: currentRoute, console: m.text().slice(0, 400) });
    });
    page.on("response", r => {
      try {
        const u = new URL(r.url());
        if (u.pathname.startsWith("/api/")) {
          const k = u.pathname;
          (apiLog[k] = apiLog[k] || {})[r.status()] = (apiLog[k]?.[r.status()] || 0) + 1;
        }
      } catch {}
    });
    const shot = async name => { const f = path.join(EVID_DIR, `browser_matrix_${name}.png`); await page.screenshot({ path: f }); return path.basename(f); };
    const shotPage = async (pg2, name) => { const f = path.join(EVID_DIR, `browser_matrix_${name}.png`); await pg2.screenshot({ path: f }); return path.basename(f); };
    const gotoSettle = async url => { await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30000 }); await sleep(3500); };

    // 7a) Sin sesión (contra la app DIRECTA — sin proxy/inyección): gate
    await gotoSettle(base + "/");
    const gate = await page.evaluate(() => document.body.innerText);
    const hasPairing = /Vincular este dispositivo/i.test(gate);
    ck("unauth_ui", { hasPairingUI: hasPairing });
    assert.ok(hasPairing, "UI sin sesión debe mostrar el gate de vinculación");
    ev.pages.push({ page: "unauth_gate", shot: await shot("00_gate") });

    // 7b) Con sesión vía proxy: carga + 2 reloads + menú real
    await gotoSettle(proxyBase + "/");
    for (let i = 0; i < 2; i++) { await page.reload({ waitUntil: "domcontentloaded", timeout: 30000 }); await sleep(2500); }
    const homeText = await page.evaluate(() => document.body.innerText);
    const bannerOk = /STAGING/i.test(homeText) && /SOLO LECTURA|LECTURA/i.test(homeText);
    ck("home_session", { banner: bannerOk, gateAbsent: !/Vincular este dispositivo/i.test(homeText) });
    ev.pages.push({ page: "home", shot: await shot("01_home"), banner: bannerOk });

    // Descubrir enlaces REALES del menú renderizado (ground truth — algunos
    // labels del menú apuntan a rutas inexistentes → se documentan como 404).
    const links = await page.$$eval("a[href]", as => [...new Set(as.map(a => a.getAttribute("href")))]
      .filter(h => h && h.startsWith("/") && !h.startsWith("/api") && !h.includes("#")));
    ck("menu_links", { found: links });
    const navSet = [...new Set(["/", ...links])];
    const navPages = [];
    for (const route of navSet) {
      let navErr = null, clicked = false;
      currentRoute = route;
      try {
        const sel = `a[href="${route}"]`;
        if (await page.$(sel)) { await page.click(sel); clicked = true; await sleep(3000); }
        else await gotoSettle(proxyBase + route);
      } catch (e) { navErr = String(e.message || e).slice(0, 200); }
      const text = await page.evaluate(() => document.body.innerText).catch(() => "");
      const is404 = /404 Page Not Found/i.test(text);
      const banner = /STAGING/i.test(text) && /LECTURA/i.test(text);
      const shotName = `nav_${(route === "/" ? "root" : route.slice(1)).replace(/[^\w-]/g, "_")}`;
      const rec = { route, clicked, is404, banner, navErr, shot: await shot(shotName) };
      if (!banner && !is404) { // error boundary activo: textContent expone <details> cerrado
        rec.bodySnippet = await page.evaluate(() => document.body.textContent || "").catch(() => "").then(t => t.slice(0, 1500));
      }
      navPages.push(rec); ev.pages.push(rec);
      ck("nav", { route, clicked, is404, banner });
    }
    const missing = EXPECTED_ROUTES.filter(r => !navSet.includes(r));
    const notFoundLinks = navPages.filter(p => p.is404).map(p => p.route);
    ck("menu_summary", { missingExpected: missing, routes404: notFoundLinks });

    // 7c) Mutaciones → 403 (fetch directo con sesión — mismo camino del bundle)
    for (const [m, p, body] of [
      ["POST", "/api/config", "{}"], ["PUT", "/api/institutional-dca/config", "{}"],
      ["DELETE", "/api/spot/intents/1", null], ["POST", "/api/backups/create", '{"type":"database"}'],
      ["POST", "/api/v2/auth/pair/redeem", "{}"],
    ]) {
      const r = await fetch(base + p, { method: m, headers: { Authorization: `Bearer ${QA_TOKEN}`, "x-csrf-token": QA_CSRF, "Content-Type": "application/json" }, body, signal: AbortSignal.timeout(10000) });
      ev.mutations.push({ m, p, s: r.status });
      assert.equal(r.status, 403, `${m} ${p} debe ser 403 en qa_readonly`);
    }
    ck("mutations", { all403: ev.mutations.every(m => m.s === 403), n: ev.mutations.length });

    // 7d) GET con rol read sobre todas las rutas (inventario por endpoint)
    //     + barrido de rutas admin (deben ser 403 con roles=["read"]).
    const sweep = await sweepAdminRoutes(proxyBase, QA_TOKEN);
    ck("admin_sweep", { checked: sweep.checked, violations: sweep.violations.length });
    assert.equal(sweep.violations.length, 0, "rutas admin accesibles con read");

    // 7e) Expiración REAL: sesión corta (+25 s) → gate + 401 + sin inyección.
    //     Página NUEVA (sessionStorage vacío = cliente nuevo): la única sesión
    //     que llega es la inyectada por el proxy desde session-file.
    const sess2 = await seedQaSession(c, { deviceId: "qa-web-readonly-device", ttlMin: 25 / 60, roles: ["read"] });
    proxy.kill(); await sleep(500);
    const SESSION_FILE2 = path.join(os.tmpdir(), `fase2mx-${process.pid}-session2.json`);
    writeSessionFile(SESSION_FILE2, sess2);
    proxy = spawn(process.execPath, [path.resolve("scripts/qa_stg_access.cjs"),
      "--upstream", base, "--session-file", SESSION_FILE2, "--listen", String(PROXY_PORT)],
      { stdio: ["ignore", "inherit", "inherit"], detached: false });
    await sleep(1500);
    // Contexto de navegador AISLADO: sessionStorage NO compartido con `page`
    // (newPage() en el mismo contexto comparte la partición de sessionStorage
    // por origen — page2 heredaba la sesión de 90 min y tapaba la caducidad).
    const ctx2 = await browser.createBrowserContext();
    const page2 = await ctx2.newPage();
    await page2.setViewport({ width: 1400, height: 900 });
    const p2Log = [];
    page2.on("response", r => { try { const u = new URL(r.url()); if (u.pathname.startsWith("/api/")) p2Log.push(`${r.status()} ${r.request().method()} ${u.pathname}`); } catch {} });
    await page2.goto(proxyBase + "/", { waitUntil: "domcontentloaded", timeout: 30000 });
    await sleep(3500); // inyección siembra la sesión corta; app arranca
    const sText = await page2.evaluate(() => document.body.innerText);
    const authed = !/Vincular este dispositivo/i.test(sText);
    ck("short_session_loaded", { authed });
    // esperar a que expire de verdad (expiresAt del fichero + margen)
    await sleep(Math.max(0, sess2.expiresAtMs - Date.now() + 4000));
    const r401 = await fetch(base + "/api/institutional-dca/cycles", { headers: { Authorization: `Bearer ${sess2.token}` }, signal: AbortSignal.timeout(10000) });
    const st2 = await (await fetch(proxyBase + "/__qa_access_status")).json().catch(() => null);
    await page2.reload({ waitUntil: "domcontentloaded", timeout: 30000 });
    // Poll: AuthGate → ensureAuthV2Session → POST challenge (403 safe) →
    // clearAuthV2Session → gate. Puede tardar unos segundos tras el mount.
    let gateAfter = false, gateText = "";
    for (let i = 0; i < 20 && !gateAfter; i++) {
      await sleep(1000);
      gateText = await page2.evaluate(() => document.body.innerText).catch(() => "");
      gateAfter = /Vincular este dispositivo/i.test(gateText);
    }
    // Observación (lectura): qué sesión quedó en storage y qué pidió la página
    const stored = await page2.evaluate(() => { try { const s = JSON.parse(sessionStorage.getItem("nexa.authv2.session") || "null"); return s ? { expiresAt: s.expiresAt, roles: s.roles, token: s.token ? "[PRESENT]" : null } : null; } catch { return "parse-error"; } }).catch(() => "eval-error");
    ck("expired_session", { api_401: r401.status === 401, proxyStoppedSeeding: st2?.session?.validNow === false, gateAfter, storedSession: stored, p2ApiLog: p2Log.slice(-25), pageSnippet: gateText.slice(0, 300) });
    assert.equal(r401.status, 401, "token expirado → 401");
    assert.equal(st2?.session?.validNow, false, "proxy debe dejar de inyectar tras expiresAt");
    assert.ok(gateAfter, "UI debe volver al gate tras expiración real");
    ev.pages.push({ page: "expired_gate", shot: await shotPage(page2, "90_expired") });
    await page2.close().catch(() => {});

    // 7f) Revocación: sesión larga → revoke → 401
    const sess3 = await seedQaSession(c, { deviceId: "qa-web-readonly-device", ttlMin: 85, roles: ["read"] });
    const SESSION_FILE3 = path.join(os.tmpdir(), `fase2mx-${process.pid}-session3.json`);
    writeSessionFile(SESSION_FILE3, sess3);
    const rOk = await fetch(base + "/api/institutional-dca/cycles", { headers: { Authorization: `Bearer ${sess3.token}` }, signal: AbortSignal.timeout(10000) });
    const rev = await revokeQaSession(c, SESSION_FILE3);
    const rRev = await fetch(base + "/api/institutional-dca/cycles", { headers: { Authorization: `Bearer ${sess3.token}` }, signal: AbortSignal.timeout(10000) });
    ck("revoke", { before: rOk.status, revoked: rev.revoked, after: rRev.status });
    assert.equal(rOk.status, 200); assert.equal(rRev.status, 401);

    // ── 8) Netblock: cero intentos de venue en perfil seguro ───────────
    await sleep(500);
    let venue = 0;
    try { venue = fs.readFileSync(NBFILE, "utf8").split("\n").filter(l => /venue|kraken|revolutx|exchange/i.test(l)).length; } catch {}
    ck("netblock_venue_attempts", { venue_attempts: venue });

    // ── 9) Inventario /api/*: listar TODOS los 4xx/5xx por endpoint ────
    ev.apiInventory = Object.fromEntries(Object.entries(apiLog).sort(([a], [b]) => a.localeCompare(b)));
    const bad = Object.entries(ev.apiInventory).filter(([p, m]) => Object.keys(m).some(s => +s >= 400));
    ev.nonOkEndpoints = bad;
    ck("api_inventory", { endpoints: Object.keys(ev.apiInventory).length, nonOk: bad.length });
    ev.clientErrors = clientErrors;
    ck("client_errors", { pageerrors: clientErrors.length });

    ev.result = "PASS";
  } catch (e) {
    ev.result = "FAIL"; ev.error = String(e && e.stack || e).slice(0, 2000);
    console.error("MATRIX FAIL:", e.message);
  } finally {
    try { browser && (await browser.close()); } catch {}
    try { proxy && proxy.kill(); } catch {}
    try { app && app.kill(); } catch {}
    try { c && (await c.end()); } catch {}
    if (pgStarted) { try { await pg.stop(); } catch {} }
    try { fs.rmSync(pgDir, { recursive: true, force: true }); } catch {}
    fs.mkdirSync(EVID_DIR, { recursive: true });
    fs.writeFileSync(EVID, JSON.stringify(ev, null, 2));
    // Anti-filtrado: ningún token hex en la evidencia
    const dump = fs.readFileSync(EVID, "utf8");
    const leaks = dump.match(/[a-f0-9]{64}|[a-f0-9]{32}(?![0-9a-f]*sha)/g)?.filter(h => !/deadbeef/i.test(h));
    if (leaks?.length) console.error("WARN: posibles secretos en evidencia:", leaks.length);
    console.log("MATRIX", ev.result, "→", EVID);
    process.exitCode = ev.result === "PASS" ? 0 : 1;
  }
}
main();
