#!/usr/bin/env node
// Vista QA local reproducible (orden 8013600848 §E1): mismo runtime
// certificado (dist/index.cjs, NODE_ENV=production, perfil qa_readonly) sobre
// una copia sintética de datos en PG16 embebido, sin VPS ni credenciales.
//
//   node scripts/qa_local_view.cjs start [--port N] [--rebuild] [--ttl-min X] [--renew-min Y]
//   node scripts/qa_local_view.cjs stop | status | renew
//
// El comando `start` devuelve en <60 s: lanza un supervisor detached
// (modo `_run`) que monta PG16 embebido, construye la copia sintética
// (fase2_synthetic_db_build.buildSyntheticDb), siembra la sesión QA
// roles:["read"], arranca la app (NODE_OPTIONS=fase1_netblock) y el proxy
// de acceso (qa_stg_access --session-file), y renueva la sesión cada
// ~20 min. Tokens NUNCA en argv/URL/logs/state.json — solo session.json
// (modo 600 + icacls) leído por el proxy.
"use strict";
const fs = require("fs");
const path = require("path");
const os = require("os");
const net = require("net");
const http = require("http");
const crypto = require("crypto");
const { spawn, spawnSync, execFileSync } = require("child_process");

const REPO = path.resolve(__dirname, "..");
const PG16_MODULES = process.env.FASE1_PG16_MODULES || path.resolve(os.homedir(), "fase1-pg16", "node_modules");
const STATE_DIR = path.join(process.env.LOCALAPPDATA || os.tmpdir(), "nexa-qa-local");
const STATE_FILE = path.join(STATE_DIR, "state.json");
const SESSION_FILE = path.join(STATE_DIR, "session.json");
const SPAWN_FILE = path.join(STATE_DIR, "spawn.json");
const RENEW_FLAG = path.join(STATE_DIR, "renew.flag");
const LOGS = path.join(STATE_DIR, "logs");
const PGDATA = path.join(STATE_DIR, "pgdata");

const { buildSyntheticDb } = require("./fase2_synthetic_db_build.cjs");
const { seedQaSession, revokeQaSession, writeSessionFile } = require("./fase2_qa_session_seed.cjs");

const sleep = ms => new Promise(r => setTimeout(r, ms));
const readJson = f => JSON.parse(fs.readFileSync(f, "utf8"));
const tryReadJson = f => { try { return readJson(f); } catch { return null; } };
const pidAlive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };

function loadPgClient() {
  try { return require("pg").Client; } catch {}
  return require(path.join(PG16_MODULES, "pg")).Client;
}

/** Puerto TCP libre en 127.0.0.1; con base >0 prueba base..base+max sin tocar ocupados. */
async function findPort(base = 0, max = 30) {
  for (let i = 0; i <= max; i++) {
    const p = await new Promise(res => {
      const s = net.createServer();
      s.once("error", () => res(null));
      s.listen(base ? base + i : 0, "127.0.0.1", () => { const a = s.address().port; s.close(() => res(a)); });
    });
    if (p) return p;
  }
  return null;
}

/** true si el puerto NO tiene listener en 127.0.0.1. */
const portFree = p => new Promise(res => {
  const s = net.createServer();
  s.once("error", () => res(false));
  s.listen(p, "127.0.0.1", () => s.close(() => res(true)));
});

const httpJson = (url, ms = 4000) => new Promise((res, rej) => {
  const r = http.get(url, { timeout: ms }, q => {
    let b = ""; q.on("data", c => b += c); q.on("end", () => { try { res(JSON.parse(b)); } catch { res(null); } });
  });
  r.on("timeout", () => r.destroy(new Error("timeout")));
  r.on("error", rej);
});

function killTree(pid) {
  if (!pid) return;
  if (process.platform === "win32") {
    try { execFileSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore" }); } catch {}
  } else {
    try { process.kill(pid, "SIGKILL"); } catch {}
  }
}

function countEgress() {
  try {
    const lines = fs.readFileSync(path.join(LOGS, "netblock.log"), "utf8").split("\n")
      .filter(l => l.trim() && !l.includes("armed netblock"));
    return { egressAttempts: lines.length, samples: lines.slice(0, 5) };
  } catch { return { egressAttempts: 0, samples: [] }; }
}

function currentSha() {
  const sha = execFileSync("git", ["rev-parse", "--short=8", "HEAD"], { cwd: REPO }).toString().trim();
  const dirty = execFileSync("git", ["status", "--porcelain", "--", "server", "client", "script", "shared", "scripts"], { cwd: REPO }).toString().trim();
  return dirty ? `${sha}-dirty` : sha;
}

function ensureBuild(rebuild) {
  const need = rebuild || !fs.existsSync(path.join(REPO, "dist", "index.cjs")) || !fs.existsSync(path.join(REPO, "dist", "public"));
  if (!need) return false;
  console.log("[qa-local] build necesario — tsx script/build.ts (equivalente a npm run build; puede tardar)…");
  const tsx = path.join(REPO, "node_modules", "tsx", "dist", "cli.mjs");
  const r = spawnSync(process.execPath, [tsx, "script/build.ts"], { cwd: REPO, stdio: "inherit" });
  if (r.status !== 0) throw new Error("build falló");
  return true;
}

// ---------------------------------------------------------------- start
async function cmdStart(args) {
  const opt = (n, d) => { const i = args.indexOf(n); return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : d; };
  const st = tryReadJson(STATE_FILE);
  if (st && st.ready && pidAlive(st.supervisorPid)) {
    console.log(`[qa-local] ya en marcha: http://127.0.0.1:${st.userPort} (sha=${st.sha}, renewals=${st.renewals || 0})`);
    return;
  }
  if (st) await doStop(true); // restos de una ejecución anterior
  fs.mkdirSync(LOGS, { recursive: true });

  ensureBuild(args.includes("--rebuild"));
  const sha = currentSha();
  // VERSION: mismo mecanismo que el Dockerfile (ARG GIT_COMMIT → VERSION);
  // environment.getGitCommit() lo lee antes que git. Fichero gitignored.
  fs.writeFileSync(path.join(REPO, "VERSION"), sha + "\n");

  const wantPort = parseInt(opt("--port", "3020"), 10);
  const userPort = await findPort(wantPort, 10); // 3020 ocupado → 3021…3030 sin tocar al ocupante
  if (!userPort) throw new Error(`ningún puerto libre en ${wantPort}..${wantPort + 10}`);
  fs.writeFileSync(SPAWN_FILE, JSON.stringify({
    userPort, sha,
    ttlMin: parseFloat(opt("--ttl-min", "60")),
    renewMin: parseFloat(opt("--renew-min", "20")),
  }, null, 2));

  const supLog = fs.openSync(path.join(LOGS, "supervisor.log"), "a");
  const sup = spawn(process.execPath, [__filename, "_run"], {
    cwd: REPO, detached: true, stdio: ["ignore", supLog, supLog],
  });
  sup.unref();

  const t0 = Date.now();
  while (Date.now() - t0 < 55000) {
    await sleep(700);
    const s = tryReadJson(STATE_FILE);
    if (s && s.ready) {
      console.log(`[qa-local] LISTO en ${((Date.now() - t0) / 1000).toFixed(0)}s`);
      console.log(`  URL        http://127.0.0.1:${s.userPort}`);
      console.log(`  build      ${s.sha}`);
      console.log(`  env        LOCAL/QA · profile qa_readonly · SOLO LECTURA`);
      console.log(`  logs       ${LOGS}`);
      console.log(`  parar con: node scripts/qa_local_view.cjs stop  (o scripts\\qa_local_view.cmd stop)`);
      return;
    }
    if (!pidAlive(sup.pid)) break;
  }
  let tail = "";
  try { tail = fs.readFileSync(path.join(LOGS, "supervisor.log"), "utf8").split("\n").slice(-8).join("\n"); } catch {}
  throw new Error("el supervisor no llegó a ready en 55s\n" + tail);
}

// ------------------------------------------------- supervisor (_run)
async function runSupervisor() {
  const spec = readJson(SPAWN_FILE);
  const st0 = { supervisorPid: process.pid, sha: spec.sha, userPort: spec.userPort, startedAt: new Date().toISOString(), ready: false };
  const save = extra => fs.writeFileSync(STATE_FILE, JSON.stringify({ ...tryReadJson(STATE_FILE), ...st0, ...extra }, null, 2));
  save({ phase: "pg-boot" });

  let pg = null; const kids = [];
  const shutdown = async () => {
    for (const k of kids) killTree(k.pid);
    if (pg) { try { await pg.stop(); } catch {} }
    process.exit(0);
  };
  process.on("SIGTERM", shutdown); process.on("SIGINT", shutdown);

  try {
    // 1) PG16 embebido (mismo mecanismo que fase2_synthetic_db_build --local).
    const pgPort = await findPort(38400, 200);
    const _EPM = require(path.join(PG16_MODULES, "embedded-postgres", "dist", "index.js"));
    const EmbeddedPostgres = _EPM.default || _EPM;
    const pgPw = crypto.randomBytes(12).toString("hex");
    pg = new EmbeddedPostgres({ databaseDir: PGDATA, port: pgPort, user: "nexa", password: pgPw, persistent: false, initdbFlags: ["--encoding=UTF8", "--locale=C"] });
    await pg.initialise(); await pg.start();
    const ownerUrl = `postgres://nexa:${pgPw}@127.0.0.1:${pgPort}/postgres`;
    save({ phase: "synth-build", pgPort });

    // 2) Copia sintética + rol RO + sesión QA roles:["read"] (sin duplicar lógica).
    const roPw = crypto.randomBytes(8).toString("hex");
    const r = await buildSyntheticDb({
      dbUrl: ownerUrl, outFile: path.join(LOGS, "synth_build.json"),
      sessionOut: SESSION_FILE, roName: "nexa_qa_ro", roPw, ttlMin: spec.ttlMin,
    });
    if (!r.ok) throw new Error("buildSyntheticDb FAIL — ver " + path.join(LOGS, "synth_build.json"));
    save({ phase: "app-boot" });

    // 3) App real certificada: perfil seguro + netblock + LOCAL/QA.
    const appPort = await findPort(39200, 200);
    const appLog = fs.openSync(path.join(LOGS, "app.log"), "a");
    const app = spawn(process.execPath, [path.join(REPO, "dist", "index.cjs")], {
      cwd: REPO, detached: true, stdio: ["ignore", appLog, appLog],
      env: {
        ...process.env,
        NODE_ENV: "production", NEXA_SAFE_PROFILE: "qa_readonly",
        HOST: "127.0.0.1", PORT: String(appPort),
        DATABASE_URL: r.roUrl, SESSION_SECRET: crypto.randomBytes(32).toString("hex"),
        NEXA_ENV_LABEL: "LOCAL/QA",
        NODE_OPTIONS: `--require ${path.join(REPO, "scripts", "fase1_netblock.cjs")}`,
        FASE1_NETBLOCK_FILE: path.join(LOGS, "netblock.log"),
        TELEGRAM_BOT_TOKEN: "", TELEGRAM_CHAT_ID: "", VPS_PANEL_URL: "",
      },
    });
    app.unref(); kids.push(app);

    // 4) Proxy de acceso (inyección de sesión por fichero, recarga por mtime).
    const pxLog = fs.openSync(path.join(LOGS, "proxy.log"), "a");
    const px = spawn(process.execPath, [path.join(REPO, "scripts", "qa_stg_access.cjs"),
      "--upstream", `http://127.0.0.1:${appPort}`, "--session-file", SESSION_FILE, "--listen", String(spec.userPort)], {
      cwd: REPO, detached: true, stdio: ["ignore", pxLog, pxLog],
    });
    px.unref(); kids.push(px);
    save({ phase: "health-wait", appPort, appPid: app.pid, proxyPid: px.pid });

    // 5) Health hasta ok (máx ~40s; PG+fixtures ya listos).
    let health = null;
    for (let i = 0; i < 60 && !health; i++) {
      await sleep(1000);
      try { health = await httpJson(`http://127.0.0.1:${appPort}/api/health`); } catch {}
    }
    if (!health) throw new Error("app no respondió /api/health en 60s — ver logs/app.log");
    save({ phase: "ready", ready: true, appPort, health: { profile: health.profile, env: health.env, build: health.build } });

    // 6) Bucle de renovación: ~renewMin o bajo demanda (renew.flag).
    let nextRenew = Date.now() + spec.renewMin * 60e3;
    const renew = async () => {
      const C = loadPgClient(); const c = new C({ connectionString: ownerUrl });
      c.on("error", () => {});
      await c.connect();
      try {
        await revokeQaSession(c, SESSION_FILE).catch(() => {});
        const sess = await seedQaSession(c, { ttlMin: spec.ttlMin, roles: ["read"] });
        writeSessionFile(SESSION_FILE, sess);
        const s = tryReadJson(STATE_FILE) || {};
        save({ renewals: (s.renewals || 0) + 1, lastRenewAt: new Date().toISOString() });
      } finally { await c.end().catch(() => {}); }
    };
    // eslint-disable-next-line no-constant-condition
    while (true) {
      await sleep(2000);
      const want = fs.existsSync(RENEW_FLAG);
      if (want || Date.now() >= nextRenew) {
        try { await renew(); } catch (e) { console.error("renew:", e.message); }
        if (want) { try { fs.rmSync(RENEW_FLAG); } catch {} }
        nextRenew = Date.now() + spec.renewMin * 60e3;
      }
      if (!pidAlive(app.pid)) { save({ ready: false, appDead: true }); }
    }
  } catch (e) {
    save({ phase: "failed", error: String(e.message || e).slice(0, 300) });
    console.error("supervisor FAIL:", e.message);
    await shutdown();
  }
}

// ----------------------------------------------------------------- stop
async function doStop(silent) {
  const st = tryReadJson(STATE_FILE);
  if (!st) { if (!silent) console.log("[qa-local] no hay estado"); return; }
  for (const pid of [st.appPid, st.proxyPid, st.supervisorPid]) killTree(pid);
  await sleep(1500);
  for (const pid of [st.appPid, st.proxyPid, st.supervisorPid]) if (pidAlive(pid)) killTree(pid);
  // postgres.exe es hijo del supervisor (árbol taskkill); si sobrevive, el
  // datadir no se podrá borrar y lo detectamos abajo.
  await sleep(1000);
  let dataOk = true;
  try { fs.rmSync(PGDATA, { recursive: true, force: true }); } catch { dataOk = false; }
  try { fs.rmSync(SESSION_FILE, { force: true }); } catch { dataOk = false; }
  try { fs.rmSync(RENEW_FLAG, { force: true }); fs.rmSync(SPAWN_FILE, { force: true }); } catch {}
  const leftovers = [];
  for (const [n, p] of [["app", st.appPort], ["proxy", st.userPort], ["pg", st.pgPort]]) {
    if (p && !(await portFree(p))) leftovers.push(`${n}:${p}`);
  }
  fs.writeFileSync(STATE_FILE, JSON.stringify({ ...st, ready: false, running: false, stoppedAt: new Date().toISOString(), leftovers }, null, 2));
  if (!silent) {
    if (leftovers.length || !dataOk) {
      console.log(`[qa-local] stop con restos: listeners=${leftovers.join(",") || "ninguno"} datadirBorrado=${dataOk}`);
      process.exitCode = 1;
    } else console.log("[qa-local] parado — 0 procesos/listeners propios, datadir y session.json borrados");
  }
}

// --------------------------------------------------------------- status
async function cmdStatus() {
  const st = tryReadJson(STATE_FILE);
  if (!st) { console.log("[qa-local] sin estado (nunca arrancado o stop limpio)"); return; }
  const alive = { supervisor: pidAlive(st.supervisorPid), app: pidAlive(st.appPid), proxy: pidAlive(st.proxyPid) };
  let health = null;
  if (alive.app) { try { health = await httpJson(`http://127.0.0.1:${st.appPort}/api/health`); } catch {} }
  const eg = countEgress();
  console.log(JSON.stringify({
    running: !!(st.ready && alive.supervisor),
    url: st.userPort ? `http://127.0.0.1:${st.userPort}` : null,
    sha: st.sha, phase: st.phase, renewals: st.renewals || 0, lastRenewAt: st.lastRenewAt || null,
    pids: alive, health, egressAttempts: st.ready ? eg.egressAttempts : undefined,
    logs: LOGS,
  }, null, 2));
}

// ---------------------------------------------------------------- renew
async function cmdRenew() {
  const st = tryReadJson(STATE_FILE);
  if (!st || !st.ready || !pidAlive(st.supervisorPid)) { console.error("[qa-local] no está en marcha"); process.exitCode = 1; return; }
  fs.writeFileSync(RENEW_FLAG, String(Date.now()));
  for (let i = 0; i < 40; i++) {
    await sleep(500);
    if (!fs.existsSync(RENEW_FLAG)) {
      const j = tryReadJson(SESSION_FILE);
      console.log(`[qa-local] sesión renovada — nueva expira ${j ? new Date(j.expiresAt).toISOString() : "?"} (roles=${JSON.stringify(j && j.roles)})`);
      return;
    }
  }
  console.error("[qa-local] renovación no consumida por el supervisor"); process.exitCode = 1;
}

async function main() {
  const [cmd, ...args] = process.argv.slice(2);
  switch (cmd) {
    case "start": await cmdStart(args); break;
    case "stop": await doStop(false); break;
    case "status": await cmdStatus(); break;
    case "renew": await cmdRenew(); break;
    case "_run": await runSupervisor(); break;
    default:
      console.log("uso: qa_local_view.cjs start [--port N] [--rebuild] [--ttl-min X] [--renew-min Y] | stop | status | renew");
      process.exitCode = cmd ? 1 : 0;
  }
}

if (require.main === module) main().catch(e => { console.error("[qa-local] ERROR:", e.message); process.exit(1); });
