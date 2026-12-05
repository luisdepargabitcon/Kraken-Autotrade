import { computeDynamicDistance } from "./IdcaDynamicDistanceService.ts";
let pass=0, fail=0;
const check=(l:string,c:boolean,x?:any)=>{ if(c){pass++;console.log(`PASS ${l}`);}else{fail++;console.log(`FAIL ${l}`,x??"");} };
const config = { mode:"dynamic_hybrid", atrMultiplier:1.0, feeFloorPct:0.2, minDistancePct:0.5, maxDistancePct:20,
  useMarketRegime:true, useCyclePressure:false, useExposurePenalty:false, useDataHealthPenalty:false } as any;
const base = { config, buyCount:1, avgEntryPrice:100, lastBuyPrice:100, existingNextBuyPrice:null, atrPct:2.1, candleCount:200, capitalUsedUsd:0, capitalReservedUsd:1000 } as any;
const out = (score:number) => { const r = computeDynamicDistance({...base, marketScore:score}) as any; return r.components ?? r; };
const c50 = out(50), c30 = out(30), c70 = out(70);
console.log(`  [diag] components50=${JSON.stringify(c50)}`);
const raw = (c:any) => c?.rawDistancePct ?? c?.raw ?? c?.atrPlusPenalties ?? c?.penaltiesSum;
check(`dist-aditiva: score50 => 2.6`, Math.abs((raw(c50)??NaN)-2.6)<0.001, raw(c50));
check(`dist-aditiva40: score30 => 3.1`, Math.abs((raw(c30)??NaN)-3.1)<0.001, raw(c30));
check(`dist-base: score70 => 2.1`, Math.abs((raw(c70)??NaN)-2.1)<0.001, raw(c70));
console.log(`TOTAL pass=${pass} fail=${fail}`);
