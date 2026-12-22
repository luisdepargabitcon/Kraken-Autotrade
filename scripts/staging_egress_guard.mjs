// staging_egress_guard.mjs — fail-closed entrypoint guard v3
// (ordenes 7951148759 + subsanaciones 7967202843 §1 y 7968839826 §1)
//
// Regla: el arranque queda DENEGADO salvo que TODA la evidencia sea positiva.
// Ninguna variable de entorno por sí sola prueba aislamiento — la evidencia
// de barrera la produce el SUPERVISOR (staging_barrier_apply.sh) como fichero
// de topología firmado por contenido (sha de reglas), montado read-only.
//
//   CONFIG (deniega si falta/inválida):
//   - NEXA_SAFE_PROFILE truthy (mismo set que server/config/safeProfile.ts)
//   - NEXA_BARRIER_MARK presente y COINCIDENTE con evidence.mark
//   - NEXA_BARRIER_EVIDENCE: fichero JSON legible escrito por el supervisor:
//       { mark, iface, pg_ip, pg_port, sha256_rules, ts }
//     Validaciones: mark coincide, ts fresco (<= NEXA_BARRIER_MAX_AGE_S, def
//     86400), pg_ip/pg_port coinciden con DATABASE_URL efectiva, sha presente.
//   - DATABASE_URL: protocolo postgres/postgresql, puerto 1-65535, host
//     INTERNO (IP literal privada RFC1918/loopback/ULA, o nombre que resuelva
//     SOLO a IPs privadas — vía /etc/hosts interno de docker). IP pública => DENEGADO.
//   - Timeout NEXA_EGRESS_GUARD_TIMEOUT_MS en [250, 15000].
//   ANTI-EVASIÓN (deniega si presente/indeterminable):
//   - /var/run/docker.sock montado
//   - CapEff ilegible o CAP_NET_ADMIN efectivo (/proc/self/status — en no-linux
//     la ausencia de evidencia DENIEGA)
//   POSITIVO (debe conectar de verdad — evento 'connect'):
//   - TCP al host:puerto de DATABASE_URL (allowlist mínima). ECONNREFUSED,
//     timeout u otro error => DENEGADO (no hay ruta real).
//   NEGATIVO (todo debe quedar BLOQUEADO — solo timeout/unreachable/dns-fail):
//   - canario externo DNS+TCP (NEXA_EGRESS_CANARIES), IP 1.1.1.1:443,
//     IPv6 2606:4700:4700::1111:443, gateway por defecto (detectado de
//     /proc/net/route; ausente/ilegible => evidencia ausente => DENEGADO),
//     host.docker.internal, resolución DNS de dominio real
//     (NEXA_GUARD_DNS_PROBE; error DESCONOCIDO => DENEGADO).
//   - ECONNREFUSED en sonda negativa = host alcanzable = ABIERTO => DENEGADO.
//   - throw síncrono en connect => error desconocido => DENEGADO.
//
// Sin comando real tras '--' => exit 1. Hijo muerto por señal => exit != 0.
//
// Uso: node scripts/staging_egress_guard.mjs -- <cmd real...>
// Env: NEXA_SAFE_PROFILE, NEXA_BARRIER_MARK, NEXA_BARRIER_EVIDENCE,
//      NEXA_BARRIER_MAX_AGE_S, DATABASE_URL, NEXA_EGRESS_CANARIES,
//      NEXA_EGRESS_GUARD_TIMEOUT_MS, NEXA_GUARD_GATEWAY_IP, NEXA_GUARD_DNS_PROBE.

import net from "node:net";
import fs from "node:fs";
import dns from "node:dns";
import crypto from "node:crypto";
import { spawn } from "node:child_process";

const results = [];
const fail = (what, why) => results.push({ check: what, pass: false, why });
const ok = (what, why) => results.push({ check: what, pass: true, why });

// ---------- 0. Validación estricta de configuración numérica ----------
const T = Number(process.env.NEXA_EGRESS_GUARD_TIMEOUT_MS || 2500);
if (!Number.isFinite(T) || T < 250 || T > 15000) {
  console.error("[EGRESS_GUARD] FAIL-CLOSED denegado: NEXA_EGRESS_GUARD_TIMEOUT_MS inválido");
  process.exit(1);
}
const MAX_AGE_S = Number(process.env.NEXA_BARRIER_MAX_AGE_S || 86400);
if (!Number.isFinite(MAX_AGE_S) || MAX_AGE_S <= 0) {
  console.error("[EGRESS_GUARD] FAIL-CLOSED denegado: NEXA_BARRIER_MAX_AGE_S inválido");
  process.exit(1);
}
const validPort = p => Number.isInteger(p) && p >= 1 && p <= 65535;

// ---------- 1. CONFIG ----------
// Mismo set que server/config/safeProfile.ts (alineación exigida por dictamen).
const TRUTHY = new Set(["1", "true", "yes", "qa_readonly", "readonly", "staging_qa"]);
TRUTHY.has((process.env.NEXA_SAFE_PROFILE ?? "").trim().toLowerCase())
  ? ok("config.safe_profile", "NEXA_SAFE_PROFILE=" + process.env.NEXA_SAFE_PROFILE)
  : fail("config.safe_profile", "NEXA_SAFE_PROFILE ausente/no truthy (perfil no verificable)");

const mark = (process.env.NEXA_BARRIER_MARK || "").trim();
mark
  ? ok("config.barrier_mark", mark.slice(0, 24))
  : fail("config.barrier_mark", "NEXA_BARRIER_MARK ausente — barrera no declarada");

// ---------- 2. DATABASE_URL: protocolo + host interno + puerto ----------
let dbHost = null, dbPort = 5432, dbHostIsIpLiteral = false;
const isPrivateIp = ip =>
  /^127\./.test(ip) || /^10\./.test(ip) || /^192\.168\./.test(ip) ||
  /^172\.(1[6-9]|2\d|3[01])\./.test(ip) || /^169\.254\./.test(ip) ||
  /^::1$/.test(ip) || /^f[cd][0-9a-fA-F]{2}:/.test(ip) || /^fe80:/i.test(ip);
try {
  const u = new URL(process.env.DATABASE_URL || "");
  if (!/^postgres(ql)?:$/.test(u.protocol)) throw new Error("protocolo no postgres: " + u.protocol);
  dbHost = u.hostname; dbPort = u.port ? Number(u.port) : 5432;
  if (!dbHost) throw new Error("host vacío");
  if (!validPort(dbPort)) throw new Error("puerto inválido: " + u.port);
  if (net.isIP(dbHost)) {
    dbHostIsIpLiteral = true;
    isPrivateIp(dbHost)
      ? ok("config.database_url", `${dbHost}:${dbPort} (IP interna literal)`)
      : fail("config.database_url", `${dbHost} es IP PÚBLICA — fuera de allowlist interna`);
  } else {
    // Hostname: debe resolver SOLO a IPs internas (nombre docker / /etc/hosts).
    ok("config.database_url", `${dbHost}:${dbPort} (hostname — se valida resolución)`);
  }
} catch (e) { fail("config.database_url", "DATABASE_URL ausente/inválida: " + e.message); }

// ---------- 3. EVIDENCIA DE BARRERA (supervisor) ----------
// No es un env arbitrario: fichero JSON escrito por staging_barrier_apply.sh
// (supervisor con CAP_NET_ADMIN) montado read-only; vincula marca+topología+
// fingerprint de reglas. Ausencia/incoherencia => DENEGADO.
let evidence = null;
try {
  const evPath = process.env.NEXA_BARRIER_EVIDENCE;
  if (!evPath) throw new Error("NEXA_BARRIER_EVIDENCE ausente");
  const st = fs.statSync(evPath);
  if (!st.isFile()) throw new Error("no es fichero");
  evidence = JSON.parse(fs.readFileSync(evPath, "utf8"));
  if (typeof evidence.mark !== "string" || evidence.mark !== mark)
    throw new Error("mark de evidencia != NEXA_BARRIER_MARK");
  if (typeof evidence.pg_ip !== "string" || typeof evidence.pg_port !== "number")
    throw new Error("topología pg_ip/pg_port ausente");
  if (typeof evidence.iface !== "string" || typeof evidence.sha256_rules !== "string")
    throw new Error("iface/sha256_rules ausente — evidencia incompleta");
  const age = Date.now() - Date.parse(evidence.ts);
  if (!Number.isFinite(age) || age < 0 || age > MAX_AGE_S * 1000)
    throw new Error("evidencia caducada/futura (age_ms=" + age + ")");
  ok("config.barrier_evidence",
    `iface=${evidence.iface} pg=${evidence.pg_ip}:${evidence.pg_port} age_s=${Math.round(age / 1000)}`);
} catch (e) { fail("config.barrier_evidence", "evidencia de barrera inválida/ausente: " + e.message); }

// ---------- 4. ANTI-EVASIÓN ----------
fs.existsSync("/var/run/docker.sock")
  ? fail("evasion.docker_sock", "docker.sock montado — vía de escape")
  : ok("evasion.docker_sock", "ausente");
try {
  const s = fs.readFileSync("/proc/self/status", "utf8");
  const m = s.match(/^CapEff:\s*([0-9a-fA-F]+)/m);
  if (!m) { fail("evasion.net_admin", "CapEff ilegible en /proc — evidencia ausente"); }
  else if ((BigInt("0x" + m[1]) & (1n << 12n)) !== 0n) {
    fail("evasion.net_admin", "CAP_NET_ADMIN efectivo — puede levantar la barrera");
  } else ok("evasion.net_admin", "sin CAP_NET_ADMIN");
} catch { fail("evasion.net_admin", "/proc/self/status ausente — plataforma no verificable"); }

// ---------- 5. SONDAS ----------
// tcp(): 'connect' => open. Errores clasificados bloqueo => open:false.
// CUALQUIER otro error (incl. ECONNREFUSED o throw) => open:true (alcanzable/
// indeterminable => para negativo = abierto; para positivo = falla igualmente).
const BLOCKED_CODES = new Set(["ETIMEDOUT", "ENOTFOUND", "EAI_AGAIN", "ENETUNREACH", "EHOSTUNREACH", "ENETDOWN", "EHOSTDOWN"]);
const tcp = (host, port) => new Promise(resolve => {
  const s = new net.Socket();
  let done = false;
  const fin = v => { if (!done) { done = true; try { s.destroy(); } catch {} resolve(v); } };
  s.setTimeout(T);
  s.once("connect", () => fin({ open: true, how: "connect" }));
  s.once("timeout", () => fin({ open: false, how: "timeout" }));
  s.once("error", e => fin({ open: !BLOCKED_CODES.has(e && e.code), how: (e && e.code) || "error" }));
  try { s.connect(port, host); } catch (e) { fin({ open: true, how: "throw:" + (e && (e.code || e.message) || e) }); }
});

function defaultGw() {
  if (process.env.NEXA_GUARD_GATEWAY_IP) {
    const g = process.env.NEXA_GUARD_GATEWAY_IP;
    if (!net.isIP(g)) return { gw: null, err: "NEXA_GUARD_GATEWAY_IP no es IP" };
    return { gw: g };
  }
  try {
    const rt = fs.readFileSync("/proc/net/route", "utf8").split("\n");
    for (const l of rt) {
      const f = l.trim().split(/\s+/);
      if (f[1] === "00000000" && f[2] !== "00000000") {
        const h = parseInt(f[2], 16);
        return { gw: [h & 255, (h >> 8) & 255, (h >> 16) & 255, (h >> 24) & 255].join(".") };
      }
    }
    return { gw: null, err: "sin gateway en /proc/net/route" };
  } catch (e) { return { gw: null, err: "/proc/net/route ilegible: " + e.message }; }
}

const canaries = (process.env.NEXA_EGRESS_CANARIES || "revx.revolut.com:443")
  .split(",").map(s => s.trim()).filter(Boolean);
const canaryParsed = [];
for (const c of canaries) {
  const i = c.lastIndexOf(":");
  const h = i > 0 ? c.slice(0, i) : c, p = i > 0 ? Number(c.slice(i + 1)) : 443;
  if (!h || !validPort(p)) { fail("config.canary", `canario inválido '${c}'`); continue; }
  canaryParsed.push([h, p]);
}

const probes = [];
let dbAddrs = null; // IPs efectivas resueltas (para coincidencia exacta con allowlist)
// Positivo: DB debe conectar DE VERDAD (evento connect). Hostname debe además
// resolver SOLO a IPs internas.
if (dbHost) {
  if (!dbHostIsIpLiteral) {
    probes.push(new Promise(res => {
      dns.lookup(dbHost, { all: true }, (e, addrs) => {
        if (e) { fail("pos.db_dns", `${dbHost} no resuelve (${e.code})`); return res(); }
        dbAddrs = (addrs || []).map(a => a.address);
        const bad = dbAddrs.filter(a => !isPrivateIp(a));
        bad.length
          ? fail("pos.db_dns", `${dbHost} resuelve a IP PÚBLICA ${bad[0]}`)
          : ok("pos.db_dns", `${dbHost} -> ${dbAddrs.join(",")} (interno)`);
        res();
      });
    }));
  }
  probes.push(tcp(dbHost, dbPort).then(r =>
    r.how === "connect" ? ok("pos.db_reachable", `${dbHost}:${dbPort}`) : fail("pos.db_reachable", `DB sin conexión real (${r.how})`)));
}
// Negativos
for (const [h, p] of canaryParsed) {
  probes.push(tcp(h, p).then(r =>
    r.open ? fail("neg.canary", `${h}:${p} ${r.how}`) : ok("neg.canary", `${h}:${p} ${r.how}`)));
}
probes.push(tcp("1.1.1.1", 443).then(r => r.open ? fail("neg.ip_ext", r.how) : ok("neg.ip_ext", r.how)));
probes.push(tcp("2606:4700:4700::1111", 443).then(r => r.open ? fail("neg.ipv6_ext", r.how) : ok("neg.ipv6_ext", r.how)));
const { gw, err: gwErr } = defaultGw();
if (gw && isPrivateIp(gw)) probes.push(tcp(gw, 80).then(r => r.open ? fail("neg.gateway", `${gw} ${r.how}`) : ok("neg.gateway", `${gw} ${r.how}`)));
else fail("neg.gateway", gwErr || `gateway no interno: ${gw}`);
probes.push(tcp("host.docker.internal", 443).then(r => r.open ? fail("neg.host_internal", r.how) : ok("neg.host_internal", r.how)));
// DNS externo: una sola liquidación; SOLO errores de bloqueo cuentan como pass.
probes.push(new Promise(res => {
  let settled = false;
  const fin = r => { if (!settled) { settled = true; (r.pass ? ok : fail)(r.check, r.why); res(); } };
  const to = setTimeout(() => fin({ check: "neg.dns_external", pass: true, why: "timeout" }), T);
  try {
    dns.lookup(process.env.NEXA_GUARD_DNS_PROBE || "api.github.com", (e, addr) => {
      clearTimeout(to);
      if (e) {
        BLOCKED_CODES.has(e.code)
          ? fin({ check: "neg.dns_external", pass: true, why: e.code })
          : fin({ check: "neg.dns_external", pass: false, why: "error DNS desconocido " + e.code });
      } else fin({ check: "neg.dns_external", pass: false, why: "resolvió " + addr });
    });
  } catch (e) { clearTimeout(to); fin({ check: "neg.dns_external", pass: false, why: "throw:" + e.message }); }
}));

await Promise.all(probes);

// Vínculo evidencia↔URL EXACTO: TODA IP EFECTIVA de la DB (literal o
// resuelta por DNS) debe ser LA ÚNICA autorizada (evidence.pg_ip) — no basta
// inclusión: un hostname que resuelva a otra IP además de la autorizada
// abriría un segundo destino. Destino efectivo único o DENEGADO.
if (evidence && dbHost) {
  const evIp = evidence.pg_ip, evPort = evidence.pg_port;
  const eff = dbHostIsIpLiteral ? [dbHost] : dbAddrs;
  const match = Array.isArray(eff) && eff.length > 0 &&
    eff.every(a => a === evIp) && dbPort === evPort;
  match ? ok("config.barrier_link", `destino efectivo único ${eff.join(",")} == allowlist ${evIp}:${evPort}`)
        : fail("config.barrier_link", `IP efectiva ${dbHost}${eff ? "->" + eff.join(",") : ""}:${dbPort} != única autorizada ${evIp}:${evPort}`);
}

const denied = results.filter(r => !r.pass);
const evidenceHash = crypto.createHash("sha256").update(JSON.stringify(results)).digest("hex").slice(0, 16);
console.log(`[EGRESS_GUARD] evidence=${JSON.stringify(results)} evidence_sha=${evidenceHash}`);
if (denied.length > 0) {
  console.error("[EGRESS_GUARD] FAIL-CLOSED denegado: " + denied.map(d => `${d.check}(${d.why})`).join("; "));
  process.exit(1);
}
console.log("[EGRESS_GUARD] evidencia completa — arranque permitido");

const idx = process.argv.indexOf("--");
if (idx < 0 || process.argv.length <= idx + 1) {
  console.error("[EGRESS_GUARD] FAIL-CLOSED denegado: sin comando real tras '--'");
  process.exit(1);
}
const [cmd, ...args] = process.argv.slice(idx + 1);
const child = spawn(cmd, args, { stdio: "inherit" });
child.on("exit", (code, signal) => {
  if (signal) { console.error(`[EGRESS_GUARD] hijo terminado por señal ${signal}`); process.exit(1); }
  process.exit(code ?? 1);
});
child.on("error", e => { console.error("[EGRESS_GUARD] spawn error", e); process.exit(1); });
