# Propuesta focal NO desplegada — defecto de backfill en arranque (038) — orden 7950403053

**Estado**: propuesta sin implementar. Candidato desplegado sigue `971ac9aa`; staging detenido bajo barrera. Requiere autorización expresa para implementar.

## 1. Defecto

`script/migrate.ts::tryExecuteFile` (L32–47) ejecuta el contenido de cada fichero **incondicionalmente en cada arranque** — no consulta `schema_migrations` ni ningún registro durable. `db/migrations/038_idca_execution_traceability.sql` mezcla:

- §1–4: DDL idempotente (`ADD COLUMN IF NOT EXISTS`, `CREATE INDEX IF NOT EXISTS`, comments) — garantía de esquema, correcta de re-ejecutar.
- §5 (L46–50): backfill histórico `UPDATE … SET execution_status='legacy_pre_hotfix' WHERE execution_status='pending' AND executed_at < NOW() - interval '1 day'` — **ventana móvil**: en cada boot reclasifica cualquier `pending` con `executed_at` de más de 1 día, incluidas órdenes creadas tras el hotfix original.

Confirmado: imagen previa `r16` tiene el fichero pero su `dist/index.cjs` NO contiene el backfill (grep=0); el candidato `951ce432` sí (grep=1) → primera ejecución real del §5 en el boot 09:45:59 UTC del 22-dic. Escrituras reales derivadas (diff canónico backup↔vivo):

- 873/876/877/878/881: `pending → legacy_pre_hotfix` (038 §5).
- 879/882 (ciclo 76): `filled → needs_verification` + `could_not_query_exchange_status` (rebuild contable canónico del boot — writer distinto, no 038; conservador y reversible por revisión, no por UPDATE inverso).
- Ciclo 24: rebuild contable (`capital_used_usd`, `total_quantity`, `partial_sell_count`, `reconciliation_status → accounting_uncertain` con razón por orden) + eventos `canonical_accounting_rebuild` y `fills_reconciled_from_exchange_history` + `orion_domain_events` `cycle_closed` — mismo instante 09:45:59.
- Telemetría: `idca_price_context_*` refrescada, `risk_state_json.lastEvaluatedAt/lastObservedPrice` en 2 grid cycles, 18× `exit_price_unavailable` (intentos venue denegados = evidencia de barrera, no fuga).
- `nexa_auth_devices` +1: `fase2-fictitious-device` roles `["*"]`, no revocado, creado por mí para smoke (escritura técnica declarada; sesión ya purgada — tabla sessions vacía).

## 2. Otros ficheros del boot-list con DML (mismo patrón, sin disparo hoy)

`001`, `014`, `016`, `019` (semillas `ON CONFLICT`), `025`, `026`, `033`, `034` (UPDATE+DELETE acotados a filas fantasma de ciclo 22), `039`, `042`, `046`, `048`. Ninguno disparó cambios en el diff canónico de hoy (WHEREs ya no casan), pero comparten el defecto de clase. Alcance de esta propuesta: **solo 038**; el resto queda inventariado para decisión separada.

## 3. Propuesta

**Principio**: separar garantía de esquema (re-ejecutable) del backfill histórico (una sola vez, registrado durablemente), sin reescribir la migración histórica 038.

### Ficheros (diff delimitado)

1. **`db/migrations/105_boot_side_effects.sql`** (nuevo, aplicable por wrapper in-lock como las 11):
   ```sql
   CREATE TABLE IF NOT EXISTS boot_side_effects (
     name text PRIMARY KEY,
     applied_at timestamptz NOT NULL DEFAULT now(),
     note text
   );
   -- Pre-sellar el backfill 038 SOLO donde ya corrió (evita segundo barrido):
   INSERT INTO boot_side_effects (name, note)
   SELECT 'idca_038_legacy_backfill', 'pre-seeded: legacy_pre_hotfix rows exist'
   WHERE EXISTS (SELECT 1 FROM institutional_dca_orders WHERE execution_status='legacy_pre_hotfix')
   ON CONFLICT (name) DO NOTHING;
   ```
   En DBs que nunca ejecutaron el backfill el marcador queda ausente → el fix lo ejecuta una única vez en el primer boot.

2. **`script/migrate.ts`** (~40 líneas): sustituir `tryExecuteFile(038)` por:
   - `tryExecuteFile("105a_idca_traceability_ddl_only.sql")` — nuevo fichero con SOLO las secciones DDL de 038 (copia de §1–4; el histórico no se toca).
   - `tryExecuteGuardedBackfill('idca_038_legacy_backfill', UPDATE_038)` — helper que en una transacción: `INSERT INTO boot_side_effects … ON CONFLICT DO NOTHING RETURNING name`; si devuelve fila ejecuta el UPDATE (texto literal copiado en el helper o en `105b_…backfill.sql`) y `COMMIT`; si no, no-op. Marcador dentro de la misma transacción → fail-closed ante crash intermedio.

3. **Test** `server/services/__tests__/bootBackfillGuard.test.ts` o script de ensayo (sintético): matriz abajo.

### Ensayo sintético ya ejecutado (aislado, `--network none`)

Patrón validado en `fase2_scratch` (PG16.11 aislado): boot1 → 1 fila reetiquetada (`pending`+`executed_at` antiguo); boot2/boot3 (reinicio/recovery) → **0**; `pending` con `executed_at NULL` y reciente preservadas; `filled` intacto; marcador durable presente.

## 4. Matriz de prueba requerida (antes de candidato)

DB sintética con: `pending`+`executed_at`>1d, `pending`+`executed_at NULL`, `pending` reciente, `filled`, ciclo cerrado, ciclo LIVE, tabla `boot_side_effects` con y sin marcador pre-sembrado. Casos: primer arranque, reinicio, recovery repetido; verificar: filas correctas, marcador único, reservas/ledger/FISCO sin delta, 0 order_intents nuevos, 0 emisiones.

## 5. Propuesta fail-closed de restart (para decisión de compose)

Las reglas iptables son de runtime. Propuesta reversible limitada a STAGING: red `krakenbot-staging_krakenbot-staging-net` → `internal: true` en compose (sin gateway → egress imposible aunque iptables se pierda en reboot; resolución interna app↔db conservada; puertos publicados :3020/:5435 siguen operativos para BFF/admin). Alternativa: unit systemd que reaplique reglas antes de containers. **Requiere autorización (compose es root-owned).**

## 6. Consentimientos mínimos solicitados

1. Implementar el fix 038 (ficheros §3) → nuevo candidato tras ensayo.
2. Retirada canónica del device ficticio (`revoked_at=now()` o DELETE — 1 fila).
3. Decisión sobre ciclo 76 (activo live, fills marcados `needs_verification`) y sobre las 7 filas reetiquetadas (mantener en incierto + revisión contable separada; NO UPDATE inverso).
4. Autorización del cambio de compose (o instrucción de reaplicar reglas manualmente tras cada reinicio).
