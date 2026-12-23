/**
 * Defaults efímeros para el perfil qa_readonly (orden 7992700121 §A.1).
 *
 * Cuando una tabla de configuración está vacía bajo el perfil seguro, el
 * código NO puede insertar la fila por defecto (insert-on-empty = escritura
 * prohibida). En su lugar se devuelve una fila efímera construida con los
 * defaults REALES del esquema: se leen `information_schema.columns` y se
 * evalúan las expresiones `column_default` en un único SELECT — solo las que
 * superan una lista blanca estricta (ver isVolatileFreeColumnDefault):
 * literales, casts de literales, true/false, now()/CURRENT_TIMESTAMP. Cualquier
 * otra expresión (nextval, gen_random_uuid, funciones volátiles, subconsultas)
 * queda OMITIDA sin evaluarse: jamás se ejecuta nada con side effects ni se
 * tocan secuencias.
 *
 * La fila devuelta lleva `_ephemeral: true` para que consumidores/UI puedan
 * distinguirla de una configuración persistida ("no configurada").
 *
 * Solo debe llamarse bajo isSafeProfile() y tras comprobar que la tabla está
 * vacía con una lectura OK. Nunca ejecuta INSERT/UPDATE/DDL.
 */
import { getTableColumns, getTableName, sql } from "drizzle-orm";
import type { PgTable } from "drizzle-orm/pg-core";
import { db } from "../db";

export const EPHEMERAL_MARKER = "_ephemeral";

// Término permitido: literal string SQL ('' = comilla escapada), literal
// numérico, booleanos, NULL, now() o CURRENT_TIMESTAMP/CURRENT_DATE/CURRENT_TIME.
const SAFE_TERM = String.raw`(?:'(?:[^']|'')*'|-?\d+(?:\.\d+)?|true|false|null|now\(\)|CURRENT_TIMESTAMP|CURRENT_DATE|CURRENT_TIME)`;
// Casts encadenados de tipo simple (incl. nombres multi-palabra PG:
// "character varying", "timestamp with time zone", "double precision"):
// ::jsonb, ::text[], ::numeric(10,2), ::character varying, etc. — solo
// letras/dígitos/_/espacios y precisión numérica; imposible romper el literal.
const SAFE_CASTS = String.raw`(?:::\s*[a-zA-Z_][a-zA-Z0-9_]*(?:[ ][a-zA-Z_][a-zA-Z0-9_]*)*(?:\s*\(\s*\d+(?:\s*,\s*\d+)*\s*\))?(?:\[\])?)*`;
const SAFE_DEFAULT_RE = new RegExp(`^\\s*${SAFE_TERM}\\s*${SAFE_CASTS}\\s*$`, "i");

/**
 * Lista blanca de expresiones `column_default` evaluables sin side effects.
 * true solo para: literales (string/numérico/booleano/null), now(),
 * CURRENT_TIMESTAMP/CURRENT_DATE/CURRENT_TIME y casts de los anteriores
 * ('{}'::jsonb, '-1'::integer, '[]'::jsonb...). false para todo lo demás:
 * nextval(...), gen_random_uuid(), funciones volátiles, subconsultas,
 * expresiones con operadores — nunca se evalúan.
 */
export function isVolatileFreeColumnDefault(columnDefault: string | null | undefined): boolean {
  if (!columnDefault) return false;
  return SAFE_DEFAULT_RE.test(String(columnDefault));
}

export async function ephemeralDefaults(table: PgTable): Promise<Record<string, unknown>> {
  const tableName = getTableName(table);
  const defs = await db.execute(sql`
    SELECT column_name, column_default
    FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = ${tableName}
      AND column_default IS NOT NULL`);
  const byColumn = new Map<string, string>();
  for (const r of defs.rows as Array<{ column_name: string; column_default: string }>) {
    byColumn.set(String(r.column_name), String(r.column_default));
  }
  const parts: string[] = [];
  for (const [prop, col] of Object.entries(getTableColumns(table) as Record<string, { name: string }>)) {
    const def = byColumn.get(col.name);
    // Solo expresiones de la lista blanca: literales/casts/now() — el resto
    // (secuencias nextval, funciones volátiles, cualquier expresión con side
    // effects o impredecible) se OMITE sin evaluar.
    if (!isVolatileFreeColumnDefault(def)) continue;
    parts.push(`(${def}) AS "${prop}"`);
  }
  if (parts.length === 0) return { [EPHEMERAL_MARKER]: true };
  const out = await db.execute(sql.raw(`SELECT ${parts.join(", ")}`));
  const row = (out.rows?.[0] ?? {}) as Record<string, unknown>;
  return { ...row, [EPHEMERAL_MARKER]: true };
}
