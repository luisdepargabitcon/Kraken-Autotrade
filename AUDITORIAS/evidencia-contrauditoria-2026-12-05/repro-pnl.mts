import { calculateIdcaCycleRealizedPnl } from "./idcaCyclePnl.ts";
const mkCycle = (pair:string) => ({
  id: 999, pair, status: "closed", capitalUsedUsd: 180, avgEntryPrice: 90,
  totalQuantity: 0, realizedPnlUsd: 40,
  importedOpeningQty: null, importedOpeningAvgPrice: null, importedOpeningCostUsd: null, importedOpeningSource: null
} as any);
let pass = 0, fail = 0;
const check = (label:string, cond:boolean, extra?:any) => {
  if (cond) { pass++; console.log(`PASS ${label}`); } else { fail++; console.log(`FAIL ${label}`, extra??""); }
};
for (const pair of ["BTC/USD","ETH/USD"]) {
  const full = [
    { cycleId: 999, side: "buy", quantity: 1, price: 100, valueUsd: 100 },
    { cycleId: 999, side: "buy", quantity: 1, price: 80, valueUsd: 80 },
    { cycleId: 999, side: "sell", quantity: 2, price: 110, valueUsd: 220 }
  ] as any[];
  const rFull = calculateIdcaCycleRealizedPnl(mkCycle(pair), full);
  check(`pnl-full-${pair}: realizedNet=40 source=orders`, Math.abs(rFull.realizedNetUsd - 40) < 0.001 && rFull.pnlSource === "orders", JSON.stringify({net:rFull.realizedNetUsd,src:rFull.pnlSource}));
  const latest500 = [
    full[2], full[1],
    ...Array.from({ length: 498 }, (_, i) => ({ cycleId: i, side: "buy", quantity: 1, valueUsd: 1 })),
    full[0]
  ].slice(0, 500) as any[];
  const rTrunc = calculateIdcaCycleRealizedPnl(mkCycle(pair), latest500.filter(o => o.cycleId === 999));
  check(`pnl-trunc-${pair}: inflado=140 warning dust`, Math.abs(rTrunc.realizedNetUsd - 140) < 0.001 && rTrunc.warnings.some(w=>/dust/i.test(w)), JSON.stringify({net:rTrunc.realizedNetUsd,warn:rTrunc.warnings,src:rTrunc.pnlSource}));
  console.log(`  [diag ${pair}] full src=${rFull.pnlSource} net=${rFull.realizedNetUsd} | trunc src=${rTrunc.pnlSource} net=${rTrunc.realizedNetUsd} warnings=${rTrunc.warnings.join("; ")}`);
}
console.log(`TOTAL pass=${pass} fail=${fail}`);
if (fail) process.exit(1);
