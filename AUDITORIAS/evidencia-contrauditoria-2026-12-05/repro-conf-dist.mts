import { evaluateIdcaEntryConfluence } from "./IdcaConfluenceEngine.ts";
import * as distMod from "./IdcaDynamicDistanceService.ts";
let pass = 0, fail = 0;
const check = (l:string,c:boolean,x?:any)=>{ if(c){pass++;console.log(`PASS ${l}`);}else{fail++;console.log(`FAIL ${l}`,x??"");} };
const input = {
  pair:"BTC/USD", usedFor:"initial_entry", confluenceProfile:"full",
  drawdownFromReferencePct:5, requiredDistancePct:2.1,
  dynamicRawDistancePct:2.1, userMinEntryDistancePct:0.8,
  userMaxEntryDistancePct:20, vwapZone:"below_lower2",
  referenceMethod:"vwap_anchor", vwapReliable:true,
  reboundConfirmed:true, requireReboundConfirmation:true,
  trailingBuyArmed:false, priceInActivationZone:true,
  shortMomentum:"positive", hasRecoveryCandle:true,
  capitalUsedUsd:0, capitalReservedUsd:0, buyCount:0,
  marketScore:65, atrPct:2.1, btcContext:"supportive",
  candleCount:100, atrReliable:true, smartAdjustmentEnabled:false
} as any;
const full = evaluateIdcaEntryConfluence({...input});
const assisted = evaluateIdcaEntryConfluence({...input, confluenceProfile:"assisted"});
check(`conf-full-flagfalse: full=1.75 (ajusta distancia)`, Math.abs(full.finalRequiredDistancePct - 1.75) < 0.01, full.finalRequiredDistancePct);
check(`conf-assisted-flagfalse: assisted=2.1 (sin ajuste)`, Math.abs(assisted.finalRequiredDistancePct - 2.1) < 0.01, assisted.finalRequiredDistancePct);
console.log(`  [diag] full decision=${full.decision} dist=${full.finalRequiredDistancePct} | assisted decision=${assisted.decision} dist=${assisted.finalRequiredDistancePct}`);
// distance additive formula: ATR 2.1, score 50 (<60) -> +0.5 => 2.6
const ddName = Object.keys(distMod).find(k=>/compute|calculate|resolve/i.test(k));
console.log(`  [diag] dist exports: ${Object.keys(distMod).join(",")}`);
const fn = (distMod as any)["computeIdcaDynamicDistance"] ?? (distMod as any)["computeDynamicDistance"] ?? (distMod as any)[ddName!];
if (fn) {
  try {
    const r = fn({ pair:"BTC/USD", atrPct:2.1, dynamicDistanceMultiplier:1, dynamicEntryAggressiveness:50, marketScore:50 });
    const val = r?.finalDistancePct ?? r?.distancePct ?? r?.effectiveDistancePct ?? JSON.stringify(r).slice(0,300);
    check(`dist-aditiva: ATR2.1 score50 => 2.6 (+0.5 pts, no +20%)`, Math.abs((typeof val==="number"?val:NaN) - 2.6) < 0.01, val);
    console.log(`  [diag] dist result keys: ${r && typeof r==="object" ? Object.keys(r).join(",") : r}`);
  } catch (e:any) { console.log(`  [diag] dist fn error: ${e.message}`); check("dist-aditiva: ejecutada", false, e.message); }
} else { check("dist-aditiva: funcion localizada", false, Object.keys(distMod).join(",")); }
console.log(`TOTAL pass=${pass} fail=${fail}`);
