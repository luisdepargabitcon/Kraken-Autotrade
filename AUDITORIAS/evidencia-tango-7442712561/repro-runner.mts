// Runner de reproducciones con propagacion real de fallos (exit!=0) y control negativo.
// Node 24+. Aserciones con node:assert/strict. Uso: node repro-runner.mts [--negative-control]
import assert from "node:assert/strict";
import { calculateIdcaCycleRealizedPnl } from "./src/idcaCyclePnl.ts";
import { evaluateIdcaEntryConfluence } from "./src/IdcaConfluenceEngine.ts";
import { computeDynamicDistance, parseDynamicDistanceConfig } from "./src/IdcaDynamicDistanceService.ts";

const NEGATIVE = process.argv.includes("--negative-control");
let pass = 0;
const results: string[] = [];
function t(label: string, fn: () => void) {
  fn(); pass++; results.push(`PASS ${label}`);
}

// ── 1. PnL truncado (diagnostico del defecto P1-01) ─────────────────────────
for (const pair of ["BTC/USD", "ETH/USD"]) {
  const cycle = { id: 999, pair, status: "closed", capitalUsedUsd: 180, avgEntryPrice: 90,
    totalQuantity: 0, realizedPnlUsd: 40 } as any;
  const full = [
    { cycleId: 999, side: "buy", quantity: 1, price: 100, valueUsd: 100 },
    { cycleId: 999, side: "buy", quantity: 1, price: 80, valueUsd: 80 },
    { cycleId: 999, side: "sell", quantity: 2, price: 110, valueUsd: 220 }] as any[];
  const rFull = calculateIdcaCycleRealizedPnl(cycle, full);
  t(`pnl-completo-${pair}`, () => {
    assert.equal(rFull.pnlSource, "orders");
    assert.ok(Math.abs(rFull.realizedNetUsd - 40) < 0.001, `esperado 40, obtenido ${rFull.realizedNetUsd}`);
  });
  const latest500 = [full[2], full[1],
    ...Array.from({ length: 498 }, (_, i) => ({ cycleId: i, side: "buy", quantity: 1, valueUsd: 1 })),
    full[0]].slice(0, 500) as any[];
  const rTrunc = calculateIdcaCycleRealizedPnl(cycle, latest500.filter(o => o.cycleId === 999));
  t(`pnl-truncado-defecto-${pair}`, () => {
    // DIAGNOSTICO del defecto: el calculador actual acepta venta>compras como dust y devuelve 140.
    // Esto NO es el resultado correcto del producto; el test de regression futuro debe exigir error de calidad.
    assert.ok(Math.abs(rTrunc.realizedNetUsd - 140) < 0.001, `defecto esperado 140, obtenido ${rTrunc.realizedNetUsd}`);
    assert.ok(rTrunc.warnings.some((w: string) => /dust/i.test(w)), "warning dust presente");
  });
}

// ── 2. Confluencia assisted/full con flag=false ──────────────────────────────
const confInput = {
  pair: "BTC/USD", usedFor: "initial_entry", confluenceProfile: "full",
  drawdownFromReferencePct: 5, requiredDistancePct: 2.1, dynamicRawDistancePct: 2.1,
  userMinEntryDistancePct: 0.8, userMaxEntryDistancePct: 20, vwapZone: "below_lower2",
  referenceMethod: "vwap_anchor", vwapReliable: true, reboundConfirmed: true,
  requireReboundConfirmation: true, trailingBuyArmed: false, priceInActivationZone: true,
  shortMomentum: "positive", hasRecoveryCandle: true, capitalUsedUsd: 0, capitalReservedUsd: 0,
  buyCount: 0, marketScore: 65, atrPct: 2.1, btcContext: "supportive", candleCount: 100,
  atrReliable: true, smartAdjustmentEnabled: false } as any;
t("confluencia-full-ajusta-flagfalse", () => {
  const r = evaluateIdcaEntryConfluence({ ...confInput });
  assert.ok(Math.abs(r.finalRequiredDistancePct - 1.75) < 0.01, `full esperado 1.75, obtenido ${r.finalRequiredDistancePct}`);
});
t("confluencia-assisted-no-ajusta-flagfalse", () => {
  const r = evaluateIdcaEntryConfluence({ ...confInput, confluenceProfile: "assisted" });
  assert.ok(Math.abs(r.finalRequiredDistancePct - 2.1) < 0.01, `assisted esperado 2.1, obtenido ${r.finalRequiredDistancePct}`);
});

// ── 3. Distancia dinamica con configuracion COMPLETA via parser real ─────────
// Parser real sobre JSON con todos los campos (aggressiveness incluido) -> resultado final finito.
const rawJson = { mode: "dynamic_hybrid", atrMultiplier: 1.0, feeFloorPct: 0.2, minDistancePct: 0.5,
  maxDistancePct: 20, aggressiveness: 50, useMarketRegime: true, useCyclePressure: false,
  useExposurePenalty: false, useDataHealthPenalty: false };
const config = parseDynamicDistanceConfig(rawJson);
assert.ok(config, "parser acepta config completa");
const mkInput = (score: number) => ({ config: config!, buyCount: 1, avgEntryPrice: 100, lastBuyPrice: 100,
  existingNextBuyPrice: null, atrPct: 2.1, candleCount: 200, capitalUsedUsd: 0, capitalReservedUsd: 1000,
  marketScore: score }) as any;
const distCases: [number, number][] = [[50, 2.6], [30, 3.1], [70, 2.1]];
for (const [score, expected] of distCases) {
  t(`distancia-aditiva-score${score}`, () => {
    const r = computeDynamicDistance(mkInput(score)) as any;
    assert.ok(isFinite(r.appliedDistancePct), `appliedDistancePct finito, obtenido ${r.appliedDistancePct}`);
    assert.ok(isFinite(r.suggestedDistancePct), "suggestedDistancePct finito");
    assert.ok(isFinite(r.proposedNextBuyPrice), "proposedNextBuyPrice finito");
    assert.ok(isFinite(r.effectiveNextBuyPrice), "effectiveNextBuyPrice finito");
    assert.ok(Math.abs(r.components.raw - expected) < 0.001, `raw esperado ${expected}, obtenido ${r.components.raw}`);
    assert.ok(Math.abs(r.appliedDistancePct - expected) < 0.001, `applied esperado ${expected}, obtenido ${r.appliedDistancePct}`);
    assert.ok(r.components.aggressivenessFactor !== null && isFinite(r.components.aggressivenessFactor), "aggressivenessFactor finito");
  });
}

// ── Control negativo: con --negative-control una asercion es deliberadamente erronea ──
if (NEGATIVE) {
  t("control-negativo-debe-fallar", () => {
    assert.equal(1 + 1, 3, "control negativo: 1+1 no es 3");
  });
}

for (const r of results) console.log(r);
console.log(`TOTAL pass=${pass} fail=0 exit=0`);
