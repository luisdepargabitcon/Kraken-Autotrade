import fs from 'node:fs';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import ts from 'typescript';

const sourceHashes: Record<string, string> = {};
async function isolated(path: string, extra = '') {
  const original = fs.readFileSync(path, 'utf8');
  sourceHashes[path] = createHash('sha256').update(original).digest('hex');
  const source = original.replace(/^import .*;\r?\n/gm, '') + extra;
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
  const module = await import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));
  assert.equal(fs.readFileSync(path, 'utf8'), original);
  return module;
}
const a = await isolated('server/services/institutionalDca/IdcaLiveAtomicApply.ts');
const c = { id: 1, status: 'active', total_quantity: '1', capital_used_usd: '100', realized_pnl_usd: '0' };
const p = a.computeSellApplication(c, { side: 'sell', deltaQty: 0.999, deltaGrossValueUsd: 103.896, deltaFeesUsd: 0.1, averagePrice: 104, closePosition: true, orderType: 'sell', triggerReason: 'synthetic', cumulativeFilledQty: 0.999, cumulativeGrossValueUsd: 103.896, cumulativeFeesUsd: 0.1 });
assert.equal(p.closed, false);
assert.equal(p.cyclePatch.total_quantity, '0.00100000');
assert.equal(p.cyclePatch.capital_used_usd, '0.10');
console.log('PASS partial terminal sell keeps residual 0.001 and cost 0.10');
const input = { side: 'buy', cumulativeFilledQty: 1, cumulativeNetFilledQty: 1, cumulativeGrossValueUsd: 100, cumulativeFeesUsd: 1, deltaQty: 1, deltaGrossValueUsd: 100, deltaFeesUsd: 1, averagePrice: 100, orderType: 'base_buy', triggerReason: 'initial_buy', terminal: true, entrySource: 'normal' };
const empty = { ...c, total_quantity: '0', capital_used_usd: '0', total_cost_basis_usd: '0' };
const quote = a.computeBuyApplication(empty, [], input, 0, 'synthetic');
const base = a.computeBuyApplication(empty, [], { ...input, cumulativeNetFilledQty: 0.99 }, 0, 'synthetic');
assert.equal(base.cyclePatch.total_quantity, '0.99000000');
assert.equal(base.cyclePatch.capital_used_usd, '100.00');
console.log('PASS base-fee scenario retains net quantity 0.99 and gross paid cost 100');
const r = await isolated('server/services/institutionalDca/IdcaLiveOrderReconciler.ts', '\nexport { aggregateFills };\n');
const zero = r.aggregateFills([{ id: 'synthetic', quantity: 1, price: 100, fee: 0 }], 1);
const defects = [];
for (const [name, actual, expected] of [
  ['quote USD fee requires total paid cost 101', Number(quote.cyclePatch.capital_used_usd), 101],
  ['explicit venue fee zero is known evidence', zero.feeSeen, true],
]) {
  try { assert.equal(actual, expected); console.log('PASS', name); }
  catch { defects.push({ name, actual, expected }); console.log('DIAGNOSTIC_FAIL', name, JSON.stringify({ actual, expected })); }
}
const result = { regressionsPassed: 2, diagnosticDefects: defects, sourceHashes,
  sourceUnchanged: true, noNetworkOrDatabase: true, adopted: false,
  isolation: 'Actual source transpiled in memory with imports removed. No database, venue or repository dependency executes. Diagnostic failures are not passing product requirements.' };
fs.writeFileSync(new URL('./live-accounting-diagnostics.json', import.meta.url), JSON.stringify(result, null, 2) + '\n');
console.log(JSON.stringify(result));
if (defects.length) process.exitCode = 1;
