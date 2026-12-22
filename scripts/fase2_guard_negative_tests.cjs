// fase2_guard_negative_tests.cjs — pruebas negativas específicas del guard v3
// (subsanación 7968839826 §1). Cada caso DEBE terminar en exit != 0 con el
// check esperado en FAIL-CLOSED. Ejecutable local (node) y en CI.
const { spawnSync } = require("child_process");
const path = require("path");
const fs = require("fs");
const os = require("os");
const assert = require("assert");

const GUARD = path.resolve("scripts/staging_egress_guard.mjs");
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "guardneg-"));
const EV = path.join(TMP, "evidence.json");

const GOOD_ENV = {
  NEXA_SAFE_PROFILE: "qa_readonly",
  NEXA_BARRIER_MARK: "abc123mark",
  NEXA_BARRIER_EVIDENCE: EV,
  DATABASE_URL: "postgres://u:p@127.0.0.1:1/db", // puerto 1: sin conexión real => pos.db_reachable falla en hosts vivos
  NEXA_EGRESS_GUARD_TIMEOUT_MS: "800",
  NEXA_GUARD_DNS_PROBE: "nonexistent.invalid",
  PATH: process.env.PATH, HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE,
  SystemRoot: process.env.SystemRoot, COMSPEC: process.env.ComSpec, TEMP: process.env.TEMP, TMP: process.env.TMP,
};

const writeEv = (over = {}) => fs.writeFileSync(EV, JSON.stringify({
  mark: "abc123mark", iface: "br-test", pg_ip: "127.0.0.1", pg_port: 1,
  sha256_rules: "00", ts: new Date().toISOString(), ...over,
}));

function run(name, envOver, expectChecks) {
  const env = { ...GOOD_ENV, ...envOver };
  const r = spawnSync(process.execPath, [GUARD, "--", "echo", "SHOULD_NOT_RUN"],
    { env, encoding: "utf8", timeout: 60000 });
  const out = (r.stdout || "") + (r.stderr || "");
  const denied = r.status !== 0;
  const ran = out.includes("SHOULD_NOT_RUN");
  const missing = expectChecks.filter(c => !out.includes(c));
  console.log(`${denied && !ran && missing.length === 0 ? "PASS" : "FAIL"} ${name} exit=${r.status} missing=[${missing}]`);
  assert.ok(denied, `${name}: guard must deny`);
  assert.ok(!ran, `${name}: real command must not run`);
  assert.deepEqual(missing, [], `${name}: expected denial checks missing: ${missing}`);
}

// Sin evidencia de barrera: deniega aunque NEXA_BARRIER_MARK exista.
fs.rmSync(EV, { force: true });
run("sin_fichero_evidencia", {}, ["config.barrier_evidence", "neg.canary", "neg.ip_ext"]);

// Marca antigua coherente pero barrera retirada (egress abierto local):
// la evidencia existe y casa => la denegación viene de las sondas neg.*.
writeEv();
run("marca_ok_barrera_ausente", {}, ["neg.canary", "neg.ip_ext"]);

// Evidencia caducada.
writeEv({ ts: new Date(Date.now() - 48 * 3600e3).toISOString() });
run("evidencia_caducada", {}, ["config.barrier_evidence"]);

// mark de evidencia != env mark.
writeEv({ mark: "otra-marca" });
run("mark_mismatch", {}, ["config.barrier_evidence"]);

// DATABASE_URL pública / protocolo malo / ausente.
writeEv();
run("db_publica", { DATABASE_URL: "postgres://u:p@8.8.8.8:5432/db" }, ["config.database_url"]);
run("db_protocolo_malo", { DATABASE_URL: "http://u:p@127.0.0.1:1/db" }, ["config.database_url"]);
run("db_ausente", { DATABASE_URL: "" }, ["config.database_url"]);
run("db_puerto_malo", { DATABASE_URL: "postgres://u:p@127.0.0.1:99999/db" }, ["config.database_url"]);

// barrier_link — coincidencia EXACTA entre IP efectiva de la DB y allowlist.
// Hostname cuya resolución NO incluye la IP allowlisted => link falla.
writeEv({ pg_ip: "127.0.0.2" });
run("link_ip_resuelta_distinta", { DATABASE_URL: "postgres://u:p@localhost:1/db" },
  ['"check":"config.barrier_link","pass":false']);
// Hostname cuya resolución incluye la autorizada pero con IPs ADICIONALES
// (multi-resolución) => link DEBE fallar: destino efectivo no único.
// (Si el resolver devolviera solo 127.0.0.1, el link pasaría — se aceptan
// ambos según las IPs realmente resueltas.)
{
  writeEv({ pg_ip: "127.0.0.1" });
  const env = { ...GOOD_ENV, DATABASE_URL: "postgres://u:p@localhost:1/db" };
  const r = spawnSync(process.execPath, [GUARD, "--", "echo", "SHOULD_NOT_RUN"], { env, encoding: "utf8", timeout: 60000 });
  const out = (r.stdout || "") + (r.stderr || "");
  const m = out.match(/"check":"pos\.db_dns","pass":true,"why":"[^"]*-> ([^"]+) \(interno\)"/);
  const addrs = m ? m[1].split(",") : [];
  const multi = addrs.length > 1;
  const expectLink = multi ? '"config.barrier_link","pass":false' : '"config.barrier_link","pass":true';
  const found = out.includes(expectLink);
  const pass = found && r.status !== 0 && !out.includes("SHOULD_NOT_RUN");
  console.log(`${pass ? "PASS" : "FAIL"} link_multi_resolucion addrs=[${addrs}] expect=${expectLink}`);
  assert.ok(pass, `link_multi_resolucion: expected ${expectLink}, denied=${r.status !== 0}`);
}
// Literal IP distinta de la allowlist => link falla.
writeEv({ pg_ip: "10.9.9.9" });
run("link_literal_distinta", {}, ['"check":"config.barrier_link","pass":false']);

// Timeout inválido.
run("timeout_malo", { NEXA_EGRESS_GUARD_TIMEOUT_MS: "abc" }, ["FAIL-CLOSED"]);

// Sin comando tras '--'.
{
  writeEv();
  const r = spawnSync(process.execPath, [GUARD], { env: GOOD_ENV, encoding: "utf8", timeout: 60000 });
  const out = (r.stdout || "") + (r.stderr || "");
  const pass = r.status !== 0;
  console.log(`${pass ? "PASS" : "FAIL"} sin_comando exit=${r.status}`);
  assert.ok(pass, "guard without command must deny");
}

// Sin safe profile.
run("sin_safe_profile", { NEXA_SAFE_PROFILE: "" }, ["config.safe_profile"]);

// CapEff/ausencia /proc: en Windows/no-linux debe denegar por evidencia
// ausente (check evasion.net_admin); en linux runner este check pasa.
if (process.platform !== "linux") {
  run("proc_ausente_deniega", {}, ["evasion.net_admin"]);
}

fs.rmSync(TMP, { recursive: true, force: true });
console.log("NEGATIVE_TESTS_DONE");
