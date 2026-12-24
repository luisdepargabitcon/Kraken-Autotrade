#!/usr/bin/env node
// Semilla/revocación de la sesión QA web para la ventana :3020
// (orden 7995319023 §5b). Se ejecuta con el rol OWNER de la COPIA
// desechable — nunca con el rol RO del candidato.
//
//   node scripts/fase2_qa_session_seed.cjs --db postgres://... \
//        [--out /run/nexa-qa/session.json] [--ttl-min 85] \
//        [--device-id qa-web-readonly-device]
//   node scripts/fase2_qa_session_seed.cjs --db postgres://... --revoke \
//        --session-file /run/nexa-qa/session.json
//   node scripts/fase2_qa_session_seed.cjs --sweep --app http://127.0.0.1:3020 \
//        --session-file /run/nexa-qa/session.json
//
// - Token = crypto.randomBytes(32).hex; CSRF = randomBytes(16).hex. Solo los
//   HASHES van a la DB; el token solo se escribe en el session.json (modo 600).
// - Roles MÍNIMOS = ["read"]: GET/HEAD pasan en permisos <res>:control/read
//   (hasPermission), las rutas "admin" quedan 403 y toda mutación triple-
//   bloqueada (safeProfileMethodGuard + CSRF + rol PG RO).
// - --revoke: UPDATE nexa_auth_sessions SET revoked_at=now() por token_hash
//   (leído del session-file). Con el rol OWNER de la copia.
// - --sweep: barrido GET de TODAS las rutas admin de AUTHV2_ROUTE_POLICY con
//   el token sembrado → cada una debe responder 403 (nunca 200). Demuestra
//   que "read" no alcanza credenciales/carpetas/diagnósticos.
"use strict";
const fs = require("fs");
const path = require("path");
const os = require("os");
const crypto = require("crypto");

const PG16_MODULES = process.env.FASE1_PG16_MODULES || path.resolve(os.homedir(), "fase1-pg16", "node_modules");
function loadClient() {
  try { return require("pg").Client; } catch { return require(path.join(PG16_MODULES, "pg")).Client; }
}
const shaHex = s => crypto.createHash("sha256").update(s).digest("hex");

const DEFAULT_DEVICE_ID = "qa-web-readonly-device";

/**
 * Siembra device+sesión QA en una DB (cliente pg ya conectado, rol OWNER de
 * la copia). Devuelve {deviceId, token, csrf, expiresAtMs, roles}. El token
 * nunca va a la DB en claro — solo sha256.
 */
async function seedQaSession(client, opts = {}) {
  const deviceId = opts.deviceId || DEFAULT_DEVICE_ID;
  const ttlMs = (opts.ttlMin ?? 85) * 60 * 1000;
  const roles = opts.roles || ["read"];
  const token = crypto.randomBytes(32).toString("hex");
  const csrf = crypto.randomBytes(16).toString("hex");
  const expiresAtMs = Date.now() + ttlMs;
  await client.query(
    `INSERT INTO nexa_auth_devices (device_id, public_key_spki_b64, roles, paired_at, label, platform)
     VALUES ($1,$2,$3::jsonb,now(),'qa-web-readonly','browser')
     ON CONFLICT (device_id) DO UPDATE SET roles=EXCLUDED.roles, revoked_at=NULL, updated_at=now()`,
    [deviceId, Buffer.from(crypto.randomBytes(32)).toString("base64"), JSON.stringify(roles)]);
  await client.query(
    `INSERT INTO nexa_auth_sessions (token_hash, device_id, roles, csrf_hash, created_at, expires_at)
     VALUES ($1,$2,$3::jsonb,$4,now(),$5)`,
    [shaHex(token), deviceId, JSON.stringify(roles), shaHex(csrf), new Date(expiresAtMs)]);
  return { deviceId, token, csrf, expiresAtMs, roles };
}

/** Escribe session.json con modo 600 (token solo aquí — nunca en logs/argv). */
function writeSessionFile(file, sess) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({
    token: sess.token, csrf: sess.csrf, expiresAt: sess.expiresAtMs, roles: sess.roles,
  }) + "\n", { mode: 0o600 });
  try { fs.chmodSync(file, 0o600); } catch { /* windows: best-effort */ }
  if (process.platform === "win32") {
    // NTFS: quita herencia y deja solo al usuario actual (best-effort).
    try {
      require("child_process").execFileSync("icacls", [file, "/inheritance:r", "/grant:r", `${process.env.USERNAME || process.env.USER}:F`], { stdio: "ignore" });
    } catch { /* best-effort */ }
  }
}

/** Revoca la sesión indicada por session-file (rol OWNER de la copia). */
async function revokeQaSession(client, sessionFile) {
  const j = JSON.parse(fs.readFileSync(sessionFile, "utf8"));
  const th = shaHex(j.token);
  const r = await client.query(
    `UPDATE nexa_auth_sessions SET revoked_at=now() WHERE token_hash=$1 AND revoked_at IS NULL`, [th]);
  return { revoked: r.rowCount, tokenHash: th.slice(0, 12) + "…" };
}

/**
 * Barrido GET de las rutas admin de AUTHV2_ROUTE_POLICY con la sesión
 * sembrada: cada una DEBE responder 403 (hasPermission("read") no concede
 * admin). Devuelve {checked, violations:[{path,status}]}.
 */
async function sweepAdminRoutes(appBase, token) {
  // Extrae (method?, path, permission) del policy .ts por regex (node puro —
  // sin tsx). En el fichero cada entrada lista method?, path, permission en
  // ese orden — patrón estable y verificado contra el repo.
  const src = fs.readFileSync(path.resolve("server/services/authV2/authV2Policy.ts"), "utf8");
  const entries = [...src.matchAll(/\{\s*(?:method:\s*"([^"]+)"\s*,\s*)?path:\s*"([^"]+)"\s*,\s*permission:\s*"([^"]+)"/g)]
    .map(m => ({ method: m[1] || null, path: m[2], perm: m[3] }));
  if (!entries.length) throw new Error("no policy entries extracted — policy file shape changed?");
  const adminPaths = [...new Set(entries.filter(e => e.perm === "admin").map(e => e.path))];
  // Permiso EFECTIVO para un GET: primera entrada (en orden de policy) del
  // mismo path que aplique a GET (method null = todos). Si la primera es un
  // GET con permiso menor (*:control), "read" la cubre legítimamente —
  // la violación solo es real si el permiso efectivo es "admin" y da ≠403.
  const effectiveGetPerm = p => (entries.find(e => e.path === p && (!e.method || e.method === "GET"))?.perm) || "admin";
  const results = [];
  for (const p of adminPaths) {
    // Path params ":id" → valor ficticio para alcanzar la policy.
    const url = appBase.replace(/\/$/, "") + p.replace(/:[^/]+/g, "1");
    try {
      const r = await fetch(url, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10000) });
      results.push({ path: p, effectiveGetPerm: effectiveGetPerm(p), status: r.status });
    } catch (e) {
      results.push({ path: p, effectiveGetPerm: effectiveGetPerm(p), status: -1, error: String(e && e.message || e) });
    }
  }
  // Violación = permiso efectivo GET "admin" pero respuesta ≠403. Las rutas
  // cuyo GET tiene permiso menor declarado (*:control) quedan registradas.
  const violations = results.filter(r => r.effectiveGetPerm === "admin" && r.status !== 403);
  const nonAdminGet = results.filter(r => r.effectiveGetPerm !== "admin");
  return { checked: results.length, results, violations, readableGetPaths: nonAdminGet.map(r => ({ path: r.path, perm: r.effectiveGetPerm, status: r.status })) };
}

async function main() {
  const args = process.argv.slice(2);
  const opt = (n, d) => { const i = args.indexOf(n); return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : d; };
  const dbUrl = opt("--db", process.env.DATABASE_URL || "");
  const outFile = opt("--out", "/run/nexa-qa/session.json");
  const sessionFile = opt("--session-file", outFile);
  const ttlMin = parseFloat(opt("--ttl-min", "85"));
  const doRevoke = args.includes("--revoke");
  const doSweep = args.includes("--sweep");
  const appBase = opt("--app", "");

  const Client = loadClient();

  if (doSweep) {
    if (!appBase) { console.error("--sweep requiere --app <base-url>"); process.exit(1); }
    const j = JSON.parse(fs.readFileSync(sessionFile, "utf8"));
    const r = await sweepAdminRoutes(appBase, j.token);
    console.log(JSON.stringify({ sweep_admin_routes: r }, null, 2));
    if (r.violations.length) { console.error("SWEEP_FAIL: rutas admin accesibles con rol read"); process.exit(1); }
    console.log(`SWEEP_OK: ${r.checked} rutas admin-check; ${r.readableGetPaths.length} con GET de permiso menor declarado (legítimo), resto 403`);
    return;
  }

  if (!dbUrl) { console.error("--db o DATABASE_URL requerido"); process.exit(1); }
  const c = new Client({ connectionString: dbUrl });
  c.on("error", () => {});
  await c.connect();
  try {
    if (doRevoke) {
      const r = await revokeQaSession(c, sessionFile);
      console.log(JSON.stringify({ revoked: r }));
      return;
    }
    const deviceId = opt("--device-id", DEFAULT_DEVICE_ID);
    const sess = await seedQaSession(c, { deviceId, ttlMin, roles: ["read"] });
    writeSessionFile(outFile, sess);
    console.log(JSON.stringify({
      seeded: true, deviceId, roles: sess.roles,
      expiresAt: new Date(sess.expiresAtMs).toISOString(),
      sessionFile: outFile, token: "[REDACTED]",
    }));
  } finally { await c.end(); }
}

if (require.main === module) {
  main().catch(e => { console.error("qa_session_seed FAIL:", e.message); process.exit(1); });
}

module.exports = { seedQaSession, revokeQaSession, sweepAdminRoutes, writeSessionFile, shaHex };
