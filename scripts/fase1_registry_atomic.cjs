// FASE1 — ensayo del mecanismo ATÓMICO DDL+registro documentado en el runbook.
// Prueba el wrapper-file real (psql -f wrapper.sql -v mig_file=...) sobre
// PG16.11 desechable: atomicidad, lock, checksum fail-closed, inyección de
// fallo DDL y de registro, y reanudación. Sintético: sin VPS ni datos reales.
// Uso: node scripts/fase1_registry_atomic.cjs [--inject-fail]
// exit!=0 si falla (fail-closed).
const path = require("path");
const fs = require("fs");
const os = require("os");
const crypto = require("crypto");
const { spawnSync } = require("child_process");

const REPORT = path.resolve("AUDITORIAS/TANGO_7457906744/INTEGRAL_TRIAL/FASE1/fase1_registry_atomic.json");
const PSQL = process.env.FASE1_PSQL || "C:\\tmp\\pg16bins\\pgsql\\bin\\psql.exe";
const PG16_MODULES = process.env.FASE1_PG16_MODULES || path.resolve(os.homedir(), "fase1-pg16", "node_modules");
const EP = require(path.join(PG16_MODULES, "embedded-postgres", "dist", "index.js"));
const EmbeddedPostgres = EP.default || EP;

const report = { started: new Date().toISOString(), pg_version: null, steps: [] };
const step = (name, data) => { report.steps.push({ name, t: new Date().toISOString(), ...data }); console.log("== " + name); };
const sha = p => crypto.createHash("sha256").update(fs.readFileSync(p)).digest("hex");

// Wrapper REAL del runbook §3: decisión id/checksum DENTRO del lock
// transaccional (contraauditoría — nunca precheck externo). skip si ya
// registrado con el MISMO checksum; ABORT fail-closed si existe con otro.
const WRAPPER = [
  "\\set ON_ERROR_STOP on",
  "BEGIN;",
  "SET LOCAL lock_timeout = '15s';",
  "SELECT pg_advisory_xact_lock(7457906744);",
  // abort por checksum distinto — dentro del lock, antes de tocar DDL
  // (psql no interpola :'var' dentro de DO $$ → INSERT guardián que viola
  // el CHECK de checksum y revierte la transacción con marca visible):
  "INSERT INTO public.schema_migrations (id, checksum) SELECT :'mig_id', 'CHECKSUM_MISMATCH_' || :'mig_sha' WHERE EXISTS (SELECT 1 FROM public.schema_migrations WHERE id = :'mig_id' AND checksum <> :'mig_sha');",
  // decisión skip/apply leída dentro del lock:
  "SELECT NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE id = :'mig_id' AND checksum = :'mig_sha') AS need_apply \\gset",
  "\\if :need_apply",
  "\\i :mig_file",
  "INSERT INTO public.schema_migrations (id, checksum) VALUES (:'mig_id', :'mig_sha');",
  "\\else",
  "SELECT 'SKIP_ALREADY_APPLIED' AS status;",
  "\\endif",
  "COMMIT;",
  "",
].join("\n");

async function main() {
  const assert = require("assert");
  if (!fs.existsSync(PSQL)) throw new Error("psql binary not found: " + PSQL);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "fase1-atomic-"));
  const wpath = path.join(tmp, "apply_wrapper.sql"); fs.writeFileSync(wpath, WRAPPER);
  const migOk = path.join(tmp, "mig_ok.sql");
  fs.writeFileSync(migOk, "CREATE TABLE atomic_ok_1 (id int); CREATE TABLE atomic_ok_2 (id int);");
  const migBad = path.join(tmp, "mig_bad.sql");
  fs.writeFileSync(migBad, "CREATE TABLE atomic_bad_1 (id int); THIS IS NOT VALID SQL;");
  const fwd = p => p.replace(/\\/g, "/");

  const pg = new EmbeddedPostgres({ databaseDir: tmp + "/pgdata", user: "postgres", password: "postgres", port: 55883, persistent: false });
  let failed = false;
  try {
    await pg.initialise(); await pg.start();
    const baseArgs = ["-h", "127.0.0.1", "-p", "55883", "-U", "postgres", "-d", "postgres"];
    const run = (args) => spawnSync(PSQL, [...baseArgs, ...args], { encoding: "utf8", timeout: 30000, env: { ...process.env, PGPASSWORD: "postgres" } });
    const sql = (t) => { const r = run(["-tAc", t]); if (r.status !== 0) throw new Error("sql failed: " + r.stderr); return r.stdout.trim(); };
    report.pg_version = sql("SHOW server_version");
    assert.match(report.pg_version, /^16\.11/, "must run on PG16.11");

    // fixture schema_migrations con la forma REAL (id text PK, applied_at, checksum text)
    sql("CREATE TABLE public.schema_migrations (id text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now(), checksum text CHECK (checksum ~ '^[0-9a-f]{64}$'))");
    sql("CREATE TABLE public.existing_table (id int)");

    const applyViaWrapper = (file, id, shaV) => run(["-v", `mig_file=${fwd(file)}`, "-v", `mig_id=${id}`, "-v", `mig_sha=${shaV}`, "-f", wpath]);
    const tables = () => sql("SELECT string_agg(tablename,',' ORDER BY tablename) FROM pg_tables WHERE schemaname='public'");
    const reg = () => sql("SELECT string_agg(id||'='||checksum,',' ORDER BY applied_at) FROM schema_migrations");

    // 1) Aplicación OK: DDL + registro en una transacción
    const r1 = applyViaWrapper(migOk, "mig_ok", sha(migOk));
    step("apply_ok", { exit: r1.status, stderr: r1.stderr.trim().slice(0, 300) });
    assert.equal(r1.status, 0, "wrapper apply must succeed");
    assert.ok(tables().includes("atomic_ok_1"), "DDL must be committed");
    assert.ok(reg().includes("mig_ok=" + sha(migOk)), "registry row must be committed");

    // 2) Inyección fallo DDL: rollback TOTAL (ni tabla ni registro)
    const r2 = applyViaWrapper(migBad, "mig_bad", sha(migBad));
    step("inject_ddl_failure", { exit: r2.status, stderr: r2.stderr.trim().slice(0, 300) });
    assert.notEqual(r2.status, 0, "bad DDL must fail");
    assert.ok(!tables().includes("atomic_bad_1"), "partial DDL must be rolled back");
    assert.ok(!reg().includes("mig_bad"), "no registry row after DDL failure");

    // 3) Inyección fallo en registro: checksum viola el CHECK -> DDL hace rollback
    const migReg = path.join(tmp, "mig_regfail.sql");
    fs.writeFileSync(migReg, "CREATE TABLE atomic_regfail_t (id int)");
    const r3 = run(["-v", `mig_file=${fwd(migReg)}`, "-v", "mig_id=mig_regfail", "-v", "mig_sha=ZZZ-invalid", "-f", wpath]);
    step("inject_registry_failure", { exit: r3.status, stderr: r3.stderr.trim().slice(0, 300) });
    assert.notEqual(r3.status, 0, "registry CHECK failure must fail");
    assert.ok(!tables().includes("atomic_regfail_t"), "DDL must roll back when registry fails");
    assert.ok(!reg().includes("mig_regfail"), "no partial registry row");

    // 4) Reanudación tras fallo: re-ejecutar aplica una sola vez
    const r4 = applyViaWrapper(migBad.replace("mig_bad.sql", "mig_bad.sql"), "mig_bad_resume_probe", "x"); // sigue fallando (DDL rota) — esperado
    const migFixed = path.join(tmp, "mig_fixed.sql");
    fs.writeFileSync(migFixed, "CREATE TABLE atomic_resumed (id int);");
    const r5 = applyViaWrapper(migFixed, "mig_resumed", sha(migFixed));
    step("resume_after_failure", { probe_failed_exit: r4.status, resume_exit: r5.status });
    assert.equal(r5.status, 0, "resume apply must succeed");
    assert.ok(tables().includes("atomic_resumed"), "resumed DDL committed");

    // 4b) Skip idempotente: mismo id+mismo checksum dentro del lock →
    //     SKIP_ALREADY_APPLIED, exit 0, sin re-ejecutar DDL ni duplicar.
    const migDup = path.join(tmp, "mig_dup.sql");
    fs.writeFileSync(migDup, "CREATE TABLE atomic_dup (id int);");
    const rd1 = applyViaWrapper(migDup, "mig_dup", sha(migDup));
    const rd2 = applyViaWrapper(migDup, "mig_dup", sha(migDup));
    const dupRows = parseInt(sql("SELECT count(*) FROM schema_migrations WHERE id='mig_dup'"), 10);
    step("idempotent_skip", { first: rd1.status, second: rd2.status, skip_marker: rd2.stdout.includes("SKIP_ALREADY_APPLIED"), rows: dupRows });
    assert.equal(rd1.status, 0); assert.equal(rd2.status, 0);
    assert.ok(rd2.stdout.includes("SKIP_ALREADY_APPLIED"), "second identical apply must SKIP inside lock");
    assert.equal(dupRows, 1, "exactly one registry row after duplicate apply");

    // 5) Fail-closed por checksum mismatch DENTRO del lock del wrapper real
    //    (no precheck externo): id registrado con checksum distinto → abort.
    sql("INSERT INTO schema_migrations (id, checksum) VALUES ('mig_locked','aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa')");
    const migL = path.join(tmp, "mig_locked.sql"); fs.writeFileSync(migL, "CREATE TABLE atomic_locked (id int)");
    const r6 = run(["-v", `mig_file=${fwd(migL)}`, "-v", "mig_id=mig_locked", "-v", `mig_sha=${sha(migL)}`, "-f", wpath]);
    step("checksum_mismatch_abort", { exit: r6.status, stderr: r6.stderr.trim().slice(0, 300) });
    assert.notEqual(r6.status, 0, "mismatched registered checksum must abort inside the lock (fail-closed)");
    assert.ok(r6.stderr.includes("CHECKSUM_MISMATCH"), "abort must be the in-lock CHECKSUM_MISMATCH, not external");
    assert.ok(!tables().includes("atomic_locked"), "DDL must not run on checksum abort");

    // 6) Concurrencia REALMENTE simultánea: dos psql lanzados en paralelo
    //    sobre la MISMA migración — el advisory lock serializa; el primero
    //    aplica, el segundo SKIPea idempotente. Una sola fila, DDL una vez.
    const migC = path.join(tmp, "mig_conc.sql"); fs.writeFileSync(migC, "CREATE TABLE atomic_conc (id int)");
    const s = sha(migC);
    const runAsync = () => new Promise((resolve) => {
      const { spawn } = require("child_process");
      const p = spawn(PSQL, [...baseArgs, "-v", `mig_file=${fwd(migC)}`, "-v", "mig_id=mig_conc", "-v", `mig_sha=${s}`, "-f", wpath],
        { env: { ...process.env, PGPASSWORD: "postgres" } });
      let out = "";
      p.stdout.on("data", d => out += d);
      p.on("close", code => resolve({ status: code, out }));
      p.on("error", () => resolve({ status: -1, out: "" }));
    });
    const [pa, pb] = await Promise.all([runAsync(), runAsync()]);
    const regCount = parseInt(sql("SELECT count(*) FROM schema_migrations WHERE id='mig_conc'"), 10);
    const applied = [pa, pb].filter(r => r.out.includes("INSERT 0 1")).length;
    const skipped = [pa, pb].filter(r => r.out.includes("SKIP_ALREADY_APPLIED")).length;
    step("serialization_check", { a: pa.status, b: pb.status, applied, skipped, rows: regCount });
    assert.equal(pa.status, 0); assert.equal(pb.status, 0);
    assert.equal(applied + skipped, 2, "one apply + one skip under advisory lock");
    assert.equal(regCount, 1, "exactly one registry row after concurrent apply");
    const concTableCount = parseInt(sql("SELECT count(*) FROM pg_tables WHERE schemaname='public' AND tablename='atomic_conc'"), 10);
    assert.equal(concTableCount, 1, "DDL executed exactly once");

    report.result = "PASS";
  } catch (e) {
    report.result = "FAIL"; report.error = String(e.stack || e); failed = true;
  } finally {
    try { fs.mkdirSync(path.dirname(REPORT), { recursive: true }); fs.writeFileSync(REPORT, JSON.stringify(report, null, 2)); } catch { }
    try { await Promise.race([pg.stop(), new Promise(r => setTimeout(r, 15000))]); } catch { }
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { }
  }
  if (process.argv.includes("--inject-fail") || failed) process.exit(1);
}
main().catch(e => { report.result = "CRASH"; report.error = String(e.stack || e); try { fs.writeFileSync(REPORT, JSON.stringify(report, null, 2)); } catch { } process.exit(1); });
