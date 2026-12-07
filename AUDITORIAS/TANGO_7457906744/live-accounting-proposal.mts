import fs from 'node:fs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import ts from 'typescript';

const atomicPath = 'server/services/institutionalDca/IdcaLiveAtomicApply.ts';
const reconcilePath = 'server/services/institutionalDca/IdcaLiveOrderReconciler.ts';
const atomicOriginal = fs.readFileSync(atomicPath, 'utf8').replace(/\r\n/g, '\n');
const reconcileOriginal = fs.readFileSync(reconcilePath, 'utf8').replace(/\r\n/g, '\n');
let atomic = atomicOriginal;
function replace(old: string, value: string) {
  assert.equal(atomic.split(old).length, 2, 'unique proposal anchor');
  atomic = atomic.replace(old, value);
}
replace('export interface AtomicBuyInput {\n  side: "buy";', 'export interface AtomicBuyInput {\n  side: "buy";\n  deltaCostBasisFeeUsd: number;');
replace('  const grossValue = e.deltaQty > 0\n    ? e.deltaGrossValueUsd * (qtyToApply / e.deltaQty)', `  if (!Number.isFinite(e.deltaCostBasisFeeUsd) || e.deltaCostBasisFeeUsd < 0 || !(e.deltaQty > 0)) {
    throw new Error('IDCA_FEE_COST_BASIS_EVIDENCE_REQUIRED');
  }
  const costBasisFeeUsd = e.deltaCostBasisFeeUsd * (qtyToApply / e.deltaQty);
  const grossValue = e.deltaQty > 0
    ? e.deltaGrossValueUsd * (qtyToApply / e.deltaQty)`);
replace('  const newCapital = oldCapital + grossValue;', '  const newCapital = oldCapital + grossValue + costBasisFeeUsd;');
replace('    total_cost_basis_usd: (oldCostBasis + grossValue).toFixed(2),', '    total_cost_basis_usd: (oldCostBasis + grossValue + costBasisFeeUsd).toFixed(2),');
replace('    gross_value_usd: Math.max(0, grossValue - feesUsd).toFixed(2),', '    gross_value_usd: grossValue.toFixed(2),');
replace('    net_value_usd: grossValue.toFixed(2),', '    net_value_usd: (grossValue + costBasisFeeUsd).toFixed(2),');
const oldFee = 'if (Number.isFinite(feeRaw) && feeRaw !== 0) { fees += fee; feeSeen = true; }';
assert.equal(reconcileOriginal.split(oldFee).length, 2);
const reconcile = reconcileOriginal.replace(oldFee, 'if (Number.isFinite(feeRaw)) { fees += fee; feeSeen = true; }');
async function load(source: string, extra = '') {
  const code = ts.transpileModule(source.replace(/^import .*;\n/gm, '') + extra, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  return import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));
}
const before = await load(atomicOriginal), after = await load(atomic);
const aggBefore = await load(reconcileOriginal, '\nexport { aggregateFills };');
const aggAfter = await load(reconcile, '\nexport { aggregateFills };');
const cycle = { id: 1, pair: 'BTC/USD', status: 'active', total_quantity: '0', capital_used_usd: '0', total_cost_basis_usd: '0' };
const input = { side: 'buy', cumulativeFilledQty: 1, cumulativeNetFilledQty: 1, cumulativeGrossValueUsd: 100, cumulativeFeesUsd: 1, deltaQty: 1, deltaGrossValueUsd: 100, deltaFeesUsd: 1, deltaCostBasisFeeUsd: 1, averagePrice: 100, orderType: 'base_buy', triggerReason: 'initial_buy', terminal: true, entrySource: 'normal' };
let passed = 0;
function test(name: string, body: () => void) { body(); passed++; console.log('PASS', name); }
test('diagnostic original quote fee excluded', () => assert.equal(before.computeBuyApplication(cycle, [], input, 0, 'synthetic').cyclePatch.capital_used_usd, '100.00'));
test('proposal quote USD fee increases cost to 101', () => {
  const r = after.computeBuyApplication(cycle, [], input, 0, 'synthetic');
  assert.equal(r.cyclePatch.capital_used_usd, '101.00');
  assert.equal(r.cyclePatch.total_cost_basis_usd, '101.00');
  assert.equal(r.orderRow.gross_value_usd, '100.00');
  assert.equal(r.orderRow.net_value_usd, '101.00');
});
test('base fee reduces quantity without double charging quote cost', () => {
  const r = after.computeBuyApplication(cycle, [], { ...input, cumulativeNetFilledQty: 0.99, deltaCostBasisFeeUsd: 0 }, 0, 'synthetic');
  assert.equal(r.cyclePatch.total_quantity, '0.99000000');
  assert.equal(r.cyclePatch.capital_used_usd, '100.00');
});
test('zero quote fee stays zero', () => {
  const r = after.computeBuyApplication(cycle, [], { ...input, deltaFeesUsd: 0, deltaCostBasisFeeUsd: 0 }, 0, 'synthetic');
  assert.equal(r.cyclePatch.capital_used_usd, '100.00');
});
test('unknown fee denomination is not guessed from net quantity', () => {
  assert.throws(() => after.computeBuyApplication(cycle, [], { ...input, deltaCostBasisFeeUsd: undefined }, 0, 'synthetic'), /FEE_COST_BASIS_EVIDENCE/);
});
test('only unapplied partial delta and its fee are added', () => {
  const r = after.computeBuyApplication({ ...cycle, total_quantity: '0.5', capital_used_usd: '50.50', total_cost_basis_usd: '50.50' }, [], { ...input, triggerReason: 'safety_buy' }, 0.5, 'synthetic');
  assert.equal(r.cyclePatch.total_quantity, '1.00000000');
  assert.equal(r.cyclePatch.capital_used_usd, '101.00');
});
test('same quantity replay does not apply again', () => assert.equal(after.computeBuyApplication(cycle, [], input, 1, 'synthetic'), null));
test('diagnostic original loses explicit zero fee evidence', () => assert.equal(aggBefore.aggregateFills([{ id: 's', quantity: 1, price: 100, fee: 0 }], 1).feeSeen, false));
test('explicit zero fee evidence is retained', () => {
  const r = aggAfter.aggregateFills([{ id: 's', quantity: 1, price: 100, fee: 0 }], 1);
  assert.equal(r.feeSeen, true); assert.equal(r.fees, 0);
});
test('absent fee does not become known zero', () => assert.equal(aggAfter.aggregateFills([{ id: 's', quantity: 1, price: 100 }], 1).feeSeen, false));
for (const [file, original] of [[atomicPath, atomicOriginal], [reconcilePath, reconcileOriginal]]) {
  assert.equal(fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n'), original);
}
if (process.env.TANGO_NEGATIVE_CONTROL === '1') assert.fail('TANGO_NEGATIVE_CONTROL');
const patch = spawnSync('python', ['-X', 'utf8', '-c', 'import sys,json,difflib;xs=json.load(sys.stdin);sys.stdout.write("".join("".join(difflib.unified_diff(x["before"].splitlines(True),x["after"].splitlines(True),fromfile="a/"+x["path"],tofile="b/"+x["path"])) for x in xs))'], {
  input: JSON.stringify([{ path: atomicPath, before: atomicOriginal, after: atomic }, { path: reconcilePath, before: reconcileOriginal, after: reconcile }]), encoding: 'utf8', maxBuffer: 4 * 1024 * 1024,
});
assert.equal(patch.status, 0, patch.stderr);
fs.writeFileSync(new URL('./live-accounting-proposal.patch', import.meta.url), patch.stdout.replace(/\r\n/g, '\n'));
const result = { passed, failed: 0, sourceUnchanged: true, appliedInMemoryOnly: true, adopted: false,
  sourceHashes: Object.fromEntries([[atomicPath, atomicOriginal], [reconcilePath, reconcileOriginal]].map(([p,s]) => [p,createHash('sha256').update(s).digest('hex')])),
  integrationGates: ['fee currency and conversion evidence must flow from venue adapter through cumulative aggregation, locked intent metadata and every caller', 'base-asset fee is represented by net quantity, never charged again as quote fee', 'late fees without quantity delta, rebates, closed cycles and restart need separate durable-adjustment tests', 'full caller typecheck and strategy/TP/capital impact review required before adoption', 'historical records unchanged; never rewrite or backfill actual accounting'] };
fs.writeFileSync(new URL('./live-accounting-proposal.json', import.meta.url), JSON.stringify(result, null, 2) + '\n');
console.log(JSON.stringify(result));
