
## Publicación final P3 verificada
Informe íntegro y evidencias en Issue29: https://github.com/luisdepargabitcon/Kraken-Autotrade/issues/29#issuecomment-7756080540
General final49693277320:7891/7833/42/16; sin nuevas regresiones. Próxima acción:TANGOcertificación independiente; P4 no iniciado. Runtime validado fd177cde; revisión general e0cea118. Sin merge ni despliegue. Esta publicación supersede los NEXT_ACTION de implementación previos.

# P3 IDCA — ENTRADAS INTEGRADAS EN CANDIDATO — PENDIENTE DE CERTIFICACIÓN TANGO
Entrega funcional, no producción. Supersede estados pendientes anteriores conservados debajo. Rama integration/idca-p0-r6-20261210, base ac0b0f22. Runtime final fd177cde5242fa433b91bbb866c272dc889da605; revisión general e0cea118530b982392844fecf48bf6c628105c9d; evidencia final0e7d3b46. Sin cambios funcionales posteriores.

## Integración y cobertura real
| Ruta/componente | Implementado y comprobado |
|---|---|
| V2/confluencia | performEntryCheck/checkEntry/evaluatePair reales; WATCH no compra, ARM solo arma, revalidación de ciclo antes de claim. Resolvers/SmartLayer/Confluence existentes, variantes verificadas por helpers reales y cableado, sin nuevo motor ni fórmulas. |
| Inicial | Consumidor real, ACK perdido y arranque Node nuevo: sin segundo ciclo/orden/débito. |
| L1 | Nivel ATRP elegido, referencia/trigger congelados, sin segunda distancia; ladder habilitada sin nivel bloquea. Armado y restauración por Engine real en proceso nuevo. |
| VWAP | Armado/restauración por consumidor real. RED23/24velas corregido SOLOcandidato con ventana24horasUTCcerradas, excluye forming y mantiene mínimo24. |
| Durable | Manager original, journal versionado en IDCAevents existente, identidad engine/par/modo/ruta/instancia/config; anchor/mínimo/trigger/máximo/expiry/pending. CAS+locks y reconciliación autoritativa; incertidumbre bloquea y no libera obligación ni reenvía. Reinicio, parcial, replay, concurrencia y aislamiento cubiertos por PostgreSQL/proceso nuevo; no persistencia ficticia en memoria/archivos/Telegram. |
| Panel | EntradasTab/hook→PATCH→PG→readback→consumidor; solicitada/efectiva/motivo por par/ruta/modo. Guardado real, candidato bloqueado en REAL. TWAP/child/adaptive no activos. |
| Límites operativos | Legacy/live/REAL preservados; disabled/desconocido no admitido. Replay/Shadow aislados no crean un modo operativo nuevo ni órdenes reales. Gates precio/datos/capital/exposición/fees/cooldown/minorder/pendingExit/maker existentes prevalecen. |

## Validación y evidencia
- Foco126/126:49687671902, TS scoped/root/build/protección correctos.
- Ampliación consumidores reales3/3 exit0:49692993108, inicial/ACK, L1, VWAP y Node nuevo conPGdurable; HTTP/exchange prohibidos, contador0. TS/build/protección correctos. RED49691702416 preservado.
- General FINAL49693277320:7891 total /7833PASS /42FAIL /16pendientes, frente a P1 7821/7763/42/16 (49687753596). Comparación por identidad/multiplicidad: CERO nuevos fallos, skips, ausentes, archivos fallidos y errores no gestionados detectados. TS/build/protección correctos.
- GENERAL NO VERDE:42fallos,16pendientes y9archivos fallidos sin assertions compartidos. No se reabren ámbitos ajenos.
- Flaky temporal corregido SOLOenfixture: reloj mediohora y60001/60000/59999ms; assessExitCandles idéntico P1, margen60s intacto.
- Protección final:172funciones originales intactas,6modificadas de alcance,4blobs protegidos deliberadamente cambiados; NOafirmar64idénticos. Excepción adyacente NOcontable explícita:purgeOldEvents excluye SOLO nuevo checkpoint, retención histórica equivalente. Writers/FIFO/ledger/ExitExecutor/schema/099–103 sin cambios. Sin nueva migración.
Brutos, SHA256, comparison.json y protection.json: AUDITORIAS/TANGO_7457906744/P3_REMOTE_RUNS/49693277320/. Focos yREDs en directorios porrun vecinos.

## Economía y límites
Diagnóstico49689747876:3selftests,288balances P2EXISTENTES reconciliados, residual máximo7.82e-14USD; NOrepetición288backtests ni tuning, atribución por régimen reutilizada. A0_PROXY Bitstamp/cartera200USD:TP+44.7179(19),trailing+31.0975(20),fail-safe−114.5814(8),abierto−2.2647,total−41.0307USD. A1c−48.8908:menos pérdidas fail-safe también menos beneficios y más pérdida abierta. No retirar fail-safe ni elegir ganador. Son motivos del modelo, no PnLvenue ni validación económica del runtime recién conectado. Sensibilidades no independientes; ventanasKraken/Bitstamp distintas no identifican efecto venue.
A0_REAL BLOQUEADO_DATOS por acceso/canal privado no autorizado, NOpor inexistencia de archivos. No repetir exportación masiva. Datos1h no acreditan ticks/TB económico ni BE/TPdinámico/ATRP/hybrid/PLUS/recovery completos del adaptador. Economía NOconcluyente; ninguna promoción REAL.

## NEXT_ACTION
Revisión independiente TANGO de P3. Tras autorización:P4salidas/SMART EXIT por puerto existente, P5combinación/Shadow, P6cierre integral; NOiniciados. Si se requiere A0real:únicamente autorización y ubicación/canal privado aislado del subconjunto ya archivado. Nada privado enrepo/Actions.
Implementado, validado por impacto, comprometido y subido a candidata; NOdesplegado ni mergeado. Sin VPS/NAS/producción/ORIÓN, órdenes reales ni datos privados.

### Archivos runtime/UI/config modificados (diff contra base)
- `client/src/components/idca/EntradasTab.tsx`
- `client/src/hooks/useInstitutionalDca.ts`
- `server/routes/idcaConfigPatch.ts`
- `server/routes/institutionalDca.routes.ts`
- `server/services/institutionalDca/IdcaEngine.ts`
- `server/services/institutionalDca/IdcaEntryPolicy.ts`
- `server/services/institutionalDca/IdcaEntrySignalState.ts`
- `server/services/institutionalDca/IdcaRepository.ts`
- `server/services/institutionalDca/TrailingBuyManager.ts`

---
HISTORIAL SUPERSEDIDO:
## P3 ACTUAL - IMPLEMENTADO, ULTIMA COMPARACION RUNTIME PENDIENTE
Supersede checkpoints anteriores. Rama integration/idca-p0-r6-20261210; base ac0b0f22. CodigoVWAPcorregido fd177cde. Foco49692993108 SUCCESS3/3, TSscoped/root/build yproteccionPASS: Engine real+Repo+Manager, inicialACKperdido/L1/VWAP, cold Node procesos contraPGdurable, HTTP/exchangeprohibidos contador0. Brutos P3_REMOTE_RUNS/49692993108. AnteriorRED49691702416preservado: ventana fraccional24h solo23cerradas. AhoraSOLOcandidate ordena/excluyeforming, ancla ventana24h alultimo cierre; minimo24ylegacySINrelajar.
NEXT_ACTION UNICA validacion: ver GHA head e0cea118530b982392844fecf48bf6c628105c9d [general][candidate-only][p3-final]. BaselinecompletoNOrepetir:49687753596 job153054119198 7821/7763/42/16. UltimogeneralPREVWAPfix49691046402=7890/7832/42/16 ceroNuevosfail/skips/ausentes/files/unhandled, tsc/buildPASS, comparisonJSON f0d51869. CandidatoACTUAL incluye1casoVWAPnuevo:esperado7891 peroNOafirmarhastaresultado. Comparar bags(path,fullName,status,multiplicidad) conbaseline; arreglarordinarios. Concurrencyworkflow1pending no reemplazarotro pending. TrascomparacionOKarchivarraw/hash/proteccion/comparison, actualizarcabecera3docs,publicarentregaIssue29 conpermalinkpersistido. NOiniciarP4.
### Implementacion y alcance probado
- IdcaEntryPolicy: V2explicita en simulation; live/REAL/disabled/desconocido legacy/noadmitido. Replay/Shadowaislados sin nuevomodo operativo.
- IdcaEngine performEntryCheck/checkEntry/evaluatePair/startScheduler: confluencia no admiteWATCH/ARMdirectos, ARMsoloarming,revalidacioncicloantesclaim, gatesprecio/datos/capital/exposicion/fees/cooldown/minorder/pendingExit/makerejecutor original. Reusa resolvers/SmartLayer/Confluence/ATRP, no formulas nuevas. Helpersdevariantesreales cubiertos, no afirmar ejecucionvenue ni economica por tests.
- L1 usa nivelATRPelegido ytriggercongelado SIN segundadistancia; sin nivelhabilitado NO fallback. VWAPusa24horasUTCcerradas candidato. Manager original reusado, confirm/release una vez.
- IdcaEntrySignalState+metodosnuevosIdcaRepository: journalversionado existente IDCAevents, noTelegram/archivos locales, identidad engine/par/modo/ruta/instancia/config congelada, anchor/min/trigger/max/expiry/pending. CAS+advisorylocks, reconciliarintent/reserva/order autoritativos antesliberar/rearmar. Pendinginciertonoenvia, filledlimpia sinreplay. Cachecontrollerscopecompleto+journalestable evitaocultarpendingal cambiarconfig. No nueva migracion.
- Excepcionadyacenteminima NO financiera explicita: purgeOldEvents excluyeSOLO nuevoeventtypecheckpoint; historia conserva mismaretencion. REDpurga+GREEN, no queries/writerscontables modificados. Proteccion172funcionesoriginales intactas/6modificadas scope/4blobs protegidosintencionales; NOdecir64identicos. Schema099-103intactos.
- PanelEntradasTab/hook+PATCH+readback DTO muestra solicitada/efectiva/motivo par/ruta/modo; savepersistente conenabled, bloqueoREAL. No controlesficticiosnuevos, TWAP/child/adaptive siguennoactivos.
### Evidencia y economia
126/126 foco49687671902 preserved a9324bc. ProcesoEngine2/2 49690388365; ampliacionactual3/3 arriba. Clockflaky general SOLOtest fixturemidHora+3fronteras60001/60000/59999ms; assessExitCandles IDENTICOP1 hash8e4e07348483c70fde31b2ae3db780051f65e0d812c82fe16711291200e6d19a, margen60s no cambiado.
Diagnostico49689747876 SUCCESS3selftests/288balances maxresidual7.82e-14, script idca_p3_diagnose_existing.py. No repetir288backtests ni recalcularregimes; artefactos cf009838. A0ProxyportfolioBitstamp200USD:19TP+44.7179,20trailing+31.0975,8failSafe-114.5814,abierto-2.26468,total-41.03073. A1cmenosperdidasfailSafe perotambienmenosprofit ymasabiertonegativo,total-48.89081. No superioridad, no quitarfailSafe ni tunear. Todos sonmodelopublico, noPnLvenue ni economiaactualnuevoEngine. Configprivadanoaccesoautorizado(NOausenciaarchivo);A0_REALBLOQUEADO_DATOS. Ventanas1hnoacreditanticksTB/ejecucioncompleta BE/TPdinamico/hybrid/PLUS/recovery. P4preparadoobservaciones,sinimplementarlo.
Sin VPS/NAS/produccion/ORION/main/merge/deploy/ordenesreales/gastos/datosprivados. Continuarautonomo, no nuevoscriterios/bateriasinnecesarias. Finalsolo trascomparacion: P3 IDCA - ENTRADAS INTEGRADAS EN CANDIDATO - PENDIENTE DE CERTIFICACION TANGO.

---
# P2 AUTORIZADO — P1 CERTIFICADA EN CANDIDATO


## P1 CERTIFICADA EN CANDIDATO / P2 AUTORIZADO — ESTADO VIGENTE
Orden íntegra7733290782 leída; propietario autoriza P2 sobre5de659fd. P0/R6/B1/P1 no se reabren ni quedan aprobados para producción. PATCH simultáneos no probados: registrar para prepromoción, no editar repo/UI ni repetirP1. Generalhistórica42failed/16pending sigue registrada.
Contexto recuperado de manifestP1, continuidad/convergencia y órdenes19/22 pertinentes. P2 permite solo replay/scripts/tests/datos públicos/docs y workflow existente. A0_REAL BLOQUEADO_DATOS: no configuración efectiva histórica/snapshot autorizado/exportación privada; no solicitar secretos ni acceder a DB/Drive/VPS/NAS. Continuar público/sintético comoA0_PROXY. Ningún dato económico privado proporcionado/autorizado.
NEXT_ACTION:obtener RED de3defectos actuales de replay mediante workflow único [p2], conservarbrutos. Después corregir metodología en scripts existentes y funciones puras/adaptador offline, congelar protocolo/datos/arms/fees/ejecución antes de mirar resultados; gates adversariales ampliados y replay público. Comparar entradas con salidas/riesgo/safety/pesos idénticos, mark-to-market de abiertos y limitaciones explícitas. No código productivo ni nuevas estrategias. No implementar P3/P4. No nueva autenticación ni pruebas pesadas locales.

---
## HISTORIAL PRESERVADO
# P1 ENTREGADO — PENDIENTE CERTIFICACIÓN TANGO


## PUBLICACIÓN FINAL CONFIRMADA — P1 PENDIENTE CERTIFICACIÓN TANGO
Informe completo: https://github.com/luisdepargabitcon/Kraken-Autotrade/issues/29#issuecomment-7732535147
Publicación verificada por API. General49519873601 y focal49521068775 terminados, brutos y protección preservados en167426ed; cierre documental1d834978. Implementado/validado/commiteado/subido, NOdesplegado. Pendiente exclusivamente revisión independiente TANGO de P1, no siguiente implementación.
NEXT_ACTION VIGENTE:esperar revisión y nueva orden; no repetir validaciones cerradas, no iniciar estrategia/replay económico/persistencia productiva TB. Los NEXT_ACTION inferiores que piden publicar o esperar los jobs son historia superada. Limitaciones TB/replay y deuda histórica general explícitas en el informe, sin declarar IDCA integral terminado.

---
## REGISTRO TÉCNICO E HISTORIAL PRESERVADOS
# P1 — ENTREGA VALIDADA, PENDIENTE CERTIFICACIÓN TANGO

General49519873601 y focal49521068775 cerrados.109/109ámbitoP1,23/23focalfinal,TS/build0. General histórica42failed/16pending, sin nuevas regresiones/skips/ausentes. Matriz delta existente y manifest causal preparados; recuperación productivaTB y economía no se declaran completadas. Estado técnico completo en CONTINUATION-STATE vigente; historial inferior preservado.

---
# P1 — cierre de caracterización de Trailing Buy y preparación causal

La evidencia actual prevalece sobre las instantáneas EN CURSO conservadas debajo. Matriz de deltas en parameter-semantic-inventory.md/json existentes; no se recrea el censo91.

## Trailing Buy: resultado y límite explícitos

15/15 canonical PASS dentro de general49519873601 y brutos en P1_REMOTE_RUNS. Se reutilizan12tests y añaden3: reinicio real de módulo/copia profunda/pending idempotente, pares independientes y caracterización de la clave de ruta. El gestor conserva expiración y release/confirm de trigger existente; no se reimplementó nada.

Búsqueda estática única de consumidor productivo en el candidato, sobre server/client/shared excluyendo tests: solo aparecen las definiciones serializeState y restoreState en TrailingBuyManager426/431, no sus consumidores. El método de restauración probado no equivale a recuperación automática desde almacenamiento. Clave del gestor: par; L1 y VWAP comparten ese namespace, sin modo/ruta/instancia en su API. El test lo demuestra, NO certifica aislamiento inexistente.

La persistencia Telegram sí existe: getStateKey=mode:pair:trailing_buy, DBONCONFLICT(pair,mode), cooldown30min tras cancelación por price_recovered. Es notificación/antispam, no recuperación de señal ni presupuesto. No se tocó código Telegram, gestor, Engine o escritores.

Delta mínimo para paquete posterior, pendiente autorización: conectar serialización/restauración existentes a almacenamiento autorizado; definir identidad completa par/modo/ruta/instancia y versión/configuración congelada; en startup reconciliar pending contra intent/reserva/orden autoritativos existentes antes de confirmar/liberar o rearmar. Respetar expiración y descarte de otra procedencia; reutilizar manager/ledger y sus guardas, no motor ni estrategia nuevos. Cualquier cambio de Engine/escritor/esquema/migración necesita orden específica; nada de eso se implementa ni queda autorizado por este documento.

## Paquete causal preparado, NO ejecutado

REPLAY_CAUSAL_MANIFEST_P1.json bajo AUDITORIAS/NEXA_INTEGRAL_2026-11-27 reutiliza REPLAY_SENALES/REPLAY_CICLOS y scripts ya presentes,4fixtures públicas con blob/bytes/SHA actuales. Los dos SHA primarios no coinciden con los SHA declarados antiguos, ni con JSON.stringify del objeto entero: semántica/procedencia del productor por resolver antes de usarlos económicamente; no se presume corrupción ni se sustituyen originales. Fijar corte de velas cerradas y disponibilidad temporal; no dar por cerrada la última vela de una descarga intrahora.

A0histórico exige código/configuración histórica exactos y su cronología, no valores actuales reconstruidos. A0actual exige snapshot autorizado. Cartera/reservas/ciclosabiertos/fees/slippage/mark-to-market y out-of-sample son entradas y obligaciones del siguiente paquete, no datos privados ya disponibles. No se extrajeron históricos operativos ni se ejecutó replay/Shadow económico; rentabilidad NO_CONCLUYENTE. Resolver gaps de procedencia y conseguir exportación privada saneada solo tras autorización del paquete siguiente, no publicar secretos/historias operativas en GitHub.

---
## HISTORIAL E ÍNDICE PRESERVADOS

# P1 — índice vigente de convergencia y precedencia

Orden ejecutiva vigente: issue29/comment7729771519. Inventario7727982651 aceptado; los estados previos se conservan debajo como instantáneas, no órdenes para ejecutar.

1. Instrucción actual del propietario y orden P1: solo convergencia, cobertura, lectura/configuración UI y validación no económica autorizada.
2. Certificación B1:7727605771, runtime df67043c; P0/R6:7568189483, runtime3d791b60. Inmutables en su alcance; no reauditar por rutina.
3. Inventario aceptado:7727982651 en base448aca5f. #23/#27 ya incorporados funcionalmente; equivalencia no significa merge. No reimportar archivos antiguos.
4. Fuentes por tema: parameter-semantic-inventory.md/json (base estática, no certificación de controles); REPLAY_SENALES/REPLAY_CICLOS y nuevo REPLAY_CAUSAL_MANIFEST_P1.json bajo AUDITORIAS/NEXA_INTEGRAL_2026-11-27 (preparación, no estudio económico ejecutado).
5. Main47d79db3 conserva43commits documentales exclusivos; referenciarlos selectivamente, no importarlos a ciegas. No se detectó documentación adicional necesaria para este primer delta: manifiestos/scripts públicos ya están en integración.
6. S7, órdenes históricas de VPS/staging/merge y planes ORIÓN no son autorización vigente. #25/#28 quedan fuera; PR/bases/cierres intactos.

Estado P1 sigue EN CURSO. Cobertura19SQL activa; contexto/UI48PASS; HTTP real/configuración, trailing y validación final aún en curso. No declarar IDCA integral terminado.

---
## INVENTARIO ACEPTADO E HISTORIA PRESERVADA

# IDCA integral — inventario de convergencia y secuencia propuesta (15/12/2026)

**B1-CIERRE CONTRACTUAL CERTIFICADO EN CANDIDATO, dentro del alcance probado — NO APROBADO PARA PRODUCCIÓN.** Se registra la [orden TANGO7727605771](https://github.com/luisdepargabitcon/Kraken-Autotrade/issues/29#issuecomment-7727605771). A–D cerrados; no se reabren por la deuda general.

Runtime certificado **df67043c9696ea5cff12d36a316ac81b862889d9**; instantánea protegida **bfc707c1eada42b36de2e6122be62bba1c365705**, rama `integration/idca-p0-r6-20261210`. P0/R6,099–102,103 candidata y evidencias preservados. Certificación P0/R6 original: [TANGO7568189483](https://github.com/luisdepargabitcon/Kraken-Autotrade/issues/22#issuecomment-7568189483), runtime3d791b60 y HEAD43802389; conservada, no reabierta. **No se ha modificado código ni ejecutado tests, builds, replay, Shadow o auditorías certificadas en esta fase.** Las cifras siguientes proceden de los JSON y certificaciones existentes, no de nuevas ejecuciones.

## 1. Qué significa cada estado

**Implementado** = código existente; **incorporado** = incluido en la rama candidata, NO mergeado en main; **probado** = evidencia concreta existente; **certificado** = alcance expresamente aceptado por TANGO. Ninguno equivale a desplegado, activo en producción o rentable. No se consultó VPS/DB para determinar configuración efectiva operativa: ese estado permanece NO VERIFICADO.

## 2. Ramas/PR y diferencias reales

Cuentas referidas exclusivamente a la instantánea bfc707c1: `+I/-O` = commits exclusivos de integración/origen. Se distinguió ascendencia de equivalencia de cambios. Los compare grandes de GitHub tienen límite de300archivos y diff contra merge-base: **no se usaron para afirmar igualdad entre tips**; los solapamientos críticos se contrastaron mediante blobs y call sites.

| Origen |Estado comprobado|+I/-O|Conclusión de integración|
|---|---|---:|---|
|PR#23, feature/nexa-integral,30426490|abierto,draft; base integration/staging-spot-v4|147/4|Tres commits documentales y2dc33cf4(UI). Su conservación de JSON ladder/trailing ya está portada en `entradasPatch.ts`, usada por EntradasTab y probada8/8. No queda ese desarrollo funcional por importar; sí consolidación documental y decisión de PR convergente.|
|PR#27, codex/idca-cycle-trace,380d72ad|abierto,draft; base feature/nexa-integral|169/1|El SHA no es ancestro, pero la funcionalidad está incorporada. 098,script/migrate.ts,IdcaCycleTrace.ts y su test son byte-idénticos; Engine/Repository/schema están ampliados. Call sites reales recordCycleObservation y entrySource normal/trailing_buy/plus/recovery presentes. No fusionar ni sustituir archivos P0 por versiones antiguas.|
|candidate/idca-accounting-p0,43802389|ancestro de integración|76/0|Ya contenido; no volver a portar P0/R6.|
|feature/idca-entry-optimization-v1,75028b52|referencia experimental|356/44|Incluye historia de main y referencia aislada, no44mejoras de runtime pendientes. Las variantes ya tienen implementación candidata; no copiar reference.ts como parche aprobado.|
|feature/lote4-cycle-exits,9a2d4057|ancestro de integración|919/0|Trabajo de salidas ya heredado; no rehacerlo por existir una rama separada.|
|main,47d79db3|divergente|356/43|Los43commits exclusivos cambian documentación, no runtime. Preservar/reconciliar fuentes, no mergear por antigüedad ni ejecutar sus órdenes históricas.|

Exclusivos de#23:12199ffb,6c0e6dec,2dc33cf4,30426490. Trazabilidad#27 ya recogida por la convergencia histórica(059ffe4,148cad5,4b983cb); la prueba PGlite1/1 no certifica por sí sola concurrencia de observaciones.

**ORIÓN:**#25 y#28 siguen abiertos/draft;#28 depende del contrato backend/098 de#27. Se registraron solo metadatos, sin tocar ni revisar funcionalmente ORIÓN. Su estado abierto no demuestra que falte backend de trazabilidad. Los PR#21,#16,#13,#10,#8,#7 son documentación/diseño/investigación histórica, no una cola automática de integración IDCA. #22 sustituye el cliente móvil NEXA por ORIÓN: **no reactivar desarrollo APK NEXA**.

## 3. Matriz funcional: existente frente a pendiente real

Rutas abreviadas bajo `server/services/institutionalDca/`, salvo indicación. Tests citados = evidencia del general49444311110.

| Área |Código y conexión observados|Prueba/estado|Pendiente real, sin duplicar|
|---|---|---|---|
|Contabilidad P0/R6 y B1|writers canónicos, reconciliación, reservas, ledger103, FIFO/fees y recuperación|P0 previo preservado; B1 certificado;125/125focales y99/99P0 aceptados|Nada adicional A–D sin defecto material reproducido; certificación no global.|
|Entradas V2|IdcaEntryPolicy, SmartLayer, ConfluenceEngine; Engine consulta la política en rutas inicial/trailing/safety/PLUS/recovery|EntryPolicy19/19, ReboundVariants33/33, ConfluenceEnforcement23/23|Cerrar optimización económica inicial/Trailing Buy de#19, no volver a implementar geometría/EMA/volumen/confluencia.|
|Trailing Buy VWAP y L1|TrailingBuyManager.arm/armLevel/update/confirmPendingTrigger/releasePendingTrigger; resolver canónico en Engine|Canonical12/12 y ReferenceRefresh15/15|Acreditar cierre integral de estado/reinicio/aislamiento por modo/ruta/instancia. serializeState/restoreState YA existen; no encontré llamada restoreState en Engine inspeccionado. Persistencia anti-spam Telegram NO prueba restauración de la señal del gestor.|
|Escaleras dinámicas|LadderAtrpService, DistanceResolver, AtrpEffectivePlan; Engine calcula ladder para entradas/safety y normaliza pesos bajo variante candidata|Ladder29/29;EffectivePlan4/4|Trazar configuración efectiva y cerrar replay de escalones/reservas. No cambiar pesos, distancias ni fraccionamiento económico autorizado.|
|Salidas IDCA|IdcaExitManager.evaluateExitSignals→executeExit; instrucciones durables/ExitExecutor y fallback protector; TP,BE,trailing,time-stop/parciales ya existen|UnifiedSellPaths32/32;ResidualExitCaller9/9|Optimizar/comparar variantes sobre este arbitraje, no un segundo motor; resolver cobertura pendiente indicada abajo.|
|Trailing Sell/ATR y TP dinámico|SmartLayer.computeDynamicTrailing YA ajusta base por ATR con límites; Engine lo invoca en varias rutas. DynamicTakeProfit también existe|SmartLayer27/27; técnica presente, no rentabilidad certificada|Comparar comportamiento y variantes de suelo/soporte/tendencia; no anunciar trailing ATR como función inexistente.|
|SMART EXIT|SmartExitEngine+StateManager llamados por TradingEngine general. IDCA usa su propio ExitManager, no se observó conexión directa equivalente|8tests de StateManager explícitamente skip en CI: NO son8PASS|Decidir y validar una política IDCA versionada/advisory sobre su puerto existente. No trasladar ejecución de otro motor ni afirmar integración IDCA por similitud.|
|PLUS/Recovery/Hybrid|Rutas y servicios existentes; UI Hybrid/Grid presente|Hybrid44/44;EventMapper21/21|Mantener guards y separación. No optimizarlos económicamente junto a entrada inicial sin orden específica.|
|Indicadores/confluencia|SmartLayer, indicators/core.ts, MDS/health/dataGate; EMA50 independiente, volumen causal, referencias/VWAP y resolvers ya presentes|VolumeAndEma13/13;dataGate2/2+CallSite8/8|Validación de impacto, cobertura/frescura y parámetros; no otra librería paralela ni nuevos pesos por defecto.|

**v2_candidate no está aprobada para REAL:** IdcaEntryPolicy fuerza legacy fuera de simulation/shadow/replay y requiere versión explícita. IdcaMode persistido solo define disabled/simulation/live: soporte de shadow/replay en el resolver/harness **no equivale a campaña Shadow IDCA integral completada**.


## 4. Panel IDCA: persistido no significa efectivo; visual no significa programado

Ya existen InstitutionalDca.tsx, componentes idca, hooks y rutas institutionalDca.routes.ts: config,config/effective,asset-configs/:pair,exchange-fee-presets. No hace falta otro panel ni otro endpoint genérico.

- **Global/riesgo:** enabled,mode,allocatedCapitalUsd,maxModuleExposurePct,maxAssetExposurePct,maxModuleDrawdownPct. Pendiente: mapa visible→PATCH→campo→consumidor→config/effective, sin cambiar capital ni modo.
- **Entrada:** entryMode,minDipPct,reboundMinPct,VWAP y sliders entryUiJson(entryPatienceLevel,reboundConfirmationLevel,entryQualityLevel,entrySizeAggressiveness,smartAdjustmentEnabled). Ya hay UI y backend; falta cerrar semántica efectiva por ruta, no construirlos de nuevo.
- **Escalera/Trailing Buy:** ladderAtrpConfigJson y trailingBuyLevel1ConfigJson; intensidad/perfil/cobertura/niveles/pesos manuales, modo/valor de trailing, espera/cancelación. PATCH conserva claves no editadas. Distinguir preview de plan efectivo legacy/candidato y estado de seguimiento de señal.
- **Salidas:** SalidasTab guarda breakevenEnabled,takeProfitPct,dynamicTakeProfit; margen/activación trailing y protección están distribuidos en configuración principal; volatilityTrailingEnabled existe. Pendiente: coherencia con arbitraje efectivo, no asumir ausencia por ubicación del control.
- **Fees:** handleSaveFees escribe executionFeesJson vía backend. Preset/estimación no son fee real ni permiso de venue: Kraken sigue solo lectura.
- **Ejecución avanzada:** IdcaExecutionManager define simple/child_orders/twap/adaptive; createExecutionConfig devuelve simple por defecto. EjecucionTab.handleSave dice visual y hace log/callback, sin mutación backend propia como fees. Conexión completa panel→persistencia→selección efectiva NO acreditada. Decidir alcance tras autorización, sin activar modalidades ni duplicar manager.
- **Avanzado/operación:** cooldown por par persistido, ciclos/historial/híbridos/logs/alertas/diagnóstico ya existentes. Cerrar trazabilidad de valores efectivos y estados degradados.

Evidencia existente:EffectiveConfig15/15,endpoint10/10,SliderConfig32/32,entradasPatch8/8. **No equivale a todos los parámetros probados end-to-end.** parameter-semantic-inventory.md es estático histórico(91campos/18sin consumidor demostrado entonces), no censo actual certificado ni91controles activos.

## 5. Estrategias y validación económica

Fuentes: [#19](https://github.com/luisdepargabitcon/Kraken-Autotrade/issues/19), [#22](https://github.com/luisdepargabitcon/Kraken-Autotrade/issues/22), PR#23, IDCA_ENTRADAS_MATRIZ_RUTAS.md, REPLAY_SENALES.md, REPLAY_CICLOS.md y propuestas históricas de salidas/A–B en main.

- **Entradas nuevas respecto de legacy, YA programadas como candidatas:** geometría OHLC, desaceleración con caída real, confirmación combinada, calidad EMA/volumen, confluencia y trailing canónico. WATCH no compra; ARM_TRAILING no ejecuta. Superioridad económica NO demostrada. #19 limita el estudio económico a entrada inicial/Trailing Buy; safety/PLUS/recovery requieren consistencia/guards, no nuevos pesos por defecto.
- **Salidas a estudiar, no aprobadas:** variantes BE condicionado por soporte/tendencia, trailing ATR/conservación del suelo y eventual SMART EXIT IDCA. BE/ATR/trailing/TP básicos YA existen. A/B histórico es referencia SPOT, no parámetros IDCA trasladables automáticamente. No reconstruir cifras privadas del chat ni aprobar por simulación.
- **Backtesting existente:** scripts/idca_signal_replay.ts mide señales; scripts/idca_cycle_replay.ts simula ciclos simplificados, NO el engine productivo completo(confluencia,híbridos,ATRP,BE,fees/ejecución reales). Informes explícitamente NO CONCLUYENTES. Reutilizar estos harnesses y metodología, no declarar que falta todo backtester ni que ya existe replay integral terminado.
- **Pendiente económico:** dataset privado autorizado con manifest/config histórica/fills verificados. Acceso actual no comprobado ni solicitado en esta fase. A0 histórico y A0 actual separados, cartera/reservas/fills/fees/slippage/ciclos abiertos/mark-to-market; primero ablation de entrada con salidas y capital fijos, luego salidas con entradas fijas, después combinación; BTC/ETH y fuera de muestra. No inventar baseline, rentabilidad o umbrales de aprobación.
- **Shadow:** simulation/observe y soporte experimental en harnesses existen; no se acredita campaña Shadow integral certificada. Reusar ejecución simulada sin adaptador real ni wallet/estado compartido. Shadow del resolver no autoriza un nuevo modo operativo.


## 6. Deuda histórica: impacto previo a promoción, no reapertura de B1

Datos aceptados:45aserciones fallidas/26archivos fallidos(9sin aserciones)/35pendientes, compartidos con ambas referencias. Clasificación para planificación, no nuevo diagnóstico causal:

| Grupo |Estado observado|Tratamiento propuesto|
|---|---|---|
|IDCA|3fallos idcaMarketContextHelpers; idcaExitInstructions archivo fallido con11skipped, NO11PASS|Cerrar cobertura/contrato antes de dar por validado el cierre integral de UI/salidas.|
|SMART EXIT|8skipped explícitos de StateManager aunque el archivo figure passed|No acreditar pruebas por estado de archivo; cobertura aislada si se propone esta política para IDCA.|
|SPOT24 y GRID7 fallos|dominios distintos con posibles fronteras compartidas de ejecución/riesgo/histórico|Triage antes de promoción común; ni portado automático de estrategias ni exoneración por antigüedad.|
|Telegram9,AMA migration1,FISCO sync1|presentación/compatibilidad/migración/fiscal|Trabajo separado por impacto antes de promover; no modificar aquí esos dominios.|
|Carga/setup/cobertura|9archivos sin aserciones y35pendientes|No ocultar ni convertir enPASS; los19skipped anteriores no agotan los35.|

No se declaran seguros los fallos por ser históricos; tampoco justifican extender B1 indefinidamente. Su resolución futura requiere alcance propio según impacto.

## 7. Secuencia definitiva propuesta — siguiente ejecución requiere nueva orden

1. **Congelar certificados y aprobar convergencia:** integración como base candidata; confirmar #23/#27 ya incorporados y reconciliar las43docs exclusivas de main. Definir PR/base de consolidación sin reemplazar archivos por versiones antiguas. #25/#28 fuera. No fusionar, retargetear o cerrar PR ahora.
2. **Cerrar habilitación técnica y verdad del panel:** delta autorizado de cobertura/deuda IDCA y trazabilidad de parámetros. Separar fees efectivos de controles visuales. Preservar escritores y migraciones certificados; cualquier deuda de otro dominio va a trabajo separado, no a B1.
3. **Preparar replay causal reutilizando harnesses:** acordar acceso privado/manifest cuando proceda y reproducir baseline. Si faltan datos, continuar validación técnica independiente y mantener economía NO CONCLUYENTE. No otro simulador paralelo del engine.
4. **Finalizar entradas#19:** variantes V2 existentes, estado Trailing Buy/reinicio/aislamiento y config efectiva; ablation inicial/trailing manteniendo salidas/capital/fees/safety constantes. Sin nuevos detectores bajistas ni fraccionamiento/pesos sin permiso.
5. **Finalizar salidas/SMART EXIT:** caracterizar BE/TP/trailing/ATR/protecciones existentes y cerrar pruebas de instrucciones; luego variantes autorizadas con entradas fijas. SMART EXIT, si procede, como política versionada sobre el arbitraje/puerto IDCA, nunca ejecución financiera de otro motor ni segundo trailing redundante.
6. **Combinación y Shadow aislado:** solo variantes justificadas, ciclos completos y comparación fuera de muestra; PnL neto/drawdown/utilización/MAE-MFE. Sin órdenes ni dependencia del VPS. Reusar certificados inmutables y pruebas por impacto; no otra auditoría B1 por rutina.
7. **Cierre candidato integral ante TANGO:** evidencia técnica/económica, deuda clasificada, compatibilidad y rollback/forward recovery no destructivos. Solo entonces pedir eventual autorización operativa separada. Este plan NO autoriza merge, migraciones, REAL o despliegue.

Dependencia de esquema para un futuro paquete autorizado:095auth→096idempotencia→098trazabilidad→099ajustes→100procedencia→101supersesión→102precisión;103ledgerLegacy tras comprobar esquema base de intents/trades. Cadena ya ensayada hasta102 y103probada en B1: no ejecución nueva ni suponer registro automático por numeración. Preservar SQL/huellas/evidencia; nunca DROP del ledger como rollback o corrección retrospectiva de datos reales.

**NEXT_ACTION: revisión TANGO del inventario y autorización específica del siguiente paquete.** No ejecutar S7 histórico(rebase/merge/staging) ni antiguas órdenes de despliegue. #19/#22/#29 siguen abiertos; ningún PR se cerró o fusionó.

**Inventario concluido; ejecución funcional pendiente de autorización. IDCA integral NO está declarado terminado.**


Fuente: https://github.com/luisdepargabitcon/Kraken-Autotrade/issues/29#issuecomment-7727982651

---

## HISTORIAL DE CONVERGENCIA — preservado, no ejecutar planes superados

# Convergencia diferencial de candidatos — TANGO 7457906744

## Referencias congeladas al inicio (2026-12-06, API pública GitHub y objetos Git locales)

Esta tabla identifica el punto de partida, no los HEAD posteriores. Los avances
locales y commits posteriores se distinguen al final de este documento.

| PR | rama candidata | HEAD | estado |
|---|---|---|---|
| 23 | feature/nexa-integral-20261127 | adf36161e0c8455568c3136b84df7cdd7be1e64d | abierto, draft, no merged |
| 25 | feature/orion-apk-20261128 | e2008ee78fda0049019b73c2bce23fe662ed8881 | abierto, draft, no merged |
| 27 | codex/idca-cycle-trace-20261202 | 380d72ad2aa2a65da2ab0b65097fbe5810f80be1 | abierto, draft, no merged |
| 28 | codex/orion-cycle-trace-20261202 | 83cbd9202f1d6d56c677170c6302e82c17700ebd | abierto, draft, no merged |

`git fetch` público refrescó los cuatro objetos; HEADs coinciden con la orden.
`git status --short` inicial: sin WIP tracked en las dos ramas; untracked ajenos
preservados. `git diff --check` inicial: exit 0 en ambas. No checkout sobre WIP,
reset, clean, stash, merge, cambio de base o cherry-pick.

Ancestros y divergencias reproducidos con `merge-base` y `rev-list --left-right
--count`: #27 frente #23: `f488089a663eba80eb75dcf6433285e3fd7cc9b3`, 1/10;
#28 frente #25: `73cacd1ddf5d23e6c8a2255af511958e85a2be03`, 1/26.

## Matriz por hunk y prueba

`convergence.py` inspecciona íntegramente los 7+5 archivos originales y genera
`convergence.json`: blob Git y SHA-256 de cada versión, cabecera de **cada hunk**,
cada línea añadida y todas sus ubicaciones exactas en el HEAD canónico. Las
líneas no idénticas se enumeran sin inferir equivalencia automáticamente.

| origen | archivo / hunks | relación con canónico | prueba / residual |
|---|---|---|---|
| #27 | db/migrations/098_idca_cycle_trace.sql / 1 | byte-idéntico, blob f6e03a5d39206b048bc29d1417bf34ac25d0e896 | PGlite aplica SQL real dos veces: 1/1 actual; concurrencia multiconexión aún por validar |
| #27 | script/migrate.ts / 1 | byte-idéntico, blob 29d5c6a0ae4d5d8257b8d34e4857e300ec72e88c | registro 098 preservado; no ejecutar runner de migración en servidor |
| #27 | IdcaCycleTrace.ts / 1 | byte-idéntico, blob 13a30b42fe8d5dccd865a4b1e58db15167d05823 | 1/1 PGlite, no prueba aún unicidad de muestras ni timestamp de cotización |
| #27 | IdcaEngine.ts / 7 | todas las líneas añadidas originales siguen presentes; motor ampliado, no reemplazable por #27 | confirmar comportamiento/duplicidad de los dos call sites y todos los caminos live en fase P0 |
| #27 | IdcaRepository.ts / 2 | byte-idéntico, blob 59d28ca612bdec287f0f62815b4cc5f23b4038f0 | wrapper del escritor presente |
| #27 | idcaCycleTracePglite.test.ts / 1 | byte-idéntico, blob 0b5ded434b61b54d11ca41375945743491a44010 | test real ejecutado 1/1 exit 0; no equivalente a PostgreSQL multiconexión |
| #27 | shared/schema.ts / 1 | byte-idéntico, blob e10723d233a5c819f35c9ef12dc61d699f8b84c6 | entrySource ya registrado |
| #28 | orion/tests/ux-render.test.mjs / 4 | todas las adiciones presentes; ampliado con recorridos Mercado/Fiscal posteriores | Node: cliente+render 29/29 actual con corrección de validación en preparación |
| #28 | orion/web/js/app.js / 3 | inserciones renderCycleTrace en abiertos/cerrados preservadas; función ampliada | dos líneas superadas semánticamente, detalladas abajo |
| #28 | orion/web/js/data.js / 2 | todas las adiciones presentes; exitContext/executions/reasons añadidos posteriormente | normalizador original requiere rechazar evidencia incoherente; corrección de lectura en preparación en #25 |
| #28 | server/routes/orion.routes.ts / 4 | todas las adiciones presentes; contrato ampliado | ruta ya devuelve observaciones, origen, contexto y ejecuciones; no reemplazar por versión antigua |
| #28 | orionReadOnlySetup.test.ts / 3 | cobertura original preservada; tres líneas DDL reemplazadas por IF NOT EXISTS | versión canónica ejecutada exit 0; fixture favorable corregido de 8 a 4 y aserción de pnlUsd añadida en preparación |

Las rutas completas y ubicaciones por hunk están en el JSON (la tabla abrevia
solo los prefijos comunes `server/services/institutionalDca/` y `__tests__/`).

### Cinco líneas no idénticas: revisión semántica

1. `app.js`: «Contexto al cerrar / No registrado por el contrato actual» pasa a
   utilizar `exitText` calculado desde `exitContext`; para abiertos se etiqueta
   «Último contexto de venta». No se debe recuperar el placeholder de #28.
2. `app.js`: el texto de limitaciones de extremos se amplía para distinguir
   ejecuciones persistidas frente a fills y eventos frente a razones verificadas.
3–5. El DDL del test sustituye CREATE TABLE y dos ADD COLUMN por variantes
   idempotentes IF NOT EXISTS. El contrato no se elimina. La migración real
   098 se prueba en la rama #23; el esquema sintético del test ORIÓN no se
   presenta como ejecución de esa migración.

## Relación con correcciones ya existentes

- `059ffe4`: incorporación canónica de observaciones/origen. Los hunks de #27
  están cubiertos textualmente en #23; no es necesario importarlos.
- `148cad5`: propaga entry_source en compras confirmadas y contexto de venta a
  IdcaLiveAccounting/AtomicApply/Reconciler; estos caminos no se encuentran en
  el motor antiguo de #27 ni en el runtime histórico.
- `4b983cb`: origen honesto y frescura del contexto de salida. No se debe
  reemplazar por los hunks más antiguos de #27.
- `deploy/orion/escritores-idca/PLAN_ESCRITORES_IDCA.md` en #25 es un port
  observacional separado de cuatro archivos sobre el motor antiguo. No equivale
  al reconciliador atómico candidato ni autoriza 097/098 nuevas en servidor.

## Decisión

**No trasplantar #27/#28.** La cobertura estructural está demostrada; la
corrección funcional completa depende de las pruebas P0/trazabilidad que siguen
en ejecución. No se recomienda todavía cerrar administrativamente PR alguno.
No se cambian estados ni bases. Esta matriz no declara el trabajo completo,
desplegado ni aprobado.

## Checkpoint posterior, todavía sin entrega consolidada ni aprobación

- `9030244` comprometido y subido a #23: únicamente cinco puentes Vitest para
  runners legacy. Se conservaron sus aserciones y la salida CLI. Batería IDCA
  anterior a la ampliación final PostgreSQL: 500 registros Vitest correctos,
  incluidos cinco agregados; CLI legacy: 168 aserciones. No sumar ambas cifras.
  Control negativo de esos agregados: exit 1, no falsa suite verde.
- `real-pg-crash-replay.json`: 5/5 en PostgreSQL nativo desechable. Reservas
  concurrentes, exposición SPOT/GRID, una sola aplicación y una sola fila
  contable del fill, extremos concurrentes con PID de conexión diferente,
  interrupción inyectada después del INSERT y rollback total seguido de replay.
  098 real se reaplica y se verifican PK/FK. Tras vender media posición, el
  snapshot conserva cantidad 0,5 y coste 50: favorable 50%/25 USD puede sustituir
  al anterior 40%/40 USD; no es un máximo USD absoluto. El replay de observación
  incrementa observed_count: cuenta escrituras, no muestras únicas.
- `security-after-guard-fix.json`: 90/90. El guard de sockets tenía una carrera
  con listen(0) síncrono: reproducida con exit 1, corregida sin abrir red ajena;
  se verifican bloqueo exterior, rechazo de PostgreSQL local no-fixture,
  apertura/cierre de fixture y conexión inmediata propia. No cambió auth real.
- Propuestas contables no adoptadas: `pnl-proposal.mts` 18/18 y
  `live-accounting-proposal.mts` 10/10; código canónico sin modificar. Sus patches
  no son corrección desplegada ni autorización de adopción: siguen declaradas
  las dependencias de completitud, moneda de fee y adaptación de consumidores.
- UX candidata local en #23, aún sin comprometer: borradores por par/revisión,
  conflicto visible, una mutación en Salidas/Avanzado, perfil/intensidad
  hidratados y fee explícito cero. `harness-expanded.json`: 13/13 con componentes
  y hooks reales, transporte fixture; añade conflicto sucio, latencia controlada,
  doble clic, cambio de par durante guardado y preview sin PATCH. Ampliación:
  `harness-navigation-after-fixture.json`, 14/14; las cinco secciones de Config
  y las siete de Compras se comprueban por contenido visible, no solo botones.
  El fallo inicial ColorSlider.toFixed fue fixture incompleto: se generó
  `schema-fixtures.json` desde defaults AST, sin leer parámetros del bot.
  TypeScript de
  la corrección UX: exit 0. El baseline inmutable 1c8561f reproduce cuatro fallos
  reales y el control negativo deliberado falla una aserción. Se corrigió antes
  un selector de botón equivocado que invalidaba el diagnóstico DOM de fee.
- Inventario reproducible: `inventory-parameters.mts` produce JSON/CSV de 91
  columnas (60 globales, 31 por activo), 86 claves de defaults JSON de schema y
  ocho objetos DEFAULT de servicios, escaneando 78 fuentes. Las referencias AST
  no se presentan como prueba de consumidor efectivo ni de prioridad/unidad.
- Lector #25 local, sin comprometer: elegibilidad de origen por modo y evidencia
  parcial/reconciliada; 503 versionado ante esquema ausente; conserva el último
  contexto de venta pero no lo atribuye a cierre final sin referencia durable.
  `orion-server-current.json`: 77/77, con SQL 098 del worktree canónico aplicado
  dos veces en PGlite mediante TANGO_TRACE_MIGRATION. Ninguna DB real.
- Node ORIÓN: primera invocación desde raíz dio 69/70; el único fallo fue cwd
  incorrecto de la prueba de manifiesto. La prueba afectada pasa desde orion/,
  que es el cwd del script npm test. Repetición completa desde ese cwd:
  `orion-node-correct-cwd.tap`, 70/70, exit 0, sin skips. TypeScript completo
  repetido después del test PostgreSQL ampliado: exit 0. No se modificó ese test.
  El cambio UX
  distingue extremos porcentuales, cantidad registrada y cierre no acreditado.

Pendiente de esta orden: completar trazabilidad y propuestas de integración,
recorrido completo de subpestañas/legacy/modales, inventario semántico y diseño
consolidado, contratos/pairing/avisos y artefactos ORIÓN, plan de escritores,
propuesta #26, validaciones globales afectadas y saneado/publicación de evidencia.
No se declara resuelto un cierre final que el escritor actual no permite vincular.
`run-evidence.mts` se actualizó para separar baseline, candidato y control negativo;
queda por ejecutarlo de nuevo tras las ampliaciones y sanear rutas locales antes
de publicar JSON. No hay APK nuevo, deploy, merge, acceso VPS ni cambio operativo.
`gh auth status` continúa sin autenticación; el push Git por SSH sí funciona.
La publicación del comentario consolidado y releases requiere login del propietario.

Avance siguiente (local, no publicado aún): `harness-with-legacy.json` 16/16,
con apertura/cierre del modal desde CycleDetailRow real y salto de Take Profit a
las cuatro pestañas adaptativas legacy. Una colisión del selector BTC/USD se
corrigió apuntando al span de la tarjeta, no al encabezado de precios. Se añadieron
al package/lock raíz solo dependencias dev exactas ya usadas (testing-library
16.1.0, jsdom 25.0.1, embedded-postgres 18.1.0-beta.15), con --package-lock-only:
node_modules no cambia. npm informa 43 vulnerabilidades; falta clasificar baseline
vs nuevas y alcance runtime/dev. No se ejecutó audit fix ni se relajó política.

ORIÓN: se preparó 0.4.11-qa, versionCode 18 y package com.orion.autotrade.qa.
Gradle offline con JDK 21 compila. Primer build -PhostDebugSign tenía certificado
153ecd...240e, rechazado al compararlo con la QA anterior. Rebuild sin ese flag usa
la firma QA existente febafa0befd83052cfa6efca5b67b8e780ecffe92d37325996cb4ccf3cd3b13a.
APK resultante (antes del último ajuste de texto del pie):
322abb1bc3787c729b64b155d6d16f005951c3f77987a039e1e64a020e4dd795, 14/14 archivos web
idénticos en APK, firma verificada, compatible en paquete/firma/version con la
QA 0.4.5 local. No se acreditó contra la 0.4.10: artefacto no disponible aquí;
la API pública GitHub devolvió 403. No se usaron ni leyeron claves privadas.
El app-debug anterior era realmente 0.4.5/versionCode12 y quedó preservado en
release/baseline-app-debug-5b40d7790bbc042a.apk antes de recompilar. La 0.4.7
local usa otro applicationId: no es baseline intercambiable por su nombre.

Pendiente inmediato: terminar verify-artifact.py (--source-ref, comparación Git
con EOL explícitos), commit selectivo de fuente #25 validada, sincronizar/recompilar
APK de nuevo tras corregir el pie que aún decía «cantidad acumulada», verificar
manifiesto/firma/14 hashes contra ese commit y conservar filename con hash para no
sobrescribir el APK local anterior. Prueba afectada terminada: shell 1f541c,
orion-ux-0.4.11.tap (ux-render + build-consistency), 22/22, exit 0; dos pruebas de build de la
subida de versión ya salieron 0. No subir todavía un manifest/APK que quedó
anterior al ajuste de ese pie. Faltan checkpoints nuevos de fuente web y #25;
checkpoint anterior: 9030244. Nuevo checkpoint de fuente #25: 94e2b71, subido por
SSH (e2008ee..94e2b71). Ocho archivos, sin fixture de timestamps ni APK antiguo.
La fuente incluye ya el pie sin atribución acumulada uniforme. El build final
correspondiente está en shell 7afd33; falta ejecutar verify-artifact.py con
--source-ref 94e2b71 y --copy-to release/orion-0.4.11-qa-{sha256}.apk, después de
que termine. El verificador actual compara también blobs Git y explicita EOL.
No se cambió ningún estado PR, ni hubo merge, deploy o acceso VPS.

Build APK final posterior al pie terminado, exit 0. Verificador final exit 0:
`orion-artifact-final-0.4.11.json`, source-ref 94e2b71, 14/14 archivos web del APK
idénticos a la fuente de trabajo, y comparación contra blobs Git con normalización
EOL explícita. APK seleccionado: orion/release/orion-0.4.11-qa-200553214e1bd215.apk,
SHA256 200553214e1bd21590a1c7c7800eae2f650a4289762bf0836cb081c45385f111,
7.868.320 bytes, com.orion.autotrade.qa, 18 / 0.4.11-qa, certificado QA febafa...3b13a.
No está subido aún (ni el verificador ni el manifest ni el APK), solo fuente #25
94e2b71 está comprometida/subida. No publicar los APK intermedios ni manifests
anteriores como finales. Preservados como diagnósticos locales. Npm audit iniciado
en shell 918f28, falta leer su JSON/clasificar; no actualizó paquetes ni corrigió
nada. Próximo: checkpoint QA artefactos selectivo, terminar modales/inventario y
semántica web, propuestas P0 y Market Intelligence #26; publicación consolidada
por gh todavía pendiente de login. No marcar el trabajo global como completo.

Nuevo ensayo aislado `venue-fee-proposal.mts`: 18/18, exit 0, transpila y ejecuta
el método getFills REAL extraído por AST con transporte fixture (nunca constructor,
ExchangeFactory ni red). Original confirmado: fee ausente → 0; fee explícita 0
con commission 5 → 5 en /fills; denominación USD se pierde. Diff no aplicado
`venue-fee-proposal.patch` conserva ausencia/0/activo de fee/signo de rebate en
ambas ramas (/fills y private trades), y strict rechaza fill sintético desde
estado de orden. Non-strict conserva comportamiento legacy. No resuelve por sí
solo el flujo agregado→meta bloqueada→contabilidad ni ajustes tardíos; éstos
siguen como gate de adopción, no como end-to-end validado. Source hash sin cambio.
`venue-fee-proposed-source.txt` es salida local de la primera versión del ensayo,
no incluirla en el checkpoint; el entregable seleccionado es patch+script+JSON.

Ampliación P0 aislada: `live-fee-pipeline-proposal.mts` genera overlay de 3 archivos
(adapter, Reconciler, AtomicApply), sin escribir fuentes. `verify-live-fee-pipeline.mts`
valida método getFills real→reconcileIntent real→atomic real→SQL efímero. 13/13 PGlite
(shell 268a8e), typecheck GLOBAL con overlay virtual 0 errores (ea9e8e), control
negativo semántico 101≠102 sale 1 (9e61a7). Native PG también 13/13 (a313c7), dos
PIDs backend distintos en carrera; esa pasada es previa a quitar una rama de
estimación inalcanzable que causaba TS2367. Falta repetir solo esa variante nativa
final y registrar hashes propuestos nuevos (PGlite final ya los incluye).
Los reports nuevos: live-fee-pipeline-proposal.json, live-fee-pipeline-real-pg.json,
live-fee-pipeline-typecheck.json y patch. Original reproduce una compra terminal
DIFERIDA con 0 órdenes pero applied:true: propuesta evita perderla de listPending.
Fee base/quote/0, ausencia, tercera moneda sin conversión, rebate y fee tardía quedan
con evidencia durable honesta; ajustes tardíos/rebates/base-fee-sell quedan PENDIENTES
para ledger específico, no se contabilizan ni cambian histórico. SourceUnchanged
se verifica ahora byte por byte con rawOriginals. No está adoptado ni listo para
runtime: Engine sigue con escritores manuales/diferidos. No afirmar end-to-end
Engine ni estrategia validada. Source Engine 6087+ compra llama submitAndReconcile,
que difiere compras en cuatro returns; 6139+ trata filledQty>0 como éxito incluso
si state uncertain. Compras main/safety/plus/recovery siguen escribiendo ciclo y
orden por caminos legacy. Cualquier integración debe evitar doble contabilización
al activar el atomic path y preservar semántica de buyCount/TP. No se tocó Engine.

Hallazgo siguiente UX: nuevos dos tests en components.test.tsx para unicidad de
confirmación Cerrar posición y Desactivar duración. Corrida `harness-close-before-fix.json`
exit 1, 2 fallos / 16 skipped (18 total). Falta leer los dos failureMessages con
un parser JSON corto para distinguir selector/fixture vs duplicación. Fuente muestra
duplicados reales de ambos modales en InstitutionalDca.tsx: manual close 4100+ y
4228+, TimeStop 4173+ y 4301+. No se han eliminado aún. Siguiente acción exacta:
verificar fallo, quitar SOLO los JSXExpression duplicados conservando TODOS los
comentarios existentes (instrucción developer), dejar un modal funcional de cada,
repetir 2 afectados y después suite harness18. Preservar reporte rojo. Ningún click
de confirmación real: todo fixture en simulation; cancelar debe registrar 0 writes.
Root UI aún sin commit; fuente #25 94e2b71 sí subida; artefacto APK final aún local.
Fuentes públicas Revolut: búsqueda oficial SDK indica total_fee/fee_currency en
getOrder y GET /orders/fills/{id}; webfetch directo 403. No se considera validado
contrato real por los fixtures inventados, ni se consultó API privada. GetOrder
actual adapter no transporta esos campos: pendiente de contrato en propuesta.

Estado posterior verificado: los dos fallos de confirmación eran duplicaciones
DOM reales (2 headings en lugar de 1), no errores de selector/fixture. Eliminados
solo los JSXExpression repetidos, conservando los comentarios y el manejador
restante. Pruebas afectadas 2/2, harness completo 18/18; control negativo separado
exit 1. npm run check exit 0. Checkpoint selectivo 4392aab comprometido y subido
(9030244..4392aab) a feature/nexa-integral-20261127. No incluye propuestas P0,
este documento ni el resto del WIP. Vitest fijado a la versión ya ejecutada
4.1.12 (publicada 2026-10-15), sin actualización general; npm informa ahora 41
vulnerabilidades (3 low, 16 moderate, 18 high, 4 critical), no audit fix.
run-evidence.mts admite selección de casos, guarda de sockets y saneado de rutas;
esos cambios siguen locales. Última ejecución seleccionada: React exit 0 y
control negativo exit 1, environment-results.json con versiones y hashes.
La variante nativa FINAL del pipeline contable volvió a pasar 13/13 en shell
74a960, después de la limpieza de la rama inalcanzable, con hashes propuestos
en live-fee-pipeline-real-pg.json. Sigue NO adoptada y sin validar Engine completo.
Autenticación: gh auth status exit 1; petición pública al comentario 7457906744
HTTP 403. Se ha solicitado al usuario gh auth login; no intentar otras vías de
acceso ni recuperar credenciales. Comentario consolidado/adjuntos GitHub pendientes.
Quedan también pendientes locales reales: inventario semántico/diseño consolidado,
resto de modales, integración de escritores como propuesta, QA artefactos ORIÓN y
Market Intelligence #26. El fallo de auth no convierte esos trabajos en completos.
No se modificó servidor, DB operativa, parámetros ni estrategia. Conservar todos los untracked
ajenos, especialmente .sim-3ae1831 y artefactos anteriores.


## P2 IDCA — ENTREGA PARA CERTIFICACION TANGO
**P2 IDCA — REPLAY CAUSAL VALIDADO, RESULTADOS Y LÍMITES ECONÓMICOS — PENDIENTE DE CERTIFICACIÓN TANGO.**
Alcance: ciclos paper publicos/sinteticos bajo modelo declarado, NO replay integral del runtime ni rentabilidad real demostrada. A0 historico/actual REAL: **BLOQUEADO_DATOS**. Sin activacion ni aprobacion de produccion.
### Validacion
- REDinicial:3/3defectos reproducidos por assertions; brutos conservados.
- Auditoria49531807851:4fixtures, SHA declarado=SHA256(JSON.stringify(candles)), no bytes del wrapper. DiscrepanciaP1 resuelta conservando originales. UTC/OHLC/volumen/orden/gaps/duplicados/cierre/alineacion verificados.
- Run49540563305/source d10d936d:26/26, TypeScript especifico/root, build y288casos congelados:exit0.
- Run49544308081/source c54ea3ca:32/32 y TypeScript estricto:exit0. Reconciliacion independiente de288curvas desde fills existentes y72curvas primarias cada cierre, sin rebacktest. Intentos con errores de parse/TS tambien preservados, no ocultados.
- 64blobs protegidos, UI/P1/schema/099–103 y fixtures originales intactos. Sin repetir suite general ni auditorias certificadas. Prueba: AUDITORIAS/TANGO_7457906744/P2_REMOTE_RUNS/protection-and-scope.json.
### Datos y protocolo
Bitstamp BTC/USD+ETH/USD:6000velas1h/par,2026-03-22T23Z–2026-11-27T22Z,0gaps. Kraken:719cerradas/par,2026-10-28T21Z–2026-11-27T19Z;1abierta excluida/par. Warmup200:5800/519horas utilizables. Kraken es muestra adicional corta, NO contraste controlado de venue porque ventanas diferentes.
Protocolo congelado344629b5 ANTES de ver economia: AUDITORIAS/NEXA_INTEGRAL_2026-11-27/REPLAY_CAUSAL_MANIFEST_P2.json. 6brazos x4costes x2ordenesOHLC x3carteras x2muestras=288casos, NO288ensayos independientes. Particiones cronologicas60/20/20 con posiciones arrastradas; final sin ajuste. Ventanas mensuales sin reoptimizar.
A0_PROXY combina defaults publicos/resolver real, wiring legacy del score del replay previo y referencia rolling72h PROXY, no configuracion de operador. Capital100USD/par200conjunto,weights50/30/20,safety3+3 identicos. Politica fija del IdcaExitManager:TP4%,trailing activacion3.5%/margen1.5%,dynamicTPoff; sin optimizar salidas. A1a/A1b/A1c usan variantes reales; A2 usa score/calidad real; combinacion predeclarada por correcciones ortogonales, no seleccionada en test.
Fee0.09% con slip0/5bps;stress0.18%/20bps;0/0 limite sintetico, no fee real acreditada. Caminos low-high y high-low hipoteticos. Senal cerrada→siguiente open; mercado siguiente evento, protecciones ya armadas; efectivo/reservas/FIFO/parciales/rechazos/unknown/limites/reinicio validados.

### Principal Bitstamp,fee0.09%,slip0,low-high
USD;capital100/100/200. Neto=realizado+MTMabierto. DD incluye abiertos.
|Brazo|BTC neto|ETH neto|Cartera neto|Realizado cartera|MTM cartera|DD cartera%|Cerrados/abiertos|
|---|---:|---:|---:|---:|---:|---:|---:|
|A0_PROXY|-16.59|-23.21|-41.03|-38.77|-2.26|33.02|47/1|
|A1a_wick|-16.59|-23.21|-41.03|-38.77|-2.26|33.02|47/1|
|A1b_slowing|-16.59|-23.21|-41.03|-38.77|-2.26|33.02|47/1|
|A1c_combined|-21.79|-24.08|-48.89|-40.78|-8.11|35.39|38/2|
|A2_score|-17.12|-22.71|-44.29|-39.84|-4.46|33.13|46/2|
|A1c_plus_A2|-21.56|-23.24|-46.30|-45.05|-1.25|32.73|41/1|
### Utilizacion y riesgo principales
Triples=BTC/ETH/cartera;USD salvo%/horas. Exposicion=tiempo con inventario, no valor nocional.
|Brazo|DD%|Tiempo expuesto%|Capital inmovilizado medio|Fees|Duracion media h|MAE/MFE cartera%|Rotacion cartera USD|
|---|---:|---:|---:|---:|---:|---:|---:|
|A0_PROXY|28.33/37.19/33.02|70.17/69.12/77.71|60.19/58.90/119.45|1.84/3.32/5.39|240.06/130.06/165.12|-4.62/3.91|5991.16|
|A1a_wick|28.33/37.19/33.02|70.17/69.12/77.71|60.19/58.90/119.45|1.84/3.32/5.39|240.06/130.06/165.12|-4.62/3.91|5991.16|
|A1b_slowing|28.33/37.19/33.02|70.17/69.12/77.71|60.19/58.90/119.45|1.84/3.32/5.39|240.06/130.06/165.12|-4.62/3.91|5991.16|
|A1c_combined|31.97/36.65/35.39|59.38/63.57/73.02|50.73/55.73/107.18|1.63/2.83/4.49|230.20/148.28/179.03|-5.20/3.76|4989.07|
|A2_score|28.78/36.80/33.13|70.21/69.09/77.71|60.21/59.38/119.82|1.84/3.35/5.31|240.18/129.97/165.27|-4.62/3.91|5899.99|
|A1c_plus_A2|31.97/35.29/32.73|59.34/61.76/69.26|50.72/54.28/105.34|1.63/2.83/4.74|230.07/144.08/162.14|-4.83/3.84|5264.86|
### Sensibilidad:rangos netos entre costes/caminos,Bitstamp
|Brazo|BTC USD min/max|ETH USD min/max|Cartera USD min/max|Neto cartera sin mejor1/3ciclo cerrado principal|
|---|---:|---:|---:|---:|
|A0_PROXY|-25.41/-14.32|-32.40/-23.21|-64.87/-41.03|-45.24/-52.38|
|A1a_wick|-25.41/-14.32|-32.40/-23.21|-64.87/-41.03|-45.24/-52.38|
|A1b_slowing|-25.41/-14.32|-32.40/-23.21|-64.87/-41.03|-45.24/-52.38|
|A1c_combined|-25.77/-20.57|-31.95/-21.88|-59.54/-45.66|-52.88/-58.70|
|A2_score|-25.74/-14.85|-33.40/-22.71|-66.33/-42.79|-48.50/-55.64|
|A1c_plus_A2|-25.55/-20.34|-31.98/-21.25|-60.34/-43.29|-50.29/-56.28|
### Ventanas cronologicas cartera principal,USD,con inventario arrastrado
|Brazo|Calibracion|Validacion|Final no ajustada|
|---|---:|---:|---:|
|A0_PROXY|1.25|18.34|-60.61|
|A1a_wick|1.25|18.34|-60.61|
|A1b_slowing|1.25|18.34|-60.61|
|A1c_combined|-12.66|19.75|-55.98|
|A2_score|1.51|19.04|-64.84|
|A1c_plus_A2|-7.87|18.98|-57.41|
### Regimenes:clasificador existente sobre contexto publico reconstruido
- bitstamp: {"BTC/USD": {"insufficient_data": 200, "lateral": 3519, "bearish": 793, "bullish": 1488}, "ETH/USD": {"insufficient_data": 200, "lateral": 3656, "bullish": 1399, "bearish": 745}}
- kraken: {"BTC/USD": {"insufficient_data": 200, "lateral": 332, "bearish": 86, "bullish": 101}, "ETH/USD": {"insufficient_data": 200, "bearish": 73, "lateral": 344, "bullish": 102}}
|Cartera principal|Lateral PnL|Bajista PnL|Alcista PnL|
|---|---:|---:|---:|
|A0_PROXY|-29.06|0.03|-12.00|
|A1a_wick|-29.06|0.03|-12.00|
|A1b_slowing|-29.06|0.03|-12.00|
|A1c_combined|-27.31|-0.88|-20.70|
|A2_score|-35.24|2.43|-11.48|
|A1c_plus_A2|-23.72|-5.81|-16.78|

### Interpretacion, cobertura y limites
- Todos los144casos Bitstamp pierden neto, incluso coste0. Ningun brazo domina robustamente entre activos/costes/ventanas/DD/utilizacion. No seleccionar ganador ni afirmar rentabilidad. A1a/A1b tienen trazas principales iguales a A0: variantes validas verificadas, las correcciones parciales conservan OR con otros motivos y pueden quedar enmascaradas; igualdad observada no demuestra falta de ejecucion ni una nueva estrategia.
- Entradas evitadas/anadidas y no ejecutadas por ciclo activo/cooldown/cash/limites, cohortes ganadoras/perdedoras evitadas, operaciones, fees, rotacion, MAE/MFE, duraciones, exposicion y posiciones abiertas constan completas porBTC/ETH/conjunto en economic-comparison.json y regime-attribution.json.gz. Cohortes del wallet baseline son diagnostico contrafactual, no oportunidades garantizadas del candidato.
- MTM usa referencia cerrada menos fee estimada; incorpora slip ya pagado, NO garantiza slip/liquidez de liquidacion futura. Precio de referencia no es bid/ask ejecutable. Tiempo intrabar/duracion:resolucion1h, no timestamps tick observados. Trayectorias/simultaneidad hipoteticas; rangos no son intervalos estadisticos.
- NO runtime integral: Manager precio real mediante AST/VM solo lectura, sin importar Engine/DB/clientes/scheduler;BE ya armado validado, activacion BE del fallback no reproducida. Refrescar coste en adaptador no certifica lifecyclelive. Hibridos/ATRP/PLUS/imported/recovery y confluencia/TBcanonico economicos NO acreditados: faltan config/anchors/estado y granularidadTTL/hold/ticks. No inventar orden/estado para completar rutas.
- Regimen usa IdcaRegimeAdapter existente fuente568eec86395e938de14a34dbad4984ba30db6ee1 con200velas PREVIAS,VWAP24h/ATR14/EMA reales:contexto publico reconstruido, no snapshot operativo. Clasificador congelado antes de mirar resultados, no usado para decidir. Cartera usa etiquetaBTC;ETH individual propia. Atribucion suma cambios equity con inventario arrastrado, NO backtest aislado por regimen. DDporregimen solo bloques contiguos a cierres, no coser tramos ni confundir con DDglobal intrabar. Sin high_volatility observado, no inventar cobertura.
- Fuente publica/hash productor comprobados, sin recibosHTTP originales independientes. Ocho meses, muestras solapadas, dos activos correlacionados y pocos ciclos/ventanas no prueban eficacia real fuera de muestra. Winrate solo cerrados no sustituye neto incluyendo abiertos.
### Decisiones P3/P4 y solicitud minima
P3 NO iniciado: sin ganador/autorizacion de optimizar. Priorizar fidelidad y representatividad con revision TANGO. P4 NO iniciado: sin politica nueva ni SMART EXIT integrado por suposicion. Propuesta futura unicamente:extraer helpers puros/contratos de estado de score/salidas a frontera testeable SI TANGOautoriza, conservando comportamiento y certificacion antes de editar Engine.
A0 historico/actual REAL BLOQUEADO_DATOS. Solo propietario mediante copia saneada y canal privado aislado expresamente autorizado:SHAhistorico,snapshots efectivos/timeline porpar/modo,cash/reservas/ciclos iniciales,eventos ordenes/fills/fees verificadas y moneda/conversion. ParaTBcanonico:ticks/cotizaciones con disponibilidad/TTL/hold y anchors/estado necesarios del periodo acotado. Sin claves/cuentas identificables ni exportaciones privadas por chat/repositorio/Actions. No acceder a DB/VPS ni transferir sin permiso concreto.
### Reproduccion y evidencias
Comandos:npm ci --no-audit --no-fund; npx vitest run server/services/__tests__/idcaReplayCausality.test.ts server/services/__tests__/idcaReplayPorts.test.ts server/services/__tests__/idcaReplayLedger.test.ts --maxWorkers=1; TypeScript scoped segun workflow; npm run check; npm run build; npx tsx scripts/idca_cycle_replay.ts --p2-frozen. Atribucion sin rebacktest:npx tsx scripts/idca_cycle_replay.ts --p2-attribute.
Economia:source d10d936d921adfe4aa0d8ad529d07b4ec5d50c13/run49540563305. Finalharness/atribucion:source c54ea3ca14ed51a370e32d0f34ce261354d957ae/run49544308081. Ambos exit0;32gates finales. Correcciones posteriores solo camino parcial no usado en defaultfullfill y agregacion/typing, no tuning ni nueva matriz.
AUDITORIAS/TANGO_7457906744/P2_REMOTE_RUNS/49540563305/:public-proxy-report.json.gz,economic-comparison.json,manifest.json y brutos completos. /49544308081/:regime-attribution.json.gz,manifest.json ybrutos. JSONeconomico SHA158d6208657b277ab821daf82115921f113058b424904d563bb704d430728baa;atribucion SHAd7bb2892fa68c2a5b36e124cb9ebc90728f4aea1248627578412ea7275d7811a.
**NEXT_ACTION:revision/certificacion independiente TANGO. Sin iniciar P3/P4,REAL ni Shadow operativo. Sin VPS/NAS/staging/ORION/merge/despliegue/ordenes reales ni gastos nuevos.**



## P2 — ENTREGA COMPLETA PUBLICADA; SOLO REVISION TANGO PENDIENTE
P2 IDCA — REPLAY CAUSAL VALIDADO, RESULTADOS Y LÍMITES ECONÓMICOS — PENDIENTE DE CERTIFICACIÓN TANGO.
Informe completo verificado por GET/hash: https://github.com/luisdepargabitcon/Kraken-Autotrade/issues/29#issuecomment-7735883335
HEAD documental de entrega:c35219cabc3e1a38e333a3956f290a2531b8e612; codigo final validado:c54ea3ca14ed51a370e32d0f34ce261354d957ae; economia ejecutada:d10d936d921adfe4aa0d8ad529d07b4ec5d50c13.
VALIDADO:run49540563305(26/26+TypeScript scoped/root+build+288casos exit0),run49544308081(32/32+TypeScript estricto+atribucion/reconciliacion288curvas exit0). Brutos/hashes/economic-comparison y regimenes preservados;64blobs/099–103/UI/schema/fixtures intactos. No suite general repetida ni cambios productivos. Todos144casosBitstamp netonegativos,incluso coste0. Sin dominio robusto ni rentabilidad demostrada;A0_REAL BLOQUEADO_DATOS. Modelo proxy publico no replayintegralruntime.
CONVERGENCIA contiene entrega completa/tablas/limitaciones/rutas no reproducidas. PRIVATE_EXPORT_REQUEST_ONLY.json contiene solo contrato minimo,sin datos privados. No solicitar/subir claves ni copiar material privado a repo/Actions/chat.
NEXT_ACTION EXACTO:revision/certificacion independiente TANGO. NO repetir los288backtests ni auditorias certificadas. NO iniciar P3/P4, modificar estrategias/capital/config operativa, REAL/Shadow operativo, VPS/NAS/staging/ORION, merge ni despliegue. P2 entregado dentro del modelo publico declarado;integralIDCA sigue pendiente. Sin operaciones reales ni gastos nuevos.
