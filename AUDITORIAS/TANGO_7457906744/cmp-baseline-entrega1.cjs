const fs = require('fs');
function extract(path) {
  const raw = fs.readFileSync(path, 'utf8');
  const s = raw.indexOf('{');
  const j = JSON.parse(raw.slice(s));
  const out = {};
  for (const f of (j.testResults || []).filter(f => f.status === 'failed')) {
    const name = f.name.split(String.fromCharCode(92)).join('/').split('/').pop();
    out[name] = (f.assertionResults || []).filter(a => a.status === 'failed').map(a => a.title).sort();
  }
  return { out, totals: { total: j.numTotalTests, passed: j.numPassedTests, failed: j.numFailedTests, pending: j.numPendingTests, suites: j.numTotalTestSuites } };
}
const baseline = extract('C:/Users/JSLUI/nexa-accounting-test/AUDITORIAS/TANGO_7457906744/general-suite-ronda6.json');
const current = extract('C:/Users/JSLUI/nexa-trial-state/general-suite-trial.json');
console.log('baseline totals:', JSON.stringify(baseline.totals));
console.log('current totals:', JSON.stringify(current.totals));
const baseKeys = Object.keys(baseline.out).sort();
const curKeys = Object.keys(current.out).sort();
console.log('baseline failing files', baseKeys.length, '| current failing files', curKeys.length);
const notInBaseline = curKeys.filter(k => !(k in baseline.out));
const missingFromCurrent = baseKeys.filter(k => !(k in current.out));
console.log('notInBaseline:', JSON.stringify(notInBaseline));
console.log('missingFromCurrent:', JSON.stringify(missingFromCurrent));
let mismatches = 0;
for (const k of baseKeys) {
  if (!(k in current.out)) continue;
  if (JSON.stringify(baseline.out[k]) !== JSON.stringify(current.out[k])) {
    mismatches++;
    console.log('MISMATCH', k, 'baseline', baseline.out[k].length, 'current', current.out[k].length);
  }
}
console.log('mismatched files:', mismatches);
