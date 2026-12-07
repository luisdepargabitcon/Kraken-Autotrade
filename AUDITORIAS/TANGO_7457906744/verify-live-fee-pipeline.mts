import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { PgDialect } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { rawOriginals, originals, proposals, loadIsolated } from './live-fee-pipeline-proposal.mts';
import { deterministicClientOrderId } from '../../server/services/deterministicClientOrderId.ts';

const require = createRequire(import.meta.url);
const isolatedTestEnv = path.resolve('AUDITORIAS/TANGO_7457906744/test-env');
const embeddedPostgresEntry = require.resolve('embedded-postgres', { paths: [isolatedTestEnv] });

const atomicFile = 'server/services/institutionalDca/IdcaLiveAtomicApply.ts';
const reconcileFile = 'server/services/institutionalDca/IdcaLiveOrderReconciler.ts';
const venueFile = 'server/services/exchanges/RevolutXService.ts';
const hash = (s: string) => createHash('sha256').update(s).digest('hex');
const assertions: string[] = [];
let pg: any;
let db: any;
let nativePool: any;
const realPostgres = process.env.TANGO_REAL_PG === '1';
let a: any;
let r: any;
let store: any;
let id = 2000;
let callsToPlaceOrder = 0;
const atomicDispatch: any[] = [];
let backendPids: number[] = [];
const events: any[] = [];
const fixtureSource = fs.readFileSync('server/services/institutionalDca/__tests__/idcaRealPgConcurrency.test.ts', 'utf8');
const ast = ts.createSourceFile('schema.ts', fixtureSource, ts.ScriptTarget.Latest, true);
const schemaSource = ast.statements.filter(node => ts.isFunctionDeclaration(node) && ['mig', 'strip', 'execSchema'].includes(node.name?.text ?? '')).map(node => node.getText(ast)).join('\n');
const schema = loadIsolated(schemaSource + '\nexport { execSchema };', { fs, path, sql });
const venueAst = ts.createSourceFile('venue.ts', proposals.get(venueFile)!, ts.ScriptTarget.Latest, true);
const service = venueAst.statements.find(node => ts.isClassDeclaration(node) && node.name?.text === 'RevolutXService') as ts.ClassDeclaration;
const method = service.members.find(node => ts.isMethodDeclaration(node) && node.name.getText(venueAst) === 'getFills')!;
const feeHelper = venueAst.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'readStrictFillFee')!;
const reader = loadIsolated(`${feeHelper.getText(venueAst)}\nexport const reader = { ${method.getText(venueAst)} };`, { REVOLUTX_PRIORITY: { P1_RECONCILIATION: 1 } }).reader;

async function boot(candidate = true) {
  if (pg) await pg.close();
  if (realPostgres) {
    const { default: EmbeddedPostgres } = await import(pathToFileURL(embeddedPostgresEntry).href);
    const { Pool } = await import('pg');
    const { drizzle: nativeDrizzle } = await import('drizzle-orm/node-postgres');
    const port = 20000 + (process.pid % 20000);
    const embedded = new EmbeddedPostgres({ databaseDir: path.join(os.tmpdir(), `tango-fee-${process.pid}-${Date.now()}`),
      user: 'fee_fixture', password: 'fee_fixture', port, persistent: false, initdbFlags: ['--encoding=UTF8', '--locale=C'] });
    pg = { exec: async (query: string) => nativePool.query(query), close: async () => { try { await nativePool?.end(); } finally { await embedded.stop(); } } };
    await embedded.initialise(); await embedded.start();
    nativePool = new Pool({ host: '127.0.0.1', port, user: 'fee_fixture', password: 'fee_fixture', database: 'postgres', max: 8 });
    db = nativeDrizzle(nativePool);
  } else {
    pg = new PGlite(); db = drizzle(pg);
  }
  const dialect = new PgDialect();
  await schema.execSchema({ execute: async (query: any) => { const q = dialect.sqlToQuery(query); assert.equal(q.params.length, 0); return pg.exec(q.sql); } });
  a = loadIsolated((candidate ? proposals : originals).get(atomicFile)!, { defaultDb: db, sql });
  const forbidden = () => { throw new Error('Non-atomic financial port must not execute'); };
  r = loadIsolated((candidate ? proposals : originals).get(reconcileFile)!, { db, sql,
    applyReconciledOutcomeAtomic: (params: any) => a.applyReconciledOutcomeAtomic(params, atomicDispatch.shift() ?? db), defaultIdcaAccountingPort: {},
    applyReconciledBuyEffect: forbidden, applyReconciledSellEffect: forbidden, deterministicClientOrderId,
    idcaRepo: { createEvent: async (event: any) => { events.push(event); } },
  });
  store = new r.DrizzleIdcaIntentStore();
}
async function fixture({ side = 'buy', quantity = 0, cost = 0, reason = 'initial_buy', volume = 1, status = 'active' } = {}) {
  const cycleId = ++id;
  await db.execute(sql`insert into institutional_dca_cycles (id,pair,mode,status,total_quantity,capital_used_usd,total_cost_basis_usd,avg_entry_price,buy_count)
    values (${cycleId},'BTC/USD','live',${status},${String(quantity)},${String(cost)},${String(cost)},'100',0)`);
  const intent = { clientOrderId: `fee-${cycleId}`, exchange: 'revolutx', pair: 'BTC/USD', side, volume, status: 'accepted_pending',
    exchangeOrderId: `order-${cycleId}`, internalIntentId: `fee-${cycleId}`, engineOwner: 'IDCA', executionMode: 'live', lotId: String(cycleId),
    reason: a.encodeIntentMeta({ reason }), fillPrice: null, fillVolume: null, feeUsd: null };
  assert.equal(await store.insert(intent), true);
  return { cycleId, intent };
}
function fill(intent: any, fee?: number, asset?: string, extra: Record<string, unknown> = {}) {
  return { id: `${intent.clientOrderId}-fill`, order_id: intent.exchangeOrderId, symbol: 'BTC-USD', side: intent.side,
    price: '100', quantity: '1', created_at: '2026-01-01T00:00:00Z', ...(fee !== undefined ? { fee } : {}), ...(asset ? { fee_currency: asset } : {}), ...extra };
}
function venue(fills: any[], status = 'FILLED') {
  return { placeOrder: async () => { callsToPlaceOrder++; throw new Error('Fixture forbids submission'); },
    getOrder: async () => ({ id: fills[0]?.order_id, status, filledSize: fills.reduce((sum, f) => sum + Number(f.quantity), 0) }),
    getFills: async (p: any) => reader.getFills.call({ initialized: true, formatPair: (pair: string) => pair.replace('/', '-'), buildQueryString: () => '',
      signedFetch: async () => ({ ok: true, status: 200, json: async () => fills }) }, { ...p, strict: true }) };
}
async function inspect(f: any) {
  const cycle: any = (await db.execute(sql`select * from institutional_dca_cycles where id=${f.cycleId}`)).rows[0];
  const orders: any[] = (await db.execute(sql`select * from institutional_dca_orders where cycle_id=${f.cycleId} order by id`)).rows;
  const current = await store.get(f.intent.clientOrderId);
  return { cycle, orders, current, meta: a.decodeIntentMeta(current.reason) };
}
async function check(name: string, run: () => Promise<void>) { await run(); assertions.push(name); console.log('PASS', name); }
try {
  await boot(false);
  const original = await fixture();
  await r.reconcileIntent(original.intent, venue([fill(original.intent, 1, 'USD')]), store, 1, {}, { deferBuyAccounting: true });
  const originalDeferred = await inspect(original);
  assert.equal(originalDeferred.orders.length, 0);
  assert.equal(originalDeferred.meta.applied, true);
  const originalDeferredDefect = { orders: originalDeferred.orders.length, appliedQty: originalDeferred.meta.appliedQty, applied: originalDeferred.meta.applied };
  await boot();
  await check('USD quote fee travels through actual adapter, reconciler, transaction, order and metadata', async () => {
    const f = await fixture();
    const result = await r.reconcileIntent(f.intent, venue([fill(f.intent, 1, 'USD')]), store);
    assert.equal(result.state, 'filled');
    const state = await inspect(f);
    assert.equal(Number(state.cycle.capital_used_usd), process.env.TANGO_NEGATIVE_CONTROL === '1' ? 102 : 101);
    assert.equal(Number(state.cycle.total_cost_basis_usd), 101);
    assert.equal(Number(state.orders[0].gross_value_usd), 100);
    assert.equal(Number(state.orders[0].net_value_usd), 101);
    assert.equal(state.meta.appliedCostBasisFeeUsd, 1);
    assert.equal(state.meta.appliedFeeEvidence[0].feeAsset, 'USD');
    assert.equal(state.meta.applied, true);
    const replay = await r.reconcileIntent(await store.get(f.intent.clientOrderId), venue([fill(f.intent, 1, 'USD')]), store);
    assert.deepEqual(replay.newlyAppliedFillIds, []);
    assert.equal((await inspect(f)).orders.length, 1);
  });
  await check('base fee reduces net inventory without another quote charge', async () => {
    const f = await fixture();
    await r.reconcileIntent(f.intent, venue([fill(f.intent, 0.01, 'BTC')]), store);
    const s = await inspect(f);
    assert.equal(Number(s.cycle.total_quantity), 0.99);
    assert.equal(Number(s.cycle.capital_used_usd), 100);
    assert.equal(s.meta.appliedNetQty, 0.99);
    assert.equal(s.meta.appliedCostBasisFeeUsd, 0);
    assert.equal(s.meta.appliedFeeEvidence[0].valuation, 'same_fill_price_usd');
  });
  await check('explicit zero never uses commission or an estimated preset', async () => {
    const f = await fixture();
    const result = await r.reconcileIntent(f.intent, venue([fill(f.intent, 0, undefined, { commission: 5 })]), store);
    assert.equal(result.feeSource, 'venue'); assert.equal(result.feesUsd, 0); assert.equal(result.netFilledQty, 1);
    assert.equal(Number((await inspect(f)).cycle.capital_used_usd), 100);
  });
  for (const data of [
    { name: 'absent fee', fee: undefined, asset: undefined, code: 'fee_amount_evidence_missing' },
    { name: 'unknown denomination', fee: 1, asset: undefined, code: 'fee_currency_conversion_evidence_required' },
    { name: 'third asset without conversion', fee: 1, asset: 'EUR', code: 'fee_currency_conversion_evidence_required' },
    { name: 'rebate', fee: -1, asset: 'USD', code: 'fee_rebate_requires_durable_adjustment' },
  ]) {
    await check(`${data.name}: durable pending evidence, no accounting or fill marker advancement`, async () => {
      const f = await fixture();
      const result = await r.reconcileIntent(f.intent, venue([fill(f.intent, data.fee, data.asset)]), store);
      assert.equal(result.state, 'uncertain');
      const s = await inspect(f);
      assert.equal(s.orders.length, 0); assert.equal(s.meta.appliedQty, 0); assert.deepEqual(s.meta.fillIds, []);
      assert.equal(s.meta.applied, false); assert.ok(s.meta.accountingValidationIssues.includes(data.code));
      assert.equal((await store.listPending()).some((i: any) => i.clientOrderId === f.intent.clientOrderId), true);
    });
  }
  await check('a missing fee can arrive after restart and the original fill applies exactly once', async () => {
    const f = await fixture();
    await r.reconcileIntent(f.intent, venue([fill(f.intent)]), store);
    store = new r.DrizzleIdcaIntentStore();
    await r.reconcileIntent(await store.get(f.intent.clientOrderId), venue([fill(f.intent, 1, 'USD')]), store);
    const s = await inspect(f);
    assert.equal(s.orders.length, 1); assert.equal(Number(s.cycle.capital_used_usd), 101);
    assert.equal(s.meta.applied, true); assert.deepEqual(s.meta.accountingValidationIssues, []);
  });
  await check('partial fills with different prices and base fees catch up from locked cumulative values', async () => {
    const f = await fixture({ volume: 2, reason: 'safety_buy' });
    const first = fill(f.intent, 0.01, 'BTC', { id: 'partial-first', quantity: 1, price: 100 });
    const second = fill(f.intent, 0.02, 'BTC', { id: 'partial-second', quantity: 1, price: 200 });
    await r.reconcileIntent(f.intent, venue([first], 'OPEN'), store, 2);
    await r.reconcileIntent(f.intent, venue([first, second]), store, 2);
    const s = await inspect(f);
    assert.equal(Number(s.cycle.capital_used_usd), 300);
    assert.equal(Number(s.cycle.total_quantity), 1.97);
    assert.equal(s.orders.length, 2);
    assert.equal(Number(s.orders[1].gross_value_usd), 200);
    assert.equal(Number(s.orders[1].net_base_qty), 0.98);
    assert.equal(s.meta.appliedFeeEvidence.length, 2);
  });
  await check('stale concurrent reconciliation recomputes price and quote fee from locked applied metadata', async () => {
    const f = await fixture({ volume: 2, reason: 'safety_buy' });
    const first = fill(f.intent, 1, 'USD', { id: 'race-first', price: 100 });
    const second = fill(f.intent, 1, 'USD', { id: 'race-second', price: 200 });
    await r.reconcileIntent(f.intent, venue([first], 'OPEN'), store, 2);
    const reconcileStale = () => r.reconcileIntent(f.intent, venue([first, second]), store, 2);
    if (realPostgres) {
      const { drizzle: nativeDrizzle } = await import('drizzle-orm/node-postgres');
      const clients = await Promise.all([nativePool.connect(), nativePool.connect()]);
      try {
        backendPids = await Promise.all(clients.map(async client => (await client.query('select pg_backend_pid() as pid')).rows[0].pid));
        assert.equal(new Set(backendPids).size, 2);
        atomicDispatch.push(...clients.map(client => nativeDrizzle(client)));
        await Promise.all([reconcileStale(), reconcileStale()]);
      } finally { atomicDispatch.length = 0; clients.forEach(client => client.release()); }
    } else {
      await reconcileStale(); await reconcileStale();
    }
    const s = await inspect(f);
    assert.equal(s.orders.length, 2);
    assert.equal(Number(s.orders[1].gross_value_usd), 200);
    assert.equal(Number(s.cycle.capital_used_usd), 302);
    assert.equal(s.meta.appliedCostBasisFeeUsd, 2);
    assert.equal(s.meta.appliedGrossUsd, 300);
  });
  await check('late fee without quantity delta is preserved as pending, never silently booked or marked applied', async () => {
    const f = await fixture();
    await r.reconcileIntent(f.intent, venue([fill(f.intent, 0, 'USD')]), store);
    await r.reconcileIntent(await store.get(f.intent.clientOrderId), venue([fill(f.intent, 1, 'USD')]), store);
    const s = await inspect(f);
    assert.equal(s.orders.length, 1); assert.equal(Number(s.cycle.capital_used_usd), 100);
    assert.equal(s.current.status, 'uncertain'); assert.equal(s.meta.appliedFeesUsd, 0);
    assert.equal(s.meta.appliedFeeEvidence[0].fee, 0); assert.equal(s.meta.observedFeeEvidence[0].fee, 1);
    assert.ok(s.meta.accountingValidationIssues.includes('late_fee_adjustment_ledger_required'));
  });
  await check('deferred terminal buy remains pending and can be reconciled after restart', async () => {
    const f = await fixture();
    await r.reconcileIntent(f.intent, venue([fill(f.intent, 1, 'USD')]), store, 1, {}, { deferBuyAccounting: true });
    let s = await inspect(f);
    assert.equal(s.orders.length, 0); assert.equal(s.meta.applied, false); assert.deepEqual(s.meta.fillIds, []);
    assert.equal((await store.listPending()).some((i: any) => i.clientOrderId === f.intent.clientOrderId), true);
    await r.reconcileIntent(await store.get(f.intent.clientOrderId), venue([fill(f.intent, 1, 'USD')]), store);
    s = await inspect(f); assert.equal(s.orders.length, 1); assert.equal(s.meta.applied, true);
  });
  await check('closed cycles never receive a retrospective buy or cost basis rewrite', async () => {
    const f = await fixture({ status: 'closed', quantity: 0, cost: 0 });
    await assert.rejects(r.reconcileIntent(f.intent, venue([fill(f.intent, 1, 'USD')]), store), /BUY_CYCLE_UNAVAILABLE/);
    const s = await inspect(f); assert.equal(s.orders.length, 0); assert.equal(Number(s.cycle.capital_used_usd), 0);
  });
  assert.equal(callsToPlaceOrder, 0);
  for (const [file, text] of rawOriginals) assert.equal(fs.readFileSync(file, 'utf8'), text);
  const patch = spawnSync('python', ['-X', 'utf8', '-c', 'import sys,json,difflib;xs=json.load(sys.stdin);sys.stdout.write("".join("".join(difflib.unified_diff(x["before"].splitlines(True),x["after"].splitlines(True),fromfile="a/"+x["file"],tofile="b/"+x["file"])) for x in xs))'],
    { input: JSON.stringify([...proposals].map(([file, after]) => ({ file, before: originals.get(file), after }))), encoding: 'utf8', maxBuffer: 4e6 });
  assert.equal(patch.status, 0, patch.stderr);
  fs.writeFileSync(new URL('./live-fee-pipeline-proposal.patch', import.meta.url), patch.stdout);
  const report = { passed: assertions.length, assertions, originalDeferredDefect, sourceHashes: Object.fromEntries([...rawOriginals].map(([file, text]) => [file, hash(text)])),
    proposedHashes: Object.fromEntries([...proposals].map(([file, text]) => [file, hash(text)])),
    sourceUnchanged: true, adopted: false, readyForRuntimeAdoption: false, callsToPlaceOrder,
    backendPids, database: realPostgres ? 'disposable native PostgreSQL' : 'in-memory PGlite',
    fixture: 'Actual adapter method -> actual reconciler -> actual atomic apply -> disposable SQL; imports removed and bindings injected. Event sink is a fixture.',
    limits: [realPostgres ? 'Two distinct backend PIDs are used for stale concurrent application.' : 'PGlite is not a multiconnection concurrency test.', 'Live Engine buy writers still use deferred/manual accounting and are NOT validated by this harness.',
      'Late fees, rebates and sell base-fee movements stay pending for an explicit durable-adjustment ledger, never booked as zero.',
      'Public venue schema and actual availability of fee evidence require review before any adoption.', 'Historical records are never rewritten.'] };
  fs.writeFileSync(new URL(realPostgres ? './live-fee-pipeline-real-pg.json' : './live-fee-pipeline-proposal.json', import.meta.url), JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify({ passed: assertions.length, adopted: false }));
} finally { if (pg) await pg.close(); }
