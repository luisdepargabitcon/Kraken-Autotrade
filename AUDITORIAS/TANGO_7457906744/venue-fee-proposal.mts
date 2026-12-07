import fs from 'node:fs';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import ts from 'typescript';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const file = 'server/services/exchanges/RevolutXService.ts';
const before = fs.readFileSync(file, 'utf8');
const hash = (s: string) => createHash('sha256').update(s).digest('hex');
function replace(source: string, old: string, next: string) {
  assert.equal(source.split(old).length, 2, old);
  return source.replace(old, next);
}
const helper = `
export function readStrictFillFee(raw: any): { fee?: number; fee_asset?: string; fee_evidence: string } {
  const value = raw.fee ?? raw.commission;
  const missing = value == null || (typeof value === "string" && !value.trim());
  const validType = ["number", "string"].includes(typeof value);
  const amount = missing ? undefined : validType ? Number(value) : NaN;
  const asset = raw.fee_currency ?? raw.fee_asset ?? raw.feeCurrency;
  return { fee: amount, fee_asset: typeof asset === "string" ? asset.trim().toUpperCase() || undefined : undefined,
    fee_evidence: missing ? "missing" : Number.isFinite(amount) ? "venue_amount" : "invalid" };
}
`;
let after = replace(before.replaceAll('\r\n', '\n'), 'export class RevolutXService', helper + '\nexport class RevolutXService');
for (const indent of ['    ', '      ']) {
  const old = `${indent}fee?: number;\n${indent}created_at: string;`;
  after = replace(after, old, `${indent}fee?: number;\n${indent}fee_asset?: string;\n${indent}fee_evidence?: string;\n${indent}created_at: string;`);
}
after = replace(after, "fee: parseFloat(f.fee || f.commission || '0'),", "...(params?.strict ? readStrictFillFee(f) : { fee: parseFloat(f.fee || f.commission || '0') }),");
after = replace(after, "fee: parseFloat(t?.fee ?? t?.commission ?? '0'),", "...(params?.strict ? readStrictFillFee(t) : { fee: parseFloat(t?.fee ?? t?.commission ?? '0') }),");
after = replace(after, 'if (order && order.filledSize && order.filledSize > 0) {', 'if (order && order.filledSize && order.filledSize > 0) {\n        if (params?.strict) throw new Error("REVOLUTX_STRICT_SYNTHETIC_FILL_FORBIDDEN");');

async function load(source: string, candidate: boolean) {
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const service = ast.statements.find(n => ts.isClassDeclaration(n) && n.name?.text === 'RevolutXService') as ts.ClassDeclaration;
  const method = service.members.find(n => ts.isMethodDeclaration(n) && n.name.getText(ast) === 'getFills');
  assert.ok(method);
  const body = `${candidate ? helper : ''}\nconst REVOLUTX_PRIORITY = { P1_RECONCILIATION: 1 };\nexport const reader = { ${method.getText(ast)} };`;
  const code = ts.transpileModule(body, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText;
  return (await import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'))).reader;
}
export const venueFeeSources = { file, before, after, helper };

export async function verifyVenueFeeProposal() {
const original = await load(before, false);
const proposed = await load(after, true);
async function read(reader: any, raw: any, fallback = false, strict = true) {
  return reader.getFills.call({ initialized: true, formatPair: (p: string) => p.replace('/', '-'), buildQueryString: () => '',
    signedFetch: async () => ({ ok: !fallback, status: fallback ? 404 : 200, json: async () => [raw] }),
    listPrivateTrades: async () => ({ trades: [raw] }),
  }, { symbol: 'BTC/USD', strict });
}
const shape = { id: 'fixture-fill', symbol: 'BTC-USD', price: '100', quantity: '1', created_at: '2026-01-01T00:00:00Z' };
const cases: Array<{ name: string; raw: any; fee: number | undefined; asset?: string; evidence: string }> = [
  { name: 'absent is unknown', raw: {}, fee: undefined, evidence: 'missing' },
  { name: 'zero overrides commission', raw: { fee: 0, commission: 5 }, fee: 0, evidence: 'venue_amount' },
  { name: 'zero string stays zero', raw: { fee: '0' }, fee: 0, evidence: 'venue_amount' },
  { name: 'quote denomination survives', raw: { fee: '1', fee_currency: 'USD' }, fee: 1, asset: 'USD', evidence: 'venue_amount' },
  { name: 'base denomination survives', raw: { fee: '0.01', fee_asset: 'btc' }, fee: 0.01, asset: 'BTC', evidence: 'venue_amount' },
  { name: 'rebate sign survives for separate durable adjustment', raw: { fee: '-1', feeCurrency: 'USD' }, fee: -1, asset: 'USD', evidence: 'venue_amount' },
  { name: 'boolean is invalid, never zero', raw: { fee: false }, fee: NaN, evidence: 'invalid' },
  { name: 'blank is unknown', raw: { fee: ' ' }, fee: undefined, evidence: 'missing' },
];
const assertions: string[] = [];
for (const fallback of [false, true]) {
  for (const item of cases) {
    const [fill] = await read(proposed, { ...shape, ...item.raw }, fallback);
    assert.equal(fill.fee, item.fee);
    assert.equal(fill.fee_asset, item.asset);
    assert.equal(fill.fee_evidence, item.evidence);
    assertions.push(`${fallback ? 'private_trades' : 'fills'}: ${item.name}`);
  }
}
const [oldAbsent] = await read(original, shape);
const [oldZero] = await read(original, { ...shape, fee: 0, commission: 5 });
const [oldAsset] = await read(original, { ...shape, fee: '1', fee_currency: 'USD' });
assert.equal(oldAbsent.fee, 0);
assert.equal(oldZero.fee, 5);
assert.equal(oldAsset.fee_asset, undefined);
const synthetic = { initialized: true, getOrder: async () => ({ filledSize: 1, averagePrice: 100, createdAt: new Date('2026-01-01T00:00:00Z') }) };
await assert.rejects(proposed.getFills.call(synthetic, { orderId: 'fixture-order', strict: true }), /STRICT_SYNTHETIC_FILL_FORBIDDEN/);
assertions.push('strict cannot invent a synthetic fill and zero fee from order state');
const [legacy] = await read(proposed, shape, false, false);
assert.equal(legacy.fee, 0);
assert.equal(legacy.fee_evidence, undefined);
assertions.push('non-strict legacy behavior is unchanged');
assert.equal(fs.readFileSync(file, 'utf8'), before);
const diff = spawnSync('python', ['-c', 'import sys,json,difflib; d=json.load(sys.stdin); sys.stdout.write("".join(difflib.unified_diff(d["before"].splitlines(True),d["after"].splitlines(True),fromfile="a/"+d["file"],tofile="b/"+d["file"])))'],
  { input: JSON.stringify({ before: before.replaceAll('\r\n', '\n'), after, file }), encoding: 'utf8' });
assert.equal(diff.status, 0, diff.stderr);
fs.writeFileSync(new URL('./venue-fee-proposal.patch', import.meta.url), diff.stdout);
fs.writeFileSync(new URL('./venue-fee-proposal.json', import.meta.url), JSON.stringify({
  originalSha256: hash(before), proposedSha256: hash(after), sourceUnchanged: true,
  adopted: false, readyForRuntimeAdoption: false, assertions, passed: assertions.length,
  originalDefects: { absentBecomesZero: oldAbsent.fee, explicitZeroBecomesCommission: oldZero.fee, denominationDropped: oldAsset.fee_asset === undefined },
  limits: ['Only actual getFills method with fixture transport executes, never the service constructor or live venue.',
    'Fee provenance still needs propagation through aggregation, locked metadata and all accounting consumers.',
    'No quantity or fee-only adjustment is applied; rebates are preserved as evidence, not booked.',
    'Non-strict consumers intentionally keep existing behavior. This is not end-to-end accounting validation.'],
}, null, 2) + '\n');
console.log(JSON.stringify({ passed: assertions.length, sourceUnchanged: true, adopted: false }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await verifyVenueFeeProposal();
