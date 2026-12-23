/**
 * Defaults efímeros para el perfil qa_readonly (orden 7992700121 §A.1).
 *
 * Cuando una tabla de configuración está vacía bajo el perfil seguro, el
 * código NO puede insertar la fila por defecto (insert-on-empty = escritura
 * prohibida). En su lugar se devuelve una fila efímera construida con los
 * defaults REALES del esquema: se leen `information_schema.columns` y se
 * evalúan las expresiones `column_default` en un único SELECT (excluyendo
 * `nextval` — jamás se tocan secuencias). Así el objeto efímero queda
 * siempre alineado con el esquema vigente sin hardcodear 80+ columnas.
 *
 * La fila devuelva lleva `_ephemeral: true` para que consumidores/UI puedan
 * distinguirla de una configuración persistida ("no configurada").
 *
 * Solo debe llamarse bajo isSafeProfile() y tras comprobar que la tabla está
 * vacía con una lectura OK. Nunca ejecuta INSERT/UPDATE/DDL.
 */
import { getTableColumns, getTableName, sql } from "drizzle-orm";
import type { PgTable } from "drizzle-orm/pg-core";
import { db } from "../db";

export const EPHEMERAL_MARKER = "_ephemeral";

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
    if (!def || /nextval\s*\(/i.test(def)) continue; // secuencias prohibidas
    parts.push(`(${def}) AS "${prop}"`);
  }
  if (parts.length === 0) return { [EPHEMERAL_MARKER]: true };
  const out = await db.execute(sql.raw(`SELECT ${parts.join(", ")}`));
  const row = (out.rows?.[0] ?? {}) as Record<string, unknown>;
  return { ...row, [EPHEMERAL_MARKER]: true };
}
