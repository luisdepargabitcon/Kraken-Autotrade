// P-4 — Ensayo sintético de reconciliación contable idempotente.
// Fixture en PG16.11 embebido: intent 18852-análogo (sin confirmar) y orden 878-análoga
// (final_sell pending con fill en venue). Rehearsal de la propuesta:
//   1) UPDATE guardado por estado + marca de reconciliación (idempotente).
//   2) Nunca re-emite (cero INSERT nuevos tras reconciliar).
//   3) Segunda pasada = 0 filas modificadas (idempotencia real).
'use strict';
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createRequire } = require('module');

const PG16 = process.env.FASE1_PG16_MODULES || 'C:/Users/JSLUI/fase1-pg16/node_modules';
const req = createRequire(path.join(PG16, 'x.js'));
const EmbeddedPostgres = req('embedded-postgres').default;
const REPORT = path.join(__dirname, '..', 'AUDITORIAS/TANGO_7457906744/INTEGRAL_TRIAL/FASE1/fase1_p4_recon.json');
const report = { steps: [], result: 'PASS' };
const step = (o) => { report.steps.push(o); console.log(o.name, JSON.stringify(o).slice(0, 200)); };
const fail = (m) => { report.result = 'FAIL'; report.error = m; fs.writeFileSync(REPORT, JSON.stringify(report, null, 2)); process.exit(1); };

const DDL = `
CREATE TABLE order_intents (
  id bigint PRIMARY KEY, pair text, side text, volume numeric(24,8),
  status text, exchange_order_id text, engine_owner text,
  policy_version text, execution_mode text,
  reconciliation_state text, reconciled_at timestamptz);
CREATE TABLE institutional_dca_orders (
  id bigint PRIMARY KEY, cycle_id int, pair text, side text, kind text,
  status text, exchange_order_id text, volume numeric(24,8),
  filled_at timestamptz, reconciliation_state text, reconciled_at timestamptz);
INSERT INTO order_intents VALUES
  (18852,'SOL-USD','sell',0.59305500,'pending',NULL,NULL,NULL,NULL,NULL,NULL);
INSERT INTO institutional_dca_orders VALUES
  (878,67,'ETH/USD','sell','final_sell','pending',NULL,0.36141509,NULL,NULL,NULL);`;

// Propuesta idempotente: UPDATE únicamente sobre pending + reconciliation_state IS NULL.
// 18852-análogo: sin match exacto de client_id en venue => 'unconfirmed_manual' (NO se marca filled).
// 878-análogo: evidencia verificada por el propietario => 'filled_by_verification' con id de venue.
const RECON = (venueId, intentMatch) => `
BEGIN;
-- intent sin confirmación exacta: clasificar pendiente de decisión manual; jamás filled automático
UPDATE order_intents SET reconciliation_state=${
    intentMatch ? "'filled_by_verification'" : "'unconfirmed_manual'"},
  reconciled_at=now()
 WHERE id=18852 AND status='pending' AND reconciliation_state IS NULL;
-- orden verificada en venue: marcar fill verificado, registrar exchange_order_id, NO re-emitir
UPDATE institutional_dca_orders SET status='filled', filled_at='2026-12-19T17:12:12Z',
  exchange_order_id='${venueId}', reconciliation_state='filled_by_verification', reconciled_at=now()
 WHERE id=878 AND status='pending' AND reconciliation_state IS NULL;
COMMIT;`;

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fase1-p4-'));
  const pg = new EmbeddedPostgres({ databaseDir: path.join(dir, 'pgdata'), user: 'postgres', password: 'x', port: 55887, persistent: false });
  await pg.initialise(); await pg.start();
  const c = req('pg'); const db = new c.Client({ host: '127.0.0.1', port: 55887, user: 'postgres', password: 'x', database: 'postgres' });
  await db.connect();
  report.pg_version = (await db.query('SHOW server_version')).rows[0].server_version;
  await db.query(DDL);
  step({ name: 'fixture', intents: 1, orders: 1, states: 'pending' });

  // Pasada 1: 18852 sin match exacto (evidencia real del inventario venue)
  const r1 = await db.query(RECON('6b26baeb-xxxx', false));
  const n1 = r1.reduce((a, r) => a + (r.rowCount || 0), 0);
  step({ name: 'recon_pass1', rows_affected: n1, expected: 2 });
  if (n1 !== 2) fail('pass1 debe modificar exactamente 2 filas');

  const s1 = await db.query(`SELECT
    (SELECT reconciliation_state FROM order_intents WHERE id=18852) AS intent_state,
    (SELECT status FROM order_intents WHERE id=18852) AS intent_status,
    (SELECT status FROM institutional_dca_orders WHERE id=878) AS ord_status,
    (SELECT exchange_order_id IS NOT NULL FROM institutional_dca_orders WHERE id=878) AS ord_has_venue`);
  step({ name: 'state_after_pass1', ...s1.rows[0] });
  if (s1.rows[0].intent_state !== 'unconfirmed_manual') fail('intent 18852 no debe marcarse filled sin match exacto');
  if (s1.rows[0].ord_status !== 'filled') fail('orden 878 debe quedar filled tras verificación');

  // Pasada 2 (re-ejecución): debe ser no-op estricto
  const r2 = await db.query(RECON('6b26baeb-xxxx', false));
  const n2 = r2.reduce((a, r) => a + (r.rowCount || 0), 0);
  step({ name: 'recon_pass2_idempotent', rows_affected: n2, expected: 0 });
  if (n2 !== 0) fail('segunda pasada no es no-op: idempotencia rota');

  // No-reemisión: ningún INSERT nuevo ni intents activos con owner REAL
  const em = await db.query(`SELECT
    (SELECT count(*) FROM order_intents) AS total_intents,
    (SELECT count(*) FROM order_intents WHERE engine_owner IS NOT NULL) AS engine_owned`);
  step({ name: 'no_reemission', ...em.rows[0] });
  if (+em.rows[0].total_intents !== 1) fail('se insertaron intents nuevos');

  await db.end(); await pg.stop();
  fs.writeFileSync(REPORT, JSON.stringify(report, null, 2));
  console.log('P4_RESULT=PASS');
  process.exit(0);
})().catch((e) => fail(e.message));
