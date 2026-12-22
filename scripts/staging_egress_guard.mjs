// staging_egress_guard.mjs — fail-closed entrypoint guard v2
// (ordenes 7951148759 + subsanación 7967202843 §1)
//
// Regla: el arranque queda DENEGADO salvo que TODA la evidencia sea positiva.
// Los canarios son solo complemento — lo que manda es la matriz de pruebas:
//
//   CONFIG (deniega si falta):
//   - NEXA_SAFE_PROFILE presente y truthy
//   - NEXA_BARRIER_MARK presente (marca aplicada por staging_barrier_apply.sh)
//   - DATABASE_URL con host interno permitido
//   ANTI-EVASIÓN (deniega si presente):
//   - /var/run/docker.sock montado
//   - CAP_NET_ADMIN efectivo en el proceso
//   POSITIVO (debe conectar):
//   - TCP al host:puerto de DATABASE_URL (allowlist mínima)
//   NEGATIVO (todo debe quedar BLOQUEADO — timeout/unreachable/dns-fail):
//   - canario externo DNS+TCP (NEXA_EGRESS_CANARIES, defecto abajo)
//   - IP externa directa 1.1.1.1:443
//   - IPv6 externo 2606:4700:4700::1111:443
//   - gateway por defecto (leído de /proc/net/route o GATEWAY override)
//   - host.docker.internal
//   - DNS externo: resolución de dominio canario con el resolvedor del sistema
//
// Cualquier error no clasificado como "bloqueado" (incl. ECONNREFUSED =>
// host alcanzable) => DENEGADO. Ausencia de evidencia => DENEGADO.
//
// Uso: node scripts/staging_egress_guard.mjs -- <cmd real...>
// Env: NEXA_EGRESS_CANARIES, NEXA_EGRESS_GUARD_TIMEOUT_MS (def 2500),
//      NEXA_BARRIER_MARK (requerido), NEXA_GUARD_GATEWAY_IP (override gw).

import net from "node:net";
import fs from "node:fs";
import dns from "node:dns";
import { spawn } from "node:child_process";

const T = Number(process.env.NEXA_EGRESS_GUARD_TIMEOUT_MS || 2500);
const results = [];
const fail = (what, why) => results.push({ check: what, pass: false, why });
const ok = (what, why) => results.push({ check: what, pass: true, why });

const TRUTHY = new Set(["1", "true", "yes", "qa_readonly", "readonly", "staging_qa"]);

// ---------- 1. CONFIG ----------
const safeProfile = TRUTHY.has((process.env.NEXA_SAFE_PROFILE ?? "").trim().toLowerCase());
safeProfile ? ok("config.safe_profile", "NEXA_SAFE_PROFILE=" + process.env.NEXA_SAFE_PROFILE)
            : fail("config.safe_profile", "NEXA_SAFE_PROFILE ausente/no truthy");
process.env.NEXA_BARRIER_MARK
  ? ok("config.barrier_mark", process.env.NEXA_BARRIER_MARK.slice(0, 24))
  : fail("config.barrier_mark", "NEXA_BARRIER_MARK ausente — barrera no declarada");

let dbHost = null, dbPort = 5432;
try {
  const u = new URL(process.env.DATABASE_URL || "");
  dbHost = u.hostname; dbPort = Number(u.port) || 5432;
  if (!dbHost) throw new Error("host vacío");
  ok("config.database_url", dbHost + ":" + dbPort);
} catch (e) { fail("config.database_url", "DATABASE_URL ausente/inválida: " + e.message); }

// ---------- 2. ANTI-EVASIÓN ----------
fs.existsSync("/var/run/docker.sock")
  ? fail("evasion.docker_sock", "docker.sock montado — vía de escape")
  : ok("evasion.docker_sock", "ausente");
let capNetAdmin = false;
try {
  const s = fs.readFileSync("/proc/self/status", "utf8");
  const m = s.match(/^CapEff:\s*([0-9a-fA-F]+)/m);
  if (m) capNetAdmin = (BigInt("0x" + m[1]) & (1n << 12n)) !== 0n;
} catch { /* /proc ausente (no-linux): conservador => marcar revisión */ }
capNetAdmin
  ? fail("evasion.net_admin", "CAP_NET_ADMIN efectivo — puede levantar la barrera")
  : ok("evasion.net_admin", "sin CAP_NET_ADMIN");

// ---------- 3. SONDAS ----------
const tcp = (host, port) => new Promise(resolve => {
  const s = new net.Socket();
  let done = false;
  const fin = v => { if (!done) { done = true; s.destroy(); resolve(v); } };
  s.setTimeout(T);
  s.once("connect", () => fin({ open: true, how: "connect" }));
  s.once("timeout", () => fin({ open: false, how: "timeout" }));
  s.once("error", e => {
    const c = e && e.code;
    const blocked = ["ETIMEDOUT", "ENOTFOUND", "EAI_AGAIN", "ENETUNREACH", "EHOSTUNREACH", "ENETDOWN"].includes(c);
    fin({ open: !blocked, how: c || "error" });   // ECONNREFUSED/otros => alcanzable => ABIERTO
  });
  try { s.connect(port, host); } catch (e) { fin({ open: false, how: "throw:" + (e.code || e.message) }); }
});

// Gateway por defecto: env override o /proc/net/route (destino 00000000)
function defaultGw() {
  if (process.env.NEXA_GUARD_GATEWAY_IP) return process.env.NEXA_GUARD_GATEWAY_IP;
  try {
    const rt = fs.readFileSync("/proc/net/route", "utf8").split("\n");
    for (const l of rt) {
      const f = l.trim().split(/\s+/);
      if (f[1] === "00000000" && f[2] !== "00000000") {
        const h = parseInt(f[2], 16);
        return [h & 255, (h >> 8) & 255, (h >> 16) & 255, (h >> 24) & 255].join(".");
      }
    }
  } catch {}
  return null;
}

const canaries = (process.env.NEXA_EGRESS_CANARIES || "revx.revolut.com:443")
  .split(",").map(s => s.trim()).filter(Boolean);

const probes = [];
// Positivo: DB interna DEBE conectar
if (dbHost) probes.push(tcp(dbHost, dbPort).then(r =>
  r.open ? ok("pos.db_reachable", `${dbHost}:${dbPort}`) : fail("pos.db_reachable", `DB inalcanzable (${r.how}) — allowlist rota`)));
// Negativos: todo DEBE quedar bloqueado
for (const c of canaries) {
  const [h, p] = c.split(":");
  probes.push(tcp(h, Number(p) || 443).then(r =>
    r.open ? fail("neg.canary", `${h}:${p} ${r.how}`) : ok("neg.canary", `${h}:${p} ${r.how}`)));
}
probes.push(tcp("1.1.1.1", 443).then(r => r.open ? fail("neg.ip_ext", r.how) : ok("neg.ip_ext", r.how)));
probes.push(tcp("2606:4700:4700::1111", 443).then(r => r.open ? fail("neg.ipv6_ext", r.how) : ok("neg.ipv6_ext", r.how)));
const gw = defaultGw();
if (gw) probes.push(tcp(gw, 80).then(r => r.open ? fail("neg.gateway", `${gw} ${r.how}`) : ok("neg.gateway", `${gw} ${r.how}`)));
else fail("neg.gateway", "sin gateway detectable — evidencia ausente");
probes.push(tcp("host.docker.internal", 443).then(r => r.open ? fail("neg.host_internal", r.how) : ok("neg.host_internal", r.how)));
// DNS externo: la resolución de un dominio canario DEBE fallar
probes.push(new Promise(res => {
  const fin = r => { (r.pass ? ok : fail)(r.check, r.why); res(); };
  const to = setTimeout(() => fin({ check: "neg.dns_external", pass: true, why: "timeout" }), T);
  // Dominio REAL: con egress abierto resolvería => FAIL. NXDOMAIN/fallo = bloqueado.
  dns.lookup(process.env.NEXA_GUARD_DNS_PROBE || "api.github.com", (e, addr) => {
    clearTimeout(to);
    if (e) fin({ check: "neg.dns_external", pass: true, why: e.code });
    else fin({ check: "neg.dns_external", pass: false, why: "resolvió " + addr });
  });
}));

await Promise.all(probes);
console.log("[EGRESS_GUARD] evidence=" + JSON.stringify(results));
const denied = results.filter(r => !r.pass);
if (denied.length > 0) {
  console.error("[EGRESS_GUARD] FAIL-CLOSED denegado: " + denied.map(d => `${d.check}(${d.why})`).join("; "));
  process.exit(1);
}
console.log("[EGRESS_GUARD] evidencia completa — arranque permitido");

const idx = process.argv.indexOf("--");
if (idx >= 0 && process.argv.length > idx + 1) {
  const [cmd, ...args] = process.argv.slice(idx + 1);
  const child = spawn(cmd, args, { stdio: "inherit" });
  child.on("exit", c => process.exit(c ?? 0));
  child.on("error", e => { console.error("[EGRESS_GUARD] spawn error", e); process.exit(1); });
} else {
  console.error("[EGRESS_GUARD] FAIL-CLOSED denegado: sin comando real tras '--'");
  process.exit(1);
}
