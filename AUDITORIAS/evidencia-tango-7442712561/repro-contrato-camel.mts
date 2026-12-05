// Reproduccion preparada por TANGO 7445186145 seccion 7, verbatim.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { calculateIdcaCycleRealizedPnl as calc } from "./src/idcaCyclePnl.ts";
const read = (n: string) => JSON.parse(readFileSync(new URL(n, import.meta.url), "utf8"));
const cycles = read("./idca-cycles.json");
const orders = read("./idca-orders.json");
const camel = (o: any) => Object.fromEntries(Object.entries(o).map(([k,v]) =>
  [k.replace(/_([a-z])/g, (_,c) => c.toUpperCase()), v]));
function replay(useCamel: boolean, omitVoided = false) {
  const rows = cycles.map((c: any) => {
    let os = orders.filter((o: any) => o.cycle_id === c.id);
    if (omitVoided) os = os.filter((o: any) => o.execution_status !== "phantom_voided");
    return { id:c.id, ...calc(camel(c), useCamel ? os.map(camel) : os) };
  });
  const ps = rows.map((r: any) => r.realizedNetUsd);
  assert.ok(ps.every(Number.isFinite));
  const w = ps.filter((p: number) => p > 0), l = ps.filter((p: number) => p < 0);
  const sum = (xs: number[]) => xs.reduce((a,b) => a+b, 0);
  const rate = w.length / (w.length + l.length);
  const avgW = Number((sum(w)/w.length).toFixed(4));
  const avgL = Number((sum(l)/l.length).toFixed(4));
  return { sum:sum(ps), wins:w.length, losses:l.length,
    expectancy:Number((rate*avgW+(1-rate)*avgL).toFixed(4)),
    cycle24:rows.find((r: any) => r.id === 24)!.realizedNetUsd };
}
const published = replay(false), endpoint = replay(true), diagnostic = replay(true, true);
assert.equal(endpoint.expectancy, -21.2942);
assert.ok(endpoint.cycle24 < 0);
assert.ok(diagnostic.cycle24 > 0);
console.log(JSON.stringify({published, endpoint, diagnostic}, null, 1));
console.log("ASSERTS-OK exit=0");
