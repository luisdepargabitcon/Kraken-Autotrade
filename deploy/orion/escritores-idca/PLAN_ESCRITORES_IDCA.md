# PLAN — Escritores IDCA selectivos sobre staging actual

Intervención propuesta (NO autorizada todavía). Segunda fase tras el despliegue
verificado de 098+lector+BFF (comentarios 7423628622/7423629298). Objetivo: que
`idca_cycle_observations` empiece a poblarse, que las compras base nuevas
registren `entry_source` y que cada venta deje su contexto de mercado con
frescura verificable. NO se transplanta PR #23 entero: el motor de staging es
el antiguo (3ae1831) y PR #23 reescribe el motor entero (WP8–WP22, ~1445
líneas). Este plan despliega únicamente un PORT SELECTIVO de tres escritores.

## 0. Qué se despliega exactamente

Cuatro archivos, construidos sobre la base exacta del servidor y verificados
en el árbol de simulación `.sim-3ae1831` (detached 3ae1831):

| archivo destino en staging | sha256 (archivo en `archivos/`) | origen |
|---|---|---|
| `server/services/institutionalDca/IdcaEngine.ts` | `8e8e1afc35203faa399f425ce8902856fe1f53db3109f7836ec34e048b586829` | base staging + 7 inserciones portadas |
| `server/services/institutionalDca/IdcaCycleTrace.ts` | `2de616393d360f70942a4003a40b084d895b02b503ae8889600172662c494d41` | VERBATIM de PR #23 `4b983cb` (blob git `13a30b42…`) |
| `server/services/institutionalDca/IdcaRepository.ts` | `cbc72428d5718027d50c54e8e652942ffbc89ee326e744909f10690c0bbea59e` | base staging + 1 import + 1 wrapper |
| `shared/schema.ts` | `6bb785ac8119cc67bec81a387d56846f7aa470504639f5ec0adb5b1908c22212` | base staging + 1 línea (`entrySource`) |

Las inserciones portadas en el motor (procedencia: commits `059ffe4`,
`148cad5`, `4b983cb` de PR #23):

1. **Observaciones de ciclo** — tras `repo.updateCycle` en `evaluatePair` y en
   `manageCycle`: `repo.recordCycleObservation(...)` con `.catch` de aviso
   (nunca bloquea el tick). UPSERT atómico en PostgreSQL: una sola fila por
   ciclo con extremo favorable/adverso y `observed_count`.
2. **entry_source en compras base** — en los tres `createOrder` de
   `base_buy`: entrada principal (`trailingBuyEntry ? "trailing_buy" : "normal"`,
   la misma evidencia durable que ya calcula `performEntryCheck`), plus
   (`"plus"`), recovery (`"recovery"`). `safety_buy` queda NULL: el contrato
   dice "new confirmed base buys only; null means undocumented". Sin backfill:
   filas antiguas quedan NULL.
3. **Contexto de mercado en ventas** — helpers verbatim
   (`assessExitCandles` exportado, `captureExitMarketContext`,
   `recordSellMarketContext`) insertados tras `getAtrPctForPair`, más llamadas:
   - `executeRealSell` (live, tras orden aceptada): cubre TODAS las ventas live
     del camino moderno (trailing, breakeven, plus, recovery, manual, parcial,
     emergencia).
   - `executeExit` (tras crear la orden de venta): cubre salidas por señal
     (take_profit/breakeven) de ese camino, que no pasa por executeRealSell.
   - `executeTrailingExit`, `executeBreakevenExit`, `closePlusCycle`,
     `closeRecoveryCycle`: solo `if (mode !== "live")` — en live ya lo registra
     executeRealSell; sin duplicados.
   - Solo usa la caché OHLC del motor (nunca abre fetch de red tras el fill);
     si las velas no son 1h cerradas y frescas (<=2 intervalos), el contexto
     queda `degraded`/`unavailable` con la razón — nunca inventado.
   - `recordSellMarketContext` tiene try/catch total: jamás altera la venta.

Lo que NO se porta (queda fuera, pertenece a PR #23 completo): intents,
reconciliación atómica, LiveAccounting/LiveAtomicApply/LiveOrderReconciler,
sistema unificado de ventas, y cualquier cambio de estrategia. El port es
estrictamente write-only observacional: no cambia cuándo ni cómo se compra o
se vende.

## 1. Verificación ya hecha en simulación (evidencia)

- Base del servidor confirmada byte-idéntica a la base del port:
  engine `sha256 dd135b0d992c…605e`, repo `95e40ec8e7ff…32ccab`,
  schema `d20105d3860a…0fa0` (comparado contra `/opt/krakenbot-staging`
  por SSH de solo lectura el 2026-12-04).
- `tsc --noEmit` en el árbol portado: **0 errores**.
- Frescura de velas (casos verbatim de PR #23 ejecutados contra el motor
  antiguo portado): **5/5 pass** (`idcaExitFreshnessPort.test.ts`).
- Escritor PGlite verbatim contra la migración 098 (reordenación, cambio de
  base, replay, reejecución de la migración): **1/1 pass**
  (`idcaCycleTracePglite.test.ts`).
- Regresión vitest `server/services/institutionalDca`: **117/117 pass**
  (5 archivos con runner propio sin suite vitest fallan igual en baseline —
  preexistente). Nota: `orionRollbackAB` requiere el árbol en estado A+B;
  con las rutas trasplantadas presentes falla como se espera del harness,
  no por el port.
- 098 ya está aplicada en staging (intervención anterior); el port no
  necesita ningún cambio de base de datos.

## 2. Pasos de la intervención (cuando se autorice)

### 2.1 Prechecks (solo lectura)
1. `sha256sum` de los 3 archivos actuales en `/opt/krakenbot-staging` —
   deben ser exactamente `dd135b0d…`, `95e40ec8…`, `d20105d3…`. Si difieren:
   PARAR (alguien tocó el servidor; el port ya no aplica).
2. `IdcaCycleTrace.ts` debe seguir ausente.
3. Backup verificado con `pg-restore-check.sh` (procedimiento del plan 098,
   ya ensayado en Docker real): dump + restauración en base desechable +
   ENSAYO COMPLETO antes de tocar nada.
4. ID y `StartedAt` de `krakenbot-staging-db` registrados para comparar.
5. `docker compose config --services` lista exactamente
   `krakenbot-staging-app`; dry-run sin mencionar la DB.

### 2.2 Despliegue
1. Copia de seguridad local de los 3 archivos originales en el servidor
   (`/opt/krakenbot-staging/backups/escritores-idca-<ts>/`).
2. Subir los 4 archivos a `/tmp` con sha256 verificado tras la copia y
   moverlos a su destino. Verificar sha256 en destino == tabla del §0.
3. `docker compose up -d --build --no-deps krakenbot-staging-app`
   (solo la app; la DB debe conservar ID y `StartedAt` — si cambian, PARAR).
4. La app tarda en reconstruir; esperar healthy.

### 2.3 Postchecks
1. DB intacta: mismo ID y StartedAt.
2. Logs de la app sin errores de arranque del motor IDCA (`[IDCA]`).
3. `idca_cycle_observations` empieza a poblarse tras los siguientes ticks de
   evaluación de ciclos activos (puede tardar un ciclo de scheduler; verificar
   `SELECT count(*)` antes/después — antes debe ser 0).
4. `sell_market_context` aparecerá en `institutional_dca_human_events` solo
   cuando ocurra la próxima venta real/sim — NO se fuerza ninguna venta.
5. `entry_source` se verificará en la próxima compra base nueva — no se
   fuerza ninguna compra. Filas antiguas quedan NULL (correcto, honesto).
6. Lector ORIÓN sigue 200 en ciclos/ticker/velas/context BTC/ETH (el contrato
   ya desplegado no cambia).

### 2.4 Rollback (si falla)
1. Restaurar los 3 archivos originales desde la copia del paso 2.2.1 y borrar
   `IdcaCycleTrace.ts` (es archivo nuevo, nada más lo referencia).
2. `docker compose up -d --build --no-deps krakenbot-staging-app` de nuevo.
3. NO hay rollback de base de datos: las observaciones y eventos escritos son
   filas observacionales append-only; no alteran contabilidad, ciclos ni
   órdenes. Se documentan y permanecen.
4. Verificar motor arrancado y lector 200.

## 3. Riesgos y límites declarados

- El port no reproduce la reconciliación P0 de PR #23: en live, el precio de
  contexto es `cycle.currentPrice` en el momento de la venta (el motor antiguo
  no reconcilia fills). El contexto sigue siendo honesto: `qualityStatus`
  refleja la frescura real de las velas y `dataSource` es `ohlc_cache`.
- `entrySource` de la entrada principal usa la evidencia del propio trigger
  del engine (`trailingBuyEntry`), equivalente a lo que `performEntryCheck`
  ya persiste en eventos; no se infiere nada sin evidencia.
- Si el scheduler tarda, las observaciones tardan: el postcheck 3 tiene
  ventana de espera, no es instantáneo.
- Excluido: producción, REAL, 097, merge, cambios de estrategia, órdenes de
  prueba. Los escritores no crean ni modifican órdenes.

## 4. Validación local posterior al despliegue

Tras el despliegue corresponde la prueba física del usuario en el Pixel 9
(Mercado con datos reales y, en ciclos, los nuevos campos cuando existan).
La UX sigue pendiente de esa prueba.
