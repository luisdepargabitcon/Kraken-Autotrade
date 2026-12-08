


## ORDEN INTEGRAL DEFINITIVA (comments 7511463066+7514164876) — EN CURSO

HEAD base verificado: b7827ee4 (funcional b5000816). Apartados: 2 limpieza portátil → 3 ventas → 4 adopción compras → 5 ledger E2E → 6 phantom → 7 incertidumbre → 8 validación → 9 docs.

### Apartado 3 — diagnóstico confirmado (NO corregido aún)
Contrato canónico verificado en IdcaCanonicalAccounting.ts: totalCostBasisUsd es coste histórico ACUMULADO de adquisición — solo aumenta en compras, NUNCA decrece en ventas ni se pone a cero al cerrar. capitalUsedUsd es el coste restante de posición abierta: decrece proporcionalmente en ventas con costSold = capitalUsedUsd * (soldQty/totalQty) calculado sobre la posición vigente.
Defectos confirmados en applySellFillAccounting (IdcaRepository.ts ~L683):
1. costBasisDelta/realizedCostBasisDelta los aporta el caller desde lectura potencialmente obsoleta — deben calcularse DENTRO de la tx sobre la fila bloqueada.
2. totalCostBasisUsd se decrementa en ventas y se pone a 0 al cerrar — viola el contrato (acumulado histórico).
3. close:true pone qty/capital a 0 sin importar lo realmente vendido — elimina cantidades no vendidas.
4. realizedPnlDelta lo calcula el caller sin conocer el coste real — el escritor debe recibir netProceedsUsd (evidencia venue) y calcular realizedPnl = netProceeds - costSold dentro de la tx.
Ejemplo exigido: qty=2, capital=210, venta 0.5 → coste 52.50, capital restante 157.50 (NO 160).
Diseño corrección: nueva semántica sell = { qtyDelta (evidencia), netProceedsUsd (evidencia), partialSellCountDelta, close? informativo }; dentro de tx: soldQty=min(qtyDelta,oldQty) (throw si excede inventario más allá de eps), ratio=min(1,soldQty/oldQty), costSold=oldCapital*ratio, closed si resto<=QTY_EPS (dust a cero coherente con canónico), capital=closed?0:oldCapital-costSold, qty=closed?0:oldQty-soldQty, totalCostBasisUsd INALTERADO, realizedCostBasisUsd+=costSold, realizedPnlUsd+=(netProceeds-costSold).
PENDIENTE: localizar callers (reconciler sell effect, computeSellApplication en IdcaLiveAtomicApply), actualizar firma, coherencia escritor atómico, pruebas con ejemplo exigido, regresión completa.

### Apartado 4 — pendiente: adopción compras debe verificar orderId/fillIds/pair/cycle/intent/side/qty bruta+neta/price/capital/fees/cost, no solo cantidad. Reproducir mismatches. Resolver fills parciales mixtos motor/reconciliador con procedencia durable de escritor (migración candidata si hace falta).
### Apartado 5 — pendiente: recorrido real exchange sim → reconcileIntent → Drizzle → atómico → ledger → canónico → API. Separación marcadores observed/recorded/pending/applied. Demostrar agregados modificados por comisiones/rebates.
### Apartado 6 — pendiente: unicidad individual de fills cross-cycle, PG real desechable concurrencia.
### Apartado 7 — pendiente: propagación incertidumbre a cartera/PnL/score/estadística/informes.
### Apartado 8 — pendiente: validación integral final. Justificar diferencia 49 passed anterior vs baseline; identificar tests recogidos/omitidos/pendientes.
### Apartado 2 limpieza — en curso: escaneos de disco en ejecución.
