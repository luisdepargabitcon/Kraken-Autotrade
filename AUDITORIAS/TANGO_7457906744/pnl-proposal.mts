import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import ts from 'typescript';

const sourcePath = path.resolve('shared/idcaCyclePnl.ts');
const original = fs.readFileSync(sourcePath, 'utf8').replace(/\r\n/g, '\n');
let proposed = original;
function change(old: string, next: string) {
  assert.equal(proposed.split(old).length, 2, 'unambiguous source patch');
  proposed = proposed.replace(old, next);
}
change('  status?: string;\n  type?: string;', `  status?: string;
  executionStatus?: string;
  execution_status?: string;
  executionEvidence?: string;
  costBasisFeeUsd?: number | string | null;
  grossValueUsd?: number | string | null;
  netValueUsd?: number | string | null;
  grossBaseQty?: number | string | null;
  netBaseQty?: number | string | null;
  gross_base_qty?: number | string | null;
  net_base_qty?: number | string | null;
  type?: string;`);
change('  pair?: string | null;\n  status?: string;', '  pair?: string | null;\n  mode?: string;\n  status?: string;');
change('function getOrderValueUsd(order: IdcaCyclePnlOrder): number {\n  return readNumber(', `function getOrderValueUsd(order: IdcaCyclePnlOrder): number {
  const gross = readNumber(order.grossValueUsd, order.gross_value_usd);
  if (gross > 0) return gross;
  const net = readNumber(order.netValueUsd, order.net_value_usd);
  if (net > 0) return normalizeOrderSide(order) === 'buy' ? net - readNumber(order.costBasisFeeUsd) : net + getOrderFeeUsd(order);
  return readNumber(`);
change('function getOrderQuantity(order: IdcaCyclePnlOrder): number {\n  return readNumber(', `function getOrderQuantity(order: IdcaCyclePnlOrder): number {
  const base = normalizeOrderSide(order) === 'buy'
    ? readNumber(order.netBaseQty, order.net_base_qty)
    : readNumber(order.grossBaseQty, order.gross_base_qty);
  if (base > 0) return base;
  return readNumber(`);
change('/**\n * Get order price from multiple field variants.\n */', `function getOrderCostBasisFeeUsd(order: IdcaCyclePnlOrder): number {
  const fee = getOrderFeeUsd(order);
  if (normalizeOrderSide(order) !== 'buy' || fee === 0) return fee;
  if (order.costBasisFeeUsd === null || order.costBasisFeeUsd === undefined
      || !Number.isFinite(Number(order.costBasisFeeUsd)) || Number(order.costBasisFeeUsd) < 0) {
    throw new Error('IDCA_PNL_FEE_DENOMINATION_EVIDENCE_REQUIRED');
  }
  return Number(order.costBasisFeeUsd);
}

/**
 * Get order price from multiple field variants.
 */`);
change('      feeUsd: getOrderFeeUsd(o),', '      feeUsd: eligible ? getOrderCostBasisFeeUsd(o) : 0,');
change('  orders: IdcaCyclePnlOrder[] = []\n): IdcaCyclePnlResult {', `  orders: IdcaCyclePnlOrder[] = [],
  evidence?: { ordersComplete: boolean; importedOpeningLotVerified?: boolean }
): IdcaCyclePnlResult {
  if (!evidence?.ordersComplete) throw new Error('IDCA_PNL_ORDERS_COMPLETENESS_REQUIRED');`);
change('    return {\n      side: normalizeOrderSide(o),', `    const executionStatus = String(o.executionStatus ?? o.execution_status ?? o.status ?? '').toLowerCase();
    const eligible = ['filled', 'reconciled', 'filled_reconciled', 'partial', 'partially_filled'].includes(executionStatus)
      || (executionStatus === 'simulated' && cycle.mode === 'simulation')
      || ((!executionStatus || executionStatus === 'legacy') && o.executionEvidence === 'verified_legacy_fill');
    const partial = ['partial', 'partially_filled'].includes(executionStatus);
    const hasDelta = readNumber(o.grossBaseQty, o.gross_base_qty, o.netBaseQty, o.net_base_qty) > 0;
    if (eligible && partial && !hasDelta) throw new Error('IDCA_PNL_PARTIAL_DELTA_EVIDENCE_REQUIRED');
    return {
      status: executionStatus,
      eligible,
      side: normalizeOrderSide(o),`);
assert.equal(proposed.split('const isFilled = !o.status || o.status.toLowerCase() === "filled";').length, 3);
proposed = proposed.replaceAll('const isFilled = !o.status || o.status.toLowerCase() === "filled";', 'const isFilled = o.eligible;');
change('    if (isImported) {\n      const importedLot =', `    if (isImported) {
      const snapshot = cycle.importSnapshotJson ?? cycle.import_snapshot_json;
      const hasSnapshot = snapshot && readNumber(snapshot.originalQty, snapshot.original_qty) > 0
        && (readNumber(snapshot.originalCapital, snapshot.original_capital) > 0
          || readNumber(snapshot.originalAvgPrice, snapshot.original_avg_price) > 0);
      if (!evidence?.importedOpeningLotVerified || !hasSnapshot) throw new Error('IDCA_PNL_OPENING_LOT_EVIDENCE_REQUIRED');
      const importedLot =`);
change('    // Normal cycles (non-imported): use existing logic\n    if (hasBuyOrders) {', `    // Normal cycles (non-imported): use existing logic
    if (!hasBuyOrders || totalSellQty - totalBuyQty > Math.max(totalSellQty, totalBuyQty) * Number.EPSILON * 16) {
      throw new Error('IDCA_PNL_COST_BASIS_INCOMPLETE');
    }
    if (hasBuyOrders) {`);

const compilerOptions: ts.CompilerOptions = { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, strict: true, noEmit: true, skipLibCheck: true, types: [] };
const compilerHost = ts.createCompilerHost(compilerOptions);
const getSourceFile = compilerHost.getSourceFile.bind(compilerHost);
compilerHost.getSourceFile = (file, languageVersion, onError, createNew) => path.resolve(file).toLowerCase() === sourcePath.toLowerCase()
  ? ts.createSourceFile(file, proposed, languageVersion, true)
  : getSourceFile(file, languageVersion, onError, createNew);
const program = ts.createProgram([sourcePath], compilerOptions, compilerHost);
const diagnostics = ts.getPreEmitDiagnostics(program);
assert.equal(diagnostics.length, 0, ts.formatDiagnosticsWithColorAndContext(diagnostics, {
  getCurrentDirectory: () => process.cwd(), getCanonicalFileName: n => n, getNewLine: () => '\n',
}));

async function load(source: string) {
  const js = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText;
  return (await import('data:text/javascript;base64,' + Buffer.from(js).toString('base64'))).calculateIdcaCycleRealizedPnl;
}
const before = await load(original), after = await load(proposed);
const cycle = { id: 'synthetic', pair: 'BTC/USD', mode: 'live', status: 'closed' };
const buy = { side: 'buy', executionStatus: 'filled', price: 100, quantity: 1, grossValueUsd: 100, feesUsd: 0 };
const sell = { side: 'sell', executionStatus: 'filled', price: 120, quantity: 2, grossValueUsd: 240, feesUsd: 0 };
const complete = [buy, buy, sell], truncated = [buy, sell];
let passed = 0;
function test(name: string, fn: () => void) { fn(); passed++; console.log('PASS', name); }
for (const pair of ['BTC/USD', 'ETH/USD']) {
  test(pair + ' diagnostic original complete 40 / truncated 140', () => {
    assert.equal(before({ ...cycle, pair }, complete).realizedNetUsd, 40);
    assert.equal(before({ ...cycle, pair }, truncated).realizedNetUsd, 140);
  });
  test(pair + ' proposal complete 40 / incomplete error', () => {
    assert.equal(after({ ...cycle, pair }, complete, { ordersComplete: true }).realizedNetUsd, 40);
    assert.throws(() => after({ ...cycle, pair }, truncated, { ordersComplete: true }), /COST_BASIS_INCOMPLETE/);
  });
}
test('completeness explicit, never inferred from count', () => assert.throws(() => after(cycle, complete), /COMPLETENESS_REQUIRED/));
for (const status of ['phantom_voided', 'pending', 'uncertain', 'rejected', 'cancelled']) {
  test(status + ' is not an executed purchase', () => assert.throws(() => after(cycle, [{ ...buy, executionStatus: status }, sell], { ordersComplete: true }), /COST_BASIS_INCOMPLETE/));
}
test('camelCase gross and snake_case gross agree', () => {
  const orders = [{ ...buy, grossValueUsd: 101 }, { ...sell, quantity: 1, grossValueUsd: 121 }];
  const snake = orders.map(({ grossValueUsd, ...o }) => ({ ...o, gross_value_usd: grossValueUsd }));
  assert.equal(after(cycle, orders, { ordersComplete: true }).realizedNetUsd, 20);
  assert.equal(after(cycle, snake, { ordersComplete: true }).realizedNetUsd, 20);
});
test('net value does not charge fees twice', () => {
  const orders = [{ side: 'buy', executionStatus: 'filled', quantity: 1, price: 100, netValueUsd: 101, feesUsd: 1, costBasisFeeUsd: 1 },
    { side: 'sell', executionStatus: 'reconciled', quantity: 1, price: 120, netValueUsd: 118, feesUsd: 2 }];
  assert.equal(after(cycle, orders, { ordersComplete: true }).realizedNetUsd, 17);
});
test('base fee lowers position quantity without a second quote charge', () => {
  const orders = [{ ...buy, grossBaseQty: 1, netBaseQty: 0.99, feesUsd: 1, costBasisFeeUsd: 0 },
    { ...sell, quantity: 0.99, grossValueUsd: 118.8 }];
  const result = after(cycle, orders, { ordersComplete: true });
  assert.equal(result.totalBuyCostUsd, 100);
  assert.ok(Math.abs(result.realizedNetUsd - 18.8) < 1e-8);
});
test('unknown buy fee denomination is insufficient evidence', () => {
  assert.throws(() => after(cycle, [{ ...buy, feesUsd: 1 }, { ...sell, quantity: 1 }], { ordersComplete: true }), /FEE_DENOMINATION_EVIDENCE/);
});
test('partial needs row delta, not cumulative intention', () => {
  assert.throws(() => after(cycle, [{ ...buy, executionStatus: 'partial' }, { ...sell, quantity: 1, grossValueUsd: 120 }], { ordersComplete: true }), /PARTIAL_DELTA/);
  const orders = [{ ...buy, executionStatus: 'partial', netBaseQty: 0.5, quantity: 1, grossValueUsd: 50 }, { ...sell, quantity: 0.5, grossValueUsd: 60 }];
  assert.equal(after(cycle, orders, { ordersComplete: true }).realizedNetUsd, 10);
});
test('simulated fills do not silently become live fills', () => {
  const orders = [{ ...buy, executionStatus: 'simulated' }, { ...sell, executionStatus: 'simulated', quantity: 1, grossValueUsd: 120 }];
  assert.equal(after(cycle, orders, { ordersComplete: true }).pnlSource, 'insufficient');
  assert.equal(after({ ...cycle, mode: 'simulation' }, orders, { ordersComplete: true }).realizedNetUsd, 20);
});
test('legacy needs explicit evidence', () => {
  const orders = [{ ...buy, executionStatus: 'legacy', executionEvidence: 'verified_legacy_fill' }, { ...sell, quantity: 1, grossValueUsd: 120 }];
  assert.equal(after(cycle, orders, { ordersComplete: true }).realizedNetUsd, 20);
});
test('imported opening lot cannot be inferred from sell-buy difference', () => {
  assert.throws(() => after({ ...cycle, isImported: true }, [sell], { ordersComplete: true }), /OPENING_LOT_EVIDENCE/);
  const imported = { ...cycle, isImported: true, importSnapshotJson: { originalQty: 2, originalCapital: 200 } };
  assert.equal(after(imported, [sell], { ordersComplete: true, importedOpeningLotVerified: true }).realizedNetUsd, 40);
});
assert.equal(fs.readFileSync(sourcePath, 'utf8').replace(/\r\n/g, '\n'), original);
if (process.env.TANGO_NEGATIVE_CONTROL === '1') assert.fail('TANGO_NEGATIVE_CONTROL');
const patch = spawnSync('python', ['-X', 'utf8', '-c', 'import sys,json,difflib; x=json.load(sys.stdin);sys.stdout.write("".join(difflib.unified_diff(x["before"].splitlines(True),x["after"].splitlines(True),fromfile="a/shared/idcaCyclePnl.ts",tofile="b/shared/idcaCyclePnl.ts")))'], {
  input: JSON.stringify({ before: original, after: proposed }), encoding: 'utf8', maxBuffer: 4 * 1024 * 1024,
});
assert.equal(patch.status, 0, patch.stderr);
fs.writeFileSync(new URL('./pnl-proposal.patch', import.meta.url), patch.stdout.replace(/\r\n/g, '\n'));
console.log(JSON.stringify({ passed, failed: 0, originalSourceUnchanged: true, proposalInMemoryOnly: true, adopted: false,
  sourceSha256: createHash('sha256').update(original).digest('hex'), proposalSha256: createHash('sha256').update(proposed).digest('hex'),
  limitations: ['all production consumers require an audited completeness adapter before adoption', 'imported snapshots require independent provenance and no duplicate opening lot', 'fee currency normalization and missing data quality remain integration gates'] }));
