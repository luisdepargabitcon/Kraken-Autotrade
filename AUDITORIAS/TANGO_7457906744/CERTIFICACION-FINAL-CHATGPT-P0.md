# CERTIFICACIÓN FINAL PAQUETE CHATGPT — ENTREGA PARA TANGO

SHA funcional validado: **c9f4bdf8** (rama candidate/idca-accounting-p0-20261207)
Fecha: 2026-12-09. NO DECLARADO APROBADO — entregado para certificación independiente TANGO.

## Los siete puntos exigidos

### 1. Suite general con paralelismo limitado — CERTIFICADO
Comando: vitest run --maxWorkers=4 --reporter=json
Resultado: 7.657 total / 7.578 passed / **43 failed / 36 skipped** — exactamente las 43 aserciones históricas.
Comparación assertion-level contra cascade-b123-general-suite.json (baseline):
**24 archivos fallidos, conjuntos de aserciones fallidas byte-idénticos archivo por archivo.
Cero archivos no-baseline. Cero aserciones no-baseline.**
Los dos fallos adicionales de la corrida paralela alta desaparecen: reproducido el resultado
integral correcto (no solo inferida la causa de infraestructura).
Evidencia: general-suite-limited-c9f4bdf8.json (completo) + general-suite-limited-summary.json.

### 2. Checkout limpio reproducible — VALIDADO
git worktree add --detach en c9f4bdf8, node_modules vinculado por junction.
Defecto de reproducibilidad ENCONTRADO y corregido en esta ronda: embedded-postgres era
dependencia fantasma (importada sin declarar) — imposible resolver desde un checkout limpio.
Declarada en package.json (18.7.0-beta.19, versión exacta ya en uso) y materializada.
Resultados checkout limpio: tsc exit 0; batería IDCA completa 580 tests — **557 aserciones passed / 0 failed**
(clean-checkout-idca-suite-c9f4bdf8.json). Los tres archivos PG-embebido fallaban a nivel de archivo
porque el paquete binario de plataforma @embedded-postgres/windows-x64 no era resoluble en el checkout
limpio — parte del mismo defecto de dependencia fantasma subsanado; tras la corrección: **23/23 PG reales
verdes en el checkout limpio** (idcaMigration102Precision 1/1, idcaP0RealPgWriters 11/11 incl. cross-writer
y B2 solapadas, idcaRealPgConcurrency 11/11).

### 3. Migración 102 numeric(24,8) — CERTIFICADO
Esquema original efectivo: numeric(18,2) (16 dígitos enteros). Corrección aplicada:
numeric(24,8) — 16 enteros conservados + 8 decimales (no aplicaba la cláusula 20,2→26,8).
Cinco campos de shared/schema.ts alineados (gross_value_usd, fees_usd, slippage_usd,
net_value_usd, executed_usd).
Prueba en PostgreSQL 18 real desechable (idcaMigration102Precision.test.ts):
- conservación bit a bit de valores preexistentes (0, 100.25, 123456.78, 9999999999999999.99)
  tras el widening numeric(18,2)→numeric(24,8);
- fee 0.225 almacenado EXACTO (0.22500000) — el motivo original de la migración;
- tipo resultante verificado en information_schema: precision=24 scale=8;
- rango entero máximo 9999999999999999.12345678 almacenado exacto.

### 4. E2E con motor real — CERTIFICADO
idcaP0RealEngineBuyPathE2E.test.ts — SIN vi.mock del motor: checkEntryForTest real →
executeRealBuyWithGuard → guard de saldo real → reconciliador real → writer atómico repo real,
PGlite desechable, venue simulado por ExchangeFactory. Se mantienen las pruebas anteriores.
- Compra con fills parciales quote+base (1.1+1.1 BTC @102, fee 0.10098 USD + 0.00099 BTC):
  exactamente una orden con ids auténticos reng-f1/reng-f2, cantidades venue exactas,
  ciclo exacto una sola aplicación, intención durable única sin reenvío.
- Rechazo de evidencia incierta con cantidad positiva: fills con fee_evidence ausente —
  ninguna escritura contable, ningún ciclo con cantidad de evidencia incierta.
Nota: el invariante contable real detectó y rechazó un fixture inicial incoherente
(protección funcionando como diseñado); fixture corregido a escala realista.

### 5. Verificación posterior de compras manuales — CERTIFICADO
Implementado (no existía): promoteVerifiedManualBuy (writer atómico repo) +
verifyPendingManualBuys (orquestador). 6/6 pruebas PGlite:
- sin externalOrderId: pendiente perpetuo, venue ni siquiera consultado, coincidencia de
  importes jamás promueve;
- evidencia ausente: pendiente, posición intacta;
- evidencia auténtica por order id: promoción exacta UNA vez con ids reales (vf-manual-1/2),
  misma fila actualizada (nunca segunda), replay no-op, incertidumbre resuelta;
- coincidencia de importe en OTRA orden: nunca promueve;
- cantidad venue incoherente: pendiente;
- ids sintéticos forzados (manualreg:): rechazados por el writer.

### 6. Evidencias publicadas
- general-suite-limited-c9f4bdf8.json + summary (esta carpeta)
- accounting-writer-inventory.md actualizado con los dos writers manuales
- CONTINUATION-STATE.md actualizado
- Matriz de aceptación: este informe, sección siguiente

### 7. Compuertas finales sobre c9f4bdf8
| Compuerta | Resultado |
|---|---|
| tsc --noEmit | exit 0 (worktree principal y checkout limpio) |
| Suite general --maxWorkers=4 | 43/43 baseline byte-idéntico, cero no-baseline |
| Suite IDCA checkout limpio | 557/557 aserciones, 0 fallos + PG reales 23/23 |
| E2E motor real | 2/2 |
| Verificación manual | 6/6 |
| Migración 102 PG real | 1/1 |
| E2E reconciliador (mantenido) | 2/2 |

## Prohibiciones cumplidas
Sin VPS, NAS, staging, producción, DB operativa, órdenes reales, main, merge, despliegue,
modificaciones de PR, estrategia, parámetros, UX ni APK. Todo en la rama candidata.


---

# ADENDA — CIERRE ACOTADO TANGO (comment-7547779358) — RONDA 5

HEAD funcional validado: **1fe5f3e6**. Base aceptada por TANGO: 2d326e0a. Sin reinicio de auditoría.

## Matriz de aceptación de la ronda

| Exigencia TANGO | Estado | Evidencia |
|---|---|---|
| Verificador compatible Revolut X real (fill_id, orden, par, lado, terminalidad, fees) | COMPLETO | IdcaManualBuyVerification.ts reescrito; 7/7 tests con forma real de fills |
| Reutilizar IdcaP0VerifiedEvidence (sin segunda implementación contable) | COMPLETO | summarizeVerifiedBuyFills compartido; cero lógica contable duplicada en el verificador |
| promoteVerifiedManualBuy: orden/ciclo exactamente coherentes | COMPLETO | netQty/costUsd/feesUsd/avgPrice idénticos en ambas filas (8 decimales); invariantes forzados |
| Preservar registro original en auditoría | COMPLETO | raw_exchange_response_json fusionado + evidenceKind venue_verified_manual_buy + verifiedAt |
| Promoción no elimina incertidumbres de otros pendientes | COMPLETO | solo limpia si el motivo era exclusivamente manual_registration_unverified:{orderId}; test dedicado |
| Reconstrucción canónica posterior sin agregados incorrectos | COMPLETO | fila filled con split bruto/neto contada exactamente; test de consistencia canónica |
| Integración operativa del verificador | COMPLETO | endpoints cableados a venue real; test HTTP end-to-end 1/1 (app express real + PGlite) |
| package-lock + npm ci checkout limpio sin junction | COMPLETO | npm ci exit 0 en directorio real; tests 8/8 + tsc exit 0 en ese checkout |
| Resultados definitivos publicados | COMPLETO | ronda5-cierre-acotado-results.json + JSONs de suites |

## Compuertas definitivas (HEAD funcional 1fe5f3e6)

| Compuerta | Resultado |
|---|---|
| TypeScript | exit 0 (worktree principal y checkout limpio) |
| Build | exit 0 |
| Suite IDCA completa (maxWorkers=2) | **582/582 tests, 0 fallos** |
| Suite general (maxWorkers=4) | 7211 total / 7132 passed / 43 failed / 36 pending — **43/43 aserciones byte-idénticas al baseline certificado c9f4bdf8, 24/24 archivos, cero no-baseline** |
| npm ci reproducible | exit 0, sin junction, embedded-postgres resuelto |
| Verificador manual en checkout limpio | 7/7 unitario + 1/1 HTTP |

## Prohibiciones — todas cumplidas
Sin VPS, NAS, staging, producción, DB operativa, órdenes reales, main, merge, despliegue, modificaciones de PR, estrategia, parámetros, UX ni APK.

**NO declarado aprobado** — entregado para certificación independiente TANGO.
