# FASE 1 — Matriz de correspondencia contable (P-4) — PROPUESTA NO MUTADORA

Orden 7911509325 · Permiso P-4 vigente en sus límites. **Este documento NO
contiene receta operativa ni SQL ejecutable contra la DB real.** La versión
anterior (commit 4951e832) proponía UPDATEs directos con columnas inexistentes
(`status`, `filled_at`, `reconciliation_state`) — retirada por inválida: el
schema real usa `execution_status`, `executed_at` y `reconciled_at`
(migración 038), y ninguna escritura directa debe eludir el escritor canónico.

## 1. Matriz de correspondencia (schema real verificado)

| Elemento | Columnas reales | Estado DB real | Evidencia venue | Clasificación propuesta |
|---|---|---|---|---|
| `order_intents` intent pendiente sell SOL-USD | `status` (pending), `exchange_order_id` (NULL), `engine_owner`/`policy_version`/`execution_mode` (NULL → invisibles al cargador REAL) | `pending` | Sell SOL-USD filled en venue con volumen casi idéntico pero `client_order_id` **divergente** | `unconfirmed` — permanece `pending` hasta decisión del propietario. Volumen coincidente NO es prueba: sin `client_order_id` coincidente el vínculo no es inequívoco |
| `institutional_dca_orders` orden `final_sell` del ciclo cerrado (ETH/USD) | `execution_status`='pending', `exchange_order_id`=NULL, `executed_quantity/usd`=NULL, `reconciled_at`=NULL | `pending` | Orden venue ETH/USD sell **filled** en la ventana temporal del cierre del ciclo | `needs_verification` — la coincidencia temporal es circunstancial; sin `exchange_order_id` persistido el vínculo venue↔fila NO es inequívoco |

## 2. Propuesta (no mutadora)

La contabilización de ambos elementos requiere:

1. **Prueba inequívoca**: `exchange_order_id` del venue confirmado por el
   propietario (lectura autenticada) o registro contable del venue que
   identifique la orden. La coincidencia de volumen/ventana temporal se
   documenta como evidencia circunstancial, no como prueba.
2. **Escritor canónico**: `IdcaLiveOrderReconciler.reconcileIntent` /
   `IdcaAccountingAdjustmentLedger` — jamás UPDATE directo que eluda
   ledger/fills/FISCO/reservas/comisiones.
3. **Atomicidad + idempotencia**: la aplicación canónica ya es transaccional;
   una segunda ejecución sobre `execution_status != 'pending'` es no-op por
   construcción del reconciler.
4. **Autorización concreta**: cualquier clasificación/escritura sobre datos
   reales requiere TANGO específico del propietario con la evidencia de §1.
   **No se ha ejecutado ni se ejecutará sin ella.**

## 3. Ensayo PG16.11 — schema real, fixtures ficticios, cero mutación

`scripts/fase1_p4_recon_synthetic.cjs` → `fase1_p4_recon.json` (**PASS**):

| Paso | Resultado |
|---|---|
| DDL real | 9 migraciones reales aplicadas (007/012/087/019/020/034/038/042/098) — 40 cols `institutional_dca_orders`, 26 `order_intents` |
| Fixtures | ids `990001`/`990002`, venue `synth-client-0001`, cantidades inventadas — **cero datos reales** |
| Detección | `execution_status='pending'` detectado en ambas tablas con columnas reales |
| Vínculo | `exchange_order_id` NULL en ambos → vínculo NO demostrable → `needs_verification`/decisión propietario |
| Mutación | **0 filas escritas** — solo SELECTs |

## 4. Estado real preservado

- El intent sin confirmar permanece `pending` — sin clasificar, sin reemitir,
  sin adoptar, sin cancelar.
- La orden `final_sell` y el ciclo cerrado quedan intactos.
- Si la contabilización requiere una operación nueva del escritor canónico o
  lecturas reales adicionales → se solicita autorización concreta, no se ejecuta.
