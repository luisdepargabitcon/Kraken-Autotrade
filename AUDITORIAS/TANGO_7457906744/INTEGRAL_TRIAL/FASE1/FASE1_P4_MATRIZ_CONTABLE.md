# FASE 1 — Matriz de correspondencia contable (P-4)

Orden 7905638574 · Permiso P-4 autorizado · Rehearsal sintético `fase1_p4_recon_synthetic.cjs` → `fase1_p4_recon.json` (**PASS**).
Sin escritura en DB real: propuesta de tratamiento + ensayo idempotente en PG16.11 embebido.

## 1. Matriz de correspondencia

| Elemento | Estado DB real | Evidencia venue (inventario autenticado) | Clasificación contable propuesta | Requiere |
|---|---|---|---|---|
| `order_intents` id **18852** (sell SOL-USD, volumen ~0.593) | `pending` | Sell SOL-USD filled con volumen casi idéntico (0.593055) pero **client_order_id divergente** — sin match exacto | `unconfirmed_manual` — la reserva/intención permanece `pending`; **jamás** `filled` por coincidencia aproximada de volumen | Decisión del propietario (es una posición patrimonial real) |
| `institutional_dca_orders` id **878** (`final_sell`, ciclo 67, ETH/USD) | `pending`, sin `exchange_order_id` | Orden `6b26baeb-…` ETH/USD sell **filled** 0.36141509 @ 2026-12-19T17:12:12Z — coincide con el cierre del ciclo 67 | `filled_by_verification` — marcar `filled`, registrar `exchange_order_id` del venue, `filled_at` del fill real | Confirmación del propietario + SQL documentado (abajo) |

## 2. Propuesta idempotente (rehearsed, no aplicada aún)

Guardas obligatorias: `WHERE id=<n> AND status='pending' AND reconciliation_state IS NULL`.
La segunda ejecución afecta **0 filas** — probado en ensayo.

```sql
BEGIN;
-- 18852: sin match exacto de client_id → clasificación manual, NO filled
UPDATE order_intents
   SET reconciliation_state='unconfirmed_manual', reconciled_at=now()
 WHERE id=18852 AND status='pending' AND reconciliation_state IS NULL;
-- 878: fill verificado en venue → cerrar con evidencia, NUNCA re-emitir
UPDATE institutional_dca_orders
   SET status='filled', filled_at='<ts_fill_venue>', exchange_order_id='<id_venue>',
       reconciliation_state='filled_by_verification', reconciled_at=now()
 WHERE id=878 AND status='pending' AND reconciliation_state IS NULL;
COMMIT;
```

> `reconciliation_state`/`reconciled_at` son columnas nuevas propuestas vía migración posterior (no creadas aún — el ensayo usa fixture con dichas columnas).

## 3. Resultados del ensayo sintético (`fase1_p4_recon.json`)

| Paso | Resultado |
|---|---|
| Fixture PG16.11 | 1 intent + 1 orden, ambos `pending` |
| Pasada 1 | 2 filas afectadas; intent→`unconfirmed_manual` (sigue `pending`), orden→`filled` con venue id |
| Pasada 2 | **0 filas** — idempotencia estricta |
| No-reemisión | 1 intent total, 0 engine-owned — ningún INSERT nuevo |

## 4. Riesgo residual

- Aplicar la reconciliación a la DB real **no** está autorizado aún (toca datos operativos) → pendiente de TANGO del propietario con el SQL exacto de §2.
- 18852 permanece contablemente abierto hasta clasificación manual; el importe patrimonial asociado (~0.593 SOL) no debe valorarse como liquidado.
