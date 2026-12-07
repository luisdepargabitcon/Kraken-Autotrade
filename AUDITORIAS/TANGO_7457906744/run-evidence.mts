import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
const require = createRequire(import.meta.url);
const directory = path.resolve('AUDITORIAS/TANGO_7457906744');
const isolatedNodeModules = path.resolve(directory, 'test-env/node_modules');
const isolatedRequire = createRequire(path.join(isolatedNodeModules, 'package.json'));
const vitest = path.join(isolatedNodeModules, 'vitest/vitest.mjs');
const isolatedPackages = new Set(['vitest', '@testing-library/react', 'jsdom', 'embedded-postgres']);
const versions: Record<string, string> = { node: process.version };
for (const name of ['typescript', 'vitest', 'react', '@testing-library/react', 'jsdom', '@electric-sql/pglite', 'pg', 'embedded-postgres', 'drizzle-orm']) {
  const req = isolatedPackages.has(name) ? isolatedRequire : require;
  if (name === 'embedded-postgres') {
    try {
      const entry = isolatedRequire.resolve('embedded-postgres');
      const pkgPath = path.join(path.dirname(entry), '..', 'package.json');
      versions[name] = JSON.parse(fs.readFileSync(pkgPath, 'utf8')).version;
    } catch {
      versions[name] = 'unavailable';
    }
    continue;
  }
  try {
    const at = req.resolve(`${name}/package.json`);
    versions[name] = JSON.parse(fs.readFileSync(at, 'utf8')).version;
  } catch {
    const local = path.resolve('node_modules', name, 'package.json');
    versions[name] = fs.existsSync(local) ? JSON.parse(fs.readFileSync(local, 'utf8')).version : 'unavailable';
  }
}
const cases = [
  { id: 'pnl-proposal', args: ['AUDITORIAS/TANGO_7457906744/pnl-proposal.mts'], env: {}, expected: 0 },
  { id: 'pnl-negative', args: ['AUDITORIAS/TANGO_7457906744/pnl-proposal.mts'], env: { TANGO_NEGATIVE_CONTROL: '1' }, expected: 1 },
  { id: 'react-real-components', args: [vitest, 'run', '--config', 'AUDITORIAS/TANGO_7457906744/harness/vitest.config.ts', '--reporter=json', '--outputFile=AUDITORIAS/TANGO_7457906744/harness-results.json'], env: {}, expected: 0 },
  { id: 'live-accounting-proposal', args: ['AUDITORIAS/TANGO_7457906744/live-accounting-proposal.mts'], env: {}, expected: 0 },
  { id: 'network-guard', args: ['AUDITORIAS/TANGO_7457906744/verify-network-guard.mts'], env: {}, expected: 0 },
  { id: 'react-forced-negative', args: [vitest, 'run', '--config', 'AUDITORIAS/TANGO_7457906744/harness/vitest.config.ts', '--reporter=json', '--outputFile=AUDITORIAS/TANGO_7457906744/harness-forced-negative.json'], env: { TANGO_HARNESS_NEGATIVE_CONTROL: '1' }, expected: 1 },
  { id: 'react-baseline', args: [vitest, 'run', '--config', 'AUDITORIAS/TANGO_7457906744/harness/vitest.config.ts', '-t', '(must reset draft|BTC -> ETH -> BTC with dirty draft|persisted profile/intensity must hydrate preview|zero taker fee must stay zero)$', '--reporter=json', '--outputFile=AUDITORIAS/TANGO_7457906744/harness-baseline-corrected-assertions.json'], env: { TANGO_WEB_BASELINE_REF: '1c8561f2b86f2157f0cf89813b8feaaba0a06a05' }, expected: 1 },
];
const requested = new Set(process.argv.slice(2));
const selected = cases.filter(test => !requested.size || requested.has(test.id));
assert.ok(selected.length > 0, 'No matching evidence cases');
const clean = (s: string) => s.replace(/\u001b\[[0-9;]*m/g, '')
  .replaceAll(process.cwd().replaceAll('\\', '/'), '<repo>').replaceAll(process.cwd(), '<repo>');
const results = [];
for (const test of selected) {
  const run = spawnSync(process.execPath, ['--import', pathToFileURL(path.join(directory, 'network-guard.ts')).href, ...test.args], {
    env: { ...process.env, NODE_ENV: 'test', DATABASE_URL: 'postgresql://tango:tango@127.0.0.1:1/isolated', TANGO_WEB_BASELINE_REF: '', TANGO_HARNESS_NEGATIVE_CONTROL: '', TANGO_NEGATIVE_CONTROL: '', ...test.env },
    encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, timeout: 180000,
  });
  const result = { id: test.id, executable: 'node', args: ['--import', './AUDITORIAS/TANGO_7457906744/network-guard.ts', ...test.args.map(a => a === vitest ? 'node_modules/vitest/vitest.mjs' : a)], controls: test.env,
    status: run.status, signal: run.signal, expectedStatus: test.expected, error: run.error?.message ?? null,
    stdout: clean(run.stdout ?? ''), stderr: clean(run.stderr ?? '') };
  fs.writeFileSync(path.join(directory, test.id + '.json'), JSON.stringify(result, null, 2) + '\n');
  results.push({ id: test.id, status: run.status, expected: test.expected });
  assert.equal(run.status, test.expected, `${test.id}: see its JSON evidence`);
  if (test.id === 'pnl-negative') assert.match(run.stderr, /TANGO_NEGATIVE_CONTROL/);
  if (test.id === 'react-baseline' || test.id === 'react-forced-negative') {
    const file = test.id === 'react-baseline' ? 'harness-baseline-corrected-assertions.json' : 'harness-forced-negative.json';
    const report = JSON.parse(fs.readFileSync(path.join(directory, file), 'utf8'));
    assert.equal(report.numFailedTests, test.id === 'react-baseline' ? 4 : 1, 'expected baseline defects or deliberate assertion, never unrelated fixture failures');
  }
}
for (const name of ['harness-results.json', 'harness-baseline-corrected-assertions.json', 'harness-forced-negative.json', 'harness-final.json', 'harness-close-before-fix.json', 'harness-close-after-fix.json']) {
  const file = path.join(directory, name);
  if (fs.existsSync(file)) fs.writeFileSync(file, JSON.stringify(JSON.parse(clean(fs.readFileSync(file, 'utf8'))), null, 2) + '\n');
}
const sourceFiles = ['shared/idcaCyclePnl.ts', 'client/src/pages/InstitutionalDca.tsx', 'client/src/hooks/useIdcaPairDraft.ts', 'client/src/hooks/useInstitutionalDca.ts',
  ...['EntradasTab', 'SalidasTab', 'AvanzadoTab', 'EjecucionTab', 'IdcaCycleExitModal', 'IdcaHybridPanel'].map(n => `client/src/components/idca/${n}.tsx`)];
const sourceHashes = Object.fromEntries(sourceFiles.map(file => [file, createHash('sha256').update(fs.readFileSync(file)).digest('hex')]));
fs.writeFileSync(path.join(directory, 'environment-results.json'), JSON.stringify({ versions, results, sourceHashes,
  clarification: 'React checks assert required behavior without .fails. An immutable baseline reproduces four defects; candidate source passes. A separate forced assertion exits nonzero. PnL and live-accounting patches are proposals applied only in memory; no runtime or historical accounting changed.' }, null, 2) + '\n');
console.log(JSON.stringify({ versions, results }, null, 2));
