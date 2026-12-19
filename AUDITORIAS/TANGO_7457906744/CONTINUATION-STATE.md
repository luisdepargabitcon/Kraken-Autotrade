
## P3 CERTIFICADA EN CANDIDATO — P4 EN IMPLEMENTACIÓN
TANGO certificó P3 en candidato (NO producción) en orden 7772876121; HEAD protegido b943f32bff6f550f047ab11386129bbff9a299e1, runtime 5362a8ac, cierre handoff publicado 7767438639. Limitaciones TANGO registradas: pending sin evidencia sigue bloqueado; no se certifica recuperación de toda corrupción ni concurrencia de todos los escritores SIM históricos.
P4 ENTREGADA sobre HEAD b943f32b+: runtime 871d895d. Focal 49817414943 SUCCESS 215/215 + protección PASS + tsc/build ok. General 49821612077: candidato 7915/7857/42/16 vs P3 7893/7835/42/16, 0 nuevos fail/skip/ausentes/archivos fallidos; +22 passed. Evidencia P4_REMOTE_RUNS/49821612077. NEXT_ACTION: certificación TANGO; P5 no iniciado. Veredicto objetivo: P4 IDCA — SALIDAS INTELIGENTES Y SMART EXIT INTEGRADOS EN CANDIDATO — PENDIENTE DE CERTIFICACIÓN TANGO.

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
## P3 CHECKPOINT ACTUAL - CONTINUAR, NO ENTREGA TODAVIA
Supera checkpoint367d50df. Focal126/126GREEN49687671902 (b135b035), tscscoped(TESTS+scripts)/root/build+AST172functions unchanged/6mods permitidos/4blobs intencionales. Brutos a9324bc. Engine REAL/legacy intacto, no nuevoopmode. Repo.purgeOldEvents unica excepcionadyacente NO financiera:solo excluir NUEVOcheckpoint, REDpurga ySQLhistoria equivalente, no fingir64blobsidenticos. UUIDrenovadoalrearm, provenancefreezecfg, ASLocaltoken ya implementados.
NUEVO childEngine real en proceso Node nuevo (no soloController)2/2GREEN49690388365, FX/HTTPdeny+contador0, Repo/Engine/Manager reales, ACKrecuperacion yL1 conPGpersistente. Brutos cf009838. GeneralbaselineP1 49687753596/153054119198 7821/7763/42/16, primera candidate43fails porflakyTime ultimoMinuto. assessExitCandles IDENTICAP1 SHA8e4e07348483c70fde31b2ae3db780051f65e0d812c82fe16711291200e6d19a (60s toleranciaexistente). Fix SOLOfixturemidHora+3fronteras fbbdf997. Generalfinal49691046402 ca3feaf2 =7890/7832/42/16,cero NUEVOSfail/skips/ausentes/files/unhandled,tsc/build/proteccionPASS. Evidencia+comparison f0d51869. BaselineNOrepetir.
DiagnosticoeconomicoOBLIGATORIOHECHO sinrerun288: scripts/idca_p3_diagnose_existing.py GHA49689747876GREEN 3selftests+288balances,maxresidual7.82e-14, inputsP2public hashcongelado. Report cf009838 P3_REMOTE_RUNS/49689747876/existing-results-diagnosis.json.gz. A0ProxyBitstampportfolio:TP+44.7179(19),trailing+31.0975(20),failSafe-114.5814(8),abierto-2.26468,total-41.03073;A1cmenosprofittambienpeor -48.89081. No ganador, no quitarfailSafe, no tunear. ReusoregimeartifactP2sinrerun, privadaexisteNOaccesoautorizado;A0_REALBLOQUEADO_DATOS,no pedirreexporttotal.
RESTO ACTUAL: se agrego tercer casoRealEngine VWAP productor+coldchild en7985d4, foco3 GHA49691702416 2PASS1FAIL: tbVwap.candlesUsed23<MATURE24 porventanaDate.now-24hfraccional(candlesOHLC1hTODAScerradas). Esbugrealproductor,nofirmarfinal. ESTEcommitcorrige SOLOcandidate: filtraforming/sorta, anchor24h=ultimocierre-24h, mantieneMIN24 ylegacywindow intacto. Trigger GHA[p3][engine-process] SOLO3casos. NEXTver run deestecommit, arreglarfixtureexternalNotifier si faltamock(sinmockcore), lograr3GREEN. Por runtimeVWAPchanged ejecutar OTRAcomparacionCANDIDATEONLY frentebaselineyaarchivado; no baselineotra vez. Cambiarworkflowstepycommit[general][candidate-only][p3-final], nunca[p3-general]que lanza2roles. ConcurrencyGHA1pending: NOpushworkflowmientrasotroPENDINGporquecancelapending; metadata/tstsource no disparanworkflow. Archivar ultimoRED49691702416 yfinal3+candidategeneral, actualizar CONVERGENCIA/BIT/CONT/manifestentrega yIssue29. NOiniciarP4. FinalveredictoP3entradasintegradasCANDIDATOpendienteTANGOsoloconcheckscompletos.
Herramientas GH API viaexecPython<6500chars(enWindowstruncaheredeoc!) conGCMexistingtokenenvGH_TOKEN(noprint),workdirC:/Users/JSLUI/nexa-integration-trial. No localheavyC/NAS/noagentes. Anteculmencontinuarsinbloqueofalso. Aunpendientedocs3yIssue. No preguntarrutina. Fuentesporfuncionprotegidasyaauditadas no reabrircertificaciones.

---
## P3 IMPLEMENTADO EN CURSO - NO ENTREGA FINAL
HEAD e4141d6c. Owner exige IMPLEMENTAR (adenda7743678862 integra leida), no otroplan. YaUI/hook/PATCH/readbackoperativos, Engine+controllerdurable+PGprocesonuevo+CASScope/ASLocalStorage token, provenance inputsfreeze, purgaexcluyesolo NUEVO checkpoint nohistoria. Ver fuentes y commitsdesde9ccb, no reauditarP0/B1/P1/P2. ASLocalStorage evita heredar boolean active de otrocaller. Hashconfig ignora SOLOid/updatedAt, efectivo en snapshot, deepclone, missingconfig/corruptfailclosed. PolicyUI disabledfuerasim, GETconfig/effective reutilizado; describePolicy captura warnings. LegacyLIVEinalterado, Engine solo op live/sim, replay/Shadow viaharnesspureos no nuevoopmode.
ULTIMO49686594494 sobre794375c5:125total124pass1fail0skip;tsc scoped(TESTS/scriptsincluidos)/root/build+ASTprotection PASS. ACKperdido realEngine+orders/wallet/cycles sin duplicar YA PASS. UNICOFAIL L1fixture compareshelperDESPUES que anchor cambia100a101:stateactivation98.72=100*(1-1.28%) correcto peroexpected99.7072ref101. NOrelajarassertapreciofijo:expectedusar idcaLadderAtrpService.calculateLadder(pair,ladderCfg,undefined,state.referencePrice) congelada. Startuprestore igualdadstate.
AnteriorRED49685960753 VERDADERO:trasACK creaba2ciclos yL1activaba94.17888. FIX794375c5 agrega repo.getAllActiveCyclesForPair antesclaim (soloP3), L1 usa resolveV2AtrpLadderForEntry/triggerPriceexactonivel conreference/dip, sinsegunda distancia/pesos/porcentajesnuevos. CasoP1nombreoriginalARMrestauradoe4141d6c para0tests ausentes,conservaNOadmission siARM ypositiva freshNORMAL.
NEXT:1fixfixtureL1frozenreference;2controller.finally debe generarUUIDnuevo si rearm cambiaarmedAt/reference/canonical (actualmente reutilizaUUID si disarm+arm dentro misma sesion);no renovar porlocalLowtracking.3guardcheckEntryP3 L1enabled&&!trailingBuyEntry ytrailingBuyEntry&&!manager.pendingTrigger para nopermitirdirectcaller sintrigger.4focalGHA [p3] cambiarnombrestepworkflowexistente unicono nuevo;5generalOBLIGATORIOporruntime:editar matrixconrama[p3-general] baselineP1 5de659fd ycandidate github.sha(NO8f/3d);message[general][p3-general] skipsfocal. Comparar rawmultiplicidad testpath/name vsbaseline7821/7763/42/16.6preservarbrutosotrosreds/finalgreen+general, MANIFESTP3, BIT/CONT/CONV, Issue29 entrega. NOentregadoniP3certificado. NoproduccionP4P5P6.
Proteccion scripts/idca_p3_protection.ts: gitshowac0 todasfunctionsEngine/Repoexactassalvo5Engine permitidas+Repo.purgeOldEvents SOLOTIPO NUEVO(excepcionfijadaANTESfix), checkEntry normalizadoaddsorquestacion/metadatoentrySignalId/aliasmanager bodyfinancieroexacto. Manifestold64 INTACTO, NOclaim64blobsintactos runtimechanged4. scripts/idca_replay_ports.ts permiteEnginehashchanged SOLOsi3funcionespurasexactasvs gitcat-file blobcertificado, resto hashcompleto; oldP2manifestsintactos sinrerun288. Fetchdepth0.
Evidence3c916a0f preserva49678117688RED52/42/10,49679999959GREEN52+roottscbuild,49681066361 65/63/2(purga+childfixture),49681601240 65/65peroTSC2DTO. Faltaarchivar49683884602(WATCHARMdiagRED),49685960753(ACK/L1RED),49686594494 yfinal. Nuevotests idcaP3DurableSignals.test.ts (PGreal startP1Database, childNode --importtsx,repo/manager reales,2pares/modos/rutas,version/config/corrupt/expiry/partial/ACK/concurrency/replay/provenance/ASLocalowner/purga) y idcaP3EngineLifecycle.test.ts(coreEngineRepoConfluenceManagerreales, soloMD/FX/TGfalsos,realDB). FixturetimestampsUTCya floorhora/getCandles truefeed (antes relativevolume inconsistenttimeframe); no relajar quality. IdcaEffectiveConfigEndpoint.test.ts SSRcontrolreal/hookreal/PATCH/DB/effective/REALlegacy pasan. P1canonicaltestsreason trigger_in_progress restaurado yregresionespasan. NoexitSMARTretestfueraimpacto.
Economia reuseP2288/72curvas, public1hNOprobarTBgranular,no ganadorA0_REALbloqueado datosprivadosarchivados existen perocanalnoautorizado(no recrearexport). PrepararP4soloexitreasonsdeP2brutos,no implementar.
C:lleno,nolocaltests/filewrites; GHAPI viaexecPython<6500chars (masWindowsTRUNCAheredoc!!). GCMcredentialfill soloexisting;tokenenvGH_TOKEN nuncaoutput. gitTrees/commits/ref forcefalse enbranchcentral. ghjoblogs --allow-escape-sequences, parse JSONnumTotalTests/protectionprefix NOprintgigante. Gzipinmemoryevidencia. Noagentes. NoVPS/prod/NAS/staging/ORION/merge/deploy/real/migraciones. Comentariosnoadd/remove. Continuarautonomo, no bloqueosfalsos.

---
## P3 — CHECKPOINT FUNCIONAL EN CURSO (NO ES ENTREGA NI CERTIFICACION)
Orden7743678862 leida INTEGRA20621chars incluyendoadenda ejecutiva prevalente:IMPLEMENTAR,nootroplan. Baseac0b0f22;ramaactualintegration/idca-p0-r6-20261210. ReglasAGENTS yseccionesBIT/CONV recuperadas. Historicosprivados EXISTEN segunTANGO, acceso/canalnoautorizado:no pedir exportcompleta ni usarlospublicamente. Todavia leerpartespertinentes deIssues19/22 pararequisitosfinos.
Cambiosfuncionales ya comprometidos/subidos NOvalidadoscompletos:
-f653836a:Policyenabled=false fuerzaLegacy, describeIdcaEntryPolicy paraHUD;Managerclass exportada/restore valida par/numericos y retienepending;Engineperform bloqueamodosnooperativos, confluenciacerrada,ARM nunca compra directamente/ni armaconhardgate/observe,ATRPcandidatafailclosed(incluyehelpersafety sinmodificarsimboloSafety).
-50b6f63a:NEW IdcaEntrySignalState.ts ~120lineas:Controllerreal reutilizaTrailingBuyManagerClass;scopeengine/par/modo ruta+configHash/UUID;sessiondurable/CAS/claimprevio aenvio/reconcile/complete;managerpendingnoexpira/actualizaconNaN. Repo SOLO3metodosnuevosappend(readEntrySignalState,appendEntrySignalState,reconcileEntrySignalState). Usa tablaexistenteinstitutional_dca_events,event_typeentry_signal_checkpoint,payloadJSON,cycleIdNULL,advisoryxactlock+revisionCAS. Schemaexistente permiteNULLcycle yJSON/text tiposabiertos, repo soloeliminaa eventosporcycleId al borrarcycle:stateNULLno seborra conlote. NoTelegram/noarchivoslocales/noschema/migraciones. Legitimitadretencion y SQL real aunvalidar porimpacto.
-24603f2c:Engineconectado. getEngineEntrySignalController solo simulation+v2 explicito, otroslegacy singleton;scope{engine:institutional_dca:main,pair,mode,route elegida level_1 sihabilitada sinoVWAP/initial,configHashstableglobal+asset}. recoverEntrySignals en startScheduler. evaluatePair poseealiastrailingBuyManager, restoresession SOLO rama sinactiveCycle,recursionflag+assetpreparada; no bloquearsalidas activas por pending. checkEntry seenvuelveensession sinesactiva;claimCAS justoantesdeprovisional/money;metadato entrySignalId en2basePriceMetaJson;complete despuesorden real,antesconfirmTB. Repoautoridad SELECT ciclos+EXISTSbuyorder positive,solo simulation;otherunknownse mantienependingsinreenvio/liberarreserva. L1candidata puedeusarouterruta sinVWAP, desactivaVWAParm mientrasL1activa yupdatesL1antesdecheckEntry. AunrevisaractivacionL1/distancequeaplicadipdosveces/effectiveATRPladderincludeinactive; faltanpruebasconsumidor.
REDreal49678117688 sobre64d1a9b0:52total42pass10fail0skip,fallos assertions(capital/observeARM,4modos,enabledfalse,restorepar/corrupto/pendingTTL). Brutos AUNNOarchivados(guardar joblog/json/manifestsP3). ScopefijadoANTESfunctional enAUDITORIAS/TANGO_7457906744/P3_SYMBOL_SCOPE_BASELINE.json:baseSHA yblobs;permitidosEngine evaluatePair/checkEntry/performEntryCheck/startScheduler/resolveV2AtrpLadderForEntry. Resto funcionesoriginales debenseguirexactas;checkEntry llamadasfinancieras/args iguales exceptometadatoentrySignalId. Repooriginalfns intactas soloappend. TB/Policyblobsdeliberados,nonoafirmar64identicos;preservarmanifiestoshistoricos099–103.
Workflowunico .github/workflows/b1-contractual-isolated.yml:paths solopropioworkflow,hayquemodificarnombrestep paratrigger. P3steps condicion [p3],P2tests/tsc/atribucion skip[p3] (no repetir288). RootP1tsc/build siguenp3. PrimerGREENcandidate f135ad4a7400408d3ddbcb660a0954addca5ecde en curso consultarActions(headsha), sinresultadovisto. Codigoactual86d0e6e0 incluye fixturecorrectionposterior:testsconfluenciaV2 inspeccionangestor namespaceactual en lugar singletonlive;clearControllersbeforeEach. Nuevacontract ARMposttriggerexigedecisionNORMAL/HIGH,mismotestexistenteactualizadoassertallowedfalse intencional porordenTANGO.
NEXT_ACTION EXACTO:1leerresultadogatef135yarchivarRED,corregirTSC/erroresordinarios.2 completar tests nuevos realController+PostgreSQLdurable/proceso NUEVO+Engineconsumidor(simulacionExchangefalso),concurrencia/ACKperdido/parcial/expired/config/route/mode/2pares;NO sustituircomponenteevaluado conmock. RepoSQLquantity/mode/base_price_meta_json confirmarconsharedschema. NuevaspruebasdualGHA yrunporimpacto.3 UI/PATCH/readback camposentryPolicyaun NOconectados:EntradasTab actualmenteassetonly no selectorversion;hooksuseInstitutionalDca globalhooks yserverroutes/idcaConfigPatch.ts schemaentryUi es passthrough sinvalidarentryPolicy;usarservicioP1 existente,añadirenums estrictos/diagnosticosrequested/effective/reasonpar/ruta/modo. describePolicyexportya existeperono consumidorUI.4 fijar/verificarASTproteccionporfuncion+hunk yllamadasfinancierasantesdecierre:NodeTS extraer gitshowbase ycurrent,declaracionesoldfuncsexactas salvo5symbols,Repooriginalexacto,metadataaditivaonly. EnginehashcambioLEGITIMOhacefallar P2sourceportsguardwholeblob EN GENERAL:actualizar solamente guard deportASTparaEngine puro conhashporfuncion+manifiestoP3,NOalterarold64manifest ni resultadoseconomicos. Funcionesexportscoreextracted(buildMarketScoreInputFromCandles,finiteOrNaN,evaluateEntryMarketScoreQuality)no cambiaron.5 comparacionGENERALFINAL contraP1 referencia5de659fd(P17821/7763/42/16)enworkflowgeneralexisting(fetch-depth0,GHA35min one worker,quiescencePG);nofallos/skips/ausenciasnuevoscontandomultiplicidad.FinanceP0/B1noreauditarentero.6diagnosticoP2salidasmotivo+abiertoreconcilia net,cap/steps/windowsyaen public-proxy-report.gz;sinrerun288,noseleccionganador.7BIT/CONT/CONV yentregacompletaIssue29,pendienteTANGO,noreal/P4.
C: historicamente0bytes noheavytests/localwrites, usarGHAPIenvGCMexistente NOreautenticar. Pythonexeccomandos mantener<~7000chars oWindowsTRUNCAheredoc,ningunefectosiSyntaxError. GHAPI readcontentsgrandesencodingnone usar/git/blobs/sha. APIhelperscrefGCMfillsecretoenvGH_TOKEN nuncaprint. sourcepatch ycommitsselectivos GitTrees/Commit/ref(forcefalse),nopushforce/merge. Toolsreadlocaloverflowdevuelve0porbug:imprimirchunkAPI<=6000chars. No subagents (developer). Esta fase IMPLEMENTACION no otroplan,continuarautonomamentesinconfirmacionesordinarias; nodeclararexitoantesgates. Verdictfinalsolocuandoalcancevalidado:P3 IDCA — ENTRADAS INTEGRADAS EN CANDIDATO — PENDIENTE DE CERTIFICACION TANGO. Si persistenciacarecelegitimidadprepararDDLpropuestosinteticoNOregistrar/aplicarnuevamigracion;continuarresto.

---
## P3 — NEXT_ACTION VIGENTE: IMPLEMENTACION FUNCIONAL AUTORIZADA
Orden ejecutiva prevalente7743678862 leida integra; baseac0b0f2246210c0e1a8e84280c5fb97593d9d638. P2certificada solo publico/sintetico, A0real no concluyente. Se sustituyen restricciones anteriores que prohibian TODO deltaEngine: permitida orquestacion entradasV2/confluencia/TB/ladder/config, no escritores/contabilidad/ExitExecutor. MantenerlegacyREAL/live/disabled/unknown; candidatas solo simulation o harnessreplay/Shadowaislado. No repetirP2, PR23/27 incorporados, Lote4ancestro. Históricos privados existentes reconocidos, acceso/canal no autorizado, no pedir exportacion completa ni publicarlos.
NEXT_ACTION: cerrar defectos materiales en callsites existentes con RED/GREEN y simbolos base fijados ANTES de tocarseccionescertificadas. Integrar identidadTBporpar/modo/ruta/instancia, revalidacion final y persistencia legitima si existe. Si almacenamiento no sirve: entregar DDLaditivo solo propuesta y pruebasSQLharness desechable, NO schema/SQLregistrado/aplicado nuevo hasta autorizacion especifica; continuar otrasfunciones. Documentar esa unica dependencia sin declarar durable completada. Completar UI/PATCH/readback/consumer parametrosP3 y diagnostico de fillsP2ya guardados. GHAworkflowunico, comparacion general finalcontraP1porcambioRuntime;sin matriceseconomicas adicionales rutinarias.
Preservar64manifestshistoricos y099–103; nuevo manifiesto distingueblobsP3deliberados de funcionescontables intactas. No afirmar64identicos tras cambiarEngine. Alcance real mandatorio, no otro informeexclusivoplanificacion. SinP4/SMARTEXIT, activacionREAL, VPS/NAS/produccion/staging/ORION/merge/deploy/ordenesreales/costes. EstadoIMPLEMENTACION EN CURSO, no validada ni certificada.

---

## P2 — ENTREGA COMPLETA PUBLICADA; SOLO REVISION TANGO PENDIENTE
P2 IDCA — REPLAY CAUSAL VALIDADO, RESULTADOS Y LÍMITES ECONÓMICOS — PENDIENTE DE CERTIFICACIÓN TANGO.
Informe completo verificado por GET/hash: https://github.com/luisdepargabitcon/Kraken-Autotrade/issues/29#issuecomment-7735883335
HEAD documental de entrega:c35219cabc3e1a38e333a3956f290a2531b8e612; codigo final validado:c54ea3ca14ed51a370e32d0f34ce261354d957ae; economia ejecutada:d10d936d921adfe4aa0d8ad529d07b4ec5d50c13.
VALIDADO:run49540563305(26/26+TypeScript scoped/root+build+288casos exit0),run49544308081(32/32+TypeScript estricto+atribucion/reconciliacion288curvas exit0). Brutos/hashes/economic-comparison y regimenes preservados;64blobs/099–103/UI/schema/fixtures intactos. No suite general repetida ni cambios productivos. Todos144casosBitstamp netonegativos,incluso coste0. Sin dominio robusto ni rentabilidad demostrada;A0_REAL BLOQUEADO_DATOS. Modelo proxy publico no replayintegralruntime.
CONVERGENCIA contiene entrega completa/tablas/limitaciones/rutas no reproducidas. PRIVATE_EXPORT_REQUEST_ONLY.json contiene solo contrato minimo,sin datos privados. No solicitar/subir claves ni copiar material privado a repo/Actions/chat.
NEXT_ACTION EXACTO:revision/certificacion independiente TANGO. NO repetir los288backtests ni auditorias certificadas. NO iniciar P3/P4, modificar estrategias/capital/config operativa, REAL/Shadow operativo, VPS/NAS/staging/ORION, merge ni despliegue. P2 entregado dentro del modelo publico declarado;integralIDCA sigue pendiente. Sin operaciones reales ni gastos nuevos.

---

## P2 — CHECKPOINT AUTORITATIVO: VALIDACIÓN Y ECONOMÍA PÚBLICA COMPLETADAS; ENTREGA DOCUMENTAL PENDIENTE
Código final validado:c54ea3ca14ed51a370e32d0f34ce261354d957ae. Evidencia final35908dda78832a2bd18f84a5881fc137cd5be07f. NO repetir backtests ni suites certificadas.
Run49540563305/sourceD10d936d:26/26exit0, TypeScript específico y root0, build0,288casos económicos públicos congelados ejecutados exit0. Reporte gzip6MB en P2_REMOTE_RUNS/49540563305/public-proxy-report.json.gz. JSON SHA158d6208657b277ab821daf82115921f113058b424904d563bb704d430728baa; GZIP SHA414c8cbdba4ccccdacbedb2d7b0fe22e04f2ea760807a163e82fa0bafc107114. Immutable protocolo344629b5 y manifiestoP2 previo a resultados. Brutos completos preservados, sin datos privados.
Run49544308081/sourceC54:32/32exit0, TypeScript estricto específico0, atribución por clasificador REAL IdcaRegimeAdapter fuente568eec86395e938de14a34dbad4984ba30db6ee1. Sin nuevo detector. No reejecutó backtests:288curvas reconstruidas de fills/órdenes conservados,72curvas primarias verificadas cada cierre y288balances cash/reserva/coste/fees/realizado/no-realizado reconciliados. Resultado régimen en P2_REMOTE_RUNS/49544308081/regime-attribution.json.gz, JSON SHAd7bb2892fa68c2a5b36e124cb9ebc90728f4aea1248627578412ea7275d7811a.
Correcciones posteriores a primera economía solo test typing, remaining de safety parcial (defaultfullfill económico intacto) y agregación contable/régimen. No parámetros/estrategia afinados tras ver resultados. Fallos TS anteriores guardados con brutos, no fallos financieros. No repetir288casos por estas correcciones fuera del camino fullfill.
Resultados Bitstamp6000velas2026-03-22T23Z a2026-11-27T22Z, warmup200. Todos144casosBitstamp dan neto negativo incluso coste0; rangos en economic-comparison.json. S0fee.09%/slip0/low_high: A0proxy BTC−16.589USD,ETH−23.2085,cartera−41.0307 sobre100/100/200;cartera DD33.0166%,realizado−38.7661/no-realizado−2.2647. A1a/A1b trazas iguales primarias: tipos enumVERIFICADOS, correcciones parciales siguen OR con otros motivos; no fallback por nombre inválido. A1c cartera−48.8908;A2−44.291;combo−46.3035. No dominio robusto ni beneficio demostrado.
Clasificador existente reconstruido con200velasPREVIAS,VWAP24h/ATR14/EMA real, no usado en decisiones:BTC3519lateral/793bear/1488bull;ETH3656lateral/745bear/1399bull, más200warmup cada uno. No high-vol observado bajo ese clasificador. Muestra adicionalKraken719cerradas,1abierta excluida,0gaps; no atribuir diferencias al venue porque ventanas distintas.
Prueba protección en P2_REMOTE_RUNS/protection-and-scope.json:64blobs intactos,099–103 y fixturesraw intactos,ningún runtime/UI/schema/SQL cambiado;solo3testsreplay+4scripts+workflowexistente+manifiestos/evidencia/docs. No suite general repetida. P0/R6/B1/P1 no reabiertos.
Límites para ENTREGA: A0_REAL(histórico/actual) BLOQUEADO_DATOS; código-defaults públicos compositeA0_PROXY, no operador real. Modelo es paper-cycle proxy,NO replayintegralruntime. Managerprecio real AST/VM sin importEngine/DB/scheduler; BE armado validado, activaciónfallbackEngine no reproducida. Híbrido/ATRP/PLUS/confluencia y TBcanónico económicos no reproducidos por falta de anchor/config/estadohistorico y granularidadTTL/holdseconds. Stopvirtual y caminosOHLC hipotéticos no orden venue probada; feesquote/slip asumidos no bidaskreal. MTM referencia menosfeeestimada (incluye slipyaejecutado pero NO garantiza slip de liquidación futura);duración intrabar acotada a1h, sin timestamps tick inventados. PnL por régimen suma cambios equity con inventario arrastrado;DDporrégimen solo máximos dentrodebloquescontiguos a cierres, no cosertramos ni confundir con DDintrabar global. Casos288 no independientes, BTCETH correlacionados, muestra8meses yKraken30d no valida ciclo completo de mercado. SHA productor verifica normalizado, no recibosHTTP originales independientes.
NEXT_ACTION EXACTO:generar informe final en CONVERGENCIA y publicar COMPLETOenIssue29; actualizarBIT/CONT conpermalink. Leer economic-comparison.json para tablas18primarias+ventanas60/20/20+sensibilidades y régimen gzip para desglose; no rerun. Preparar JSON mínimo de solicitud privada saneada(CONTRATO únicamente sin datos) y propuesta futura de extraer helpers puros siTANGOautoriza; no editarEngine. P3sin iniciar/no ganador;P4sin iniciar/no política nueva. Tras publicaciónveredicto P2 IDCA — REPLAY CAUSAL VALIDADO, RESULTADOS Y LÍMITES ECONÓMICOS — PENDIENTE DE CERTIFICACIÓN TANGO, limitadoalpúblico/sintético. Siguiente acción independiente TANGO, sin activar nada.

---
# P2 EN CURSO — NEXT_ACTION VIGENTE


## P2 CHECKPOINT VIGENTE — REPLAY CANDIDATO, ECONOMÍA TODAVÍA NO EJECUTADA
Base protegida5de659fd. HEAD funcional de scripts candidato46adaca6ebe635a0922be870388c903acc14423d. Runtime/Engine/repositorios/UI/schema/SQL intactos. Trabajo exclusivamente remoto por GitHub API/gh usando GCM existente, sin volver a autenticar ni tocar NAS/WIP locales.
RED REAL49531210952/source01f12a2:3/3assertions fallidas (entrada al cierre conocido; DD ignora posición abierta; TP bajo costeconfee). Brutos gzip+SHA preservados en P2_REMOTE_RUNS/49531210952, commit680e49a2.
AUDITORÍA DE DATOS49531807851/source5bde29d success. scripts/idca_replay_data.ts compartido valida schema/OHLC/UTC/duplicates/gaps/cutoff. SHA declarado ES JSON.stringify(candles):4/4normalizados coinciden, discrepanciaP1 resuelta sin alterar originales. Kraken719cerradas+1abierta excluida porpar; Bitstamp6000porpar,0gaps. Brutos y data-audit.json preservados en P2_REMOTE_RUNS/49531807851.
PROTOCOLO CONGELADO ANTES DE ECONOMÍA:344629b599fcc3fc4261cc30c7f8ab228142041d, REPLAY_CAUSAL_MANIFEST_P2.json. No cambiar por resultados.6armsA0_PROXY,A1a,A1b,A1c,A2,A1c+A2; mismos defaultsEntrySliders por resolver real, rolling72anchorPROXY,warmup200,entryCooldown24h. Capital proxy100/par200total,weights50/30/20,safeties3+3 heredados simulador; NO snapshot privado. Salidas fijas puertoIdcaExitManager públicoTP4,trailactivation3.5/margin1.5,dynamicTPfalse; no cambio productivo. Costes .09/0bps,.09/5bps,.18/20bps,0/0sintético × pathsOHLC low_high/high_low; ventanas60/20/20 sin tuning. BTC/ETH y combinado. A0_REAL BLOQUEADO_DATOS; solicitud mínima privada solo al cierre, continuar público.
PUERTOS scripts/idca_replay_ports.ts lee AST de3funciones puras Engine(finiteOrNaN/buildMarketScoreInputFromCandles/evaluateEntryMarketScoreQuality) y claseIdcaExitManager fuente real verificada GitBlob contra manifiesto64. VM sin imports deEngine/DB/scheduler/clientes; SmartLayer real. Clase transforma async/await a síncrono sobre proveedorcontextunknown usado solo con dynamicTPfalse, reloj determinista. Guard efectivo fetch/http/https/net, no efectos externos. BE auto del fallbackEngine NO reproducido, contratoBE ya armado sí posible; cubrir límites en entrega, no corregir runtime. Inputs costeavg se refrescan después de compras en puerto, no certifica lifecyclelive completo.
SEÑALES scripts/idca_signal_replay.ts: helpers originales extraídos a buildReplayFrames(pair,E,B) compartido BTC/ETH. Resolver real/Sliders defaults, rebotes reales y score de fuente actual vswiring legacy anterior. Import operativoEngine y DATABASE_URL ficticio eliminados; guardmain impide ejecutar al importar. CLI antiguo sigue siendo estudio ETH forward viejo NO usar como resultado P2 nuevo; falta mainP2 o invocación del runner de ciclos.
CICLOS scripts/idca_cycle_replay.ts: nuevo CycleReplayLedger DENTRO del simulador existente, no nuevo motor. Reserva, FIFO porfill, feesquote una vez, parciales/rechazados/unknown held, MTM abierto, DDcartera, stopgapadverso/prearmado, mercado siguiente evento, pathsOHLC hipotéticos, snapshot/replay porcursor+scope, límites USD/pair/module. replayCycles delega a ese libro; originales VARIANTS preservadas pero A2_deep confunde variables y NO usar en experimento. IMPORTANTE: main CLI ANTIGUO TODAVÍA NO REEMPLAZADO y sobrescribe REPLAY_CICLOS_RESULTADOS.json: NO ejecutar CLI hasta reemplazar main por runnerP2 con outputs nuevos.
GATES actuales: idcaReplayCausality.test.ts3testsRED originales (fixture abierta ajustada para no rebotar tras nextopen); idcaReplayPorts.test.ts8tests de fuente/clock/network/futureprefix/closeddata. Gate49534831428/source dee82045 falló collection0 por escapes de serialización, NO defecto financiero; pendiente preservar bruto. Fix378bf05 reemplaza LF/NUL en literales por String.fromCharCode(10/0); run378 consultar, aún no leído. Último46ad dispara11gates conjuntos, CONSULTARresultado antes de afirmarGREEN. No economía todavía.
NEXT_ACTION EXACTO:consultar run por head46ad y resolver ordinarios de11gates; ampliar gates adversariales requeridos orden7733290782 (feeszero/unknown, gapthroughstop, HL/LH, TP/BE/trailing, partial/reject/duplicate/FIFO, efectivo/reserva2pareslímites, aperturaenpérdida, futureperturb, hash/determinismo/reinicio). Typecheck específico offline scripts en runner (no generalniP1/B1 por rutina). Después REEMPLAZARmain ciclo por runnerP2 que use buildReplayFrames+CycleReplayLedger+manifest congelado+audit4fixtures, fuentes separadas USD, pares/commonclock; 6arms×4costes×2paths×BTC/ETH/combined, primer Bitstamp6000 y sensibilidad Kraken719 si muestras permiten. Reportar equity neta, realizados/no realizados, DDconabiertos, feespaidvsestimados, exposición/capitalinmovilizado/duración/MAE/MFE/turnover/entradasperdidas, concentraciónquitando1/3mejores, ventanas60/20/20 y regímenes descriptivos offline sin detector nuevo. No tuning tras ver resultados. Confluencia/canonicalTB solo donde contrato y datos permitennoreconstruir estados; sino cobertura explícita/gapsP3, no simular rutas inventadas. Persistir brutosgzip/SHA+exitcodes usando logs GitHub (sin artifacts/caches pagos). Actualizar BIT/CONT/CONV y publicar entrega completaIssue29. P3/P4 no iniciar.
LIMITACIÓN TÉCNICA transporte Windows:comandos exec largos se TRUNCAN alrededor8KB; mantener <7.5KB. Backslash doble en Python stringTS también perdió escapes: usar chr(10)/String.fromCharCode y evitar literales con escapes incrustados. Para código largo se armaron4Gitblobs temporales y concatenaron al archivo existente en46ad; no archivos locales. CredencialGCM enmemoria soloenvGH_TOKEN, jamás imprimir. GitAPI crear tree baseHEAD+commit padreHEAD+refs forceFalse; preserve todo.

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
# ESTADO VIGENTE — P1 PENDIENTE TANGO


## ESTADO VIGENTE P1 — VALIDACIÓN Y DOCUMENTACIÓN CERRADAS, PUBLICACIÓN FINAL

P1 IDCA — CONVERGENCIA, COBERTURA Y CONFIGURACIÓN EFECTIVA — PENDIENTE DE CERTIFICACIÓN TANGO.

Orden7729771519 ejecutada en integración, sin reapertura de P0/R6/B1. No equivale a IDCA integral terminado ni a permiso de producción. Runtime financiero certificado df67043c; baseP1448aca5f conservada. Migración103 sigue candidata/no aplicada en producción. #23/#27 no re-portados ni operaciones PR.

General válida49519873601 (source4dafd625): baselineDF7805/7725/45/35 → candidato7821/7763/42/16(total/pass/fail/pending). Counter(file+fullName+status) conserva multiplicidad:0ausentes,0regresiones,0nuevos skips,0archivos fallidos nuevos;26→24archivosfallidos. Cambios:19recuperadas de pending a PASS,3MC failed→PASS,16assertions nuevasPASS;38diferencias de estado y total+16. General SIGUE ROJA por42fallos y16pendientes heredados; nada se oculta/skippea/repara fuera de alcance.0unhandled en ambos. TS/build0ambos. Brutos gzip/SHA256/CRC/comparison en P1_REMOTE_RUNS/49519873601.

ÁmbitoP1109/109PASS en general:11exitInstructions+8SMART+44contexto+15TB+18effectiveEndpoint+5UIhealth+8entradasPatch. Gates reales SQL sin mockrepo ni skips, esquemas/migraciones auténticas necesarias, ciclos sintéticos. SMART código operativo intacto y sin unión aIDCA. MC08/10/24 sustentados en contrato visual24h original, separadoTTL72h decisión. Calidad distingueVWAP ausente de zona ausente.

49519378439 NO ejecutó jobs por2backspace en YAML; no fue comparación general, se corrigió serialización.49519873601 es la única pasada general ejecutada. Último focal49521068775/source4dccd2c:23/23+tsc/build0; además de HTTP real prueba hook real con sesión browser sintética/cache/SSR y assertions agregadas al mismo caso para resolvedor real usado en initial_entry/trailing_buy_entry/reentry enBTC/ETH. Sin salida de loopback ni mocks hook/repo/AuthV2; no certificación Auth/navegador/REAL. No repetir general tras estas assertions y textos puros: funciones productivas idénticas al snapshot general; hashes en final-protection-and-scope.json.

Solo6archivos productivos cambiados:3UIidca(componentEjecucion/card/helper)+páginaIDCA+fronteraPATCH+helperZod. Preservar JSONpartial/futuras, rechazar forma/slidersfuera0-100/cooldownfuera1-1440 y no inventar modoShadow. Config global y assets por par, no aislamiento de configuración por modo. Root fees guardables/readback contenido; preset no cambia venue; maker/defaultFeeMode preview, taker prioritario estimador; metadatauseReal no cambia ledger. Avanzadas claramente Solo visual/noactivo y sin éxito falso; smartAdjustment en diagnóstico/deshabilitado puesEngine fuerza false. Ningún capital, porcentaje, default, writer ni política modificados.

Revisión final167426ed:64/64blobs manifiesto protegido idénticos;109blobsDB incluidosSQL099–103 y shared/schema sin cambios; fuera de los2PATCHconfig las rutas son idénticas;91filas inventario históricas preservadas. Matriz existente parameter-semantic-inventory.md/json actualizada solo14grupos delta, con endpoints/evidencias/consumidor/estado y límites. Convergencia conserva índice/precedencia y referencias sin importar43commits.

TB15 caracteriza copia/reinicio/expiry/pending/idempotencia/pares. Búsqueda estática general solo encuentra definiciones serialize/restore, no consumidores productivos. Clave porpar, sin aislamientointrínseco modo/ruta/instancia. Telegram sí persiste(mode,pair)antispam; NO señal/presupuesto. CONVERGENCIA define delta posterior mínimo de conectar serialización existente a almacenamiento/intent/reserva con scope y reconciliación/expiry, sin implementarlo ni autorizar escritor/Engine/migración.

Manifest REPLAY_CAUSAL_MANIFEST_P1.json preparado y económicoNOejecutado/no listo para ejecución hasta inputs/procedencia.4fixtures públicas congeladas porSHA/blob;2SHAprimarios no igualan declaración antigua; no se reemplazaron originales ni se afirmó corrupción. Resolver semántica/cortevelascerradas antes de replay. A0histórico requiere código/configcronológica reales,no valores actuales reconstruidos. Datos privados NOaccedidos/verificados. Sin rentabilidad declarada ni Shadow económico.

NEXT_ACTION:publicar informe final enIssue29 y guardar permalink; luego revisión independienteTANGO. No iniciar paquete estratégico/entrada/salida/replay sin nueva orden. Sin VPS,producción,NAS,staging,ORIÓN,merge,deploy,órdenesreales ni recursos de pago nuevos. Solo workflow estándar público existente; sin caches/artifacts añadidos. No autenticación nueva ni prueba pesada local; worktrees/WIP ajenos preservados. Implementado,validado,commiteado y subido;NOdesplegado. Los estados EN CURSO inferiores son historia superada.

---
## HISTORIAL PRESERVADO
# ESTADO VIGENTE — P1 GENERAL EN CURSO


## P1 checkpoint vigente — general final en curso
Orden7729771519 leída y autorizada. CONTINUAR sin pedir otra autorización ni reauditar B1. FuncionalidadP1 estable en7443f33; general lanzado porfa4186d7925d2e762211c048ccc6b45de5e26483, RUN=49519378439. NO lanzar otro general mientras éste no termine. Dos roles baselineDF(df67043c) ycandidate, mismoNode22.16/PG18/1worker/overlayafterAllP0; referencias8f/3d preservadas. Candidato ejecuta búsqueda estática serializeState/restoreState en prod.

Resultados:49512722802:11/11instrucciones+8/8SMART activos reales PG desechable, RED MC08/10/24.49514082774:48/48GREEN contexto/UI,24h visual originalcb038630 separadoTTL72h ancla.49515389917:HTTP13con2RED reales(pérdida clavesJSON yarray200). Corregidos soloPATCH conserver/routes/idcaConfigPatch.ts, no repo/writers/Engine/schema/SQL. MergeJSONrecursivo preserva desconocidas/nullresetexplícito;4sliders0-100/feesnonneg/modos3/cooldown1-1440yaUI.49517205000:22/22GREEN.49518560490:23/23GREEN+tsc/build0(hookreal→HTTP→PG→resolver/cache/SSR). Driver sesión browser puramente sintética en memoria; salidas externas bloqueadas; no mocks hook/AuthV2/repo. No certificaAuth ni navegador real.

UI Ejecucion:fee readback dependecontenido,noid; spreadstoredFees conserva futuras. Avanzadas son preview(no botónsaveavanzado renderizado), callbackfakeéxito eliminado. SmartAdjustment dos switches páginaIDCA deshabilitados y texto diagnóstico/noactivo puesEngine5343/5382/5457 fuerza false; valorpersistido conservado. Ningún default/porcentaje/capital/estrategia activado.

TB15/15assertsPASS49514832090 peroRUNfalló por parseHTTP de otra suite; no llamarlo GREENglobal.3nuevos casos en canonicaltest caracterizan copia profunda/módulo nuevo/pendingTrigger/idempotencia/pares/rutamismaClave. Motor sin cambios. General debe confirmar15y buscarconsumidoresprod. Clave actual solo par, no prueba modo/ruta/instancia; TelegramDBantispam no restaura señal. P1 solo caracteriza ypropone conexión posterior, NO persistencia real ni Engine.

cf3daaba preparó índiceprecedencia CONVERGENCIA y REPLAY_CAUSAL_MANIFEST_P1.json enAUDITORIAS/NEXA_INTEGRAL_2026-11-27.4fixturespúblicas tienenblob/bytesSHA;primariasNOcoincidenSHAdeclarado antiguo,tampocoJSON.stringify entero. Preservadosoriginales; semántica/procedencia pendienteantesreplay,no afirmar corrupción. Nada privado accedido ni economía ejecutada,A0histórico no reconstruido.

8c666f62 preservóbrutos+checksumsP1_REMOTE_RUNS/(49514082774,49514832090,49515389917,49515928190,49516427700,49517205000,49517806206). protected-checkpoint.json verifica64/64blobsB1 y5SQL099–103idénticos.49518560490últimoGREEN aún debe preservarse(no archivado):descargar joblogs enmemoria, extraerJSONcat,num23PASS, gzip+sha. PrimerRED49512722802 enB1_REMOTE_RUNS. Intermedios:495148parseharness,49515913PASSperoTSfail,49516416/17fixturecooldownnombreerróneo(correctocooldownMinutesBetweenBuys),49517822/23faltasesiónSSR; todo corregido sin suavizarasserts.

NEXT_ACTION:esperarRUNgeneralarriba;decodificarB1_REPORT_BEGIN/REPORT/END porrolesbaselineDF/candidate,gzipCRC+SHA,compararCounter(relativepath+fullName+status)conmultiplicidad y failedfiles/nuevosfailed/skips/ausentes/unhandled. Preservar brutos remotos. Extraer gatesP1:11/8/44helpers/15TB/18endpoint/5UIhealth+8entradasPatch. General histórica roja esperable. Después actualizar SOLOdeltas parameter-semantic-inventory.md/json EXISTENTES(aúnnoactualizadosP1):14grupos, control→PATCH/GET→persistido→consumidor→effective→UI; ámbito globalmodos/assetporpar compartido, feesestimadasnoejecutadas,flagdiagnóstico. Documentar deltaTB futuro ySHAmanifest. Verificar diff+huellasfinales,actualizarBIT/CONT yentregacompleta#29. P1NOterminadohastaesto. No volverportar#23/#27 ni43docs. SinVPS/NAS/staging/prod/ORIÓN/merge/deploy/órdenesreales. GitHubremoto autorizado víaGCM+ghGH_TOKEN enproceso, jamásexponer token. C: noheavytests. No nuevo workflow. No finalestratégico ni activación.

---
## HISTORIAL CONSERVADO
# ESTADO VIGENTE — P1 EN EJECUCIÓN


## P1 EN CURSO — checkpoint cobertura y RED (orden7729771519)

Orden vigente leída completa: https://github.com/luisdepargabitcon/Kraken-Autotrade/issues/29#issuecomment-7729771519 . Autorización P1 del propietario recibida; NO esperar otra autorización para terminar este paquete. Rama integración, base protegida448aca5f, B1df67043c/P0/R6 y SQL099–103 congelados. Nada de código protegido, estrategia económica, ORIÓN o entornos reales.

Implementado y publicado:5df84233(test helper p1IsolatedPostgres.ts + dos suites SQL),bed7c3a7(workflow existente selecciona SOLO3suites P1 y check/build; prueba SMART fail-closed con ALTER TABLE temporal real, no mock). El helper usa embedded PG18 propio, URL sintética ANTES de importar db, applyIdcaSchema auténtico y052, quiescencia antes de stop. Ciclo fixture creado legítimamente, beforeEach aislado; en getInstructionsByCycle primer histórico se cancela para respetar índice033 único activo. Nombres/assertions11originales conservados;8SMART activos, estado limpiado por caso en DB desechable.

Run49512722802 job152431371133:60total/57PASS/3FAIL/0pending. **11/11 instrucciones y8/8 SMART PASS.** Solo MC08/MC10/MC24 fallan: RED real del helper protegido aún sin corregir. Brutos comprimidos+SHA bajo B1_REMOTE_RUNS/49512722802/. Workflow B1 existente ahora gates P1, no repetir125B1; general no ejecutado aún. Selección P1 futura debe ampliarse por impacto.

NEXT_ACTION: resolver contrato de presentación MC08/10/24 con historia/call sites antes del GREEN. Helper getReferencePriceState usa72h; tests24h; card compacta dice Ref.antigua cuando recently_changed(incoherente); panel detallado avisa stale >72h aparte. NO modificar ancla/engine ni elegir24solo por tests. Historia helper: cdfdf069 cambió a24 y etiqueta faltaVWAP pero d88f252 revirtió ese cambio junto con brandingTelegram; investigar contrato, no reintroducir a ciegas. MC24 distinguir hasVwapfalse(faltaVWAP) de zona ausente con ancla válida; prioridad/calidadATRP. Añadir reloj determinista/fronteras/ausencias.

Después P1 sigue pendiente: E2E real de config/PATCH/effective/UI y trazabilidad por grupo. idcaEffectiveConfigEndpoint.test.ts actual solo SIMULA función endpoint, sus10PASS NO son HTTP real. Rutas125/224 aceptan req.body sin validación explícita; cambios permitidos solo lectura/presentación y validación no económica, sin tocar repo protegido. EjecucionTab fees sí persisten, handleSave avanzado es visual: deshabilitar guardado engañoso sin borrar controles ni activar TWAP/child/adaptive. Trailing caracterizar serializeState/restoreState actual, pares/modos/rutas/instancias/expiry/pending; no modificar gestor niEngine, solo proponer delta posterior si falta cableado. Preparar manifest de replay reutilizando scripts, no ejecutar estudio económico.

Validación final pendiente: focales por impacto+tsc/build, comparación GENERAL UNA VEZ estabilizado contra df67043c ya validado(7805/7725/45/35,26filesfailed), sin nuevos failed/skips/ausentes. Workflow general conserva misma infraestructura/afterAllP0; usar [general][candidate-only] al cambiar workflow para no repetir baselines. Preservar evidencias/checksums, verificar hashes protegidos y publicar entrega completa. No declarar P1 finalizado en este checkpoint.

---
## HISTORIAL CONSERVADO
# ESTADO VIGENTE — B1 CERTIFICADO / INVENTARIO IDCA INTEGRAL


## 2026-12-15 — B1 CERTIFICADO EN CANDIDATO; inventario y plan IDCA integral

**B1-CIERRE CONTRACTUAL CERTIFICADO EN CANDIDATO, dentro del alcance y escenarios probados — NO APROBADO PARA PRODUCCIÓN.**

Orden TANGO leída íntegramente: https://github.com/luisdepargabitcon/Kraken-Autotrade/issues/29#issuecomment-7727605771
Runtime B1 certificado df67043c9696ea5cff12d36a316ac81b862889d9; HEAD protegido bfc707c1eada42b36de2e6122be62bba1c365705. A–D cerrados. P0/R6 ya certificado por TANGO7568189483, runtime3d791b60 y HEAD43802389, conservado sin reapertura. 099–102 intactas;103 sigue candidata, no aplicada a producción. No se declara certificación global ni autorización operativa.

Inventario y propuesta publicados: https://github.com/luisdepargabitcon/Kraken-Autotrade/issues/29#issuecomment-7727982651
Copia persistente vigente: AUDITORIAS/TANGO_7457906744/CONVERGENCIA.md.

Hallazgos de convergencia anclados a bfc707c1: PR23 draft abierto, integración+147/origen4exclusivos(3docs y2dc33cf4 UI, ya portado con entradasPatch8/8); PR27 draft abierto,+169/1 pero funcionalidad de trazabilidad ya incorporada, cuatro blobs idénticos y tres ampliados; candidata43802389 ancestro+76/0; lote4-exits ancestro+919/0; main+356/43(documentación exclusiva); referencia75028b52+356/44, no44mejoras runtime pendientes. No se cambió estado/base de PR alguno. ORIÓN25/28 solo inventario de metadatos, fuera de alcance funcional.

Entradas V2/confluencia, Trailing Buy VWAP/L1, escaleras ATRP, BE/TP/trailing ATR, híbridos, indicadores y panel ya tienen código: no rehacer. Falta cerrar conexión/evidencia de estado/reinicio/aislamiento, configuración efectiva, optimización económica y campaña integral Shadow. SMART EXIT general no equivale a política integrada en IDCA. ExecutionManager ya define cuatro modalidades, pero el guardado avanzado de EjecucionTab es visual/no mutación backend propia; fees sí persisten. No habilitar modalidades.

Deuda de promoción: general aceptado45failed/26archivos(9sin aserciones)/35pendientes; aquí solo se clasificó, no corrigió ni reejecutó. IDCAhelpers3fallos e instrucciones11skipped; SMART EXIT StateManager8skipped(no8PASS). SPOT24/GRID7/Telegram9/AMA1/FISCO1 son grupos de triage separados: no reabrir B1 ni dar general verde. Replays públicos de señales y ciclos proxy existen y son NO CONCLUYENTES; falta validación causal integral con copia privada autorizada y fuera de muestra, sin afirmar acceso actual ni rentabilidad.

Secuencia propuesta:1convergencia/certificados;2cobertura y verdad de parámetros;3baseline/dataset y replay reutilizable;4entrada inicial/Trailing Buy con salida/capital/safety fijos;5salidas existentes y variantes/SMART EXIT versionadas;6combinación y Shadow aislado;7cierre candidato integral ante TANGO. Orden de esquema futuro:095→096→098→099→100→101→102;103 con precondiciones de intents/trades. No ejecutar migraciones/runner ni rollback destructivo.

**NEXT_ACTION vigente: esperar revisión TANGO de este inventario y orden específica del propietario para el siguiente paquete.** Esta fase documental está terminada; IDCA integral no. Nada de implementación, activación, merge, rebase, VPS/NAS/staging/producción, órdenes/datos/DB reales, ORIÓN o despliegue. Ninguna batería/build/replay/Shadow nueva. Reutilizadas certificaciones y JSON existentes; no otra auditoría certificada. S7 y antiguos NEXT_ACTION se conservan solo como historia, no órdenes vigentes.

---

## HISTORIAL ÍNTEGRO — estados y NEXT_ACTION anteriores superados

# ESTADO VIGENTE — ENTREGA B1-CIERRE CONTRACTUAL FINAL

**B1-CIERRE CONTRACTUAL SUBSANADO — PENDIENTE DE CERTIFICACIÓN TANGO.**

- Rama: integration/idca-p0-r6-20261210.
- Runtime congelado/validado: df67043c9696ea5cff12d36a316ac81b862889d9.
- Informe oficial: https://github.com/luisdepargabitcon/Kraken-Autotrade/issues/29#issuecomment-7721207550
- Run final49444311110: focal125/125exit0; TypeScript0/build0; general7805/7725/45/35,0Unhandled,P0completo99/99. Baselines equivalentes49443765763:8f7756/7676/45/35 y3d7670/7590/45/35, ambosTypeScript/build0 y0Unhandled. Comparador0regresiones/0nuevos pending/0ausentes/0nuevas suites vacías frente a ambas referencias.
- Limitación explícita: generalFAIL por45aserciones históricas y9suites vacías compartidas;35pendientes preexistentes. NOafirmar suite general verde ni producción certificada.
- Evidencia bitexacta y SHA256: B1_REMOTE_RUNS/49444311110/{final-manifest.json,comparison.json,candidate.json.gz,candidate.log.gz,focal.log.gz,contractual.json.gz,previous-b1.json.gz,diagnostic.json.gz,adjacent.json.gz}; referencias49443765763. Protección P0: p0-protection-final-manifest.json (64blobs idénticos y SHA fuera del afterAll).
- Código implementado, validado, comprometido y publicado; NOmerge, NOdespliegue, NOactivación REAL.

## NEXT_ACTION vigente

Esperar certificación independiente TANGO sobre esta entrega y su evidencia. No repetir baterías aceptadas sin cambios, no ampliar alcance ni promover/deplegar. Todas las prohibiciones originales siguen vigentes. Los NEXT_ACTION del historial inferior están **subsanados o supersedidos**, no son tareas pendientes.

---

## Historial íntegro de checkpoints anteriores (conservado)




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


## CHECKPOINT ffa08319 — apartado 3 COMPLETO y publicado
Ventas corregidas: coste proporcional sobre fila bloqueada (52.50/157.50 verificado), totalCostBasisUsd histórico jamás decrementado ni zeroed, cierre no elimina no-vendido, orden atómica fill+orden+ciclo, fallback absoluto eliminado. 25/25 + 91/91 verdes, tsc limpio.
Limpieza portátil: 0.5GB→5.84GB+ recuperados (npm-cache, gradle, windows-update-download, temp, pip). Escaneo de grandes consumidores en curso para más.

## SIGUIENTE — apartado 4 EN CURSO (adopción compras)
Ubicación: IdcaLiveAtomicApply.ts computeBuyApplication ~L225-238. La adopción externa actual solo verifica cobertura de CANTIDAD (coverByMax/coverBySum). Exigido: verificar también orderId/fillIds/exchange+cuenta/par/ciclo/intent/side/estado ejecución/qty bruta+neta/price/capital/fees/coste.
Diseño corrección: dentro del bloque de adopción, además de cobertura de cantidad, verificar coherencia de los covering rows: side='buy', pair del ciclo, precio medio ponderado de filas vs e.averagePrice (tol rel 1e-6 o abs), coste: suma net_value_usd ≈ cumulativeFilledQty*averagePrice + fees esperado (tol), gross_base/net_base coherentes. Mismatch → throw IDCA_ADOPTION_EVIDENCE_MISMATCH fail-closed (nunca adoptar evidencia contradictoria). Reproducir antes: mismas cantidades con precio/coste/fees diferentes NO deben adoptarse.
Fills parciales mixtos motor/reconciliador: añadir procedencia durable de escritor — migración CANDIDATA nueva (db/candidate-migrations/100_idca_order_writer_provenance.sql, NUNCA en db/migrations): columna accounting_writer en institutional_dca_orders + incluir en harness PGlite (helpers/idcaPgliteDb.ts y los CREATE TABLE de los tests ricos). El escritor unificado del motor la marca; la adopción la usa para interpretación exacta (cumulative vs delta) en vez de ambigüedad max/sum.
Después: apartado 5 ledger E2E recorrido real completo, 6 phantom fill-level, 7 incertidumbre consumidores, 8 validación integral (justificar diff 49 passed), 9 docs.
Limpieza: continuar con node_modules obsoletos/duplicados si los hay y artefactos dist regenerables SOLO de entornos claramente obsoletos — nunca repos activos.


## 2026-12-08 — Orden integral definitiva: apartados 2-6 ejecutados (HEAD 0aa711dc)

### Apartado 2 — limpieza portátil
- Antes: ~0.5 GB libres (disco al 100%). Después: **5.83 GB**.
- Eliminado: temporales Windows/usuario, cachés npm/Gradle/pip, residuos PGlite de pruebas, cachés codex/tooling.
- BLOQUEO real: `C:\Windows\SoftwareDistribution\Download` (9.2 GB) — acceso denegado sin elevación de administrador. cleanmgr/DISM también requieren admin. Objetivo 30-50 GB NO alcanzable sin credenciales de administrador.
- No eliminado por seguridad: .android/AVD (5.2 GB), Android SDK (9.9 GB), .codeium/.windsurf (IDE activo), Windows\Installer, node_modules, cualquier archivo personal/repo/evidencia.

### Apartado 3 — ventas (sesión previa, ffa08319): COMPLETO
### Apartado 4 — adopción compras + fills mixtos: COMPLETO (30452d0b, 033a7c2d)
- Adopción verificada: lado/estado/precio ponderado/neto/bruto — misma cantidad con precio/neto/fees distintos → IDCA_ADOPTION_EVIDENCE_MISMATCH.
- Migración candidata 100: fill_ids_json + accounting_writer. Repo estampa escritor en inserciones unificadas.
- Fills mixtos motor+reconciliador RESUELTOS: residual exacto por sustracción (nunca proporcional), sin reconciliación manual; sin procedencia o contradictorio → fallo cerrado.
### Apartado 6 — unicidad por fill (0aa711dc)
- fill ids globalmente únicos cross-ciclo/writer; locks consultivos ordenados; mismo fill con distinto order id rechazado.
- REGRESIÓN encontrada: mock puerto TangoIntegration obsoleto desde ffa08319 — corregido, E2E reconcileIntent 13/13.
### Apartados 5/7
- Recorrido E2E reconcileIntent→Drizzle→atomic→ledger verde (idcaP0TangoIntegration 13/13) — incluye fees/uncertain/replay.
- Pendiente de veredicto final: validación de suite completa en curso; propagación de incertidumbre a consumidores (gates existentes verificados previamente).
### Validación final en curso sobre 0aa711dc: suite IDCA completa (maxWorkers=2).


## CONTINUACIÓN EXACTA — leer primero (2026-12-08, HEAD 43d35cd7)

### Trabajo restante MUY acotado (no repetir lo ya hecho)
1. **Fixtures mock-port obsoletos (27 tests en ~4 archivos)**: desde ffa08319 (apartado 3) el contrato exige
   `applySellFillDelta`/`applyBuyFillDelta` en el puerto contable; los mocks de estos archivos aún usan la vía
   absoluta eliminada. Fallo típico: `out[0].state` undefined porque reconcileIntent lanza
   `IDCA_ACCOUNTING_PORT_MISSING_DELTA_WRITER`. NO son defectos de producción (el puerto real sí implementa el
   escritor delta; writers 32/32 e integración E2E 13/13 verdes). Archivo confirmado:
   `idcaSubmissionMatrixAndValidation.test.ts` (makeAccounting línea 27 — añadir applySellFillDelta fiel al
   repo: aplica patch + resta qtyDelta de totalQuantity, reduce capital proporcionalmente, inserta orderData en
   orders[]; actualizar expectativas createOrder→applySellFillDelta). Identificar los otros 3 archivos lanzando
   la suite y filtrando FAIL. Corrección ya validada como patrón en idcaP0TangoIntegration.test.ts (13/13).
2. **Validación final pendiente**: suite IDCA completa verde tras arreglar fixtures + suite general + baseline +
   build (tsc ya limpio, diff-check limpio). Entonces veredicto final.
3. **Limpieza portátil**: 5.83 GB libres. Los 9.2 GB de SoftwareDistribution requieren admin — pedir al usuario
   ejecutar como administrador: `cleanmgr /sagerun:1` o borrar `C:\Windows\SoftwareDistribution\Download\*`
   tras `net stop wuauserv`. Eso + hibernación desactivada acercaría al objetivo.

### Lo ya completado hoy (no repetir)
- Apartado 4 COMPLETO: adopción verificada (precio/neto/lado/estado), migración candidata 100 (fill_ids_json +
  accounting_writer), fills mixtos resueltos con residual exacto por sustracción. 32/32 writers verdes.
- Apartado 6 COMPLETO: unicidad durable por fill cross-writer con locks ordenados; phantom recovery estampa
  fill_ids_json; reproducciones verdes.
- Apartado 5: recorrido E2E reconcileIntent→Drizzle→atomic→ledger verde 13/13.
- Regresión TangoIntegration corregida (mock delta-writer).


## 2026-12-08 (sesión 2) — SUBSANACIÓN COMPLETADA — HEAD f65d0e0d

### Fixtures mock-port: TODOS corregidos (era la deuda pendiente)
- idcaSubmissionMatrixAndValidation 15/15, idcaLiveOrderReconciler 25/25 — mocks con aritmética fiel al repo
  (coste proporcional fila vigente, extinción por eps 1e-8, orderData atómico). Aserciones REFORZADAS
  (verifican no-llamada al escritor delta en rechazos, qtyDelta y side en aplicaciones), nunca debilitadas.
- idcaAtomicApplyPglite 36/36 e idcaRealPgConcurrency verde: harnesses aplican migración candidata 100 real.
- DEFECTO REAL de coherencia corregido: la vía legacy de ventas cerraba por flag meta.closePosition mientras el
  escritor atómico cierra por extinción física — unificado a extinción verificable (apartado 3 explícito).

### Apartado 5: recorrido completo REAL verificado (f65d0e0d)
- venue simulado → reconcileIntent → Drizzle → atomic → ledger → agregados: fee tardía +0.30 corrige PnL
  realizado en −0.30, un solo ajuste durable, replay no-op. Los agregados CAMBIAN, no solo existe la fila.

### Validación final (código definitivo)
- Suite IDCA: **520/520 tests, 42/42 archivos, 0 fallos** (maxWorkers=2, PGlite+PG embebido incluidos).
- tsc exit 0, build exit 0, git diff --check limpio.
- Suite general en ejecución al cierre de esta nota — resultado en el informe final.
- +11 tests IDCA vs baseline 509: adopción verificada (4), fills mixtos (3), unicidad fill (2), regresión
  ventas (2). Cero tests eliminados u omitidos (diff test files: +314/−14 líneas, solo adiciones y fixtures).

### Estado apartados orden integral
2 limpieza: 5.6-5.8 GB libres, techo de permisos (9.2 GB requieren admin) | 3 ventas: COMPLETO |
4 adopción/mixtos: COMPLETO | 5 ledger E2E: COMPLETO | 6 phantom/fills: COMPLETO |
7 incertidumbre: gates verificados (solo exposición, nunca salidas) | 8 validación: en curso | 9 docs: este archivo.


## 2026-12-08 (cierre) — VALIDACIÓN FINAL COMPLETA
- Suite general definitiva con log completo: 7.519/43/36 en 461 archivos (24 fallidos).
- Los 24 archivos fallidos son byte-idénticos al baseline documentado (diff vacío) — cero fallos no-baseline.
- Cobertura 7060→7519 justificada: ejecuciones baseline eran solo-server; la final incluye proyecto client.
- Entrega consolidada: ENTREGA-FINAL-TANGO.md. Veredicto A emitido. FIN DE ORDEN TANGO.

## 2026-12-08 (sesión 3) — CIERRE TRES BLOQUEANTES contraauditoría 7521061075 (EN CURSO)
Orden: resolver SOLO (1) verificación monetaria adopción compras, (2) separación registrado/pendiente/aplicado ledger,
(3) unicidad fills en TODOS los escritores + consumidores incertidumbre S5. Base: e3aae7e7. Contraauditoría guardada en
counteraudit-7521061075.md. Análisis completado:
- B1: adopción verifica side/estado/precio/neto pero NO gross/fees USD → añadir verificación monetaria estricta,
  repro: fee quote 0.25 vs 0.75 mismo qty/precio/neto debe fallar cerrado.
- B2: feeRevision ignora retorno de recordAccountingAdjustmentInTx y avanza marcadores aunque pending → evidencia
  determinista sin seq, duplicate applied=true si confirmed, marcadores solo si applied, test pendiente→confirmado→replay.
  confirmAdjustmentConversion debe rebloquear fila FOR UPDATE.
- B3: repo writers sin guard por fill ni fill_ids_json; engine usa agregados sin trade ids; RevolutXService sí lee
  fillsArr pero los descarta → extender OrderResult.fillIds, propagar, guard+stamp en writers, test PG real cross-writer.

## 2026-12-08 (sesión 3, cierre por límite de contexto) — BLOQUEANTES 1-2 COMPLETOS, B3 PARCIAL
VALIDADO Y VERDE: B1 verificación monetaria adopción (gross/fees USD por interpretación de cobertura + anti-ambigüedad
max/sum, fallo cerrado sin evidencia monetaria); B2 separación observada/registrada/pendiente/aplicada COMPLETA:
evidence ids deterministas con delta, duplicado-confirmado reporta applied:true, marcadores SOLO avanzan con ajuste
aplicado, pendingFeeAdjustmentIds durable en meta, confirmAdjustmentConversion revalida FOR UPDATE. Test real
pendiente→confirmado→replay exacto VERDE en idcaAtomicApplyPglite (37/37 con el nuevo). Writers 32/32. TangoIntegration verde.
tsc exit 0. CounterauditFixes 24/25 — QUEDA 1 fixture (test 'replay idéntico de venta'): 3 writes negativos sell sin
orderData en fixtures → el error esperado (FILL_CONFLICT) queda enmascarado por ORDER_ROW_REQUIRED; corrección: añadir
orderData sellOrderData a los 3 writes restantes (líneas con 'ex-sell-' sin orderData). NO es defecto de producción.
B3 PARCIAL — estado exacto: guard compartido por fill implementado en repo writers (mismo ámbito/locks que atomic/phantom)
+ stamping fill_ids_json + orderData OBLIGATORIO en live (todos los callers de producción ya lo pasan — verificado).
PENDIENTE para cerrar B3: (1) propagación engine de newlyAppliedFillIds — REVERTIDA por inconsistencia de scope, rehacer
declarando venueFillIds en scope correcto por función (executeRealBuyWithGuard ya devuelve fillIds: outcome.newlyAppliedFillIds
en interface BuyExecutionResult — eso sí queda); (2) propagar fillIds en sell port IdcaLiveAccounting; (3) hacer
fillIds OBLIGATORIO en live una vez propagado todo (requireLiveFillIds ya tiene el throw comentado en git diff);
(4) test PG real motor vs phantom mismo fill distinto orderId; (5) reejecutar suite IDCA completa + general.
S5 consumidores incertidumbre: pendiente de verificación final. Entrega anterior e3aae7e7 sigue siendo la última completa validada.

## 2026-12-08 — Ejecución parcial ChatGPT (orden 7527495272): B1 reproducido; entorno de build no disponible

**Veredicto B — P0 INCOMPLETO.** SHA funcional intacto `096f01b228ecbbdc8022a3aebaae1500a3922df7`. Se leyeron AGENTS, BITACORA (secciones pertinentes), este checkpoint y comentarios 7527495272, 7521061075, 7517660594. Rama/SHA identical 0/0 al inicio. No se repitió la auditoría general.

### Evidencia de ejecución y limitación del entorno
- Conector GitHub: lectura y escritura disponibles. No equivale a checkout ejecutable.
- En un contenedor aislado sin credenciales de exchange: `GIT_TERMINAL_PROMPT=0 timeout 12 git ls-remote https://github.com/luisdepargabitcon/Kraken-Autotrade.git refs/heads/candidate/idca-accounting-p0-20261207` → exit 128, `Could not resolve host: github.com`.
- Node v22.16.0 y npm 10.9.2 disponibles; no hay checkout, Vitest ni PostgreSQL/Docker local detectados. La resolución de registry.npmjs.org tampoco devolvió IP. Los dos workflows existentes son AMA, no una suite IDCA candidata. No se creó workflow ni se disparó ningún deploy.
- Sí se ejecutó el tramo puro de adopción de computeBuyApplication, extraído directamente del fichero del SHA funcional y convertido a JS eliminando únicamente anotaciones TypeScript y añadiendo un throw fuera de la rama extraída. Esto NO ejecuta Drizzle, Vitest ni PostgreSQL.
- No se publican modificaciones ejecutables sin verificar regresión integral. El presente checkpoint es documental. Los cambios de código siguientes son propuestas no aplicadas, para retomar sin perder evidencia.

### B1 — reproducciones negativas nuevas, ejecutadas
Ciclo activo qty 0.49, acumulado venue qty 0.5, net 0.49, precio 100, gross USD 50, fees USD 0.75, fee de coste 0.75. Fila base: exchange_order_id=test, side=buy, execution_status=filled, price=100, executed_quantity=0.5, net_base_qty=0.49, gross_value_usd=50, fees_usd=0.75, net_value_usd=50.75. previousAppliedQty=0. Reproducciones con el código original:
- fees 0.25, net_value 50.25 → rechaza (control anterior correcto).
- net_value 999 con demás valores iguales → **externallyConsumed=true** (incorrecto).
- Dos filas: primera qty .5/net .49/gross 49.5/fees .1/net_value 49.6; segunda qty .2/net .2/gross 50/fees .75/net_value 50.75 → **externallyConsumed=true** (incorrecto: máximos de filas distintas).
- net_value ausente, fees no finita (venue fees=0), dos filas acumuladas iguales, fee de coste distinta del net_value, net_base_qty ausente (venue net=.5) → también aceptados por la rama original en las pruebas aisladas.
La rama actual usa num() que convierte datos no finitos a cero y no comprueba net_value_usd. En la creación de órdenes canónicas, net_value_usd = grossValue + costBasisFeeUsd (líneas 429–432); no es gross + fees totales necesariamente.

### Propuesta B1 focalizada — probada de forma aislada, NO aplicada
Sustituir en computeBuyApplication las líneas del comentario Quantity-weighted price reconstruction hasta justo antes de return externallyConsumed por el siguiente bloque. Mantener el bad() y los controles anteriores. La propuesta requiere completar evidencia net_base_qty de fixtures legítimos, por ejemplo el positivo motor en idcaP0AccountingWriters.test.ts L599–605 (y usar los mismos IDs auténticos del fixture en motor/reconciler; ahora aparecen fill-ox1 vs fb1). No fabricar evidencia de registros legacy. Revisar además granularidad/identidad y casos mixed residual ya exigidos: el residual de coste L373 resta xFeesUsd, debe derivar coste de adquisición de xNetValueUsd − xGrossUsd con evidencia finita, no asumir todos los fees en quote. Este tramo mixed NO está corregido por la propuesta.

```ts
      // Select one coherent cumulative snapshot, or the exact delta rows.
      if (coverByMax && coverBySum && rows.length > 1) {
        bad(`ambiguous coverage: max and sum interpretations both match with ${rows.length} rows`);
      }
      const strict = (v: unknown): number => {
        if ((typeof v !== "number" && typeof v !== "string") ||
            (typeof v === "string" && !v.trim())) bad("missing numeric evidence");
        const n = Number(v);
        if (!Number.isFinite(n)) bad("non-finite numeric evidence");
        return n;
      };
      const qOf = (o: any) => strict(o?.executed_quantity ?? o?.executedQuantity ?? o?.quantity);
      const selected = coverBySum ? rows : rows.filter(o => Math.abs(qOf(o) - e.cumulativeFilledQty) <= tolQ);
      if (selected.length === 0 || (!coverBySum && selected.length !== 1)) bad("ambiguous covering snapshot");
      let q = 0, weighted = 0, net = 0, gross = 0, fees = 0, cost = 0;
      for (const o of selected) {
        const oq = qOf(o);
        const price = strict(o?.avg_fill_price ?? o?.avgFillPrice ?? o?.price);
        const onet = strict(o?.net_base_qty ?? o?.netBaseQty);
        const ogross = strict(o?.gross_value_usd ?? o?.grossValueUsd);
        const ofees = strict(o?.fees_usd ?? o?.feesUsd);
        const ocost = strict(o?.net_value_usd ?? o?.netValueUsd);
        if (oq <= 0 || price <= 0 || onet < 0 || onet > oq + tolQ || ogross < 0 || ocost < 0) bad("invalid covering row");
        q += oq; weighted += oq * price; net += onet; gross += ogross; fees += ofees; cost += ocost;
      }
      const targetQty = strict(e.cumulativeFilledQty);
      const targetNet = strict(e.cumulativeNetFilledQty);
      const targetPrice = strict(e.averagePrice);
      const targetGross = strict(e.cumulativeGrossValueUsd);
      const targetFees = strict(e.cumulativeFeesUsd);
      const targetCostFee = strict(e.cumulativeCostBasisFeeUsd);
      const targetCost = targetGross + targetCostFee;
      if (targetCostFee < 0 || targetNet < 0 || targetNet > targetQty + tolQ || !Number.isFinite(targetCost)) bad("invalid cumulative evidence");
      if (Math.abs(q - targetQty) > tolQ ||
          Math.abs(weighted / q - targetPrice) > Math.max(1e-8, targetPrice * 1e-4) ||
          Math.abs(net - targetNet) > Math.max(1e-8, targetNet * 1e-6) ||
          Math.abs(gross - targetGross) > Math.max(0.011, targetGross * 1e-6) ||
          Math.abs(fees - targetFees) > Math.max(0.011, Math.abs(targetFees) * 1e-6) ||
          Math.abs(cost - targetCost) > Math.max(0.011, targetCost * 1e-6)) {
        bad("covering snapshot does not match venue quantity/price/net/gross/fees/cost");
      }
```

Matriz ejecutada en la rama pura original vs propuesta (11 casos; 11/11 resultados esperados para la propuesta, NO suite del repo):

| Caso | Original | Propuesta |
|---|---|---|
| fee quote 0.25 vs 0.75 | rechazo | rechazo |
| net_value 999 | adopta | rechazo |
| máximos incoherentes | adopta | rechazo |
| quote+base coherente (fila base) | adopta | adopta |
| fee de coste 0, net_value 50 | adopta | adopta |
| fee de coste 0.1, net_value 50.1 | adopta | adopta |
| net_value null | adopta | rechazo |
| fees NaN, venue fees 0 | adopta | rechazo |
| dos filas iguales con cobertura max | adopta | rechazo |
| fee de coste 0.1 pero net_value 50.75 | adopta | rechazo |
| net_base_qty null, venue net .5 | adopta | rechazo |

Antes de aplicar la propuesta: trasladar estos casos a Vitest/PGlite; preservar controles positivos y comprobar precisión/tolerancias, provenance e identidad, mixed residual, cobertura y no-duplicación. No afirmar B1 completo por esta prueba aislada.

### Fixture CounterauditFixes — corrección preparada, NO aplicada
En el SHA leído, idcaCounterauditFixes.test.ts L400–423, dos invocaciones negativas ex-close-1 y ex-close-x siguen sin orderData; el checkpoint previo hablaba de tres. L392/396 ya contienen orderData, pero la primera declara qty 0.5 frente al delta 5, y la segunda utiliza id en vez de empty. El helper L333–337 fija gross/net 55 aunque qty cambie. Corrección:
- helper sellOrderData(cid, exId, qty="0.5", price="110"): price, quantity=qty, grossValueUsd/netValueUsd=(Number(qty)*Number(price)).toFixed(2), feesUsd="0"; conservar resto.
- Añadir fillIds: ["fill-"+evidence] en las invocaciones de venta con IDs de fixture; replay ex-close-1 debe conservar el mismo fill. En los dos negativos ex-close-1/ex-close-x, proporcionar también orderData:sellOrderData(id, correspondiente ID, "0.5").
- Exceso: sellOrderData(id,"ex-sell-excess","5","100"); ciclo vacío: sellOrderData(empty,"ex-sell-empty","0.5","100").
- Mantener literalmente las aserciones IDCA_FILL_CONFLICT, IDCA_ACCOUNTING_COST_BASIS_WRITE_FORBIDDEN, IDCA_SELL_EXCEEDS_INVENTORY y IDCA_SELL_WITHOUT_INVENTORY. Ejecutar 25/25 y revisar los demás fixtures al endurecer fillIds. No se ha ejecutado Vitest.

### B3 — mapa puntual adicional de rutas verificadas (NO implementado)
- IdcaEngine: L2950, 3938, 7005, 8382 writers de entry/safety/plus safety/recovery safety no pasan IDs. L6648+6676 y L8026+8051: plus/recovery inicial crean ciclo y orden por separado; revisar reachability efectiva LIVE y, si son alcanzables, integrar con writer/intent atómico, sin repetir orden. No basta añadir IDs a los cuatro callers unificados.
- IdcaLiveAccounting L6–16: ambos puertos omiten fillIds; BUY también omite orderData. L223–266: BUY llama applyBuyFillDelta sin orderData y después createOrder separado; conserva fallback updateCycle absoluto. Debe acreditarse si se alcanza desde live real; en caso afirmativo unificar orderData y delta en una sola tx y eliminar fallback inseguro. L104–118 SELL tiene orderData pero no fillIds.
- IdcaRepository L547–563: requireLiveFillIds no exige IDs; guard Promise<void> devuelve cast never. L738–758: orderData/evidence dependen del modo declarado antes de leer modo persistido; L779–785 replay de venta verifica cantidad pero no net proceeds ni conjunto de IDs. Corregir contrato de replay y modo efectivo bajo lock, junto con B3.
- Pruebas PG concurrentes cross-writer todavía no ejecutadas.

### B2/S5
B2: pendiente de ejecutar revisiones superpuestas, confirmación concurrente y mezcla de activos. L582/586 identifica por acumulado+delta calculado desde marcadores aplicados; si una revisión anterior sigue pendiente y llega otra, no se ha demostrado que ambas no puedan contabilizar un delta solapado. Ejemplo aritmético: 0.25 aplicado, 0.90 observado (delta .65), luego 1.00 observado (delta .75); si ambos ajustes se confirman independientemente suman 1.40 en vez del incremento .75. Esto es un escenario de riesgo, no prueba de DB ejecutada. L723 puede reemplazar lista de pendientes. Mantener pruebas verdes previas y resolver según orden.
S5: no confirmado. Falta seguir DTOs/lista/detalle/informes/estadística y probar gates de salida segura. No modificar UX.

### Matriz de aceptación actual
| Requisito | Estado |
|---|---|
| Fixture 25/25 | corrección preparada; sin ejecución |
| B1 adopción pura | 11 casos propuesta aislada correctos; no aplicada; mixed pendiente |
| B2 revisiones pendientes | no probado end-to-end en esta sesión |
| B3 todos writers / PG concurrente | mapa ampliado, implementación y pruebas pendientes |
| S5 | pendiente |
| IDCA completa / rutas / general vs baseline / tsc / build | no ejecutados en esta sesión |
| Publicación | checkpoint documental únicamente; SHA funcional intacto |

### Reanudación
Primero aplicar y validar fixture/B1 en checkout autorizado con dependencias y PostgreSQL desechable; luego B3, B2 y S5 según la orden 7527495272. Ejecutar gates finales, publicar evidencias, no aprobar ni desplegar. No se usaron VPS/NAS/staging/producción/DB operativa ni órdenes reales. No se tocó main, PR, UX/APK ni parámetros.


## 2026-12-08 — CASCADE comment-7527495272: B1+B2+B3+S5 COMPLETOS (HEAD 01b0f88b)

### Bloqueante 1 — verificación monetaria adopción: COMPLETO (ronda previa 096f01b2 + refinamiento)
- Adopción exige reconstrucción exacta gross/fees bajo la interpretación de cobertura; ambigüedad max/sum con varias filas → fallo cerrado; evidencia monetaria ausente → fallo cerrado (estructuralmente imposible: columnas NOT NULL).
- Matriz idcaAdoptionStrictMatrix 11/11 verde (caso fee quote 0.25 vs 0.75 rechazado).
- Corrección residual mixto: residCostFee deriva correctamente por sustracción.

### Bloqueante 2 — separación registrado/pendiente/aplicado: COMPLETO (096f01b2 + pruebas J/K esta ronda)
- Marcadores appliedFees/appliedCostBasisFeeUsd/appliedNetQty solo avanzan con ajuste APLICADO.
- Evidence ids con delta — replay exacto sin duplicados ni colisiones.
- Duplicado confirmado reporta applied:true (semántica exacta para avance de marcadores en replay).
- confirmAdjustmentConversion revalida bajo FOR UPDATE.
- NUEVO test J (PG real): revisiones solapadas acumulativas se aplican exactamente una vez; duplicado fuera de orden dedupe sin recontabilizar; contradictorio falla cerrado.
- NUEVO test K (PG real): 5 confirmaciones de conversión concurrentes — exactamente una aplica, el agregado se mueve una sola vez.

### Bloqueante 3 — unicidad de fills compartida por TODOS los escritores: COMPLETO (37a348a4)
- requireLiveFillIds endurecido: la exigencia se aplica dentro de la tx sobre el modo EFECTIVO persistido, no sobre opts declarados — un caller no puede declarar simulation sobre un ciclo live ni omitir la identidad de sus fills (IDCA_FILL_IDENTITY_REQUIRED).
- Eliminado el never-cast del guard helper.
- Sell replay contract endurecido: coherencia de net proceeds ratio y del conjunto de fill ids en replay; divergencia → IDCA_FILL_CONFLICT.
- Caminos iniciales plus/recovery unificados en createCycleWithInitialFill atómico (ciclo+orden+claim de fills en UNA tx).
- Puerto legacy de compras unificado: orderData viaja en la tx del escritor delta — el createOrder separado solo queda como fallback para mocks legacy.
- Manual buy pasa la evidencia de registro como id del fill sintético.
- Reconciler propaga newIds (fills exactos del delta) a ambos efectos buy/sell; puerto los traslada al writer.
- Verificado: atomicStore es siempre true en producción live (resolveStore fail-closed sin Drizzle) — los efectos legacy no son alcanzables en live real, pero quedan correctos y endurecidos.
- PRUEBAS PG REAL cross-writer (idcaP0RealPgWriters F/G/H/I): mismo fill con distinto orderId entre repo writer/atomic/phantom → exactamente uno gana, el resto IDCA_FILL_ID_SCOPE_CONFLICT; live sin fillIds falla cerrado; modo EFECTIVO manda sobre el declarado.
- idcaRealPgConcurrency 5/5 verdes (phantom concurrente, crash mid-tx, caps).

### S5 — consumidores de incertidumbre: COMPLETO
- AccountingCertainty extendido con structuralReasons/monetaryReasons/kind (structural|monetary|mixed|none) — distinción durable estructural vs exclusivamente monetaria en el contrato de lectura único (engine, API lista/detalle, informes, feeds FISCO/ORION).
- Clasificación por naturaleza real: execution_unverified/buy_without_positive_data → estructural; adjustment_*/fee_* → monetario.
- cycleAccountingFlag (lista) expone la misma distinción.
- exposureIncreaseBlockReason sigue bloqueando exposición con cualquier incertidumbre (conservador correcto); salidas reductoras preservadas.
- idcaS5UncertaintyConsumers 11/11 verdes incluido contrato de ruta detalle.

### Validación integral de esta ronda
- Suite IDCA completa: 549/549 tests, 44/44 archivos, 0 fallos (maxWorkers=3 — el portátil bajo carga paralela agota timeouts de PGlite/embebido a 5s; aislados o con workers limitados todo verde; los timeouts son infraestructura, no defectos).
- PG real embebido multiconexión: 11/11 (idcaP0RealPgWriters) + 5/5 (idcaRealPgConcurrency).
- tsc exit 0. Build exit 0. git diff --check limpio en código (solo whitespace en logs de evidencia histórica).
- Fixture test A actualizado al contrato B2 corregido (duplicados confirmados reportan applied) — invariante contable real reforzado (una fila, un efecto).
- Fixture idcaBuyRouteGuards actualizado al writer atómico de creación inicial — verificación reforzada con accountingWriter.

---

## RONDA SUBSANACIÓN FINAL TANGO (contraauditoría 7531516197) — EN CURSO

HEAD publicado: `fe367601` (+ commits previos `51a39f2a`, `f1880c66`). Rama: candidate/idca-accounting-p0-20261207.

### COMPLETADO Y VERIFICADO EN ESTA RONDA

1. **B3 PRIORIDAD (defecto determinista) — CORREGIDO** (`51a39f2a`): `submitAndReconcile` BUY usaba `deferBuyAccounting` → atomic no aplicaba → `newlyAppliedFillIds` devolvía `[]` → el motor entregaba lista vacía al writer unificado y el guard `IDCA_FILL_IDENTITY_REQUIRED` podía rechazar una compra venue válida. Corrección SIN quitar el guard: el outcome separa explícitamente `observedUnaccountedFillIds` (delta auténtico pendiente de contabilizar, calculado contra fills ya aplicados en meta) de `newlyAppliedFillIds` (solo lo que el atomic aplicó este paso). El motor reclama `observedUnaccountedFillIds`. tsc exit 0; reconciler+engine E2E 34/34 verdes.
2. **Stamping de adopción endurecido** (`51a39f2a`): ya no estampa mergedFillIds indiscriminadamente en filas NULL — reclama bajo locks compartidos con verificación de scope (`assertFillIdsUniqueInTx`), exige conjunto exacto en filas con ids preexistentes, discrepancia = evidencia contradictoria fail-closed.
3. **Replay BUY verificación exacta** (`f1880c66`): ya no compara solo cantidad — exige coste y conjunto exacto de fill ids; mismos importes con identidad distinta = `IDCA_FILL_CONFLICT` explícito.
4. **B2 supersede de revisiones acumulativas pendientes** (`f1880c66` + `fe367601`): reproducción negativa primero (test L fallaba: la pendiente NO quedaba superseded — el defecto existía), corrección en `recordAccountingAdjustmentInTx` (nueva revisión acumulativa del mismo order+asset supersede pendientes nunca aplicadas, con auto-exclusión de la propia evidencia), migración candidata 101 (`evidence_status 'superseded'`), y prueba positiva en PostgreSQL real multiconexión: 0.25→0.90 pendiente + llegada de 1.00 → incremento total exactamente 0.75, nunca 1.40; la superseded no puede confirmarse tardíamente; replay dedupe exacto. VERDE.
5. **ManualBuy evidencia separada** (`fe367601`): identidad sintética de registro con prefijo `manualreg:` (nunca colisiona con fills venue) y `evidenceKind` durable (`venue_verifiable_registration` vs `manual_registration_unverified`).

### COMPLETADO — PENDIENTE DE VALIDACIÓN FINAL

6. **S5 métricas**: el endpoint de métricas agregadas ya no incluye PnL de ciclos con `reconciliation_status` incierto aunque sea aritméticamente calculable.

### PENDIENTE EXACTO (NO COMPLETADO — NO DECLARAR APROBADO)

- Validación integral de la ronda: suite IDCA completa + suite general + build sobre el HEAD definitivo.
- Tests de consumidores GET lista/detalle/informes/score con evidencia incierta sembrada (el gate de métricas está implementado; los tests endpoint-a-endpoint completos quedan por añadir).
- Test de colisión cross-cycle explícito y mixed f1/f2 exacto con exclusión negativa en PG real (el stamping endurecido cubre scope; las reproducciones dedicadas quedan por completar).
- E2E completo submitAndReconcile→engine→repo→reconciliación posterior como test dedicado de recorrido (las piezas están verificadas por separado: reconciler+engine 34/34, writers PG real).
- Informe consolidado final de la ronda y matriz de aceptación.

### Prohibiciones cumplidas: sin VPS/NAS/staging/producción/DB operativa/órdenes reales/main/merge/deploy/cambios de PR/estrategia/UX/APK.


---

## RONDA 3 — PAQUETE CHATGPT P0 APLICADO Y VALIDADO (HEAD tras commit local)

### Completado esta ronda
- Paquete `CHATGPT-P0-IMPLEMENTACION` aplicado limpio (preflight exacto: 102 grupos, 14 modificados, 5 nuevos) — commit `0f34fbc0`.
- Migración candidata 102: escala monetaria de filas de orden ampliada — requisito físico para la verificación exacta de costes (fees 0.225 no cabían en numeric(20,2)).
- Incompatibilidades concretas corregidas: fixtures mixtos/recovery/rebates actualizados al contrato endurecido; errata fixture ChatGPT (clave fillIds duplicada que excluía el archivo completo del transform).
- E2E único exigido escrito: `idcaP0BuyPathE2E.test.ts` — submitAndReconcile→motor→repo writer atómico→reconciliación posterior→terminal→replay con parciales, fees quote/base, restart, evidencia incompleta (2/2 verdes). Descubrimiento clave: submitAndReconcile siempre difiere en compras; el writer repo realiza la contabilidad inicial con delta auténtico observado.
- S5 HTTP endurecido: GET /performance real excluye ciclo cerrado incierto con PnL calculable de la curva definitiva y lo expone en uncertainCycleIds.

### Validación integral de la ronda
| Verificación | Resultado |
|---|---|
| Suite IDCA completa | 569/569 tests, 0 fallos (dos corridas) |
| counterauditFixes + E2E (post-fixture-fix) | 27/27 verdes, tsc exit 0 |
| PG real embebido multiconexión | verde (compuertas README: 41/41 + 32/32 + 13/13) |
| Suite general | 7648 total / 45 failed — archivos fallidos byte-idénticos al baseline EXCEPTO idcaP0BuyPathE2E.test.ts (fallo a nivel de archivo sin error ni aserciones = timeout de worker bajo paralelismo masivo PGlite; pasa 2/2 aislado y con maxWorkers=2) |
| TypeScript / build | exit 0 / exit 0 |

### Pendiente honesto
- Ejecución de la suite general completa con maxWorkers limitado para confirmar que idcaP0BuyPathE2E desaparece de la lista de fallos (infra laptop, no defecto).
- Verificación checkout limpio reproducible desde cero (clonado fresco).

### Prohibiciones — todas cumplidas. NO declarado aprobado — para revisión TANGO.


---

## RONDA 4 — CERTIFICACIÓN FINAL PAQUETE CHATGPT (SHA c9f4bdf8)

Completado: los siete puntos exigidos. Detalle en CERTIFICACION-FINAL-CHATGPT-P0.md.
- Suite general --maxWorkers=4: 43/43 aserciones baseline byte-idénticas, cero no-baseline.
- Checkout limpio reproducible en c9f4bdf8 (embedded-postgres phantom dep subsanada).
- Migración 102 corregida a numeric(24,8) + prueba conservación/precisión en PG real.
- E2E motor real (sin mock del motor) 2/2 + rechazo evidencia incierta.
- Verificación posterior compras manuales implementada + 6/6.
- Inventario de escritores actualizado.

Pendiente honesto: ninguno bloqueante. La escritura de resultados finales de la suite IDCA
en checkout limpio queda en clean-idca-suite.json (publicado si difiere del principal).
NO declarado aprobado — certificación independiente TANGO.


---

## RONDA 5 — CIERRE ACOTADO TANGO (comment-7547779358) — COMPLETO

HEAD funcional: 1fe5f3e6. Base aceptada: 2d326e0a. Sin reinicio de auditoría — solo correcciones acotadas.

### Correcciones ejecutadas
1. **Verificador manual compatible Revolut X real** (70deb3b7): reescrito sobre `IdcaP0VerifiedEvidence.summarizeVerifiedBuyFills` — cero duplicación de lógica contable. Forma real de fills: fill_id/order_id/client_order_id/symbol/side/price/quantity/fee/fee_asset/fee_evidence. Valida identidad de orden, par, lado, terminalidad, evidencia de comisiones.
2. **promoteVerifiedManualBuy coherente** (70deb3b7): orden y ciclo reflejan exactamente las mismas cantidades/costes/comisiones; registro original preservado en auditoría (raw_exchange_response_json + evidenceKind venue_verified_manual_buy + verifiedAt); fills reclamados en ámbito compartido de locks; invariantes forzados.
3. **Aislamiento de incertidumbre**: la promoción solo limpia el bloqueo cuando era exclusivamente manual_registration_unverified:{orderId}; incertidumbres de otros pendientes preservadas. Fila promovida filled con split bruto/neto → reconstrucción canónica la cuenta exactamente.
4. **Integración operativa acreditada** (1fe5f3e6): endpoints POST /cycles/:id/manual-buy/verify y /manual-buys/verify cableados al venue real; prueba HTTP end-to-end con app express real + PGlite + venue simulado con forma real.
5. **npm ci reproducible**: package-lock completo (binarios de plataforma embedded-postgres incluidos); npm ci exit 0 en checkout limpio REAL sin junction; tests del verificador 8/8 y tsc exit 0 en ese checkout.

### Validación definitiva de la ronda
| Compuerta | Resultado |
|---|---|
| tsc (principal + checkout limpio) | exit 0 / exit 0 |
| Suite IDCA completa (maxWorkers=2) | **582/582, 0 fallos** (idca-suite-ronda5.json) |
| Verificador manual unitario / HTTP | 7/7 + 1/1 |
| Suite general (maxWorkers=4) | 7211 total / 43 failed / 24 archivos — **BYTE-IDENTICAL-BASELINE**: 43/43 aserciones byte-idénticas al baseline certificado, cero no-baseline; idcaP0BuyPathE2E ausente de fallos (general-suite-limited-ronda5.json, baseline-cmp-r5.cjs) |
| npm ci checkout limpio sin junction | exit 0 + tests 8/8 + tsc exit 0 |
| build | (ver ronda5-cierre-acotado-results.json) |

### Incidente de infraestructura de la sesión (documentado)
node_modules del worktree es junction compartida con nexa-integral. Un borrado recursivo del checkout limpio anterior atravesó la junction y dañó parcialmente el node_modules compartido (5 scopes + .bin). Reparado copiando desde sibling orion-dev tras verificar versiones idénticas (vitest 4.0.17, drizzle-orm 0.39.3, pglite 0.5.17). Lección aplicada: npm ci de la ronda se ejecutó en directorio real dedicado, jamás sobre junction. Disco C: sigue crítico (~300 MB libres) — requiere atención del usuario.

### Pendiente honesto
- Ninguno bloqueante del alcance acotado. El disco del portátil requiere limpieza con privilegios de administrador (fuera de alcance).

### Prohibiciones — todas cumplidas. NO declarado aprobado — para certificación independiente TANGO.


---

## RONDA 6 — PAQUETE CHATGPT-P0-CIERRE-R6 APLICADO Y VALIDADO (comment-7552996518)

HEAD funcional: **3d791b60**. Base: ce93ef23. Preflight exacto: 32 grupos, 6 modificados, 2 nuevos. Sin rediseño — paquete aplicado tal cual.

### Implementado por el paquete
- **A**: verificación manual estricta — orden terminal con id auténtico venue (orderIdEvidence=venue_id), par, lado, filledSize explícito de venue (filledSizeEvidence=venue_total, no derivado), suma completa de fills propios con comisión válida; null/NaN jamás se convierte en cero; registros de otro exchange o sin identidad quedan pendientes por diseño.
- **B**: adaptador strict de RevolutXService sin fallback sintético; comportamiento legacy no-strict conservado.
- **C**: promoción re-verifica la evidencia original bajo locks del writer (nunca agregado arbitrario); scope exacto (ciclo live no cerrado, orden manual_buy live del par/lado correcto con el exchangeOrderId esperado); replay solo con ids E importes exactos + evidenceKind; razones de bloqueo fusionadas — promover un registro jamás sobrescribe las razones de otros pendientes; gestión manual elegida por el usuario (continueAutomaticManagement=false) preservada en registro y promoción; auditoría original intacta.
- **D**: fixtures corregidos — el test negativo del motor afirma contacto real del venue (placeOrderCalls=1, getFillsCalls>0) e intención uncertain; fixtures HTTP con evidencia venue completa.

### Validación definitiva
| Compuerta | Resultado |
|---|---|
| tsc / build | exit 0 / exit 0 |
| Batería obligatoria README | 4 archivos / 21 tests verdes |
| Suite IDCA (maxWorkers=2) | **593/593, 0 fallos, 0 pendientes** — PG real 23/23 en los 3 archivos exigidos |
| Suite general COMPLETA sin filtro (maxWorkers=4) | 7670 total / 7591 passed / 43 failed / 36 pending / 472 archivos — sameHistoricalFailures: true, cero archivos omitidos |
| **verify-r6.mjs oficial** | **exit 0 — problems: []** |

### Disco
Sesión iniciada con 404 MB libres. Liberados artefactos propios desechables (node_modules del checkout ronda 5 ya certificado, worktree propio, clusters PG efímeros) → validación completada sin recurrir a nada fuera de alcance. El disco sigue crítico — requiere acción del propietario con privilegios de administrador.

### Prohibiciones — todas cumplidas. NO declarado aprobado — para certificación independiente TANGO.


---

## CIERRE DOCUMENTAL — ACEPTACIÓN FUNCIONAL R6 (comment-7555311829)

TANGO acepta las correcciones funcionales del paquete R6. SHA funcional CONGELADO: **3d791b60ec33d71e03b56125c31fedae9f557872**. Cero modificaciones desde la aceptación; HEAD ed592caf es solo documentación de evidencias.

Reproducibilidad acreditada con evidencia existente en REPRODUCIBILIDAD-SHA-3d791b60.md:
- npm ci real exit 0 en checkout limpio sin junction (ronda 5, SHA 1fe5f3e6) + lockfile byte-idéntico entre ese SHA y 3d791b60 (diff vacío verificado) → npm ci reproducible en el SHA aceptado.
- Lockfile estructuralmente completo (100/100 deps, 804 entradas con integrity, embedded-postgres presente).
- tsc exit 0 / build exit 0 / suite IDCA 593/593 validados sobre el árbol exacto de 3d791b60 (ronda 6) — con la matización honesta de que corrieron en el worktree principal (node_modules compartido), no en el checkout npm-ci.
- Eslabón pendiente único: corrida conjunta en un único checkout limpio — bloqueada exclusivamente por disco (C: 68 MB libres) y por la propia instrucción TANGO de no ejecutar pruebas pesadas hasta resolver el espacio. Procedimiento exacto documentado para cuando el propietario libere espacio. No requiere cambio de código.

Suite general NO repetida (código y lockfile sin cambios). Prohibiciones cumplidas. NO APROBADO — cierre documental TANGO.


---

## CERTIFICACIÓN DEFINITIVA — FASES 1-3 (comment-7564462840) — COMPLETA

### FASE 1 — limpieza autorizada: 0,001 GB → 4,7 GB libres
Inventario completo en LIMPIEZA-DISCO-FASE1.md: ~4,7 GB instaladores regenerables EDB/PostgreSQL/GitHub Desktop, ~1,4 GB cachés (navegadores, actualizadores de apps, npm), 535 MB dependencias obsoletas independientes (nexa-wp1/node_modules — regenerable con npm ci), papelera y temporales. Junctions verificadas antes de cada borrado; nexa-integral compartido, orion-dev activo, Qsync/NAS, .android activo, proyectos del propietario y credenciales protegidos. Objetivo 20-30 GB no alcanzable sin privilegios de administrador — acciones recomendadas documentadas (hiberfil 6,3 GB, SWSetup, $WINDOWS.~BT, DISM, qa34.avd si en desuso).

### FASE 2 — certificación definitiva: CERRADA
Checkout limpio real (sin junction) en 3d791b60: **npm ci exit 0, tsc exit 0, build exit 0, suite IDCA 593/593 passed / 0 failed / 0 pending — incluidas 23/23 assertions PostgreSQL real**. Resultado exactamente el esperado por TANGO. Evidencias: idca-suite-clean-3d791b60.json + logs. Detalle y nota de transparencia sobre los flakes de contención PGlite intermedios en REPRODUCIBILIDAD-SHA-3d791b60.md.

### FASE 3 — publicación
Commit documental con evidencias. Código funcional congelado intacto: cero modificaciones desde 3d791b60. Prohibiciones cumplidas (sin VPS/NAS/producción/merge/despliegue). NO APROBADO — para certificación final TANGO.

## REANUDACIÓN VIGENTE — B1-CIERRE CONTRACTUAL — 2026-12-14

Esta sección prevalece como NEXT_ACTION sobre los checkpoints históricos anteriores; no reiniciar P0 ni las auditorías aceptadas.

- DONE: false.
- TASK_STATUS: contexto recuperado; orden 7691734948 y adenda leídas íntegramente; preparación de runner aislado autorizado, NO CERTIFICADO.
- HARD_BLOCKER: ninguno confirmado para Actions; Codespaces no disponible con la autorización actual (403, falta scope codespace); esto NO significa que GitHub esté desconectado.
- CURRENT_HEAD: 0308de2f9ab0598d2cc0c7addada1abc6ecd5f1e, antes del checkpoint documental/CI de reanudación; consultar git log para su sucesor.
- ORIGIN_HEAD: 0308de2f9ab0598d2cc0c7addada1abc6ecd5f1e, verificado mediante git ls-remote origin refs/heads/integration/idca-p0-r6-20261210.
- EXPECTED_DEPLOY_HASH: no autorizado.
- DEPLOYED_HASH: no consultado.
- UPDATED_AT: 2026-12-14T15:23:06+01:00.
- LAST_COMPLETED_ACTION: /reanudar-tarea aplicado; AGENTS, reglas 01/02, workflow de reanudación, BITACORA pertinente, checkpoints históricos y conversación recuperada revisados; acceso remoto Git/API verificado sin mostrar secretos; workflows AMA inspeccionados, no ejecutados.
- LAST_VALIDATION: worktree inicialmente limpio, SHA local/remoto idénticos; origin/main local 47d79db3f7065e0e54481447129f2f88e9225fe2. No pruebas pesadas locales en esta reanudación.
- NEXT_ACTION: reproducir A–D sobre el código protegido 0308de2f mediante nuevos tests activos y el mismo workflow aislado (selección de revision/tests debe actualizarse, hoy la matriz aún fija 8f591713/0308de2f). No modificar runtime hasta capturar RED. Preservar todos los criterios de la orden, incluido adoptar histórico pre-103 solo con evidencia positiva. No sustituir suite general por las tres pruebas IDCA.
- HITO GREEN INICIAL: candidato 769037bea4a0b3ab619748ec9d4e92254545cc04, run 49375999130 SUCCESS: 22/22 y tsc exit 0. Log íntegro b1-contractual-first-green-49375999130.log SHA256 bf51cc79893041449821e6a200abd5d95ba3bd57cff8332d86dda655a8b70cea. NO es cierre: reproduce/corrige solo gates iniciales. Tras ese SHA siguen cambios C/D en curso: storage.finalizeLegacySell/ack/getLegacyOrdersForFillRecovery/confirmLegacyOrderTerminal añadidos, FIFO identidad+modo+fees reales+replay de lotes eliminados, FillWatcher finishSell/ruta normal SELL. Nuevos tests C3/C4 de crash y fee tardía. NEXT_ACTION inmediato: ejecutar candidato ampliado (workflow mismo, selecciona github.sha, overlay idéntico), resolver fallos normales; completar late-fill (todavía usa atomic distinto), llamada confirmLegacyOrderTerminal desde watcher, parcial cancelado/residual, recuperación/reserva real y callbacks engine; revisar/eliminar vías obsoletas de estimación PnL (se desactivó porcentaje a NaN con guard finito, pero requiere refactor seguro sin fabricación). Recovery engine parcial: Set pendingFillRecoveryUncertain y getAvailableExposure fail-closed, recupera intents sin posición y no usa entryPrice como compromiso. Faltan guards completos de todos los early continues y transferencia exposición pendiente→posición. Adopción histórica positiva aún no implementada (ambigua bloquea), ampliación tests exigidos y los siete fallos generales siguen pendientes. NO declarar éxito global; no repetir autenticación/infra aceptadas ni tests pesados locales.
- HITO RED A–D: overlay de tests en dca14f9d, evidencia preservada y subida en 13bddece. Run 49374433891: 22/22 assertions FAILED, 0 skips, PG18 real, infraestructura y hashes runtime protegidos correctos. Log completo b1-contractual-red-49374433891.log. No es fallo de infraestructura; no continue-on-error. A1 51.6≠54; A3 0.6≠0.3; identidad/neutralidad/finalización SELL/terminalidad reproducidas. NEXT_ACTION vigente: implementación conjunta A–D en storage/103/FillWatcher/FIFO/tradingEngine, luego GREEN ampliado y suite general comparada. Cambios runtime en curso SIN validar ni comprometer al escribir este hito; consultar git diff, no descartarlos. No declarar resueltos los siete fallos generales.
- HITO REMOTO VALIDADO: commit 4b70c018ea9c078d1e5f287dbde259284ea1a190 publicado. Run 49365719788 SUCCESS en ambos jobs (8f591713 y 0308de2f), npm ci exit 0, servicio PostgreSQL 18.7 real, 15 GiB RAM y 83–84 GB disco libre. Tres archivos IDCA 34/34 passed, 0 failed/skips en ambos SHA, VITEST_EXIT_CODE=0. No acredita causa de fallos de suite general, que sigue pendiente.
- LAST_VALIDATION (hito posterior): log íntegro AUDITORIAS/TANGO_7457906744/b1-contractual-remote-49365719788.log, SHA256 4db4df50f30dd2cf0f4dd8fbf0e4f75211b3e7f81af1f155beea63709c641728. JSON bruto dentro del log; SHA256 JSON 0308de2f: 6b9062ee650368cf1a7d579ab8e4abddf8bd4af2617777d54f96beacd48ad589; 8f591713: b679e58c581211bef664429766410d1169714c4cfd9dcf79be94447a428d6464. Publicación de reanudación: issuecomment-7710293523. CURRENT_HEAD y ORIGIN_HEAD del hito: 4b70c018ea9c078d1e5f287dbde259284ea1a190; siguiente commit contiene solo esta evidencia/continuidad, consultar git log, no inferir runtime modificado. HARD_BLOCKER: ninguno de recursos para ejecución por Actions. UPDATED_AT del resultado: 2026-12-14T18:56:12Z.

### Autenticación: distinciones y continuidad

Git origin usa SSH y funciona. El helper Git configurado es manager (Git Credential Manager); la autorización existente permite API como luisdepargabitcon y publicaciones anteriores. gh sin entorno de autorización indica no autenticado: solo describe su sesión propia, no Git ni GCM. Las publicaciones de la conversación anterior usaron autorización de GCM limitada al proceso gh, sin valores impresos. No leer almacenes, claves, cookies ni archivos de secretos; no persistir tokens ni copiarlos a configuraciones. No pedir login ni ampliar scopes automáticamente. GH_CONFIG_DIR/GH_TOKEN/GITHUB_TOKEN no estaban presentes en esta sesión. No hay servidores MCP configurados ni pestañas de navegador abiertas; ello no demuestra que Windsurf carezca de otras sesiones.

API del repositorio: public, admin/push/pull true; Actions enabled. Listado de Codespaces: 403, requiere scope codespace. Cuota Codespaces NO consultada con éxito. Devin Cloud documenta --cloud y /handoff; no se inició sesión remota ni se acreditó cuota gratuita, por lo que no se generó consumo. Alternativa seleccionada: runner estándar ubuntu-24.04 para repositorio público (cómputo gratuito según documentación oficial GitHub Actions billing), sin larger runners, cachés ni upload-artifact (almacenamiento separado puede facturarse). Workflow solo push de su propia ruta en la rama exclusiva, contents:read, checkout sin persistir credenciales, PG18 sintético, sin secretos ni deploy. Ejecución/viabilidad práctica pendiente de run real, no confundir API enabled con prueba ejecutada.

### Estado contable real, no repetir la conclusión errónea anterior

0308de2f es avance estructural aceptado, integración NO certificada. General bruto 7776/7690/50/36: tres regresiones IDCA y cuatro fallos diagnósticos pendientes. Aislado 34/34 NO prueba causa ambiental. Comparación requerida por multiconjunto ruta+fullName+status frente a 8f591713 y certificado, sin nuevos failed/skips/ausentes. Los diagnósticos no pueden quedar silenciados por describe.skip; portar escenarios y assertions equivalentes activos conservando RED original.

Bloques pendientes conjuntos: A exactitud monetaria acumulativa, locks antes de lectura, representación común, claims/payload, adopción pre-103; B identidad SQL bajo lock, atribución bilateral efectiva y forma tipada; C finalización SELL durable recuperable, FIFO por procedencia/owner/modo y fees reales/unknown; D terminalidad explícita, reserva real y recuperación de intents/ventas sin posición. Preservar arquitectura 103 y checkpoints; 099–102/escritores P0/estrategias/ORIÓN intocables. Rollback debe preservar ledger, no DROP TABLE tras uso. Gates completos en orden 7691734948. C: 1,9 GB en comprobación previa: sin suites pesadas/instalaciones locales ni borrados protegidos.


## HITO AUTORITATIVO 14/12/2026 — CONTINUAR, NO CIERRE

- Runtime candidato: 6765d3e2499483ab0c460d92bd864c7421688204 (subido).
- Run ampliado 49377794807: 24/24 assertions passed, TypeScript exit0; **gate FAILED/Vitest exit1 por DOS unhandled errors `terminating connection due to administrator command` durante teardown PostgreSQL**. NO presentar como GREEN.
- Log íntegro preservado directamente vía API GitHub en la rama autorizada porque descarga local falló ENOSPC. Commit de evidencia: 0c1a18bd8e2ff9c1621546a513db0d8b1cb1f57b; SHA256 9bff581019fc8d782c9f10eaeed108af5f8ec8ba41ab34b7c6ceb4a5645598fe. La copia local del log existe con 0 bytes: incompleta, no usar ni stagear; el archivo remoto es íntegro.
- C: cambio real de entorno confirmado: 0 bytes libres. No pruebas pesadas locales; no borrar datos protegidos. No ampliar scopes ni reauditar autenticación. Worktree local limpio tracked en 6765d3e2, pero remoto ahora contiene commits documentales posteriores vía API. No sobrescribir ni force-push: sincronizar mediante fast-forward cuando se pueda escribir o continuar mediante GH API autorizada sobre la misma rama.
- NEXT_ACTION INMEDIATO: resolver teardown real de pools/conexiones (no ignorar unhandled ni continue-on-error). Investigar pools creados vía import dinámico de FIFO/storage y asegurar cierre de TODOS antes de epg.stop; añadir seguimiento de pools reales en harness si necesario, sin mockear comportamiento DB. Ejecutar mismo workflow/gate 24 tests hasta exit0 real.
- Después: conectar confirmLegacyOrderTerminal con watcher; corregir late-fill (todavía usa atomic con identidad distinta), estados parciales cancelados y callbacks de recuperación real. Completar guardas de incertidumbre y transferencia exposición pendiente a posición abierta. Confirmar adopción histórica positiva inequívoca (actualmente solo ambigua bloqueada), modo/proveniencia de lotes; sustituir rutas antiguas de PnL todavía presentes por delegación durable sin estimaciones ni NaN-sentinel. No confundir implementación parcial con cierre.
- Pendiente: gates B1 previos+diagnósticos activos equivalentes, siete fallos generales, baseline/candidato completo (tsc/build/general/comparador), reporte definitivo Issue29. No trabajo certificado repetido. P0 y migraciones099–102 sin cambios, no deployment.
- Publicación de checkpoint previa: Issue29 comment-7711899356. No HARD_BLOCKER contractual declarado: límite local no invalida mecanismo remoto.


## CONTINUACIÓN AUTÓNOMA — drenaje de watchers

NEXT_ACTION: validar gate24 con drenaje explícito de starts/polls antes de cerrar pools. El cierre previo solo cancelaba intervalos; las consultas pendientes no se esperaban. Candidato de teardown publicado vía API en la rama exclusiva, sin escribir C: ni tocar NAS. Se conservan errores de cleanup como fallos del gate, no se ignoran. No extrapolar éxito antes del run. Tras exit0 real, continuar contratos C/D/adopción/reserva y siete fallos generales. Base documental protegida feef88ec; runtime previo6765d3e2 preservado. DONE:false, HARD_BLOCKER:none, DEPLOY:none.


## HITO TEARDOWN GREEN — 2026-12-15

- Runtime3f03d003282471d5402cd1a42ca93c04f8e990cc, run49400543124 SUCCESS, **24/24, Vitest exit0 y tsc exit0**. Sin unhandled errors. Watchers drenan starts/polls antes de pool.end y epg.stop; limpieza propaga fallos, no los oculta.
- Evidencia íntegra b1-contractual-shutdown-green-49400543124.log SHA256 41814f84300cba29183445e5bca3acd27c9d4b5bd51733b86fe61a215485d45d. Preservación vía API sin escribir C: ni tocar archivos incompletos locales.
- NEXT_ACTION: terminalidad exacta parcial/cancelada y late-fill común, callback durable BUY y transferencia exposición; adopción histórica positiva, fees/FIFO/procedencia, luego gates completos y siete fallos generales. No repetir RED/teardown aceptados salvo cambios relacionados. DONE:false, HARD_BLOCKER:none, DEPLOY:none.


## INTEGRACIÓN CONTRACTUAL EN CURSO — tras teardown GREEN

- Base teardown3f03d003 validada24/24+exit0, evidencia2599ffd5. NO repetir RED anteriores.
- Commits posteriores dba6ad98/f3ddcb93/94af831d/4f486c31/1e043dcd/e9dfc52d implementan fees NULL canónicas, modo/expected amount y rowcounts, adopción positiva via trade_fills+trades+intent exactos, confirmación BUY durable, late-fill acumulativo común, parcial cancelado contra ledger y consumidor real settlePendingFillExposure. AÚN NO VALIDADOS; no declararlos subsanados.
- NEXT_ACTION INMEDIATO: run del mismo workflow con26 tests (24 anteriores+A9 adopción+D3 consumidor TradingEngine real) y tsc; diagnosticar y corregir fallos ordinarios sin bajar guardas ni ocultar unhandled. El nuevo test importa la clase real sin constructor ni llamadas de exchange.
- Pendiente crítico: eliminar NaN-sentinel en tryRecalculatePnlForPairExchange (Strategy1 antiguo aún puede intentar NaN; no asumir muerto); fortalecer writers PnL con owner/identidad, FIFO procedencia/mode, transición atómico/acumulativo con incertidumbre explícita y eventual prueba común (hoy se bloquea ambigüedad), completar coste/fee source getOrder/getFills y casos terminales/reserva/restauración. Guardar tests diagnósticos activos equivalentes.
- Después: gates B1 previos y7 fallos generales comparados baseline8f591713/candidato en runnerPG18, tsc/build/general/multiconjunto, evidencia e informe definitivo. No se ha ejecutado suite general de esta integración.
- C: permanece fuera de uso operativo (ENOSPC). Todos estos commits se editan vía API sobre rama exclusiva; local queda detrás con log vacío no utilizar. No force-push/reset/stash ni cambiar NAS/P0/099–102/ORIÓN. DONE:false, HARD_BLOCKER:none, DEPLOY:none.

- Run49404179582 del runtime8e29593d:25/26 passed, tsc exit0, sin unhandled. A9 adopción y D3 consumidor real passed. Único falloA8 fixture reutilizaba tradeId para dos fillIds; se deriva tradeId del fillId y se endurece assert2 trades+entry_fee NULL, sin bajar rechazo DUPLICATE_TRADE_CONFLICT. Además histórico no promueve fee a exact sin fee_quality exact en evidencia previa. NEXT_ACTION: revisar run sucesor26; preservar bruto de ambos, gates focales y completar pendientes anteriores.


- HITO run49404836710 SUCCESS en e5f5f7b0:26/26,0failed/skipped, tsc exit0. Adopción positiva, fees desconocidasNULL, dos trades por dos fills y consumidor real partial-cancelled validados. Rawrun pendiente de incorporar víaAPI (sigue disponible en Actions); NO cerrar sin preservarlo.
- En este checkpoint se sustituye tryRecalculatePnlForPairExchange por delegación durable sin NaN ni porcentajes, conservando comentarios históricos. Gates B1 previos se ejecutan además de26 con teardown drenado; R1a.4 mantiene identidad histórica del test para comparador pero aserción endurecida: OPEN conservaPENDING_FILL.
- NEXT_ACTION: revisar nuevo run26+68 y tsc, corregir fixtures fieles y cualquier defecto real sin relajar contratos. IMPORTANTE hallazgo estático pendiente SELL real: executeTrade retorna true al aceptar pendiente; callers pueden retirar posición prematuramente. Debe diferenciar aceptación pendiente de finalización y bloquear reenvíos con intent durable, transferir saldo de lote al callback confirmado. SMART_GUARD debe seguir protegido salvo autorización de lote específico persistida (sellContext.lotId existe; order_intents.lot_id institucional no debe reutilizarse como texto legacy). Revisar necesidad mínima de referencia legacy_position_id aditiva en candidata103 con validación owner/mode bajo lock, FIFO limita a lote autorizado. No rediseñar globalmente.

- Run49405682999:26/26 contrato y tsc exit0, B1previos58/68. Diez fallos: onError de starts concurrentes colapsado (runtime44150a92), controles sin venue durable/evidenciaSELL y defaults/índices reales. Se acreditan positivos mediante applyFill transaccional y FIFO con venta persistida. Captura focal corregida: bash-e no debe impedir imprimir JSON antes de propagar exit.
- CORRECCIÓN DE HIPÓTESIS: fifoMatcher real selecciona SMART_GUARD (no lo excluye) y conserva política positiva origin engine/configSnapshot/modo/owner. NO añadir legacy_position_id ni cambiar política FIFO sin necesidad demostrada. Referencia en lot_matches es texto lot_id, no PKnumérica. Revisar premature success executeTrade pendingSELL/consumidores, sin inventar campos.
- NEXT_ACTION: revisar run sucesor26+68/tsc; preservar bruto49404836710GREEN26 y49405682999. Después inventario restante/fee tardía tras venta parcial, representación mixta con incertidumbre explícita, diagnósticos activos y siete fallos generales; build/general/baseline-comparador siguen pendientes.

- Run49409003878 runtime7da62fde:26/26 contrato+tsc exit0, B1previos65/68,0skips. Tres fallos: helper sqlText Dynamic ignoraba parámetros (corregido), FIFO ignoraba entryFee real almacenada e intentaba solo snapshot/ledger (corregido, NULL unknown sin NaN). R1b SELL e I8 legítimos ya aportan modo/venta/trade_fill persistidos y comisiones reales. NEXT_ACTION: revisar siguiente run26+68; no asumirGREEN hastaexit0.
- PENDIENTES ESTÁTICOS IMPORTANTES para C antes de cierre: applyFill BUY hace amount=total_amount_base+delta; una fee tardía tras SELL parcial puede RESUCITAR cantidad vendida. Debe usar inventario restante (qty_remaining/amount con base inicial0), conservar total_amount_base como ejecución histórica, y fee restante proporcional a inventario real. FIFO actualmente actualiza qty_remaining pero no amount; al cambiar amount también debe ajustar entryFee restante y priorizar ledger real cuando exista. Fee BUY tardía después de FIFO requiere reconciliar lot_matches/PnL de SELL afectados de forma durable, incluso lote eliminado. Reutilizar trades.lot_id como referencia persistida del lote BUY, no inventar tabla/identidad; hoy INSERT BUY no la guarda. Diseñar mínimo y probar ciclo real BUY→SELLparcial→fee tardía→restart/replay sin mocks.
- Todavía no se inició suite general/build/comparación remota. Tras gates focales, iniciar baseline8f y candidato en mismo workflow, mismo Node22/PG18/worker1, preservar JSON/log porAPI y comparar multiconjunto. No repetir baseline una vez preservado salvo entorno/config afectados. Los diagnósticos históricos describe.skip requieren equivalentes activos/portar escenarios, no silenciarlos.


## B1 checkpoint remoto 49410776604 — focal verde, cierre no certificado

Runtime validado:7da2eca285f3198681900472f2c76d321dc499f7. Actions49410776604 SUCCESS:26/26 contractuales y68/68 B1previos,0failed/0skips, ambos Vitest y tsc exit0. Teardown limpio. Brutos de49404836710,49405682999,49409003878 y49410776604 preservados desde API, no desde descargas locales, bajo AUDITORIAS/TANGO_7457906744/B1_REMOTE_RUNS; manifest checkpoint-49410776604.json conSHA256. Run49405682999 no imprimió JSON focal por bash-e (log íntegro sí preservado); corregido en runs siguientes.

Cambios verificados: fanout onError de dos starts concurrentes, identidad venue inmutable, modos bilaterales y rechazo de política explícitamente ajena aun con ownerNULL; sin recálculo FIFO con porcentajes/NaN; lectura de entryFee disponible y NULL para desconocida. Controles positivos usan productores reales, venue persistido, fuenteSELL/trade_fill autenticados, defaults/índices físicos; negativos no relajados.

NEXT_ACTION: antes de declarar cierre, reproducir ciclo real BUY→SELLparcial→fee BUY tardía→reinicio/replay. Hallazgos ESTÁTICOS pendientes de test/fix: applyFill BUY reasigna amount desde ejecución histórica total y podría resucitar inventario consumido; FIFO actualiza qty_remaining pero no amount/fee restante; propagar corrección BUY a lot_matches/PnL SELL de forma durable incluso lote eliminado (reusar trades.lot_id para procedencia). Revisar consumidor executeTrade pendingSELL=true y retiro prematuro por callers, sin alterar estrategia ni inventar campos. Completar equivalentes diagnósticos activos, siete fallos generales, build y suite completa baseline/candidato+comparador multiconjunto. NO están ejecutados todavía estos gates completos. No repetir RED/auth/infra aceptados. Mantener prohibiciones/P0/099–102. Esta es una entrega de avance, NO el veredicto final contractual.


## Continuación 15/12 — adenda numérica TANGO
TASK_STATUS: IN_PROGRESS; HARD_BLOCKER: ninguno. Último avance aceptado94focales61205b38 preservado. Nueva prueba998dfe7d usa BUY1@100 fee1, SELL0.4@120 fee0.48, revisión2, reinicio real de módulos/pool sin borrar PG, replay, SELL0.6@130 fee0.78, revisión3 con lote eliminado y callbacks observados. PnL esperados7.12→6.72→6.32 /16.02→15.42; total21.74. Overlay exclusivamente test contra7da2; se filtra solo nuevo caso para no repetir94aceptados. RED aún pendiente de ejecutar; no afirmar reproducción hasta resultado. NEXT_ACTION: inspeccionar runRED, preservar bruto; corrección mínima con base histórica separada del inventario, fee repartida y PnL atómicos, referencia persistente trades.lot_id. Después restaurar gates afectados y seguir siete fallos/comparación completa. No nueva migración ni escritorP0. EXPECTED_DEPLOY_HASH:no autorizado; DEPLOYED_HASH:no consultado.


### HITO ciclo numérico RED confirmado49424160106
Runtime7da2eca2 protegido por hashes excepto overlaytest998dfe7d. El ciclo completa ambas ventas, cierre de lote y fee3;13assertions RED monetarias: amount1 vs0.6, exposición100 vs60, fee restante2 vs1.2, asignada0.4 vs0.8, PnL7.12 vs6.72 y final23.14 vs21.74. Raw/log/JSON/hash preservados en B1_REMOTE_RUNS/49424160106;26filtrados exclusivamente para diagnóstico nuevo, no skips de aceptación.
Candidato integrado hasta b441a03: SQL BUY usa inventario restante; referencia trades.lot_id durable, sin nueva columna/migración. Reconciliación fee BUY→matches→PnL SELL en misma tx, incluso lote eliminado. Reparto NUMERIC de diferencias acumulativas ROUND8 garantiza total asignado+restante; callback timestamps no se tocan. FIFO sincroniza amount/qty_remaining/qty_filled/entry_fee y exige fuente BUY coherente; ledger desconocido no cae a snapshot como cero. Locks FIFO normalizados antes de order/rows; publicación PnL dentro de tx evita pisar revisión concurrente. AÚN NO VALIDADO este candidato. Se restaura workflow95focales(27+68)+tsc porque código afectado cambió. NEXT_ACTION: leer nuevo run, corregir ordinaryfails; luego consumidor real pendingSELL/exposición (executeTrade devuelve true pendiente; auditar callers y eliminación prematura), replay/callback y fee0/unknown/concurrencia conformeadenda, antes de suitegeneral/build y siete fallos. No declarar cierre tras95. Sin HARD_BLOCKER.


### HITO 49425961360 y ampliación consumidor real
49425961360 SUCCESS sobre ffe679a4:27/27 contrato(26previas+ciclo numérico completo),68/68 B1,tsc exit0. El ciclo numérico real ya produce21.74 tras fee3 y lote eliminado; no es cierre global. Raw/log/JSON/hash preservados.
Candidato ad5023aa+08f0243d añade trackLegacyInventory (usa remanente), settleLegacySellExposure en callback normal y recovery, guarda envíoSELL en transacción con lockFIFO/rechazo de pending anterior; pendingSELL retorna false para impedir eliminación prematura por callers, falla cerrado si falta intent persistido. C7 prueba unknown→cero auténtico, envío SELL concurrente (uno solo), fee2repetida y fee3concurrente con últimoSELL; pasó en49427477274. Última ampliación run49427477274:27/28 contrato+68/68, tsc1117:duplicado owner/mode en literal. Fallo restante al reconstruir cache: harness carecía de tabla bot_config (log explícito), no aceptar como defecto contable ni quitar carga real. Corregidos duplicado y bootstrap botConfig con columnas schema, nueva corrida pendiente. Los cinco diagnósticos permanecen describe.skip; intento de portarlos falló por truncado de comando/SyntaxError ANTES de cualquier escritura API, no hay cambios diagnósticos. No afirmar resueltos.
NEXT_ACTION: leer nuevo run después de este checkpoint; terminar consumidor/harness hasta28+68+tsc0. Revisar normalSELL onTimeout borra uncertainty solo con cero confirmado; revisar método createLegacySellOrderIntent (reasonIDCA_META y modo desconocido), sin ampliar política. Reactivar5diagnósticos conservando nombres/assertions y archivooriginal noejecutable; usar applyFill paraC1/C2; pre103 B1/B2 con trade/trade_fill probados0.3 (feeexact,modoREAL,lot_id) +reinicio de módulos/pool; C3 trigger SQL real BEFOREINSERTtrade para rollback tras ledger/posición (otro invC3AtomicityRepro ya activo). Comandos Windows se truncan alrededor8k: dividir scripts pequeños, siempre assertions antes del commit. Después siete fallos generales (cuatro diagnósticos+3IDCA), build y comparación completa baseline8f591713 y certificado con candidato mismoNode22/PG18/worker1; NO ejecutados todavía. No nuevas dependencias/workflows. No HARD_BLOCKER; avanzar autónomamente.


### HITO 96 focales y 5 diagnósticos activos — 15/12
49428173882 SUCCESS en ce1b7673:28/28 contrato(ciclo+consumidor real+unknown/cero/concurrencia),68/68 previos,tsc0. Cache real se recarga con loadOpenPositionsFromDB tras reiniciar módulos/pools; exposición60 después de primera venta y0 después de cierre. Harness necesitaba bot_config real y se corrigió, no se sustituyó consumidor por mocks. Brutos preservados.
6eb0fc42 porta CINCO diagnósticos manteniendo fullName/assertions (cuatro fallos originales+C3), fuente anterior exacta noejecutable en diagnosticInvariantViolations.pre-port.source.txt. Histórico0.3 cuenta con trade/trade_fill reales y adopción seguida de reinicio de módulos/pools; C1/C2 usan APIatómica; C3 fuerzaRAISEenINSERTtrade tras ledger/posición y verifica rollback. Run49429242028 job152149737207:28/28+68/68+5/5 ytsc0, pero PREVIOS EXIT1 porUnhandled57P01 enb1test:cliente_pg_ending=true,_ended=false,_activeQuery=null, backend parado antes de salir. NO es GREEN101. ec363f8e corrige siete harness con quiescencia pg_stat_activity y pg.Client.end antes de epg.stop; errores agregados/propgados y sin tocar server/db/P0. Debevalidarse. e22b6033 además cierra uncertaintySELL en cero terminal, exige intención REAL al consumidor REAL y bloquea reenvío si modo anterior desconocido; IDCA_META queda excluido.
GENERAL: run49429242028 sigue activo en tres jobs: baseline8f591713,certificado3d791b60ec33d71e03b56125c31fedae9f557872,candidato a547b89c. MismosUbuntu24/Node22.16/PG18/worker1; JSON gzipbase64 en bloques B1_REPORT:<label>:<indice>:<base64>, checksumraw en B1_REPORT_BEGIN, estadísticas y exitcodes; build/tsc always. No resultados completos aún. Baselines deben preservarse UNA VEZ y no repetirse; workflow posterior ejecuta solo candidato con marcador[general]en mensaje de commit y mantiene misma configuración. Jobgeneral omitido en checkpoints focales para no repetir suites innecesariamente, no es skip de tests.
NEXT_ACTION: inspeccionar nuevo runfocal101 tras ec363 quiescencia; no sumar101comoGREEN si exit1. Preservar y comparar los tres JSONgenerales de49429242028 cuando jobs terminen: via ghapi --allow-escape-sequences actions/jobs/<ID>/logs se obtiene log incluso con run generalactivo; gh runview --log no permite mientras runactivo. Reconstruir base64gzip porlabel enRAM, validarSHA256 y normalizar rutas de checkout + fullName + status por multiconjunto; ninguna ausencia/nuevofailed/skip, registrar43históricos y runtimeErrors, no afirmar causa ambiental sin comparación real. Corregir cualquierregresión/fixture sin tocarP0 y lanzarúltimocandidato con[general]yworkflowdiff, no repetirbaselines. Revisar diff/selectivos, recursos y hashes; publicarentrega y bitácora solo con evidencia. No HARD_BLOCKER.


### Revisión general preliminar49429242028 — NO cierre
8f:7756/7671/50/35;3d:7670/7589/46/35;candidatoa547:7804/7715/54/35(total/pass/fail/pending). Cinco fallos de migrationFullBaseSchema en8f y candidato son git show de anchors no disponibles en checkoutshallow; el workflow general nuevo omitió fetch-depth0, a diferencia de lo necesario para estos tests. Se corrige SOLO checkout, sin tocar pruebas/escritores P0. Se requiere UNA comparación nueva de las tres revisiones con historial completo: cambio comprobable de condiciones invalida esos5 para cierre, conservar todo preliminar. ModoTZ se mantieneUTC; MC08/MC10 fallan porque helper realusa72h y tests24h (preexistente en todasrevisiones), NO tocar política para forzar43 ni inventar causaTZ. FISCOtimezone también se observa enbaselines, no tocar fueraalcance.
Cuatro regresiones nuevas precisas detectadas frente8f: integrationGatesP0R6 comentario antiguo Continueanyway(1), R9.1rutaREAL(3). Testestático reforzado paraexigir intentdurable/catchreturnfalse manteniendo fullName histórico por trazabilidad. MockR9 storage apuntaba mal a../storage(services/storage inexistente), ahora ../../storage real y APIcreateLegacySellOrderIntent exige modeREAL/ownerLEGACY; se conserva cadaassertion y añadeR3fallopersistencia→ceroórdenes. Defecto REAL hallado: intent usaba this.dryRunMode pese a la procedencia REAL del lote; ahora isDryRunForThisTrade (política R9 original), y consumidor SELL usa modo persistido en lugar de interruptor global. Sinmockscontablesen cicloPG, R9sigueunitariotargetprovenancia. Última revisión9541535e protege policy explícitamente ajena enrefs/trade/FIFO, scopehintlock y ledgerbilateral bajo forupdate; pendiente validar en nuevorun.
101focales/quiescencia en49431113189 SUCCESS sobre2b548611:28+68+5,tsc0,7PGconremaining0; posterior954ycorreccionesR9debenvalidarse.
NEXT_ACTION: leer nuevo runfocal (incluyedosarchivosadyacentes) hastaEXIT0; preservar49429242028generalraw con gzipbase64/sha y comparaciónpreliminar. Cuando focalverde lanzar general mediante mensaje[general]+workflowdiff(tresroles confetchdepth0). NO cambiarTZ niP0 ni reinterpretarfalloscomosuperseded. EmitirJSONcontraste route/fullName/status con multiplicidad y clases de suite vacía/errors; noignorarUnhandled. Build/tscporrol consultarsteps. NO HARD_BLOCKER.


### Revisión del productor de fee — RED aislado adicional, no repetición RED contable
125focales PASS49434666171 reales, pero C5 hasta ahora inyecta fee2/3 vía APIstorage. Se refuerza MISMOtest/fullName con rawfillSDK despuésACK y despuésde borrarlote, getActiveWatcherCount0 sin dependerde stopAll. Fuente FillWatcher.pollForFillsInner llamafinishBuy antesde consultarvenue cada vez; siBUYACKtrueposOPEN sale sin observar fee2. Conpos borrada getLegacyBuyCompletion siemprefalse→fee3seprocesa perowatcherquedaactivo. Se prueba primero sobre runtime96e73 intacto con selección CLI[fee-red]soloC5; otros27tests excluidos por filtro(expresamente NO nuevos.skip niresultadofullsuite), no repetir68/5/24 duranteRED.
Corrección prevista siRED confirma: finishBuy(requireObservation)solo pospone shortcut al primerpollcuandoACKtrue, para permitirrawfee; callbackpendiente sigue recuperándose sinred. getLegacyBuyCompletion debe reconocer cerradoACKtrue SOLOtrasprobarcantidadvendida=histórica, metadataLOTdurable, propietarios/modos/FIFO/feesreales; reutilizarreconcileLegacyBuyFees con opciónverifyOnly(sinupdates) y lockglobalFIFO antesdelockorden para evitarlockinversoconfinalización. No inventarposiciónnicallbackalcerradoACKtrue. GetterclosedcallbackFALSE permanecefailclosed sin asumirentrega; noañadirscheduler/productorHTTPni política. C7concurrencia puedeincluirdosgetCompletion enPromise.all. Después125+tsc/buildyúltimo candidato general; conservarbaselinesrecientes conhistoria completa y no repetirlos siigualescondiciones.
Generalhistoriacompleta49435723792 ya completó tresjobs:8f152172037490,3d152172037950,candidato152172038093; rawJSONestágzipbase64enlogs ySHA. SIGUIENTE: reconstruir/guardar/comparar ahora(últimocandidato96e antescorreccióndelgetter), esperarREDaislado y corregir; no declarar todavía subsanación. NoHARD_BLOCKER.


### NEXT_ACTION actualizado — 54f706e0, general2348, RED49437724356
General49435723792 preservado2348ffe2:8f7756/7675/46/35;3d7670/7590/45/35;candidato7805/7725/45/35. Comparadorambasreferencias0nuevosfailed/0pendingnuevos/0ausentes/0suitesnuevasfallidas. PERO candidato2Unhandled57P01enP0RealPgWriters AFTERALL(usuario/puertoSINTÉTICObtangop0/24264, endingtrue/endedfalse), noaceptarGREEN. afterAlldeeseharness(noassertniwritersP0)seajustaahora conobserverClient(pool.options), espera250x20mspg_stat_activity=0sinself, awaitobserver.endantesepg.stop, sincapturar/ocultarerrores. Paraequivalenciaestricta delúltimogeneral overlaySOLOesteafterAllenlostresroles, nuncaarchivoP0entero(cadaSHAconservaasercionesoriginales).
RED49437724356esdistintoalREDcontableprevio:1C5seleccionado/27excluidosCLI(no.skipnuevo),rawSDKfee2ignorada(entryfee.6no1.2,allocation.4no.8,PnL7.12no6.72); fee3trasborrarlotedeja1watcheractivo. Testactual8083250entregacomisionesmediantefakeVenuegetFills, noAPIcontablepara primerfee2/3; mantieneAPIreplaysparaidempotencia. Corrección54f706e0 YA PUBLICADA(runtime+workflowtrigger), pendienteleerRUN: finishBuy(observeDelivered)posponeatajosoloprimerpollsiACKtrue;ACKfalsecontinúarecuperandodelDBsinred. GettergetLegacyBuyCompletionahoraFIFOlockantesorden, reconoceposausenteACKtrueSOLOsihelperreconcileLegacyBuyFees(verifyOnly=true)pruebametadataLOT+trades+matches+allqtysold+feesreales+owners/modos. verifyOnlynoactualizaniLOTniPNL. Sinpruebaambigua→failclosed; cerradoACKfalseNOseasumeentregado. NOscheduler niAPIHTTP niotroproductornuevo.
SIGUIENTEEXACTO: consultarActionshead54f706e0997d227ebc29b8cc175bcc51618e4923;debe125/125+tsc0(sihayTSdiagordinarycorregir). PreservarREDraw yGREEN125. Leerworkflowgeneralactual y añadiroverlayafterAllportátil usandooverlaycheckout(candidatepath) y extracciónsoloafterAll→antesasyncfunctionseedCycle; conservarasercionesP0porSHA yverificarbytehashwriters099102runtime. Lanzarúltimogeneral[general]conlostresrolesidénticoharnessdequiescencia(razónrepetición:condicióndeharnesscorregida);nootraauditoría/noREDanteriores. Confirmarbuild/tsc,candidatoUnhandled0, comparadorporroute/fullName/statusconmultiplicidad(0ausentes/nuevosfail/skips), IDCAallPASSenfullnoconaisladocomoexcusa. Preservartodobitexactgzip+SHAyIssue29. NOdeclararcierreantes.


### Estado exacto tras SDK histórico + recuperación BUY consumido
33f5ec40: run49441145236 SUCCESS125/125(28+68+5+24),tsc0,0Unhandled. YA validadocicloSDKreal: fee2/3 vía getFills congetOrderFILLED presente, created_atfisicoantiguo12/14(sinfalsearfecha). EndpointstrictorderIdprefiereRAWrealantescumulativogetOrdersinfee. getLegacyOrderFillAggregateexponefillKindMINparaenriquecercursorcumulativeconSUMdeduplicadoRAWsinmezclarrepresentaciones(C7SDKfee0exacta). I1negative sinlado permanece igual yPASS, filtrostricto explícitoañadido trasdetectarlo. NOnuevoescánerpermanente.
Luego dc8723ac añadeconsumidor explícito onBuyConsumed para BUYcerradoSINACK: proofLOT/FIFOqty/owners/modos/feesleealldurable, nofabricaposiciónnoinvocaonPositionOpen. PrivateTradingEngine.settleConsumedLegacyBuyquitaexposiciónpropia/cachésolosiidentidadcoincide. GetCompletionconsumedpermiteACKfalseconsinprobarentregaprevia: se entregacallbackconsumidonuevo yreciénACK. Cableado2sitiosrecovery/nativeBUY. C5simulaefectoantesACKperdido(alterminarventasresetmetadataACKNULLreserva100), load+recoverreal2veces,exige0exposición/0reserva/noposición/PnL21.74.
Run49442136037fallópor2erroresordinariosNOmoneybug: intentRowhelperNOincluyereserved_quote_usd→NaN; tipolocalOpenPositionNOteníavenueOrderId(peseatrackLegacyyaasignarlo). Se corrigeahoraSQLdirectoparametrizadoenesetestyvenueOrderIdopcionalentiporeal. LedgerRowshelperTAMPOCOincluyeACK: prueba temporal corregidaaSELECTACK explícito/expecttruthy paraevitaroráculofalsodeundefined. ACKBUYahoracomparteFIFO→ordencomoapplier/getter paraevitarordeninversoreservalibera. NUEVOrunfocaldisparadoconcambiodeworkflowTypeScriptstep: consultarHEADdelcommitdeestecambio. Esperar125+tsc0.
General49435723792rawpreservado2348ffe2,comparison0newfail/skip/absentambasrefs;45falloshistóricoscompartidos,perocandidato2UnhandledP0PG57P01. HarnessP0ONLYafterAllcorregido747e9e4:Client(pool.options),pg_stat_activity0excluyendopropio,observer.endantesepg.stop, sincapturarerrores. NOwritersniassertP0ni099102tocados.
NEXT_ACTION URGENTE: validarfocaldelúltimoHEAD;preservarSDKRED49437724356 yGREEN12533/último enGitHub. FINALGENERALnecesitaharnessafterAllequivalentepara3roles. Workflowactualgeneralcheckoutroot(default);cambiarpathruntime+defaultsrunworking-dirruntime, segundo checkoutcandidato pathsiblingoverlay-p0-harness(cuidadonoVitestdescubracopiadeltestdentrodelruntime). ExtraerSOLOafterAllharnessnuevohastaantes"async function seedCycle", reemplazarmismobloqueenP0testdecadaSHA(nocopiartodoP0test), hashbyteprefix+suffixinvariable. OverlaydespuésdelpasoRecordgitdiffcleanantesnpmci. Tresroles8f/3d/candidatefetchdepth0/anclasgitcat-fileyaokay. Insertarúltimogeneral[general]SOLOtrasfocalverde(no repetirinfra/REDanteriores). Mainfocalseomiteenmensajes[general]. FinalrawJSONgzipbase64enlogsconSHA,copiar.gzycompararmulticonjuntoroute/fullName/statusincluyendoemptyfailedsuites,errorUnhandled,skip/absent. Todosfilepathsahoracwd/runtime, normalizar/server/antesdecontrastarestoruns. ConfirmarfullP0PASSy0Unhandledencandidato,nousaraislamientocomoexcusa. PublicarIssue29todavíapendiente;noHARD_BLOCKER.


### General final con overlayequivalente encolado
Runtime5e02a50d: focal49443291606 estabaenprogresoalpreservarRED/SDKGREEN. SDKRED49437724356 y125GREEN49441145236guardadosbitexact(conshaoriginalcatJSON)en60017134. CheckpointIssue29publicado7720630302. Yaexisteworkflowgeneralnuevo:checkoutruntime+overlaysiblingoverlay-p0-harness(evitaVitestdescubrirduplicado). SoloafterAlldelharnessP0seextraedeltemplatecandidato yseaplicaacadaSHA, conservando/hashprefix+suffix byteexact(imports/aserciones),changedpaths<=P0test. Fifo/escritores/migsintactos. Seencolacon[general]detrásdelfocalpormismaconcurrencygroup;maxWorkers1Node22.16PG18mismascondicioneshistoriacompleta.
SIGUIENTE: consultarfocal49443291606;si125+tsc0marcarciclocompletado. Consultarúltimorun[general]HEADdelcommitdeestecambio hasta3jobscompleted(45históricospuedengenerarworkflowFAIL;noocultar). Exigircandidato0nuevosfailed/absentes/skips/failedsuites y0Unhandled,allP0PASSenfull,tsc/build0porrol;reportarhistóricosincluyendo12suitesvacíaspreexistentes sininventarGREENgeneral. Si focalfuerojo, corregirerroresordinariosynoatribuirfalsobloqueo;generalbaselinesconoverlayquedanaprovechablessinrepetirinútilmente. Preservarrawlogs/JSONgzip+SHA. Comparadornormalizarrutas/runtime/servera/server antescruzarruns. InformeFinalIssue29yBITACORA/CONTINUATIONaúnpendientes. NOterminaranticipadoniusarveredictofinalhastaevidenciacompleta.


### Corrección real detectada por el nuevo caso ACK perdido — candidato final encolado
Focal49443291606(5e02)NOesGREEN:27/28+68+5+24;tsc0. C5SQLcorrectoyaexigelareserva=0 ydetectó100. LogsrecoverymostraronlotId=1, nocoid: intent.lotIdesPKinternadelaantiguaposición,NOLOTIDnegocio. SettleConsumedrechazócorrectamentescope;NOrelajarconsumidorniceros. Correcciónactual: al reconstruirBUYsinpospendingconsultarGetBuyCompletionyusarlotIdauténticodelapOSodepruebaLOTcerrada;fallbackcoiduncertaintynúmerodePKNUNCAcomolotIDBUY. SELLconservasucontratoLOTID. CódigoafectadosolotradingEngine.recover;consumidormantienescopeestricto.
General49443765763(de c5777aa9)continúa3rolesconoverlayafterAllequivalente;baselines8f/3dSONválidos/aprovechables,nodebenrepetirseporcambiosencandidato. Elcandidatointermedioderunpuede tenerC5rojo100, conservarcomoevidencianocierre. Workflowadmiteahoramensaje[candidate-only]: matrixsolo1candidate, mantienemismoOS/NodePG/workerdir/runtime/harness. MainfocalTAMBIÉNejecuta125porqueelmensajeno contiene[general]. NuevoRUNdelcommitdeestecambioquedaencoladotrasgeneralpormismaconcurrencygroup.
NEXT:consultarrunHEADnuevo[candidate-only],exigirsus125+tsc0,yfullcandidatecon0UnhandledP0allPASSybuild/tsc0.CompararSUJSONcontra8f/3d49443765763(sinrepeatbaselines), multiconjuntoroute/fullname/status+emptysuites,0newfail/pending/absent. Preservar3rawfull+125nuevo+manifestsha;33SDK125previoya60017134bitexact. General45históricoscompartidosnodeclaraallgreen.ReportarveredictofinalsolocuandoC5yrestocriterioscomplete. Checkpointpublicoactual7720630302.


## ENTREGA CONTRACTUAL FINAL — runtime df67043c / run49444311110

**B1-CIERRE CONTRACTUAL SUBSANADO — PENDIENTE DE CERTIFICACIÓN TANGO.**

Informe completo publicado: https://github.com/luisdepargabitcon/Kraken-Autotrade/issues/29#issuecomment-7721207550

- Runtime validado: df67043c9696ea5cff12d36a316ac81b862889d9. Evidencia final: 0c0e547e15b91743360b3f6a061ab49ab1986b5d.
- Focal definitivo125/125 (28contractuales+68B1+5diagnósticos activos+24adyacentes), exit0; TypeScript0, build0.
- General final7805/7725PASS/45FAIL/35PENDING; las dos referencias equivalentes tienen45FAIL/35PENDING (8f:7756/7676PASS;3d:7670/7590PASS). Comparación multiconjunto con ambas:0nuevos failed,0nuevos skips/pending,0ausentes,0nuevas suites fallidas. **9suites fallidas sin aserciones compartidas**, no12. Se conserva y declara el FAIL general; no es repositorio totalmente verde.
- Cero errores no gestionados. P0 completo99/99 en general; además canonicalAccountingJourney1/1, P0AccountingWriters32/32, S5Http1/1 y diagnosticInvariantViolations5/5: cerradas las siete regresiones de la contraauditoría sin excusa de ejecución aislada.
- Ciclo SDK auténtico simulado solo en venue: primeraSELL7.12→6.72→6.32; segunda16.02→15.42; final21.74; inventario0.6/exposición60 tras parcial y0 tras cierre; BUYhistórico1/100/3; dosmatches FIFO suman1. Fee tardía después de borrar lote no restaura inventario. Unknown≠cero exacto; C7 verifica cero por SDK y cursor cumulative.
- C5 reinicia/replay y fuerza pérdida del ACK con reserva100 y BUY totalmente vendido: consumidor onBuyConsumed no fabrica posición, recupera LOTID probado en vez de PK interna de posición, deja reserva/exposición0, ACK estable en segundo recovery y PnL21.74.
- Harness P0 modifica solo afterAll, con observer real/pg_stat_activity0 y cierre antes de epg.stop, sin ocultar errores. Mismo bloque aplicado a ambas referencias y candidato; imports y aserciones intactos por SHA256. Los64blobs protegidos (namespace P0 y migraciones099–102) son idénticos a61205b38.
- Brutos bitexactos, gzip y SHA256 bajo AUDITORIAS/TANGO_7457906744/B1_REMOTE_RUNS/49444311110/; referencias bajo49443765763/. REDSDK49437724356 y primerSDKGREEN49441145236 también preservados. Intermedios rojos no se presentan como entrega.
- Solo rama autorizada. Sin VPS, NAS, staging, producción, ORIÓN, órdenes/datos/DB reales, merge, deploy ni gastos nuevos. Local y cambios ajenos preservados. No se añadió escáner masivo permanente de fees; se reconcilian observaciones auténticas/replay.

**NEXT_ACTION: certificación independiente de TANGO.** No quedan tareas de implementación/validación de esta entrega. Los45fallos generales y9suites vacías compartidos quedan declarados como deuda histórica, no silenciados ni convertidos en éxito. No iniciar ampliaciones, nuevas auditorías, merge, despliegue o activación REAL sin la orden correspondiente.




## CONTINUIDAD P3 HANDOFF — CIERRE DE HANDOFF DURABLE SIM VALIDADO — PENDIENTE DE CERTIFICACIÓN TANGO — 16/12/2026

Subsanación autorizada únicamente sobre el handoff de entrada simulada candidata. No se repitieron P0/R6/B1/P1/P2, ni 288 backtests ni auditorías completas.

| Contrato | Resultado |
| --- | --- |
| Atomicidad SIM | `createSimulatedEntryHandoff` hace ciclo+orden+debito+counters+evidencia en una transacción PostgreSQL con lock por `entrySignalId`; replay idéntico es no-op verificado por evidencia. |
| Evidencia autoritativa | La reconciliación ya no acepta ciclo+orden como prueba: exige writer `IdcaEngine.checkEntry.simulatedAtomic` y `simulationWalletHandoff` completo en la orden. Orden sin evidencia permanece unknown. |
| Cambio de política | Pending incierto se recupera aunque V2 cambie a legacy/disabled y vuelva; permanece bloqueado y no permite nueva compra ni débito. |
| Concurrencia | BTC/ETH sobre la misma wallet se serializan por fila bloqueada; counters y balances reconcilian exactamente; insuficiencia revierte todo. |
| Alcance | Solo camino SIM/candidato nuevo. LIVE/REAL, salidas, escritores certificados, FIFO/ledger, schema y migraciones 099–103 intactos. |

### Validación
- Focal remoto 49772699879: **129/129 PASS, exit0**; incluye 3 consumidores reales P3, ACK perdido/reinicio/proceso nuevo, pending V2→legacy→V2, atomicidad/idempotencia y concurrencia BTC/ETH. TypeScript impactado/general y build correctos.
- Protección por función: status `passed`; 172 funciones originales verificadas, 6 funciones de orquestación en alcance, 4 blobs protegidos deliberadamente modificados. Schema/migraciones intactos.
- General comparativa 49773809958: P1 `7821/7763/42/16`; P3 previo `7891/7833/42/16`; candidato `7893/7835/42/16`.
- Comparación multiconjunto contra ambos controles: **0 nuevos failed, 0 nuevos pending/skips, 0 ausentes, 0 archivos fallidos nuevos**. Los +2 tests son passed: handoff atómico/concurrencia y pending bajo cambio de política.
- SHA256 brutos: focal `c914b897e80793fa09a350464124b266ff26b974da1f77abb4b30df3dab18795`; general P1 `d199be29393e4a12318efc201d304bfa880708bc744a3b2c2a1e8ebc73594c97`; P3 previo `f71c76dbcd8817743fb85ad7829d11fdf5c014ad42f72a0624dc415220a73196`; candidato `78297e50f7344ef2050f8c700455513f8eca5178066903cb4893b8ac04e1a8a9`.

### Commits principales
`366c39e2` handoff atómico/pending; `51ba47ac` casos RED/GREEN; `5362a8ac` evidencia de reconciliación; `f0cb7b08` fixture con evidencia; `f6be14e7`/`348ff466` invariante AST acotada; `478658df` matriz general. Runtime funcional final contenido en `5362a8ac`; HEAD documental/workflow se informa en la entrega.

### Límites
Suite general sigue roja por deuda histórica compartida: 42 failed y 16 pending. El gate demuestra handoff durable SIM, no certifica economía ni autoriza REAL. Sin merge, despliegue, VPS/NAS/producción/ORIÓN ni órdenes reales.
NEXT_ACTION: revisión independiente TANGO de este delta; P4 salidas/SMART EXIT no iniciado.


## CONTINUIDAD P4 SUBSANACIÓN — CONTRATO DE SALIDAS Y SMART EXIT — 17/12/2026

Orden TANGO 7776343261; HEAD protegido `fe10a34a`. Cuatro contratos subsanados; runtime funcional `ebf7f4b0` (política `273bb9bf` + tests). P4 previo queda SUPERSEDED.

| Contrato | Resultado |
| --- | --- |
| SMART EXIT real | `IdcaSmartExitPolicy` delega en `SmartExitEngine.evaluate` (score/régimen/umbral efectivo/fee-band/confirmaciones); scope aislado `idca:<pair>:<cycleId>:v4`. Sin motor ni indicadores duplicados; `SmartExitEngine`/StateManager intactos. |
| Pisos consolidados | `computeProtectiveFloor` = max(BE neto, Chandelier, trailing adaptativo ATR vía `computeDynamicTrailing`, profit-lock armado, `protectionStopPrice` durable); monotónico; parámetros solo explícitos (sin defaults económicos). |
| Persistencia | Seeding durable SOLO para candidato; avgEntry/totalQuantity reconciliados cada evaluación; recompra actualiza pisos. Legacy OFF/live no siembra. |
| Aislamiento | Candidato solo simulation; live/desconocido → legacy. Order flow gated `unavailable_reliable_source` (nunca inventado). |
| Panel/PATCH | Parámetros admitidos del contrato en `SalidasTab` (etiqueta EXPERIMENTAL·sim-only, estado efectivo, REAL=legacy); `idcaConfigPatch` valida rangos. |
| Calidad datos | `assessCandidateCandles` (cerradas, OHLC finito, sin dup/gaps, regular, ≤2h); degradado suprime SOLO discrecional, nunca protección ni fail-safe. |

### Validación
- Focal remoto 49849734249: **SUCCESS, 226/226, exit 0**; protección por función PASS; tsc impacto/general y build PASS.
- Consumidor real `idcaP4ExitConsumer.test.ts` 2/2: PG desechable + Engine real — PATCH→pg→readback→`handleTrailingState`→`executeExit` vende 1× exacto; legacy no dispara.
- RED→GREEN remoto: 49847985626 (TS2304), 49848630594 (fixture no determinista → fake clock).
- General comparativa `49850301046`: candidato `7926/7868/42/16` vs P3 `7893/7835/42/16` — **0 nuevos failed/ausentes/pending/files-fallidos**; +33 passed. Brutos archivados `P4_REMOTE_RUNS/49850301046/`.
- HEAD remoto final `d07430b6`; runtime funcional `ebf7f4b0`.

### Límites
SMART EXIT no sustituye fail-safe ni protecciones (OCO existente, fail-safe siempre gana). Cero confirmaciones persistidas → reset post-restart no autoriza salida. Economics no re-evaluados (orden prohíbe repetir 288). Sin merge/despliegue/REAL.
NEXT_ACTION: extraer comparación general, archivar brutos, publicar Issue 29; veredicto PENDIENTE DE CERTIFICACIÓN TANGO. P5 no iniciado.


## CONTINUIDAD P4 RESIDUALES + P5 CONJUNTA — 16/12/2026 (EN CURSO)

Orden TANGO 7782876094; HEAD protegido `fc7cc390`. Runtime funcional `a97bb5de`; HEAD workflow `09563d12`. Focal remoto `49915370423` SUCCESS — 242/242 exit 0.

| Contrato | Resultado |
| --- | --- |
| A suelo durable | `exit_protection_checkpoint` durable por ciclo; restore tras restart; stale por base/política ignorado; excluido de la purga. |
| B aislamiento/decisión única | Seeding solo-candidato; tp_armed→trailing con fila fresca; `serializedEval` por ciclo + revalidación durable pre-escritura; sin doble venta. |
| C scope/obs/config | Scope `idca:pair:cycle:mode:v4`; observación estrictamente creciente; resets en datos/config/base/OFF→ON; parámetros explícitos. |
| D readback | `/config/effective` con exitPolicy requested/effective/reasons + diagnósticos por par para el panel. |
| P5 conjunta | Ciclo completo BTC+ETH real Engine+PG: compra→armados→trailing→venta×1→cartera→restart. Defecto real corregido: cierre sim ahora pone a cero capital, acumula coste realizado y abona cartera (writers certificados, contrato intacto). |

### General final — run 49916432530
- candidato `7942/7884/42/16` vs certifiedP3 `7893/7835/42/16` vs deliveredP4 `7926/7867/43/16`.
- **0 nuevos failed/ausentes/pending/skips/files** vs ambos controles; +49 assertions todas passed.
- Flaky declarado: `idcaP0RealPgWriters` +1 fail solo en el brazo deliveredP4 (control).
- Evidencia + SHA256 en `AUDITORIAS/TANGO_7457906744/P4_REMOTE_RUNS/49916432530/SUMMARY.md`.
NEXT_ACTION: publicación Issue 29. Veredicto: P4 RESIDUALES + P5 PENDIENTE DE CERTIFICACIÓN TANGO.


## CONTINUIDAD P4/P5 CIERRE CONTABLE SIM — ORDEN 7799179285 — 17/12/2026 (EN CURSO)

Orden TANGO 7799179285; HEAD protegido `8f479a97`. Runtime funcional `34ee815c`. Validación remota única en curso: run `50015505683` (focal `[p4]` + general 3 brazos `[p4-final]` en el mismo run).

| Contrato | Resultado |
| --- | --- |
| Venta SIM transaccional | `recordSimulatedExitHandoff` (réplica del patrón P3 de compras): una sola tx — `pg_advisory_xact_lock` por `exitSignalId`, replay durable leyendo `simulationWalletHandoff.exitSignalId` de la orden persistida, `FOR UPDATE` ciclo+cartera, guards fail-closed (`IDCA_SIM_EXIT_WALLET_UNDERFLOW`, closed/status/mode/pair mismatch), evidencia JSON durable en la orden. Aplicado en `executeExit`, `executeTrailingExit`, `executeBreakevenExit` y TP parcial `armTakeProfit`. |
| Capital/coste/fees/parciales/PnL | `usedBalanceUsd` baja por **coste liberado** (proporcional en parciales, `capitalNow` en cierre total), no por bruto. Ejemplo exacto TANGO verificado: dos ciclos $50 → venta a $55 → used=50.00, available=955.00. Fee sim `executionFeesJson.takerFeePct` persistido por orden; PnL neto duradero. |
| Checkpoint durable | `recordExitProtectionCheckpoint` con advisory lock `idca_exit_cp:<cycleId>:<economicKey>`; CAS monotónico — solo inserta floor > último para mismo economicKey+fingerprint; aislamiento par/modo; excluido de la purga; `durableUncertain` fail-closed para lo discrecional. |
| P5 consumidores reales | `idcaP5JointLifecycle` reescrito: entradas por `performEntryCheckForTest`→`checkEntryForTest` real (sin `createSimulatedEntryHandoff` directo), safety real, `handleActiveStateForTest`/`handleTrailingStateForTest` reales, restart con wipe de memoria. 4 combos: legacy/legacy, V2/legacy, legacy/V4 (SMART EXIT como motivo real de venta, score 3/3 VOLATILE EMA+MACD), V2/V4 BTC+ETH simultáneos en cartera compartida. |
| Puerto contable | `idcaP5SimClosePort` 6/6: ejemplo numérico exacto, liberación proporcional parcial, underflow atómico (sin estado parcial), concurrencia single-sell, replay durable post-"restart", CAS checkpoint + purge. |

### Validación local
- `idcaP5SimClosePort.test.ts` 6/6; `idcaP5JointLifecycle.test.ts` 4/4; `idca_p3_protection.ts` PASS (carve-outs documentados para los writers del puerto); tsc `tsconfig.p4-impact.json` PASS (incluye ambas suites nuevas + workflow targets).
- Defecto de entorno corregido en fixtures: columna `started_at` sin TZ leída ~1h adelantada → edad de posición negativa → guard `minPositionAgeSec` (fail-safe correcto) rechazaba score. Backdate en fixture; el guard del engine se comporta correctamente.

### Remoto — única validación general final
- Run `50017732880` (HEAD `cf86d878`): **focal SUCCESS — 249/249, exit 0**, protección PASS.
- General 3 brazos: candidato `7949/7891/42/16` vs certifiedP3 `7893/7834/43/16` y deliveredP4 `7926/7867/43/16` → **0 nuevos failed/ausentes/pending/archivos**; +56 assertions passed; +1 flaky (`idcaP0RealPgWriters`) solo en controles.
- Run previo `50015505683`: focal verde pero candidato +20 por fingerprint de `clearExitState` (wipe del mapa de política, contrato B) — aprobado en `idca_replay_ports.ts`, replay 32/32 local.
- Evidencia + SHA256 en `P4_REMOTE_RUNS/50017732880/SUMMARY.md`.
NEXT_ACTION: publicación Issue 29. Veredicto: P4/P5 CIERRE CONTABLE SIM Y CICLO INTEGRAL VALIDADO — PENDIENTE DE CERTIFICACIÓN TANGO.


## CONTINUIDAD P6 CIERRE INTEGRAL — ORDEN 7808172609 — 17/12/2026 (EN CURSO)

Orden TANGO 7808172609; HEAD protegido `8f0ce1e9`. Candidato `1448aff6`. Última fase del plan original — sin nuevas fases intermedias.

| Residuo | Resultado |
| --- | --- |
| 1. Puerto SIM endurecido | `recordSimulatedExitHandoff`: `expectedQuantity` (cierre total liquida fila fresca FOR UPDATE; fees/slippage escalados a qty real), `expectedStatus`, rechazo de ciclos `needs_reconciliation`/`accounting_uncertain`, `cycleExtraPatch` restringido a whitelist `SIM_EXIT_EXTRA_PATCH_ALLOWED_FIELDS` aplicado antes de writer-contract/invariant de la fila final. Call sites: `executeExit` pasa `expectedQuantity`; `executeTrailingExit`/`executeBreakevenExit` cierre total sobre fila fresca; `armTakeProfit` conserva `intendedQuantity` parcial + identidad de transición. Tests: drift fee/qty exacto, bloqueo transición/estado, extraPatch rechazado, rollback inyectado ×3 fronteras (after_cycle_update/after_wallet_update/after_order_insert), ACK perdido post-commit = no-op durable. Suite 14/14. |
| 2. P5 escenario V2+V4 BTC+ETH | Trailing Buy L1 real: `evaluatePair` arma (manager.getState armed), caída trackea localLow, rebote ≥0.5% confirma → compra real por checkEntry con trailingBuyEntry. ETH concurrente en cartera compartida (guard real btc_breakdown_blocks_eth respetado — entrada antes de dip>10%). Safety obligatorio en ambos (buyCount+1, orden, cartera). **Proceso Node nuevo** (spawn tsx, misma PG, deny-IO): #1 pre-commit lee checkpoint durable con `economicKey` = identidad económica post-safety; #2 **comitea las dos ventas** restaurando protección solo de filas durables (0 llamadas reales). Fallos de lectura (`getLatestExitProtectionCheckpoint`) y escritura (`recordExitProtectionCheckpoint`) suprimen smart_exit sin bloquear suelo duro. Conservación `avail+used == 1000+realized` por paso con fees 1% entrada+salida. Suite 5/5. |
| 3. Manifest integral | `AUDITORIAS/TANGO_7457906744/P6_INTEGRAL_MANIFEST.md`: inventario, matriz de estrategias, protección por blob/símbolo/hunk (delta SIM autorizado), migraciones 099–103 (orden/compat/rollback sin ejecutar), clasificación 42/16/24 por dominio/impacto + flake P0 control, equivalencia old→new del test renombrado (`idcaExecutionScopeFlow` executeExit sim), bloqueantes de promoción + plan respaldo/verificación/reversión. |

### Validación local
- `idcaP5JointLifecycle.test.ts` 5/5 (incl. nuevo escenario P6); `idcaP5SimClosePort.test.ts` 14/14; `idca_p3_protection.ts` PASS; tsc `tsconfig.p4-impact.json` PASS.
- Hallazgos de entorno resueltos en fixtures: `last_buy_at`/`started_at` sin TZ (~1h adelantadas) → cooldown de safety y guard de edad del SmartExitEngine actuaban correctamente; normalizados por backdate.

### Remoto — única validación general final — COMPLETADA
- Run `50092576651` (runtime `1448aff6`): general 3 brazos OK comparado (candidato 7958/7900/42/16, 0 nuevos failed/pending); focal FAIL solo por tipos estrictos en suites nuevas → corregidos `7a444642`.
- Run `50094154548` (HEAD `41853663`, HEAD final): **focal SUCCESS 15/15 files, 258/258 tests, protección PASS, tsc+build PASS**; general: certifiedP3 7893/7834/43/16 · deliveredP4P5 7949/7891/42/16 · **candidate 7958/7900/42/16** → multiconjunto: **0 nuevos failed/pending/archivos** vs ambos controles; las 9 ausentes vs P4P5 = nuevas pruebas P6 passed; +1 fail certifiedP3 = flake P0 control.
- Evidencia + SHA256: `AUDITORIAS/TANGO_7457906744/P4_REMOTE_RUNS/50094154548/`.
NEXT_ACTION: comprometer evidencia/docs (docs-only, no requiere re-run), BITACORA, publicar entrega definitiva en Issue #29. Veredicto: **P6 — IDCA INTEGRAL CANDIDATO, CIERRE TÉCNICO Y PLAN DE PROMOCIÓN — PENDIENTE DE CERTIFICACIÓN TANGO.**

## CONTINUIDAD P6 SUBSANACIÓN RESIDUAL — ORDEN CONTRAUDITORÍA comment-7818807949 — 17/12/2026 (EN CURSO)

Contrauditoría TANGO aceptó la evidencia de regresión P6 y retuvo certificación por 3 residuos estrictos (sin P7, sin re-auditorías). HEAD remoto verificado `3a297682`; candidato subsanación `6100e64d`.

| Residuo | Resultado |
| --- | --- |
| 1. Vigencia económica bajo lock | `SimulatedExitHandoffInput.expectedEconomics {quantity, capitalUsedUsd, buyCount}` revalidado bajo `FOR UPDATE` tras el chequeo de estado; divergencia → `blocked:"identity_stale"` sin efecto. `executeExit`/`armTakeProfit` reevalúan UNA vez con fila fresca (cota `identityRetried`); `executeTrailingExit`/`executeBreakevenExit` retornan (siguiente tick reevalúa; protección dura nunca bloqueada). Telemetría SIM publica valores comprometidos (`payload.committedQty/committedNetUsd/releasedCostCommittedUsd`; `executedAmount` = soldQty real). Tests nuevos: drift qty, drift coste misma qty, señal invalidada (TP/BE), parcial obsoleta, evaluación legítima autorizada, replay sin duplicado. Puerto 19/19. |
| 2. Harness P5 — defecto corregido en origen | `p1IsolatedPostgres` arranca con `timezone=UTC` (el driver asume UTC; antes heredaba Europe/Paris → `started_at`/`last_buy_at` ~+1h futuro). Eliminado TODO el SQL manual de fechas; `cooldownMinutesBetweenBuys` explícito en config. Concurrencia efectiva: dos hijos `engineChildInspect` en `Promise.all` comiten ventas sobre la cartera compartida → 1 venta/ciclo. Spies realmente invocados: `toHaveBeenCalled` en ambos; write-fail movido a trail(11) (pico nuevo → escritura real requerida); diagnósticos `durableWrite:"failed"`/`durable_state_uncertain` comprobados. Sin afirmación de reinicio de scheduler. Suite 5/5. |
| 3. Manifest rectificado | `P6_INTEGRAL_MANIFEST.md`: conteos +9 vs P4P5 y +65 vs P3 (totales); flake P0 sin causa demostrada; tabla secuencial vs concurrente + separación proceso frío/reintento/nueva entrada; 102 reclasificada widening (DDL revisado — no aditiva); estado real de 095/096/098 (no registradas en `MIGRATIONS`); revert de código condicionado a compatibilidad; restauración de respaldo NO automática si hubo movimientos posteriores. |

### Validación local
- `idcaP5SimClosePort` 19/19; `idcaP5JointLifecycle` 5/5; suites hermanas que comparten el helper PG 65/65 (effectiveConfig, exitInstructions, smartExitState, P3 durable+engine, P4 consumer); `idcaReplayPorts` 14/14; `idca_p3_protection` PASS (carve-outs P6-residual registrados); tsc impacto PASS.

### Remoto — COMPLETADO
- Run `50152778908` (`6100e64d`): **focal SUCCESS 15/15 archivos, 263/263 tests, protección PASS, tsc+build PASS**; general: certifiedP3 7893/7835/42/16 · deliveredP4P5 7949/7891/42/16 · **candidate 7963/7905/42/16** → multiconjunto: **0 nuevos failed/pending/ausentes** vs ambos controles; +14 passed vs P4P5, +70 vs P3; flake P0 verde en los 3 brazos (sin causa demostrada).
- Evidencia + SHA256: `AUDITORIAS/TANGO_7457906744/P4_REMOTE_RUNS/50152778908/`.
NEXT_ACTION: comprometer evidencia/docs y publicar en Issue #29. Veredicto: **P6 subsanación residual — pendiente TANGO.**

## CONTINUIDAD P6 SUBSANACIÓN RESIDUAL 2 — ORDEN CONTRAUDITORÍA comment-7825234935 — 17/12/2026 (EN CURSO)

Segunda contrauditoría TANGO: único bloqueante — las 4 rutas SIM reintentaban directamente con la autorización económica obsoleta tras `identity_stale`. HEAD de referencia `415bec96`; candidato `2b862f02`.

- **Corrección:** eliminados `identityRetried` y los bloques de reintento directo en `executeExit`, `armTakeProfit`, `executeTrailingExit`, `executeBreakevenExit`. `identity_stale` → retorno sin efecto; la evaluación ordinaria rederiva la autorización sobre la fila actual. OCO no consumido pre-llamado (verificado en despachadores); protección dura reevalúa.
- **Pruebas:** consumidor real sobre PG real — señal obsoleta → cero efecto en las 4 rutas (incl. parcial que no arma); señal vigente posterior → una sola venta con telemetría comprometida.
- **Validación local:** puerto 22/22, lifecycle 5/5, gate PASS, tsc PASS.
- **Remoto `50189671010`:** focal SUCCESS 15/15 archivos, **266/266 tests**; general candidate `7966/7908/42/16` → **0 nuevos failed/pending/ausentes** vs ambos controles; +17 passed vs P4P5, +73 vs P3; flake P0 verde.
- Evidencia + SHA256: `AUDITORIAS/TANGO_7457906744/P4_REMOTE_RUNS/50189671010/`.
NEXT_ACTION: comprometer evidencia/docs y publicar en Issue #29. Veredicto: **P6 subsanación residual 2 — pendiente TANGO.**

## P6 subsanación residual 3 — comment-7826841858

Tercera contrauditoría TANGO: la 4-route fix se aceptó pero certificación retenida por re-autorización — `IdcaExitManager` cachea economía y solo reconciliaba bajo candidata; la evaluación legacy-SIM derivaba `fail_safe` de AVG obsoleto mientras el puerto autorizaba la fila fresca. HEAD ref `e9853462`; candidato `aeccfbea`.

- **Corrección:** reconciliación económica de `evaluateExitSignals` extendida a SIM bajo cualquier política (failSafeTrigger/breakEven desde avg vigente, qty, high-water); armed-seeding solo-candidata; LIVE legacy congelado (byte-equivalente P3). Sin fórmulas/política nueva.
- **Contrato-B re-alcanceado** a la nueva invariante certificada (SIM reconcilia economía; LIVE legacy congelado — test dedicado; aislamiento de campos armados intacto). Rectificación: `armTakeProfit` sin caller ordinario.
- **Pruebas:** dispatcher real + spy sobre puerto real — drift consistente → rechazo, cero orden/crédito/transición; eval a 84 no vende; señal válida = una venta; hard stop armado vende tras rechazo.
- **Remoto `50204601983`:** focal SUCCESS 15/15, **269/269 tests**; general `7969/7910/43/16` → **0 nuevos pending/ausentes**, **+1 failed `LIFE_R8_03`** (subsistema LIFE ajeno, pasa local, ausente de runs previos → intermitente sin causa demostrada); +19/+75 passed vs controles (+2 vs `2b862f02`; totales +76/+20/+3 — aritmética rectificada por TANGO comment-7834579743).
- Evidencia + SHA256: `AUDITORIAS/TANGO_7457906744/P4_REMOTE_RUNS/50204601983/`.
NEXT_ACTION: publicar Issue #29. Veredicto: **P6 subsanación residual 3 — pendiente TANGO.**

## Veredicto TANGO comment-7834579743 — P6 congelado + gate SPOT

- **P6 funcional IDCA aceptado y congelado** en `aeccfbea`/`db5fc887`. Prohibido reabrir/mejorar.
- **LIFE_R8_03 aislado:** 40/40 verde por revisión (control `e9853462` + candidato), archivo+focal, mismo entorno/deps; blobs byte-idénticos; timeout CI 5000 ms no reproducido → **pendiente de integración general SPOT, no atribuible a IDCA**. Evidencia `R8_LIFE_R8_03/`.
- Aritmética rectificada (+19/+75/+2 passed; +76/+20/+3 total). AGENTS.md existe; CORRECCIONES_Y_ACTUALIZACIONES.md ausente (documentado).
NEXT_ACTION: publicar respuesta breve en Issue #29. Veredicto: **P6 congelado; único gate pendiente SPOT — pendiente TANGO.**

## SUBSANACIÓN INTEGRAL — ORDEN 7850007060 + 7851024366 — 18/12/2026 (EN CURSO)

Rama de trabajo ÚNICA: `integration/bot-integral-20261218` (worktree `nexa-bot-integral`). HEAD previo `793bc5af` verificado contra remoto. Base comparativa C `5a63e398` (NO la punta IDCA — los commits `bffbd649`/`57d5ef1e` de la rama IDCA quedan como evidencia conservada, no incorporados).

- **I:** `git rm` 84 rutas `deploy/orion/`; tests repunteados a `nexa-v2/bff`; idempotencia previa a MAX1/capital; NOT EXISTS canónico; test durable corregido (ganador observado + replay presupuesto agotado + fixture ajena). Commit `12082c1f`. Verde 5/5 durable, 23/23 singleLot, 19/19 orion BFF.
- **II:** commit-inverso resuelto por claim/ack por evento (migración `104`, productor sin cursor numérico); residual canónico por fills aplicados; `revokeOpportunity` + revive-upsert; lease token en entregas + `stillDeliverable`. Test PG real 2 conexiones 6/6; pglite 30/30; total orion 83/83.
- **III:** ensayo 27/27 migraciones, 0 errores, blobs 099–103 idénticos a SHAs orden; evidencia trial_migrations_v2.json.
- **IV COMPLETO:** guard de rama ampliado a H (`d02d3e7c`); run `50376765397` — focal SUCCESS 269/269 gate=0 protección PASS; general candidate **8080/8022/42/16** vs certifiedP3 7893/7835/42/16 y deliveredP4P5 7949/7891/42/16 → **0 nuevos failed/pending** vs ambos controles y vs baseline C (+1 fixed LIFE_R8_03). Primer intento abortado por red transitoria → rerun-failed-jobs. APK publicado en release `orion-qa-integral-20261218`.
NEXT_ACTION: commit docs+evidencia, informe único #29 (7850007060+7851024366), enlace APK en #24.

## CIERRE ENSAYO + EXPEDIENTE PROMOCIÓN VPS — PROTOCOLO 1 — 18/12/2026

- `INTEGRAL_TRIAL/EXPEDIENTE_PROMOCION_VPS.md`: evidencias consolidadas, clasificación deuda (42F/16P — 0 introducidos; ninguno bloquea SHADOW; SPOT/GRID a auditar antes de REAL), procedencia APK y procedimiento VPS sin ejecutar (Fase 0 read-only, orden migraciones, protección datos, backups comprobables, ventana sin escritores, rollback, GO/NO-GO).
- `general_candidate_failures.txt`: lista exacta extraída de `report_candidate.json`.
NEXT_ACTION: commit docs selectivo, push, comentario único #29 con SHA remoto + bloqueantes + procedimiento. Pendiente: certificación TANGO + autorización auditoría VPS.

## FASE 0 PREPARADA — ORDEN 7855533654 — 18/12/2026

- Aceptación documental TANGO de 7854697998 (solo aceptación; NO certificación ni GO). H y C congelados.
- `INTEGRAL_TRIAL/FASE0_INVENTARIO_READONLY.md`: runbook read-only para operador autorizado (identidad/servicios/BFF, modos efectivos por módulo sin asumir SHADOW, esquema migración a migración sin asumir sufijo, datos operativos con marcas de corte, logs, superficie HTTP sin credenciales).
- Incidencia APK permanente analizada sin probar códigos: matriz HTTP→causa, hipótesis ordenadas (env ausente, build antiguo sin redeem permanente, espacios en valor, límite dispositivos, conflicto deviceId, rate limit, proxy `/api/v2/*`), comprobaciones read-only y compatibilidad NEXA/ORIÓN QA.
- Plan corregido en EXPEDIENTE: backup definitivo TRAS quiescencia; reconciliación exchange+fills durante parada; rollback condicionado (nunca ciego sobre datos posteriores).
- Deuda reclasificada por modos efectivos: grupos SPOT/GRID bloqueantes si Fase 0 muestra módulo activo/REAL.
- **BLOQUEANTE declarado: ejecución de Fase 0 requiere operador con autorización específica del propietario — sin acceso autorizado, no se ejecuta.**
NEXT_ACTION: esperar autorización específica del propietario para auditoría Fase 0 (operador autorizado) o nuevas instrucciones TANGO.

## FASE 0 CIERRE ACOTADO — ORDEN 7867536694 — 19/12/2026

- `INTEGRAL_TRIAL/FASE0_ACTA_CIERRE_20261219.md`: destino real = **staging** (upstream BFF 172.19.0.1:3101↔staging-net, NXV2_GATEWAY_AUTHORITY_ORIGIN, logs SpotEngine/GRID vivos); prod nominal legacy inactivo sin conexión exchange.
- Datos a proteger: IDCA 67 ETH/USD paused mode=live; 2 GRID buy_filled; 7 order_intents activos (ene–mar 2026); HOLD revolutx real (ETH 0.682, BTC 0.0209, TON 0.654, ZKJ/MEW/LMWR/VET/FLR) NO espejado en ledger → reconciliación exchange obligatoria.
- Matriz por destino: staging falta 095/096/098/099–103/add_orion/097/104; prod falta todo + telegram_chats (deuda viva). PG14 online sin credenciales → no verificable.
- ORIÓN: state dir /var/lib/nexa-ro escrito 18-dic 22:14 → persist() reciente; JSON persistente (no volátil) pero contenido `personal` no confirmable. Acceso mínimo enumerado en acta §7.
- Propuesta: Opción C recomendada (promover staging + retirar prod) sujeta a decisión; ensayo de migración sobre schema-only en PG desechable preparado (no ejecutado).
NEXT_ACTION: esperar decisión TANGO (destino + autorización ensayo/acceso mínimo).
