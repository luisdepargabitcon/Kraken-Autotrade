import { describe, it, expect } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { readFileSync } from "node:fs";
import { recordCycleObservation } from "../IdcaCycleTrace";

describe("IDCA extrema persistidos en PostgreSQL", () => {
  it("conserva máximos y mínimos ante reordenación, cambio de base y replay; no inventa historia", async () => {
    const pg = new PGlite();
    try {
      await pg.exec("CREATE TABLE institutional_dca_cycles (id integer PRIMARY KEY)");
      await pg.exec("CREATE TABLE institutional_dca_orders (id integer PRIMARY KEY)");
      await pg.exec(readFileSync("db/migrations/098_idca_cycle_trace.sql", "utf8"));
      await pg.exec("INSERT INTO institutional_dca_cycles VALUES (1), (2)");
      const db = drizzle(pg);
      const at = new Date("2026-12-02T10:00:00Z");
      await Promise.all([
        recordCycleObservation(db, 1, 110, 1, 100, at),
        recordCycleObservation(db, 1, 85, 1, 100, at),
        recordCycleObservation(db, 1, 105, 2, 200, at),
      ]);
      // Replaying the same price cannot improve either extreme.
      await recordCycleObservation(db, 1, 105, 2, 200, at);
      const result = await pg.query<any>("SELECT * FROM idca_cycle_observations WHERE cycle_id=1");
      expect(result.rows[0].favorable.pnlPct).toBe(10);
      expect(result.rows[0].adverse.pnlPct).toBe(-15);
      expect(result.rows[0].adverse.costBasisUsd).toBe(100);
      expect(result.rows[0].favorable.basis).toBe("remaining_open_position_gross_estimate");
      const old = await pg.query("SELECT * FROM idca_cycle_observations WHERE cycle_id=2");
      expect(old.rows).toHaveLength(0);
      // The migration is safe to rerun before a controlled deployment.
      await pg.exec(readFileSync("db/migrations/098_idca_cycle_trace.sql", "utf8"));
    } finally { await pg.close(); }
  });
});
