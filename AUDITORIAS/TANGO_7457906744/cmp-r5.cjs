const fs = require('fs');
const raw = fs.readFileSync('C:/Users/JSLUI/AppData/Local/Temp/general-r5.json', 'utf8');
const s = raw.indexOf('{');
const j = JSON.parse(raw.slice(s));
console.log('total', j.numTotalTests, 'passed', j.numPassedTests, 'failed', j.numFailedTests, 'pending', j.numPendingTests);
const files = (j.testResults || []).filter(f => f.status === 'failed');
console.log('failedFiles', files.length);
const out = {};
for (const f of files) {
  const name = f.name.split('\\').join('/');
  out[name] = (f.assertionResults || []).filter(a => a.status === 'failed').map(a => a.title);
}
const totalAssertions = Object.values(out).reduce((n, a) => n + a.length, 0);
const fileLevelOnly = Object.keys(out).filter(k => out[k].length === 0);
console.log('failedAssertions', totalAssertions);
console.log('fileLevelOnly', fileLevelOnly.length, JSON.stringify(fileLevelOnly.map(k => k.split('/').pop())));
fs.writeFileSync('C:/Users/JSLUI/AppData/Local/Temp/general-r5-failed.json', JSON.stringify(out, null, 1));
Object.keys(out).forEach(k => console.log(' -', k.split('/').pop(), out[k].length));
