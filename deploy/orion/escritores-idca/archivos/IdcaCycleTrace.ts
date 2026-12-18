import { sql } from "drizzle-orm";

/** Observed gross mark-to-market for the remaining open position. No historical backfill. */
export async function recordCycleObservation(
  database: { execute: (query: any) => Promise<unknown> },
  cycleId: number, price: number, quantity: number, costBasisUsd: number,
  observedAt = new Date(),
): Promise<void> {
  if (!Number.isInteger(cycleId) || cycleId <= 0 || ![price, quantity, costBasisUsd].every(Number.isFinite)
      || price <= 0 || quantity <= 0 || costBasisUsd <= 0) return;
  const pnlUsd = quantity * price - costBasisUsd;
  const observation = JSON.stringify({
    pnlUsd: Number(pnlUsd.toFixed(4)), pnlPct: Number((pnlUsd / costBasisUsd * 100).toFixed(4)),
    price, quantity, costBasisUsd, observedAt: observedAt.toISOString(),
    source: "engine_price_sample", basis: "remaining_open_position_gross_estimate",
  });
  await database.execute(sql`
    INSERT INTO idca_cycle_observations AS existing
      (cycle_id, favorable, adverse, observed_count)
    VALUES (${cycleId}, ${observation}::jsonb, ${observation}::jsonb, 1)
    ON CONFLICT (cycle_id) DO UPDATE SET
      favorable = CASE WHEN (EXCLUDED.favorable->>'pnlPct')::numeric > (existing.favorable->>'pnlPct')::numeric
        THEN EXCLUDED.favorable ELSE existing.favorable END,
      adverse = CASE WHEN (EXCLUDED.adverse->>'pnlPct')::numeric < (existing.adverse->>'pnlPct')::numeric
        THEN EXCLUDED.adverse ELSE existing.adverse END,
      observed_count = existing.observed_count + 1,
      updated_at = now()
  `);
}
