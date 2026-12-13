# DISEÑO FUNDACIONAL B1-CIERRE — checkpoint previo a runtime (orden §1)

Base: `7c0c7f46`. Numeración verificada: **103 no colisiona** — ausente en integration, main y candidate/idca-accounting-p0-20261207; 099–102 byte-intactos (`git diff` vacío); escritores P0 sin tocar.

## 1. Comparación con campos existentes (exigida antes del DDL)

| Necesidad | Campo/tabla existente | ¿Suficiente? |
|---|---|---|
| Reserva comprometida durable (I6) | `order_intents.reserved_quote_usd` (R10.4) + `requested_price` | **SÍ — se usa, no se crea columna.** IDCA ya la escribe; legacy la escribirá al crear el intent (aditivo, owner NULL/LEGACY — no altera semántica IDCA). Reconstrucción de exposición: Σ reserved_quote_usd de intents vivos — sin ticker |
| Precio comprometido sin ticker | `order_intents.requested_price` + `open_positions.entry_price` (sembrado al crear pending) | **SÍ — suficiente.** |
| Coste/fee por intent | `fill_price/fill_volume/fee_usd` en order_intents | Parcial: una fila por intent, no por fill — insuficiente para multi-fill exacto |
| Dedup de trades | UNIQUE(exchange,trade_id) en trades | SÍ para trades — se conserva |
| Fills granulares venue | `trade_fills` UNIQUE(txid) | **NO reutilizable**: es tabla de observaciones de sync/fifo pipeline (txid venue-global, no ámbito de orden consumidora); no registra efectos de aplicación ni cursor acumulativo; reutilizarla alteraría semántica certificada |
| Idempotencia de aplicación por orden/fill | `applied_trades`(exchange,pair,trade_id) | **NO**: pertenece al pipeline de importación; sin cantidades/cursor/scope; la orden prohíble alterar su semántica |
| Registro durable por fill aplicado | **NO EXISTE** — `lastFillId` single-value no deduplica múltiples fills | **Justifica la candidata** |

**Conclusión justificada:** solo falta UN artefacto — el ledger durable de aplicación por orden/fill. No se crea `committed_price_usd` ni ninguna columna redundante: los campos existentes bastan (demostrado arriba).

## 2. Migración candidata 103 — `legacy_fill_ledger` (aditiva, aislada, mínima)

```sql
CREATE TABLE IF NOT EXISTS legacy_fill_ledger (
  id                SERIAL PRIMARY KEY,
  engine_owner      TEXT NOT NULL DEFAULT 'LEGACY_NORMAL',  -- ámbito de ejecución
  client_order_id   TEXT NOT NULL,          -- identidad fuerte de la orden (NO position_id:
                                            -- ventas sin posición y posiciones eliminadas)
  venue_order_id    TEXT,                   -- orden venue cuando existe
  exchange          TEXT NOT NULL,
  pair              TEXT NOT NULL,
  side              TEXT NOT NULL,          -- buy|sell
  fill_kind         TEXT NOT NULL DEFAULT 'atomic',  -- 'atomic' | 'cumulative'
  fill_id           TEXT NOT NULL,          -- id venue real; cumulative usa '__cumulative__'
                                            -- (las observaciones acumulativas NO inventan fill_id:
                                            --  son cursor, no identidad de fill)
  amount_base       DECIMAL(18,8) NOT NULL, -- cantidad aplicada en ESTA fila (delta)
  cost_quote        DECIMAL(18,8) NOT NULL, -- bruto price*amount del delta
  fee_quote         DECIMAL(18,8),          -- NULL si desconocida — jamás cero fabricado
  fee_quality       TEXT NOT NULL DEFAULT 'unknown',  -- exact|estimated|unknown
  cumulative_total  DECIMAL(18,8),          -- high-water mark (solo kind='cumulative')
  position_id       INTEGER,                -- referencia informativa, SIN FK cascade
  trade_id          INTEGER,                -- referencia informativa, SIN FK cascade
  intent_id         INTEGER,                -- referencia informativa, SIN FK cascade
  applied_at        TIMESTAMP NOT NULL DEFAULT now(),
  UNIQUE (client_order_id, fill_id)         -- idempotencia exactamente-una-vez
);
CREATE INDEX IF NOT EXISTS legacy_fill_ledger_owner_idx ON legacy_fill_ledger (engine_owner, exchange, pair);
```

Decisiones:
- **Identidad canónica vs acumulativa**: fills atómicos = una fila por fill_id real (UNIQUE rechaza replay). Representaciones acumulativas = UNA fila cursor `__cumulative__` por orden que se actualiza con el high-water mark; el delta aplicable = `total reportado − cumulative_total persistido` — invariante I4 contra estado persistido, no memoria.
- **fee NULL permitido con fee_quality** — elimina fabricación (I10) sin romper inserts cuando el venue no reporta fee.
- **Sin FK cascade** — las referencias son informativas; cerrar/eliminar lotes jamás destruye evidencia.
- **Precisión DECIMAL(18,8)** coherente con el schema vecino.
- Aditiva pura: no altera tablas existentes ni datos históricos; rollback = DROP TABLE.

## 3. Contrato de estados (compatible con consumidores)

- La posición **permanece `PENDING_FILL` durante fills parciales** (hoy muta a OPEN en el primer fill — "OPEN prematuro" prohibido). La recuperación ya consulta `PENDING_FILL` → parciales jamás invisibles, sin estados nuevos ni migración de consumidores. `fillCount>0` en PENDING_FILL = parcial visible.
- Transición a `OPEN` solo al completar cantidad esperada. Terminal fallido solo con certeza positiva (ya implementado R3); **inconcluso: posición PENDING_FILL + exposición retenida + re-vigilancia con backoff** (T2/T3/T4).
- `updatePositionWithFill` dejará de forzar `status='OPEN'`; la transición a OPEN ocurre en el método de completado.

## 4. Diseño de la aplicación atómica (I2/I3/I4/I5)

Nuevo método storage LEGACY `applyFillToLegacyOrder` (transacción única):
1. `INSERT … ON CONFLICT (client_order_id, fill_id) DO NOTHING` en ledger — si no inserta, el fill ya fue aplicado: rollback-neutral, retorna `alreadyApplied` (idempotencia exactamente-una-vez en DB, no memoria).
2. Para cumulative: `UPDATE … WHERE cumulative_total < :reported` con CAS en la misma tx; delta = reported − persistido.
3. Mutación de posición con UPDATE agregado SQL (`total = total + delta`) — sin read-modify-write, correcto incluso bajo concurrencia (el engine serializa por row-lock implícito de UPDATE).
4. Insert trade con dedup existente + link bilateral con igualdad de orden venue — dentro de la misma tx.
5. `SELECT … FOR UPDATE` de la fila ledger/posición dentro de la tx = lock en DB (I5) — dos procesos concurrentes serializan, el segundo ve el fill ya aplicado.
6. Commit único: o todo o nada. Los callbacks externos (WS/telegram) se emiten tras commit y se documentan como entrega at-least-once sin efecto contable duplicado.

## 5. I1/I9/I10 — identidad completa
- `validateFillIdentity`: con exchangeOrderId coincidente, un clientOrderId contradictorio en el fill RECHAZA (cierra V4.1).
- Link: exige igualdad venue-order además de par/lado/propiedad cuando ambas existen (cierra V4.2).
- Fees: propagar fee real del fill; `unknown` explícito cuando el venue no reporta; eliminar `fee: 0` fabricado de syntheticFill y feePct hardcoded donde hay evidencia real.

## 6. I6 — exposición
- Al crear intent legacy: persistir `reserved_quote_usd` (+`requested_price`) — escritura aditiva en columna existente, owner NULL/LEGACY.
- Liberación de exposición solo en terminal confirmada o apertura completa; timeout inconcluso/error/parcial NO liberan (T3).
- Recuperación: exposición = Σ reserved persistido (fallback: expectedAmount × entry_price de la posición) — sin ticker (V1.3/V1.4).
- `stopFillWatcher` tras verificación, nunca antes; inconcluso re-vigila con backoff (T4).

## 7. I8 — FIFO por motor
- `tryRecalculatePnlForPairExchange` y el camino fifoMatcher legacy filtran por owner LEGACY (NULL/LEGACY_NORMAL) en SQL de lectura Y escritura; inventario de callers/writers de fifoMatcher antes de modificar (processAllUnmatchedSells/initializeLots incluidos).
- Coste incluye fee real cuando existe (`entry_fee` ya existe en open_positions — se alimenta con el ledger).
- Sin recalcular histórico; solo camino en adelante.

## 8. Rationale de no-separación adicional
Una sola migración basta (orden §1: si requiere más de una, parar con propuesta). Nada destructivo. Escritores P0 intactos: los guards se aplican en SQL de los métodos LEGACY ya delimitados.
