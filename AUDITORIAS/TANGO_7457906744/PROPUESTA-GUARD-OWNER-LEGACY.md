# PROPUESTA DE CORRECCIÓN MÍNIMA — GUARD DE OWNERSHIP EN ESCRITURAS LEGACY
## Estado: PROPUESTA PARA AUTORIZACIÓN TANGO — NO IMPLEMENTADA

## 1. Reproducción (evidencia dinámica, PG real desechable)

Test: `server/services/__tests__/integrationB1DynamicIsolation.test.ts` — 7/7 verdes,
storage REAL sin mocks contra PostgreSQL 18 efímero, FillWatcher ejercitado de verdad
con venue simulado inyectado (solo se sustituye `RevolutXService.getInstance` y la
infraestructura de logging/websocket — ninguna lógica de escritura).

Camino inseguro demostrado como ALCANZABLE:

1. `storage.updateOrderIntentStatus(clientOrderId, 'filled')` no filtra `engine_owner`.
   Sobre un intent IDCA con reserva activa retira la reserva del cálculo de
   `computePendingExposure` real: **el cap de capital deja de verla** (50→0 USD en el repro).
2. `storage.matchOrderIntentToTrade(clientOrderId, tradeId)` escribe `matched_trade_id`
   y `status='filled'` en el intent ajeno — sin verificar ownership.
3. **FillWatcher real**: despachado con el `clientOrderId` de un intent IDCA, procesa el
   fill, inserta el trade vinculado (`order_intent_id`) y muta el intent ajeno a `filled`
   con `matched_trade_id` — exactamente como haría con uno legacy propio. No existe
   verificación de ownership en ningún punto del camino.
4. **Timeout**: sin fills, sobre un intent SELL ajeno el watcher escribe `status='failed'`.
5. El reconciliador IDCA real (`DrizzleIdcaIntentStore.listPending`) malclasifica el
   intent mutado: `filled` sin marcador `applied` en `reason` — la mutación corrompe el
   ciclo de vida contable.
6. La única barrera actual es la convención de namespaces (uuid v4 legacy vs prefijo
   estructurado `IDCA_`): no existe constraint físico de `engine_owner` en las escrituras
   legacy (`pg_constraint` no contiene CHECK alguno sobre `engine_owner`).

Clasificación honesta: NO se afirma incidente en producción. Se acredita que el camino
es alcanzable y sin guard: cualquier despacho legacy/reinicio que resuelva un
clientOrderId ajeno (p. ej. recuperación de watchers en restart sobre `open_positions`
o colisión operativa futura) muta contabilidad IDCA y compromete el cap de capital.

## 2. Corrección mínima propuesta (NO aplicada)

Dos líneas de defensa, ambas fail-closed, sin tocar escritores certificados IDCA:

### Guard A — storage legacy (3 métodos)
En `updateOrderIntentStatus`, `matchOrderIntentToTrade` y `markTradeAsExecutedByBot`
de `server/storage.ts`: cláusula `AND (engine_owner IS NULL OR engine_owner = 'LEGACY')`
en el WHERE del UPDATE. Si `rowCount = 0`, no-op + log `OWNER_GUARD_SKIP`.
Efecto: las escrituras legacy se vuelven físicamente incapaces de mutar intents IDCA/SPOT/GRID.
Los intents legacy preexistentes tienen `engine_owner NULL` (migración 087 los backfilléó
como null/legacy) — comportamiento legacy preservado.

### Guard B — FillWatcher (despacho fail-closed)
En `startFillWatcher` (`server/services/FillWatcher.ts`), tras la resolución existente de
`orderIntent`: si `orderIntent?.engineOwner` existe y no es legacy/null →
`onError(new Error('OWNER_GUARD: FillWatcher refuse foreign intent'))` y retorno inmediato
sin iniciar polling. Defensa en profundidad incluso si un caller futuro despacha un id ajeno.

### Verificación propuesta (tras autorización)
- Los 7 tests de `integrationB1DynamicIsolation.test.ts` se invierten en aserción negativa:
  la escritura legacy ya NO muta el intent ajeno (status permanece `accepted_pending`,
  reserva visible, sin `matched_trade_id`).
- Suite IDCA completa + suite general focalizada: cero regresiones (los caminos legacy
  propios siguen funcionando — cubierto por tests existentes de trading engine).

## 3. Lo que NO requiere corrección (verificado dinámicamente)
- Dedup de replay/restart: correcto (sin duplicados).
- FISCO: dedupe tardío físico real (UNIQUE) y cero cross-writes fuera de `fisco_*`.
- Escritores certificados IDCA/SPOT: ownership fail-closed ya implementado y ejercitado.
