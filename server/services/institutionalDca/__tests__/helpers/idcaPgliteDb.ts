// Shared disposable PGlite schema for IDCA accounting tests (real migration SQL).
import fs from "fs";
import path from "path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { getTableColumns, getTableName } from "drizzle-orm";
import { institutionalDcaCycles, institutionalDcaOrders, institutionalDcaEvents } from "@shared/schema";

function mig(name: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), "db/migrations", name), "utf8").split(String.fromCharCode(13)).join("");
}

function strip(sqlText: string, patterns: RegExp[]): string {
  let out = sqlText;
  for (const re of patterns) out = out.replace(re, "");
  return out;
}

/** Applies the IDCA accounting schema through any raw SQL executor (PGlite or real PostgreSQL). */
export async function applyIdcaSchema(exec: (sqlText: string) => Promise<unknown>, extraMigrationPaths: string[] = []) {
  await exec(strip(mig("007_order_intents.sql"), [/ALTER TABLE trades[\s\S]*?;/g, /CREATE INDEX IF NOT EXISTS idx_trades[\s\S]*?;/g, /COMMENT ON COLUMN trades[\s\S]*?;/g, /COMMENT ON TABLE trades[\s\S]*?;/g]));
  await exec(strip(mig("087_spot_order_intents_provenance.sql"), [/ALTER TABLE bot_config[\s\S]*?;/g, /COMMENT ON[\s\S]*?;/g]));
  const m019 = mig("019_institutional_dca.sql");
  const extractTable = (name: string): string => {
    const lines = m019.split(String.fromCharCode(10));
    const out: string[] = [];
    let inside = false;
    for (const line of lines) {
      if (!inside && line.startsWith(`CREATE TABLE IF NOT EXISTS ${name} `)) inside = true;
      if (inside) {
        out.push(line);
        if (line.trim() === ");") break;
      }
    }
    if (out.length === 0) throw new Error(`table ${name} not found in migration 019`);
    return out.join(String.fromCharCode(10));
  };
  const cycles = extractTable("institutional_dca_cycles");
  const orders = extractTable("institutional_dca_orders");
  const events = extractTable("institutional_dca_events");
  await exec(cycles);
  await exec(orders);
  await exec(events);
  await exec(mig("020_idca_human_messages.sql"));
  await exec(strip(mig("033_idca_exit_instructions.sql"), [/COMMENT ON[\s\S]*?;/g]));
  await exec(strip(mig("038_idca_execution_traceability.sql"), [/UPDATE institutional_dca_orders[\s\S]*?;/g, /CREATE INDEX[\s\S]*?;/g, /COMMENT ON[\s\S]*?;/g]));
  await exec(strip(mig("042_idca_order_fee_tracking.sql"), [/COMMENT ON[\s\S]*?;/g]));
  await exec(mig("098_idca_cycle_trace.sql"));
  for (const m of extraMigrationPaths) await exec(fs.readFileSync(path.resolve(process.cwd(), m), "utf8").split(String.fromCharCode(13)).join(""));
  // Columns added by later migrations: derive them from the Drizzle schema so
  // the real repository queries (full-row selects) run against this database.
  for (const table of [institutionalDcaCycles, institutionalDcaOrders, institutionalDcaEvents]) {
    for (const c of Object.values(getTableColumns(table)) as any[]) {
      await exec(`ALTER TABLE ${getTableName(table)} ADD COLUMN IF NOT EXISTS "${c.name}" ${c.getSQLType()}`);
    }
  }
}

export async function makeIdcaPgliteDb(extraMigrationPaths: string[] = []) {
  const pg = new PGlite();
  await applyIdcaSchema((t) => pg.exec(t), extraMigrationPaths);
  return { pg, db: drizzle(pg) };
}


export const CANDIDATE_LEDGER_MIGRATION = "db/candidate-migrations/099_idca_accounting_adjustments.sql";
export const CANDIDATE_PROVENANCE_MIGRATION = "db/candidate-migrations/100_idca_writer_provenance.sql";
export const CANDIDATE_SUPERSEDE_MIGRATION = "db/candidate-migrations/101_idca_adjustment_superseded.sql";
export const CANDIDATE_MONEY_SCALE_MIGRATION = "db/candidate-migrations/102_idca_order_money_scale.sql";
export const CANDIDATE_MIGRATIONS_ALL = [CANDIDATE_LEDGER_MIGRATION, CANDIDATE_PROVENANCE_MIGRATION, CANDIDATE_SUPERSEDE_MIGRATION, CANDIDATE_MONEY_SCALE_MIGRATION];
