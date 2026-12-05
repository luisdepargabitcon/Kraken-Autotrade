// Réplica aislada del calculador canónico del endpoint /performance
// replicando EXACTAMENTE routes/institutionalDca.routes.ts L1200-1241 del baseline.
// Datos reales exportados read-only de staging 2026-12-05. Fallos propagan exit!=0.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { calculateIdcaCycleRealizedPnl } from "./src/idcaCyclePnl.ts";

const cycles = JSON.parse(readFileSync(new URL("./idca-cycles.json", import.meta.url), "utf8"));
const orders = JSON.parse(readFileSync(new URL("./idca-orders.json", import.meta.url), "utf8"));
const metrics = JSON.parse(readFileSync(new URL("./idca-metrics.json", import.meta.url), "utf8"));
const metricsByCycle = new Map(metrics.map((m:any) => [String(m.cycle_id), m]));
const ordersByCycle = new Map<number, any[]>();
for (const o of orders) {
  if (!ordersByCycle.has(o.cycle_id)) ordersByCycle.set(o.cycle_id, []);
  ordersByCycle.get(o.cycle_id)!.push(o);
}

assert.equal(cycles.length, 47, "cohorte fijada: 47 cerrados live");

const sorted = [...cycles].sort((a:any,b:any) => new Date(a.closed_at).getTime() - new Date(b.closed_at).getTime());
let cumPnl = 0, wins = 0, losses = 0;
const validPnls: number[] = [];
const rows: any[] = [];
let skipped = 0;

for (const c of sorted) {
  const cycleOrders = ordersByCycle.get(c.id) ?? [];
  const cycleInput = {
    id: c.id, capitalUsedUsd: c.capital_used_usd, totalQuantity: c.total_quantity,
    avgEntryPrice: c.avg_entry_price, realizedPnlUsd: c.realized_pnl_usd,
    pair: c.pair, status: c.status, isImported: c.is_imported, isManualCycle: c.is_manual_cycle,
    managedBy: c.managed_by ?? undefined, sourceType: c.source_type ?? undefined,
    basePrice: c.base_price ?? undefined, basePriceType: c.base_price_type ?? undefined,
    importSnapshotJson: c.import_snapshot_json ?? undefined,
  };
  const r = calculateIdcaCycleRealizedPnl(cycleInput as any, cycleOrders as any);
  const m = metricsByCycle.get(String(c.id));
  const row: any = {
    id: c.id, pair: c.pair, imported: !!c.is_imported, manual: !!c.is_manual_cycle,
    closeReason: c.close_reason, stored: parseFloat(c.realized_pnl_usd ?? "0"),
    canonical: null as number|null, delta: null as number|null, pnlSource: r.pnlSource,
    warnings: r.warnings.length, warnText: r.warnings.join("; ").slice(0, 90),
    nOrders: cycleOrders.length, nMetrics: m ? parseInt(m.n) : 0,
    incluido: false, motivo: "",
  };
  if (r.pnlSource === "cost_basis_missing" || r.pnlSource === "insufficient") {
    row.motivo = "excluido: " + r.pnlSource; skipped++;
  } else {
    const pnl = r.realizedNetUsd;
    if (!isFinite(pnl)) { row.motivo = "excluido: pnl no finito"; skipped++; }
    else {
      cumPnl += pnl;
      if (pnl > 0) wins++; else if (pnl < 0) losses++;
      validPnls.push(pnl);
      row.canonical = parseFloat(pnl.toFixed(4));
      row.delta = parseFloat((pnl - row.stored).toFixed(4));
      row.incluido = true; row.motivo = "incluido";
    }
  }
  rows.push(row);
}

const expectancy = validPnls.length ? validPnls.reduce((a,b)=>a+b,0)/validPnls.length : 0;
const grossW = validPnls.filter(p=>p>0).reduce((a,b)=>a+b,0);
const grossL = Math.abs(validPnls.filter(p=>p<0).reduce((a,b)=>a+b,0));
const pf = grossL > 0 ? grossW/grossL : null;
const storedSum = rows.reduce((a,r)=>a+r.stored,0);
const canonicalSum = validPnls.reduce((a,b)=>a+b,0);

console.log("id|pair|imp|man|close_reason|stored|canonical|delta|pnlSource|warn|nOrd|nMet|incluido");
for (const r of rows) {
  console.log([r.id, r.pair, r.imported?"t":"f", r.manual?"t":"f", r.closeReason,
    r.stored.toFixed(2), r.canonical==null?"-":r.canonical.toFixed(2), r.delta==null?"-":r.delta.toFixed(2),
    r.pnlSource, r.warnings, r.nOrders, r.nMetrics, r.incluido?"SI":"NO"].join("|"));
}
console.log("---AGREGADOS---");
console.log(`cohorte=47 incluidos=${validPnls.length} excluidos=${skipped}`);
console.log(`storedSum=${storedSum.toFixed(2)} canonicalSum=${canonicalSum.toFixed(2)} delta=${(canonicalSum-storedSum).toFixed(2)}`);
console.log(`expectancy=${expectancy.toFixed(4)} wins=${wins} losses=${losses} winRate=${(100*wins/validPnls.length).toFixed(1)} pf=${pf?.toFixed(4)}`);
console.log(`expectancyx47=${(expectancy*47).toFixed(2)}`);

writeFileSync(new URL("./reconciliacion-por-ciclo.json", import.meta.url), JSON.stringify({ rows, agregados: {
  cohorte: 47, incluidos: validPnls.length, excluidos: skipped, storedSum, canonicalSum,
  expectancy, wins, losses, pf, captura: "2026-12-05 read-only staging" } }, null, 1));

// Aserciones que PROPAGAN fallo (exit!=0):
assert.equal(rows.length, 47, "47 filas por ciclo");
assert.ok(validPnls.length > 0, "hay ciclos incluidos");
// La réplica debe reproducir los agregados del endpoint publicado (winRate 85.1, expectancy -21.2942):
assert.ok(Math.abs(expectancy - (-21.2942)) < 0.5, `expectancy réplica ${expectancy.toFixed(4)} vs endpoint -21.2942`);
console.log("ASSERTS-OK");
