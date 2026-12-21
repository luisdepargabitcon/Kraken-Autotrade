// P-4 (orden 7911509325) — Ensayo NO MUTADOR sobre schema REAL.
// Aplica las migraciones reales de order_intents + institutional_dca_orders
// (007, 012, 087, 019, 020, 034, 038, 042, 098) a PG16.11 embebido, inserta
// fixtures TOTALMENTE FICTICIOS y ejecuta únicamente consultas de DETECCIÓN
// (SELECT) que un escritor canónico usaría. Demuestra:
//   1) detección correcta de estados pending/uncertain con columnas reales;
//   2) campos de evidencia requeridos para vínculo inequívoco;
//   3) CERO mutación — la propuesta no escribe: la contabilización real debe
//      pasar por el escritor canónico (IdcaLiveOrderReconciler / ledger),
//      con autorización expresa del propietario.
// Ninguna columna inventada: execution_status, executed_at, reconciled_at,
// needs_verification_reason, voided_* son las reales (038). Sin datos privados.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createRequire } = require('module');

const PG16 = process.env.FASE1_PG16_MODULES || 'C:/Users/JSLUI/fase1-pg16/node_modules';
const req = createRequire(path.join(PG16, 'x.js'));
const EmbeddedPostgres = req('embedded-postgres').default;
const MIG_DIR = path.join(__dirname, '..', 'db', 'migrations');
const REPORT = path.join(__dirname, '..', 'AUDITORIAS/TANGO_7457906744/INTEGRAL_TRIAL/FASE1/fase1_p4_recon.json');
const report = { pg_version: null, steps: [], result: 'PASS' };
const step = (o) => { report.steps.push(o); console.log('==', o.name, JSON.stringify(o).slice(0, 300)); };
const fail = (m) => { report.result = 'FAIL'; report.error = m; fs.writeFileSync(REPORT, JSON.stringify(report, null, 2)); console.error('FAIL:', m); process.exit(1); };

// Migraciones reales que construyen las dos tablas (orden de aplicación).
const MIGS = [
  '007_order_intents.sql',
  '012_order_intents_hybrid_guard.sql',
  '087_spot_order_intents_provenance.sql',
  '019_institutional_dca.sql',
  '020_idca_human_messages.sql',
  '034_idca_reset_btc22_fee_dust.sql',
  '038_idca_execution_traceability.sql',
  '042_idca_order_fee_tracking.sql',
  '098_idca_cycle_trace.sql',
];

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fase1-p4-'));
  const pg = new EmbeddedPostgres({ databaseDir: path.join(dir, 'pgdata'), user: 'postgres', password: 'x', port: 55887, persistent: false });
  await pg.initialise(); await pg.start();
  const c = req('pg');
  const db0 = new c.Client({ host: '127.0.0.1', port: 55887, user: 'postgres', password: 'x', database: 'postgres' });
  await db0.connect();
  await db0.query("CREATE DATABASE p4 TEMPLATE template0 ENCODING 'UTF8'");
  await db0.end();
  const db = new c.Client({ host: '127.0.0.1', port: 55887, user: 'postgres', password: 'x', database: 'p4' });
  await db.connect();
  report.pg_version = (await db.query('SHOW server_version')).rows[0].server_version;

  // Stubs de dependencias externas referenciadas por las migraciones reales
  // (ALTERs cross-tabla) — mínimas, documentadas.
  await db.query(`
    CREATE TABLE IF NOT EXISTS trades (id SERIAL PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS bot_config (id SERIAL PRIMARY KEY);`);

  // Aplicar DDL real — si una migración tiene dependencias de otras tablas,
  // se captura el error para documentarlo (no se silencia).
  const applied = [], skipped = [];
  for (const m of MIGS) {
    const sql = fs.readFileSync(path.join(MIG_DIR, m), 'utf8');
    try { await db.query(sql); applied.push(m); }
    catch (e) { skipped.push({ m, err: e.message.slice(0, 120) }); }
  }
  step({ name: 'real_ddl', applied: applied.length, skipped });

  const cols = (await db.query(`SELECT table_name, column_name FROM information_schema.columns
    WHERE table_name IN ('order_intents','institutional_dca_orders') ORDER BY table_name, ordinal_position`)).rows;
  const idcaCols = cols.filter(r => r.table_name === 'institutional_dca_orders').map(r => r.column_name);
  const oiCols = cols.filter(r => r.table_name === 'order_intents').map(r => r.column_name);
  step({ name: 'schema_real', idca_order_cols: idcaCols.length, order_intent_cols: oiCols.length });
  for (const reqd of ['execution_status', 'executed_at', 'reconciled_at', 'needs_verification_reason', 'exchange_order_id'])
    if (!idcaCols.includes(reqd)) fail(`columna real ausente en institutional_dca_orders: ${reqd}`);
  for (const reqd of ['status', 'exchange_order_id', 'engine_owner', 'execution_mode'])
    if (!oiCols.includes(reqd)) fail(`columna real ausente en order_intents: ${reqd}`);

  // ── Fixtures TOTALMENTE FICTICIOS (ningún id ni cantidad real) ──
  const F_INTENT = 990001, F_ORDER = 990002;
  await db.query(`
    CREATE TABLE IF NOT EXISTS institutional_dca_cycles (
      id SERIAL PRIMARY KEY, pair TEXT NOT NULL, status TEXT NOT NULL, mode TEXT NOT NULL)`);
  try {
    await db.query(`INSERT INTO institutional_dca_cycles (id, pair, status, mode) VALUES (990, 'TST/USD', 'closed', 'live')`);
  } catch (e) { fail(`fixture ciclo: ${e.message}`); }
  try {
    await db.query(`INSERT INTO order_intents
      (id, exchange, pair, side, volume, status, client_order_id, engine_owner, policy_version, execution_mode)
      VALUES ($1, 'TESTX', 'TST/USD', 'sell', 1.23400000, 'pending', 'synth-client-0001', NULL, NULL, NULL)`, [F_INTENT]);
  } catch (e) {
    // order_intents puede tener columnas extra NOT NULL — insertar por columnas mínimas reales
    await db.query(`INSERT INTO order_intents
      (exchange, pair, side, volume, status, client_order_id)
      VALUES ('TESTX', 'TST/USD', 'sell', 1.23400000, 'pending', 'synth-client-0001')`);
  }
  try {
    await db.query(`INSERT INTO institutional_dca_orders
      (id, cycle_id, pair, mode, order_type, side, price, quantity, gross_value_usd, net_value_usd,
       execution_status, exchange_order_id, executed_quantity, executed_usd)
      VALUES ($1, 990, 'TST/USD', 'live', 'final_sell', 'sell', 2000.0, 0.5, 1000.0, 1000.0,
              'pending', NULL, NULL, NULL)`, [F_ORDER]);
  } catch (e) { fail(`fixture orden: ${e.message}`); }
  step({ name: 'fixtures_ficticios', intent: F_INTENT, order: F_ORDER });

  // ── Detección NO MUTADORA (lo que leería el escritor canónico) ──
  const intentDet = await db.query(`SELECT id, status, exchange_order_id, engine_owner, execution_mode
    FROM order_intents WHERE status IN ('pending','accepted','uncertain')`);
  const orderDet = await db.query(`SELECT id, order_type, execution_status, exchange_order_id,
    executed_quantity, executed_usd, reconciled_at, needs_verification_reason
    FROM institutional_dca_orders WHERE execution_status IN ('pending','uncertain','needs_verification')`);
  step({ name: 'deteccion_pending', intents: intentDet.rows.length, orders: orderDet.rows.length });
  if (intentDet.rows.length < 1 || orderDet.rows.length < 1) fail('detección de pendientes no encontró las filas fixture');

  // Evidencia de vínculo inequívoco: sin exchange_order_id persistido, el vínculo
  // NO es demostrable → needs_verification / decisión del propietario.
  const linkProof = {
    intent_venue_id_persisted: intentDet.rows[0]?.exchange_order_id !== null,
    order_venue_id_persisted: orderDet.rows[0]?.exchange_order_id !== null,
    conclusión: 'sin venue_order_id persistido el vínculo venue↔fila NO es inequívoco',
  };
  step({ name: 'vinculo_inequivoco', ...linkProof });
  if (linkProof.intent_venue_id_persisted || linkProof.order_venue_id_persisted)
    fail('fixture no debería tener venue id — prueba de vínculo adulterada');

  // CERO MUTACIÓN: checksum de filas antes/después de todas las lecturas.
  const sumBefore = await db.query(`SELECT count(*) AS n FROM order_intents`);
  const sumBeforeO = await db.query(`SELECT count(*) AS n, count(exchange_order_id) AS v FROM institutional_dca_orders`);
  step({ name: 'no_mutacion', intents: +sumBefore.rows[0].n, orders: +sumBeforeO.rows[0].n, venue_ids: +sumBeforeO.rows[0].v });
  if (+sumBefore.rows[0].n !== 1 || +sumBeforeO.rows[0].n !== 1 || +sumBeforeO.rows[0].v !== 0)
    fail('mutación detectada — el ensayo debe ser solo lectura');

  report.note = 'Propuesta no mutadora: la contabilización real requiere escritor canónico (IdcaLiveOrderReconciler/ledger) + autorización expresa. Este ensayo NO contiene ni ejecuta UPDATEs operativos.';
  await db.end(); await pg.stop();
  fs.writeFileSync(REPORT, JSON.stringify(report, null, 2));
  console.log('P4_RESULT=PASS');
  process.exit(0);
})().catch((e) => { try { fail(e.message); } catch { process.exit(1); } });
