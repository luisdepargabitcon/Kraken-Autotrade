// A8: diff canónico post-ventana de la copia sintética vs baseline (orden 7995319023).
// Uso: node scripts/fase2_window_diff.cjs --db <owner-url> --baseline <json> [--out <json>]
const fs = require("fs");
const { Client } = require("pg");
const { canonicalSnapshot, diffBaseline } = require("./fase2_synthetic_db_build.cjs");
const a = process.argv.slice(2); const opt = (n, d) => { const i = a.indexOf(n); return i >= 0 ? a[i + 1] : d; };
(async () => {
  const c = new Client({ connectionString: opt("--db") }); await c.connect();
  const base = JSON.parse(fs.readFileSync(opt("--baseline"), "utf8")).baseline;
  const now = await canonicalSnapshot(c); await c.end();
  const diffs = diffBaseline(base, now);
  const out = { at: new Date().toISOString(), tables: Object.keys(now).length - 1, diffs, result: diffs.length ? "DIFF" : "EMPTY" };
  if (opt("--out")) fs.writeFileSync(opt("--out"), JSON.stringify(out, null, 1));
  console.log(JSON.stringify(out)); process.exit(diffs.length ? 1 : 0);
})().catch(e => { console.error("ERR", e.message); process.exit(2); });
