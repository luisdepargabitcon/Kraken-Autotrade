import { describe, it, expect } from "vitest";
import { isVolatileFreeColumnDefault } from "../ephemeralDefaults";

describe("isVolatileFreeColumnDefault — lista blanca de column_default", () => {
  it("acepta literales numéricos y booleanos", () => {
    for (const d of ["0", "42", "-1", "0.09", "0.0009", "true", "false", "TRUE", "FALSE"]) {
      expect(isVolatileFreeColumnDefault(d), d).toBe(true);
    }
  });

  it("acepta literales string y casts ('{}'::jsonb, '[]'::jsonb, '-1'::integer)", () => {
    for (const d of [
      "'{}'::jsonb", "'[]'::jsonb", "'[]'::json", "'{}'::json",
      "'-1'::integer", "'balanced'::text", "'BTC/USD'::character varying",
      "'a''b'::text", "''::text",
    ]) {
      expect(isVolatileFreeColumnDefault(d), d).toBe(true);
    }
  });

  it("acepta now() y CURRENT_TIMESTAMP con casts", () => {
    for (const d of ["now()", "CURRENT_TIMESTAMP", "now()::timestamp", "CURRENT_DATE", "CURRENT_TIME"]) {
      expect(isVolatileFreeColumnDefault(d), d).toBe(true);
    }
  });

  it("acepta casts numéricos con precisión", () => {
    for (const d of ["0.05::numeric(10,4)", "1::bigint", "'x'::varchar(32)", "true::boolean"]) {
      expect(isVolatileFreeColumnDefault(d), d).toBe(true);
    }
  });

  it("rechaza secuencias y funciones volátiles", () => {
    for (const d of [
      "nextval('bot_config_id_seq'::regclass)",
      "gen_random_uuid()", "uuid_generate_v4()", "random()",
      "clock_timestamp()", "txid_current()", "pg_backend_pid()",
      "current_setting('x')", "now() + interval '1 day'",
    ]) {
      expect(isVolatileFreeColumnDefault(d), d).toBe(false);
    }
  });

  it("rechaza expresiones compuestas, subconsultas e intentos de ruptura de literal", () => {
    for (const d of [
      "'a' || 'b'", "(select 1)", "'x'; DROP TABLE t; --",
      "'a' OR '1'='1'", "CASE WHEN true THEN 1 ELSE 2 END",
      "ARRAY[]::text[]", "null + 1", "0/0", "now(), 1",
    ]) {
      expect(isVolatileFreeColumnDefault(d), d).toBe(false);
    }
  });

  it("rechaza null/undefined/vacío", () => {
    expect(isVolatileFreeColumnDefault(null)).toBe(false);
    expect(isVolatileFreeColumnDefault(undefined)).toBe(false);
    expect(isVolatileFreeColumnDefault("")).toBe(false);
    expect(isVolatileFreeColumnDefault("   ")).toBe(false);
  });
});
