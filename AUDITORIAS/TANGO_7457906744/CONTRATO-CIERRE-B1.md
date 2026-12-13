# CONTRAAUDITORÍA B1-R3 — DIAGNÓSTICO Y CONTRATO DE CIERRE POR INVARIANTES

**Veredicto: DIAGNÓSTICO Y CONTRATO DE CIERRE B1 — PENDIENTE DE REVISIÓN TANGO**

- HEAD congelado: `8f591713c488d89935bf17c020ffa9a581510157` — runtime sin modificar, cero commits en esta fase.
- Rama: `integration/idca-p0-r6-20261210`. Sin merge, sin otra fase.
- Evidencia dinámica: `AUDITORIAS/TANGO_7457906744/invariant-diag-evidence.log` (vitest, PG 18 desechable).
- Test diagnóstico (no-runtime, sin commit por congelamiento): `server/services/__tests__/diagnosticInvariantViolations.test.ts`.

---

## PARTE 1 — FASE 0: LIMPIEZA DE DISCO

### Registro

| Métrica | Valor |
|---|---|
| Libre inicial | ~114 MB / 193 GB |
| Libre tras limpieza autorizada | ~1.163 MB |
| Recuperado | ~1,05 GB |

### Elementos eliminados (categorías autorizadas, con evidencia)

| Elemento | Tamaño | Justificación |
|---|---|---|
| `~/.rustup` | 1.074 MB | Runtime obsoleto: sin uso desde 2025-04-12 (20 meses); ningún proyecto activo usa Rust |
| `~/.cargo/registry` + `.cargo/git` | ~168 MB | Caché regenerable del mismo toolchain obsoleto |
| Cachés de compilación/test propias (codex-runtimes, npm-cache, epg-* efímeros propios, %TEMP% residual) | ~300 MB acumulados en sesiones | Cachés regenerables y residuos de pruebas propios |
| `AppData/Local/NuGet/*cache` | ~100 MB | Caché de paquetes regenerable |
| `Edge GPUCache` | 2 MB | Caché regenerable |

### Inventario para autorización adicional (NO eliminado — fuera de las categorías autorizadas)

El objetivo de 20–30 GB **no es alcanzable** desde las categorías autorizadas. Los grandes consumidores restantes:

| Candidato | Tamaño | Naturaleza / riesgo |
|---|---|---|
| `pagefile.sys` + `hiberfil.sys` | ~29 GB | Archivos del sistema; reducción exige configuración del SO con elevación admin (`powercfg`, memoria virtual) |
| `AppData/Local/Android` (SDK) | ~9,9 GB | Toolchain Android; posiblemente vinculado a orion-dev — requiere verificación del propietario |
| `~/.android` (AVD incl. `orion-mini`) | ~5,2 GB | Emuladores Android; mismo motivo |
| `AppData/Local/Programs` | ~4,7 GB | Aplicaciones instaladas — no eliminable sin desinstalar |
| `AppData/Local/Google` (Chrome) | ~4,5 GB | Perfil de navegador con datos personales — protegido salvo cachés puras (ya no presentes) |
| `AppData/Local/Microsoft` | ~3,8 GB | Datos de aplicaciones del sistema |
| `~/.codeium` | ~2,6 GB | Caché/modelos del IDE Windsurf en uso activo — se regenera pero interrumpe el IDE |
| `~/.gradle` | ~1,5 GB | Actividad reciente detectada en `.gradle/.tmp` (2026-12-10) — posiblemente en uso |
| `AppData/Local/QNAP` + `Qsirch` | ~1,3 GB | Relacionado con QNAP — protegido expresamente |
| `ProgramData` (glasswire 2,7GB, HP 1,6GB, Microsoft 1,6GB) | ~7 GB | Datos de vendors del sistema |
| GitHubDesktop / OpenAI / PulseSoftware / Pub / Packages | ~3,1 GB | Datos de aplicaciones instaladas |
| `nexa-integral` (761MB), `nexa-accounting-test` (239MB), `nexa-base`/`nexa-wp1`/`audit20*` (~800MB) | ~2 GB | Repositorios/proyectos — protegidos; sus `node_modules` serían regenerables pero pertenecen a otros proyectos |

**Solicitud a TANGO/propietario:** autorización expresa para (a) reducir/desactivar hibernación y/o pagefile vía mecanismos oficiales, (b) purgar toolchain Android si se confirma desuso, (c) purgar `.codeium`/`.gradle` si se confirma que no hay sesión activa que los requiera. Con (a)+(b) se superarían los 30 GB sin tocar nada protegido.

---

## PARTE 2 — DIAGNÓSTICO DE LAS 7 ÁREAS (runtime congelado en 8f591713)

### Área 1 — Exposición y capital reservado

**V1.1 — La incertidumbre libera exposición (violación A, CONFIRMADA en código actual).**
`tradingEngine.ts` L6941-6945 y L1340-1342: `onTimeout` ejecuta `this.removePendingExposure(lotId)` **incondicionalmente**. FillWatcher emite `TIMEOUT_VERIFICATION_INCONCLUSIVE` (R3 preservó posición/intent en DB) pero el callback del motor no distingue inconcluso de confirmado: la exposición se libera igualmente → el cap de capital queda corrupto (sobreasignación) mientras la orden puede ejecutarse después.

**V1.2 — El seguimiento se abandona en la incertidumbre.** `FillWatcher.ts` L424: `stopFillWatcher(clientOrderId)` se ejecuta **antes** de la verificación de timeout. En el camino inconcluso no se reinicia el watcher: la posición queda viva en DB sin vigilancia hasta un reinicio de proceso (y solo si la recuperación la recoge).

**V1.3 — Rehidratación a precio incorrecto.** `tradingEngine.ts` L1316-1321: la recuperación tras reinicio calcula `expectedUsd = expectedAmount * currentPrice` con el ticker **actual**, no con el precio comprometido de la orden. Si el mercado se movió, la exposición rehidratada es incorrecta.

**V1.4 — Exposición exclusivamente volátil.** `pendingExposure` vive solo en memoria del proceso; no existe fuente durable. Un fallo de red durante la recuperación (ticker inaccesible) deja el cap sin rehidratar — `catch` best-effort L1322-1324.

### Área 2 — Coste acumulado de fills

**V2.1 — Acumuladores canónicos exclusivamente en memoria (violación B núcleo, REPRODUCIDA).**
`ownFills`, `cumulativeSeen`, `totalFilledAmount` son locales del watcher; `processedFills` es un Set global de módulo. Tras reinicio se pierden. **Repro INV-B2**: posición con 0,3 aplicados pre-reinicio + `getOrder` acumulativo reportando total 0,5 → el watcher nuevo aplica 0,5 completos → posición final **0,8** en lugar de 0,5 (`expected 0.8 to be close to 0.5` — evidencia log). El delta se calcula contra memoria vacía, no contra lo persistido.

**V2.2 — Replay tras reinicio no idempotente (REPRODUCIDO).** Repro INV-B1: posición pre-reinicio 0,3 + fills individuales re-reportados → estado final incorrecto (observado 0,3 — subcount por dedup parcial enmascarado; el invariante exigido 0,5 no se alcanza en ningún caso). La contabilidad de reinicio es estructuralmente incorrecta en ambos sentidos según el camino.

**V2.3 — La posición no deduplica por fillId en SQL (REPRODUCIDO).** Repro INV-C1: dos llamadas a `updatePositionWithFill` con el mismo fillId → `total_amount_base` doble-contabilizado y `fill_count=2`. `storage.ts` L2949-3020: read-modify-write sin constraint de unicidad de fill aplicado; `lastFillId` se escribe pero no se usa como guardia.

**V2.4 — Fees ausentes de la base de coste.** `totalCostQuote = Σ price*amount` sin fees de compra, mientras el PnL de venta descuenta fees (estimados). La base de coste contable es incoherente con el FIFO.

### Área 3 — Persistencia atómica e idempotencia

**V3.1 — Secuencia no transaccional posición→trade→link.** En el bucle de polling (`FillWatcher.ts` L655-720): primero muta la posición, después inserta el trade (best-effort con `catch` que traga errores), después enlaza (fallo solo logueado). Cualquier fallo intermedio deja estado parcial sin rollback. Repro INV-C3 construida para demostrarlo: el fallo de la tabla trades abortó el procesamiento antes de la mutación en este harness (el error se propaga al inicio del camino), de modo que el test pasó — **la no-atomicidad es estructural (visible en código) pero el repro dinámico tal como se construyó no produjo estado parcial; se reporta con honestidad como evidencia estática + repro pendiente de refinamiento**.

**V3.2 — `updateOrderIntentStatus` best-effort dentro de `updatePositionWithFill`** (storage L3012-3017): dos escrituras sin transacción; una puede aplicarse y la otra no.

**V3.3 — Idempotencia asimétrica:** trades tiene UNIQUE(exchange, trade_id); posiciones no tiene equivalente para fills aplicados (V2.3); `order_intents` no registra los fills consumidos en su nombre.

### Área 4 — Identidad y atribución contable

**V4.1 — clientOrderId conflictivo no verificado cuando exchangeOrderId coincide (violación D, CONFIRMADA).** `validateFillIdentity` (FillWatcher.ts L996-1020): con `exchangeOrderId` presente y coincidente, un fill que declare un `clientOrderId` **contradictorio** no es rechazado — la comprobación de clientOrderId solo existe en la rama sin exchangeOrderId.

**V4.2 — Vinculación sin igualdad de orden venue.** `linkTradeToLegacyIntent` valida par/lado/propiedad pero no exige que el `krakenOrderId`/venue order id del trade iguale al `exchangeOrderId` del intent — un trade de otra orden del mismo par/lado puede vincularse.

**V4.3 — Recuperación sin cross-check de par.** La recuperación de reinicio verifica venueOrderId intent↔posición pero no el par (documentado en código: "comparación de pair omitida por ambigüedad de formatos").

**V4.4 — Importación atribuida con carrera read-before-write.** `market.routes.ts` L612 ss.: la importación/em parejado lee antes de escribir sin serialización — dos importaciones concurrentes pueden atribuir el mismo fill dos veces (TANGO violación D).

### Área 5 — Recuperación tras reinicios

Cubierta por V1.3, V1.4, V2.1, V2.2, V4.3. Síntesis: la recuperación es best-effort en tres ejes (exposición a precio actual, acumuladores en cero, cross-checks incompletos) y cada eje viola un invariante. No existe registro durable de "fills aplicados por orden" que permita reanudar exactamente.

### Área 6 — Concurrencia y aislamiento entre motores

**V6.1 — Polls solapados sin mutex (REPRODUCIDO).** `setInterval(pollForFills, pollIntervalMs)` sin guardia de reentrada: un poll largo solapa con el siguiente. Repro INV-C2: dos aplicaciones concurrentes del mismo fill → contabilidad incorrecta (violación del invariante; read-modify-write pierde/duplica actualizaciones).

**V6.2 — Estado de módulo compartido.** `processedFills` es global a todos los watchers y motores del proceso: enmascaramiento cruzado teórico y fuga de memoria acotada solo por reinicio.

**V6.3 — `tryRecalculatePnlForPairExchange` no filtra por motor.** FillWatcher.ts L19-200: recalcula PnL sobre `storage.getTrades(1000)` filtrando por exchange+pair+`executedByBot`, **sin filtrar `engineOwner`** — en un par compartido, la contabilidad FIFO de legacy mezcla fills de IDCA/SPOT y viceversa. Contaminación cruzada estructural.

### Área 7 — Contabilidad FIFO

**V7.1 — Fees estimados, no reales.** `calcSellPnl` usa `feePct` hardcoded (0,40/0,09) cuando no hay `sellEntryFee`; `syntheticFill` de late-fill lleva `fee: 0` fabricado. El FIFO y el PnL se construyen sobre fees inventados.

**V7.2 — Doble camino de PnL no excluyente en todos los casos:** `orderPnl` directo vs `fifoMatcher.processSellFill` vs `tryRecalculatePnlForPairExchange` — la guardia `pnlReconciled` es por watcher en memoria; tras reinicio puede re-ejecutarse el recálculo sobre trades ya reconciliados (best-effort sin registro durable de reconciliación).

**V7.3 — Base de coste sin fees de entrada (V2.4)** contamina el FIFO aunque el matching sea correcto.

---

## PARTE 3 — CONTRATO TÉCNICO DEFINITIVO (propuesta de cierre, sin implementar)

### 3.1 Máquina de estados LEGACY de una orden

```
PENDING_FILL ──fill parcial──▶ PARTIALLY_FILLED ──fill completo──▶ OPEN
     │                              │
     │                              ├──timeout con certeza positiva de no-ejecución──▶ CLOSED_FAILED (terminal)
     │                              │
     │                              └──timeout inconcluso──▶ PENDING_VERIFY (seguimiento activo, exposición retenida)
     ▼
timeout/cancel confirmado ──▶ CLOSED_FAILED | CLOSED_CANCELED (terminal)
```

Invariantes de terminalidad:
- **T1**: Solo la evidencia POSITIVA de no-ejecución (orden existe, estado terminal no-ejecutado, filledSize=0, identidad verificada) permite transición a estado terminal fallido.
- **T2**: La incertidumbre NUNCA libera exposición ni detiene el seguimiento: `PENDING_VERIFY` conserva watcher (o reloj de re-verificación), exposición y posición.
- **T3**: La exposición se libera exactamente una vez, en transición terminal confirmada o en apertura completa — jamás en caminos inconclusos.
- **T4**: `stopFillWatcher` solo tras resolución terminal o apertura completa — nunca antes de verificar.

### 3.2 Tabla de invariantes definitiva

| # | Invariante | Enunciado del contrato | Violación que cierra |
|---|---|---|---|
| I1 | Identidad de fill | Un fill solo se consume si `order_id` == orden vigilada Y (si declara clientOrderId) éste no contradice; par/lado coherentes; fill_id presente. Sin excepciones en ningún camino (directo, getOrder, synthetic, timeout) | V4.1 |
| I2 | Idempotencia durable de aplicación | Existencia de registro durable `position_fill_applied(position_id, fill_id)` con UNIQUE; la aplicación de un fill es exactamente-una-vez aunque se repita poll/replay/reinicio | V2.1, V2.2, V2.3 |
| I3 | Atomicidad de persistencia | Posición + trade + vínculo + intent-status se escriben en UNA transacción; fallo = rollback total sin estado parcial ni consumo del fill | V3.1, V3.2, V3.3 |
| I4 | Delta contra lo persistido | La cantidad aplicable de representaciones acumulativas se calcula contra el acumulado PERSISTIDO en DB, nunca contra memoria del proceso | V2.1, V2.2 |
| I5 | Reentrada excluida | Un mutex por orden (o encolado serial) impide polls solapados; la aplicación concurrente es imposible por construcción | V6.1 |
| I6 | Exposición coherente | La exposición pendiente es durable (o reconstruible exactamente desde DB a precio comprometido de la orden); solo se libera en terminal confirmada/apertura | V1.1, V1.2, V1.3, V1.4 |
| I7 | Recuperación exacta | Tras reinicio, el sistema reanuda desde el estado persistido: fills ya aplicados no se re-aplican, watchers reanudan con acumuladores reconstruidos desde DB, cross-check completo (owner+venue+par) | V2.1, V2.2, V4.3 |
| I8 | Aislamiento FIFO por motor | Toda agregación/recálculo FIFO filtra por `engineOwner`/intent; fees reales del fill o ausencia explícita (nunca fabricados); base de coste incluye fees de entrada | V6.3, V7.1, V7.2, V7.3 |
| I9 | Atribución bilateral completa | La vinculación trade↔intent exige igualdad de orden venue además de par/lado/propiedad, dentro de la transacción I3; importación serializada | V4.2, V4.4 |
| I10 | Sin fabricación | Ningún identificador, lado, fee o precio se inventa ante ausencia de evidencia; la ausencia bloquea el consumo, no lo improvisa | V7.1 y cierre de contrato |

### 3.3 Plan de implementación mínima (propuesto, NO ejecutado)

**Bloque 1 — Fundamento durable (requiere UNA migración nueva: `position_fill_applied` + columna `committed_price_usd` en posiciones pending).** Alternativa sin migración: tabla genérica de claves de idempotencia reutilizando infraestructura existente — se documenta como peor alternativa (semántica difusa). **Este bloque requiere autorización expresa de migración, actualmente prohibida — punto de decisión para TANGO.**

**Bloque 2 — FillWatcher como máquina de estados explícita:** aplicación transaccional (I3) vía nuevo método storage `applyFillAtomically`; delta contra acumulado persistido (I4); mutex por orden (I5); clientOrderId cross-check (I1); stopFillWatcher tras verificación (T4).

**Bloque 3 — Exposición:** liberación solo en terminal confirmada (T3); persistencia del precio comprometido al crear la posición pending; rehidratación desde DB sin depender del ticker (I6).

**Bloque 4 — FIFO:** filtro por engineOwner en recálculo; fees reales propagados desde fills del venue; base de coste con fees; eliminación de feePct hardcoded en caminos con evidencia disponible (I8).

**Bloque 5 — Recuperación:** reconstrucción de acumuladores desde `position_fill_applied` al rehidratar watchers; cross-check de par con normalización compartida (I7).

### 3.4 Condiciones de aceptación (para la fase de implementación, cuando se autorice)

1. Los 5 tests diagnósticos de esta entrega invertidos a verde + INV-C3 refinado que sí atraviese el camino parcial.
2. RED→GREEN con evidencia, PG real, sin tocar escritores P0 certificados (los cambios se acotan a FillWatcher/storage legacy/tradingEngine legacy/market.routes).
3. Comparador multiconjunto portable: 0 baseline alterados, 0 nuevos fallos.
4. Matriz de invariantes I1–I10 con test dinámico individual por invariante.
5. Sin migración sin autorización expresa de TANGO; si se deniega, alternativa documentada.

---

## PARTE 4 — INTEGRIDAD DE LA ENTREGA

- Runtime congelado verificado: `git diff 8f591713 -- server/ shared/ db/` vacío excepto el archivo de test diagnóstico nuevo (no-runtime).
- Sin commits en esta fase (HEAD protegido intacto); evidencias en working tree + este informe publicado.
- Certificaciones P0, checkpoints y evidencias anteriores intactos.
- Sin merge, sin VPS/NAS/staging/producción/órdenes reales/migraciones/estrategia/ORIÓN — prohibiciones cumplidas.
