import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
const require = createRequire(import.meta.url);
const cli = require.resolve('tsx/cli');
const results = [];
for (const name of ['IdcaCycleAnchor', 'IdcaDynamicDistance', 'IdcaFillReconciliation', 'IdcaLiveExecutionGuard', 'IdcaPhantomBuyReconciliation']) {
  const file = `server/services/institutionalDca/__tests__/${name}.test.ts`;
  const env = { ...process.env, NODE_ENV: 'test', DATABASE_URL: 'postgresql://tango:tango@127.0.0.1:1/isolated' };
  delete env.VITEST;
  delete env.TANGO_LEGACY_NEGATIVE_CONTROL;
  const run = spawnSync(process.execPath, [cli, file], { env, encoding: 'utf8', timeout: 60000, maxBuffer: 4 * 1024 * 1024 });
  const match = run.stdout?.match(/(?:Results: (\d+) passed, (\d+) failed|(\d+) tests pasaron)/);
  const passedAssertions = Number(match?.[1] ?? match?.[3] ?? 0);
  const failedAssertions = Number(match?.[2] ?? 0);
  const result = { file, command: `node node_modules/tsx/dist/cli.mjs ${file}`, status: run.status, passedAssertions, failedAssertions,
    sourceSha256: createHash('sha256').update(fs.readFileSync(file)).digest('hex'),
    error: run.error?.message ?? null, stderr: run.stderr, stdout: run.status === 0 ? 'per-assertion synthetic console omitted; counts parsed from original summary' : run.stdout };
  results.push(result);
  fs.writeFileSync(new URL('./legacy-cli-results.json', import.meta.url), JSON.stringify(results, null, 2) + '\n');
  assert.equal(run.status, 0, `${file}: ${run.stderr}`);
  assert.ok(passedAssertions > 0, 'actual assertions must run');
  assert.equal(failedAssertions, 0);
  console.log(JSON.stringify(result));
}
