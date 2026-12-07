import "./prepare-page.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL(".", import.meta.url));
const cli = fileURLToPath(new URL("./node_modules/vitest/vitest.mjs", import.meta.url));
const outputs = [];
for (const [name, negative, expectedExit, passed, failed] of [
  ["normal", "0", 0, 13, 0],
  ["negative", "1", 1, 12, 1],
]) {
  const jsonPath = fileURLToPath(new URL(`./${name}-report.json`, import.meta.url));
  const result = spawnSync(process.execPath, [cli, "run", "--reporter=verbose", "--reporter=json", `--outputFile=${jsonPath}`], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, AUDIT_NEGATIVE: negative, NO_COLOR: "1", FORCE_COLOR: "0" },
    timeout: 60000,
    maxBuffer: 8 * 1024 * 1024,
  });
  writeFileSync(new URL(`./${name}.log`, import.meta.url), (result.stdout || "") + (result.stderr || ""));
  assert.ifError(result.error);
  assert.equal(result.signal, null, `${name}: unexpected termination`);
  assert.equal(result.status, expectedExit, `${name}: wrong exit status; inspect ${name}.log`);
  const report = JSON.parse(readFileSync(jsonPath, "utf8"));
  assert.equal(report.numPassedTests, passed, `${name}: wrong passed count`);
  assert.equal(report.numFailedTests, failed, `${name}: wrong failed count`);
  assert.equal(report.numPendingTests, 0, `${name}: unexpected pending tests`);
  const cases = report.testResults.flatMap((suite) => suite.assertionResults).map((test) => ({
    name: test.fullName, status: test.status,
  }));
  if (negative === "1") {
    const failures = cases.filter((test) => test.status === "failed");
    assert.equal(failures.length, 1);
    assert.ok(failures[0].name.endsWith("Salidas: BTC to ETH without key sends BTC takeProfitPct to ETH"));
  }
  outputs.push({ name, exitCode: result.status, passed, failed, pending: report.numPendingTests, cases });
}
const summary = { capturedAtUtc: new Date().toISOString(), node: process.version, platform: process.platform, results: outputs };
writeFileSync(new URL("./results.json", import.meta.url), JSON.stringify(summary, null, 2) + "\n");
console.log(JSON.stringify({ node: summary.node, results: outputs.map(({ cases, ...result }) => result) }, null, 2));
