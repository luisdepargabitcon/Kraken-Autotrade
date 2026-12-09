const fs = require('fs');

function extract(path) {
  const raw = fs.readFileSync(path, 'utf8');
  const s = raw.indexOf('{');
  const j = JSON.parse(raw.slice(s));
  const out = {};
  for (const f of (j.testResults || []).filter(f => f.status === 'failed')) {
    const name = f.name.split('\\').join('/').split('/').pop();
    out[name] = (f.assertionResults || []).filter(a => a.status === 'failed').map(a => a.title).sort();
  }
  return out;
}

const baseline = extract('C:/Users/JSLUI/nexa-accounting-test/AUDITORIAS/TANGO_7457906744/general-suite-limited-c9f4bdf8.json');
const current = extract('C:/Users/JSLUI/AppData/Local/Temp/general-r5.json');

const baseKeys = Object.keys(baseline).sort();
const curKeys = Object.keys(current).sort();
console.log('baseline files', baseKeys.length, 'current files', curKeys.length);

const notInBaseline = curKeys.filter(k => !(k in baseline));
const missingFromCurrent = baseKeys.filter(k => !(k in current));
console.log('notInBaseline:', JSON.stringify(notInBaseline));
console.log('missingFromCurrent:', JSON.stringify(missingFromCurrent));

let mismatches = 0;
for (const k of baseKeys) {
  if (!(k in current)) continue;
  const a = baseline[k], b = current[k];
  if (JSON.stringify(a) !== JSON.stringify(b)) {
    mismatches++;
    console.log('MISMATCH', k, 'baseline', a.length, 'current', b.length);
    const extra = b.filter(x => !a.includes(x));
    const gone = a.filter(x => !b.includes(x));
    if (extra.length) console.log('  extra:', JSON.stringify(extra));
    if (gone.length) console.log('  gone:', JSON.stringify(gone));
  }
}
console.log('mismatched files:', mismatches);
const baseTotal = Object.values(baseline).reduce((n, a) => n + a.length, 0);
const curTotal = Object.values(current).reduce((n, a) => n + a.length, 0);
console.log('baseline assertions', baseTotal, 'current assertions', curTotal);
console.log(mismatches === 0 && notInBaseline.length === 0 ? 'BYTE-IDENTICAL-BASELINE' : 'DIFFERS');
