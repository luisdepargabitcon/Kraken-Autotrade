import os from "os";
import path from "path";
import fs from "fs";
import EmbeddedPostgres from "embedded-postgres";
import { Pool } from "pg";
import { applyIdcaSchema } from "../institutionalDca/__tests__/helpers/idcaPgliteDb";

export async function startP1Database() {
  if (process.env.NODE_ENV !== "test") throw new Error("P1_TEST_ONLY");
  const port = 35000 + (process.pid % 10000);
  const epg = new EmbeddedPostgres({ databaseDir: path.join(os.tmpdir(), `p1-pg-${process.pid}-${Date.now()}`), user: "p1synthetic", password: "p1synthetic", port, persistent: false, initdbFlags: ["--encoding=UTF8", "--locale=C"], postgresFlags: ["-c", "timezone=UTC"] });
  await epg.initialise();
  await epg.start();
  const raw = new Pool({ host: "127.0.0.1", port, user: "p1synthetic", password: "p1synthetic", database: "postgres", max: 2 });
  const previous = process.env.DATABASE_URL;
  process.env.DATABASE_URL = `postgresql://p1synthetic:p1synthetic@127.0.0.1:${port}/postgres`;
  try {
    await applyIdcaSchema(text => raw.query(text));
    await raw.query(fs.readFileSync(path.resolve("db/migrations/052_smart_exit_state.sql"), "utf8"));
    const { db, pool } = await import("../../db");
    return { db, pool, raw, async close() {
      await pool.end();
      let remaining = 0;
      for (let n = 0; n < 100; n++) {
        const sessions = await raw.query("SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname=current_database() AND usename=current_user AND pid<>pg_backend_pid()");
        remaining = sessions.rows[0].n;
        if (remaining === 0) break;
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      if (remaining !== 0) throw new Error(`P1_PG_NOT_QUIESCENT:${remaining}`);
      await raw.end();
      await epg.stop();
      if (previous === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = previous;
    } };
  } catch (error) {
    await raw.end();
    await epg.stop();
    if (previous === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previous;
    throw error;
  }
}
