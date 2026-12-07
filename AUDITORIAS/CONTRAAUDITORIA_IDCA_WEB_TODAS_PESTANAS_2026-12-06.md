# Contraauditoría IDCA web: pestañas, subpestañas y simplificación

Pruebas: 6 de diciembre de 2026. Publicación y contraste de cambios: 7 de diciembre de 2026, Europe/Madrid. Revisión independiente de la entrega `adf3616` y del comentario 7445345080. Ámbito: panel web original IDCA; no ORIÓN/APK.

## Actualización de vigencia al publicar — 7 de diciembre

La matriz y las 13 pruebas de abajo corresponden exclusivamente a **adf3616**, no al nuevo HEAD. No deben usarse para ordenar que se repitan correcciones ya publicadas. GitHub confirma ahora PR23 `872cf251ff0ea80ef609221abae8a0fc30f3ba14` y PR25 `94e2b71a5f47baf35a521395c613b27bb5d963b6`, ambos borrador/sin merge.

Contraste propio del delta adf3616→872cf25:

| Hallazgo histórico | Estado al nuevo SHA |
|---|---|
| Cruce BTC/ETH en formularios Adaptive | Cambios publicados con useIdcaPairDraft por par/revisión. Revisados en código; estas 13 pruebas no certifican la corrección nueva. |
| Doble guardado Adaptive | El padre ya solo notifica; segunda mutación retirada en código. |
| Doble confirmación cierre y TimeStop | Bloques duplicados retirados de InstitutionalDca.tsx. Corrección en código reconocida. |
| Fee taker cero convertido en0.09 | Fallback eliminado, finitud/no vacío/no negativo validados en EjecucionTab. |
| ConfigTab oculta error / JSON de distancia desde props anteriores | Esas regiones no cambiaron en el delta; hallazgos siguen vigentes por comparación de código. |
| Fetch directo sin auth en hooks | Solo cambió el tipo updatedAt en useInstitutionalDca; integración de lecturas sigue pendiente. |
| Backend efectivo, historial, contabilidad | El delta no cambia servicios/rutas de producción del backend; propuestas bajo AUDITORIAS no equivalen a integración. |

No se repitió el harness antiguo sobre código nuevo ni se presenta el 13/13 como validación del HEAD actual. Las pruebas publicadas por Cascade son evidencia de Cascade, distinta de esta ejecución independiente.

El nuevo informe CONSOLIDATED_REPORT_TANGO.md en872cf25 aún mezcla HEAD31c6837/756ef84 y afirma publicaciones pendientes por gh sin auth aunque sus commits están accesibles remotamente. Corregir estado/SHAs en una única sección vigente. Su inventario de91 campos reconoce rangos heurísticos y referencias estáticas: todavía no es trazabilidad semántica campo→validador→consumidor→efecto demostrada para cada campo.

**Avance contable recibido:** c250945 y12199ff no fueron resolubles por GitHub al consultar sus SHA el7/12 (422 No commit found). Se conservan como trabajo local comunicado, sin atribuirse inspección del diff ni sus tests. Tampoco se presupone que los conteos de suites sean disjuntos. “440 pass /1 fallo” permanece así; pasar aislado no demuestra por sí solo ausencia de regresión.

Antes de aceptar el P0: publicar ambos commits y logs reproducibles; completar guards de escritores, startup y cleanup con el mismo cost basis; probar ledger de ajustes tardíos/rebates idempotente y transaccional, replay/concurrencia/crash y transición phantom_voided→nueva orden real vinculada sin doble contabilización. Probar fees explícitas cero, ausentes, inválidas, en base/quote/otra moneda y ajustes sin cantidad; ninguna incertidumbre debe convertirse en cero. No ensayar en DB operativa.

La continuación debe rebasar **la revisión**, no las ramas: integrar solo la documentación y pruebas propias de esta entrega, conservar cambios posteriores y verificar el diff actual antes de corregir. No se autoriza desplegar ni cambiar operaciones.

## Resultado y límites de la revisión a adf3616

**El problema no se resuelve reduciendo sliders. Hay varios editores de la misma política, estados de formulario que se mezclan entre pares y diferencias entre lo que se muestra y lo que consume el motor.** Antes de convertirlo en una configuración sencilla hay que corregir el contrato de configuración y los guardados.

- PR23 observado en `adf36161e0c8455568c3136b84df7cdd7be1e64d`; PR25 en `e2008ee78fda0049019b73c2bce23fe662ed8881`. Ambos borradores, sin merge.
- Baseline contrastado: `3ae18319b8c0b68c9374241db65f8ef9bdd39a57`. La página InstitutionalDca y los cuatro formularios adaptativos tienen blobs idénticos en ambos SHA. El motor y ciertos contratos sí difieren: no extrapolar sus conclusiones entre versiones.
- Inspección propia del código de todas las pestañas principales, sus subpestañas, superficies heredadas y modales relacionados que aparecen en la matriz. Esto no equivale a probar todos sus estados en navegador.
- **13/13 pruebas de diagnóstico DOM**, 0 fallos, 0 pendientes, exit 0. Control negativo: 12 pasados, 1 fallo deliberado, exit 1. Node 24.22.3; dependencias fijadas y lockfile adjunto.
- Son pruebas del comportamiento defectuoso de adf3616: PASS significa reproducido, no corregido. Se montan módulos reales, con hooks de datos/mutaciones y primitivas visuales sustituidos; no hay HTTP operativo, DB ni trading.
- El intento de abrir la UI servida en el navegador de auditoría devolvió `ERR_CERT_COMMON_NAME_INVALID`; la observación posterior fue rechazada por la política del navegador. No se sorteó la restricción. **No se ha completado aquí el recorrido visual del servidor ni la correspondencia bundle↔fuente.** Las observaciones de servidor anteriores pertenecen a Cascade.
- No se modificaron parámetros, estrategia, posiciones, servidor, DB, despliegues ni REAL. El código añadido es de auditoría y prueba aislada.

## Fuentes y método

Fuentes fijadas al SHA candidato: [página principal][UI], [hooks IDCA][HOOKS], [rutas IDCA][ROUTES], [motor][ENGINE], [repositorio][REPO], [navegación][NAV], componentes en `client/src/components/idca/` y los componentes Telegram de IDCA. Se leyó AGENTS.md; se conserva el contexto pertinente de BITACORA ya revisado. CORRECCIONES_Y_ACTUALIZACIONES.md no existe en el árbol inspeccionado; no se recreó.

`source-comparison.json` conserva los blobs comparados. El harness conserva cinco archivos originales, sus hashes Git, fixtures sintéticos, mocks, logs y resultados. Para probar componentes internos de la página completa se añade únicamente una línea de exports a una copia generada; el setup verifica byte a byte original + exports. No se reescriben los cuerpos de esos componentes.

**C** = inspección estática propia; **D** = reproducción DOM propia; **E** = evidencia anterior citada y aceptada, sin atribuirse ejecución en VPS. Ninguna fila se marca como validación visual del servidor.

## Inventario completo de superficies

Las siete pestañas visibles están en InstitutionalDca L204–221. Hay además cinco contenidos heredados sin trigger visible, L222–231. El hook de navegación todavía conduce a Adaptive; no es código que pueda borrarse por considerarlo oculto.

| Superficie / subpestaña | Lectura, acción y observación | Evidencia |
|---|---|---|
| Barra global: ON, Disabled/Simulation/Live, Pausa, Emergencia, pares | Es operativa. LIVE y emergencia tienen confirmación; los switches y pausa mutan inmediatamente. Mantener separación entre operar y configurar. | C: UI275–430 |
| Cabecera Estado de entrada por par | Lee diagnósticos; contiene el resumen que se repite en Confluencia/Diagnóstico. Unificar su modelo de razones y frescura. | C: IdcaMarketPriceHeader |
| Panel → capital y PnL | Usa summary, datos de mercado y performance. No asumir que las poblaciones/métodos de los distintos totales coinciden. | C: UI431–779 |
| Panel → SMART STRATEGY SCORE | Indicador heurístico de cerrados; no es un optimizador. Ver apartado específico. | C: ROUTES1172–1332; E: réplica |
| Panel → contexto/ancla y ciclos | Mantener referencia viva, referencia del ciclo, antigüedad y calidad diferenciadas. El candidato incluye cambios de salud de datos; no atribuirlos al bundle servido. | C: IdcaMarketContextCard/Helpers |
| Ciclos abiertos → Todos/Activos/Cerrados, Live/Simulación | Los filtros son locales a esta superficie; el historial no adopta automáticamente ese ámbito. Diferenciar estado del scheduler y modo de cada ciclo. | C: UI3013–3096 |
| Ciclos → detalle, protección, TP y órdenes | Precios de referencia no son promesas de ejecución. El detalle mezcla configuración actual y datos del ciclo. | C: UI3125–4367 |
| Ciclos → cerrar posición | Un clic en abrir monta DOS confirmaciones idénticas. No se confirmó la venta en ningún entorno real. | D: page-components caso4 |
| Ciclos → desactivar duración | El mismo estado showTimeStopDisableConfirm tiene dos bloques de render. Reproducción DOM específica de este segundo modal no ejecutada; duplicidad acreditada en fuente. | C: UI4172 y4300 |
| Ciclos → importar posición | Flujo distinto de comprar: registra una posición. Conservar origen, coste, modo y validación; nunca presentar importación como ejecución del bot. | C: UI2708–3012 |
| Ciclos → añadir compra manual | Recalcula preview de promedio; conserva próxima compra como referencia hasta recálculo. Requiere reconocimiento. La fecha vacía/incorrecta merece validación antes de toISOString. | C: AddManualBuyModal47–124 |
| Ciclos → editar importado → Editar | Rehidrata al cambiar cycle/open; motivo y reconocimiento son relevantes. La actividad visual usa buyCount, no sustituye la comprobación de servidor. | C: EditImportedCycleModal79–132 |
| Ciclos → editar importado → Preview | Próxima compra usa −2% fijo y reserva ×1.2; TP fallback4%. Es estimación local, no simulación del motor efectivo. | C: mismo archivo145–170,542–640 |
| Ciclos → editar importado → Historial | Lee editHistoryJson; distinguir historial de ediciones de fills y decisiones. | C: mismo archivo642–690 |
| Ciclos → programar salida → inmediata/precio/hora e instrucción activa | Tiene validaciones y cancelación. Fee fija0.0009 y porcentaje de PnL referido al coste total pueden diferir de configuración y porcentaje sobre la parte vendida. Etiquetar denominador y origen. | C: IdcaCycleExitModal138–210 |
| Ciclos → pausas, activación, eliminación | Son acciones operativas distintas; no fusionarlas con cambios de perfil. Eliminar registros no equivale a cerrar posición. | C: UI3800–4097 |
| Configuración → General → Dinero/límites | Capital guarda por blur y Enter; sliders guardan durante onValueChange. Falta transacción de edición conjunta, revisión y estado de error uniforme. | C: UI1858–1899 |
| General → Cadencia → básico/avanzado | Existe guardado explícito. Los tres intervalos se rehidratan, masterPos no se recalcula al refrescar configuración; puede divergir del valor efectivo. | C: UI933–1076 |
| General → Cuándo comprar | Min Dip se describe como umbral general pese a existir resolver por ramas. No es el único umbral de entrada inicial. | C: UI1907–1946, DistanceResolver |
| General → Cuándo vender → TP avanzado Main/Plus | Separar activación protección, buffer, activación trailing, margen y TP. Máximo TP15% no es margen trailing15% ni venta obligatoria15%. Guardados instantáneos afectan política vigente. | C: UI1976–2382; REPO139–165 |
| Compras → Resumen/Modo | Cambia entryMode por par. Texto de floor de sliders no describe fielmente todas las ramas del resolver dinámico. | C: UI1282–1375 |
| Compras → Asistida | Cuatro sliders en entryUiJson y switch de ajuste. Envía JSON completo desde props; no existe garantía de versión/merge por campo. | C: UI1237–1252,1377–1410 |
| Compras → Dinámica | Edita dynamicDistanceConfigJson, igual que Distancia Dinámica. Decir que no está activo en Asistida es demasiado general: safety tiene una rama assisted+dynamic_hybrid. | C: UI1412–1454, DistanceResolver187–205 |
| Compras → Confluencia | Repite switch/aspectos de diagnóstico. El caller pasa smartAdjustmentEnabled=false, pero full puede ajustar según rama; no describirlo globalmente como sin efecto o como mero diagnóstico. | C: UI1457–1486, ENGINE5354–5445 |
| Compras → Trailing Buy | Si estado=inactive se oculta el bloque de detalle. La pestaña no explica de forma suficiente por qué no está armado; no demuestra que deba activarse solo por no haber ciclo. | C: UI1488–1618 |
| Compras → Safety Buys | Muestra maxSafetyOrders y longitud legacy; no muestra de forma inequívoca el máximo efectivo del plan ATRP del candidato. | C: UI1622–1652; ENGINE3569–3577 |
| Compras → Diagnóstico | Expone source, ruta, caída y blocker en detalle técnico. Debe convertirse en razón legible y verificable, compartida con Trailing Buy. | C: UI1654–1760 |
| Configuración → Plus/Recovery → compras extra y Plus | Varios límites/capitales con denominadores distintos. MaxSafetyOrders no determina por sí solo el guard efectivo. No eliminar safetyOrdersJson: baseline aún lo consume. | C: UI2387–2482; baseline2883–2887 |
| Configuración → Plus/Recovery → Recovery | Capital %, tope USD, exposición, máximos, cooldowns, TP/trailing, duración y cierres. Conservar política explícita y límites duros; derivar solo dentro de ellos. | C: UI2486–2581 |
| Configuración → Distancia Dinámica | Segundo editor del mismo JSON usado en Compras. Dos cambios antes del refetch pueden enviar el segundo con el valor anterior del primero. | C+D: UI1139–1227,2666–2700 |
| Configuración → Ancla/VWAP | Rebote, habilitación VWAP y safety VWAP. Explicar referencia y etapa de aplicación; no dar por hecho que el slider de rebote gobierna todas las rutas. | C: UI2586–2663; DynamicReboundResolver |
| Adaptive heredado → Entradas | Estado no se reinicia al cambiar par; perfil balanced/50 inicial ignora aggressive/80 del fixture recibido. | D: real-components casos5–7 |
| Adaptive heredado → Salidas | BTC→ETH conserva TP de BTC. Guardado hijo+padre genera dos invocaciones y dos contratos de campos diferentes. | D: real-components1–2 y page-components1 |
| Adaptive heredado → Ejecución | TWAP/child/adaptive aparecen expresamente como preview. Fees sí son reales; taker0 se convierte en0.09 al guardar. No mezclar ambos tipos de control. | C+D: EjecucionTab22–115,254–262 |
| Adaptive heredado → Avanzado | BTC→ETH conserva cooldown; además hay doble invocación por callback del padre. | D: real-components3–4 y page-components2 |
| Hybrid/Grid → modos off/observer/real y preset | Es una segunda política de modo. Real permite bloquear entradas; no equivale a que el grid ejecute órdenes. Preset muta configuración. | C: IdcaHybridPanel167–217,679–704 |
| Hybrid/Grid → estado/reversión y Grid por ciclo | Planes, legs y eventos observados/simulados requieren etiqueta de modo. Conservar correspondencia compra/salida por leg y plan. | C: IdcaHybridPanel319–529, IdcaCycleGridOverlay |
| Hybrid/Grid → eventos e histórico del plan | Filtros pair/cycle/plan/observer; no mezclar eventos informativos con fills. Son vistas propias adicionales a Eventos IDCA. | C: IdcaHybridEventsPanel, IdcaCycleGridOverlay |
| Hybrid/Grid → configuración avanzada y alertas | Flags de régimen/grid/volatilidad y alertas forman otra capa de configuración. Las peticiones directas requieren integración con authV2. | C: IdcaHybridPanel549–669 |
| Historial → Ciclos | 50 ciclos y hasta500 órdenes globales: población truncada, sin paginación completa. El detalle puede calcular con otra población. | C: UI4368–4450; E: control40→140 |
| Historial → detalle de ciclo | Lee órdenes específicas y eventos. Conserva avisos de coste ausente/fallback, pero requiere elegibilidad de ejecuciones anuladas y MFE/MAE con cobertura. | C: UI4632–4791; E: ciclo24 |
| Historial → Órdenes y CSV | Lista100 órdenes; CSV no recibe automáticamente el ámbito del filtro local. No llamar historial completo a este subconjunto. Export con enlace directo también requiere solución autenticada. | C: UI4368–4400,4793–4908 |
| Alertas → estado/enlace Telegram | IDCA deriva al centro Telegram; la subpestaña IDCA del centro vuelve a enlazar /dca para toggles. Circuito de navegación documentado en código. | C: UI5372–5421, TelegramIdcaTab68–73, Telegram.tsx28/39 |
| Alertas → Telegram IDCA Hybrid/Grid | Centro separado con reglas y cooldowns; evitar duplicar política con HybridPanel. No se enviaron mensajes de prueba. | C: TelegramIdcaHybridTab |
| Ayuda → Guía | Incluye Min Dip como disparador general, límites combinados y afirmaciones absolutas de independencia. Debe describir la implementación efectiva y compartir glosario con el panel. | C: UI5711–5952 |
| Ayuda → Leyenda | Convive con contenido legacy legend/guide. Mantener como lectura y eliminar duplicidad de destino, no información útil. | C: UI5440–5691,6111–6137 |
| Simulación heredada → wallet/reset | Wallet y reset existen pero no hay trigger visible principal. Error sin wallet puede quedar como Cargando. Reset no fue ejecutado. | C: UI4910–4990 |
| Eventos heredados → Live | Feed reciente, no histórico completo; modo y fecha deben verse. Sin trigger visible principal. | C: UI5012–5097 |
| Eventos heredados → Eventos | Búsqueda textual filtra solo la página descargada; el contador backend no usa ese texto. Puede aparentar no haber resultados en el historial. | C: UI5099–5165 |
| Eventos heredados → Terminal | Filtros, pausa de lectura y exportTXT/JSON. La pausa visual no debe confundirse con pausar el bot. | C: IdcaTerminalPanel164–fin |
| Eventos heredados → Logs | Otra vista de logs con export completo/API y filtrado. Unificar acceso y conservar origen stdout/DB. | C: IdcaLogsPanel440–fin |

## Hallazgos prioritarios y consecuencias

### A. Compatibilidad de autenticación candidata: falta integrar lecturas directas

`queryClient.ts` añade Bearer/CSRF en apiRequest y getQueryFn. Sin embargo, los queryFn particulares de `useIdcaControls`, `useIdcaConfig`, `useIdcaAssetConfigs` y otros usan fetch directo sin esas cabeceras (HOOKS490–520). HybridPanel también usa fetch directo para GET/POST (L36–49). El interceptor instalado en main es de idempotencia financiera; no añade autenticación. AuthGate monta la UI tras autenticar, pero no convierte esas peticiones.

El enforcement candidato toma Bearer de Authorization y devuelve401 sin él. **Incompatibilidad de contrato comprobada en código**, no un ensayo autenticado del despliegue. No desactivar auth para evitar los401: centralizar transporte autenticado, renovaciones, errores y descargas. El riesgo de acceso anónimo del runtime antiguo ya documentado sigue separado de este defecto del candidato.

### B. Guardado y estado de formularios

1. **Cruce de valores BTC/ETH reproducido:** Salidas TP4→ETH5.5 termina intentando guardar ETH4; Avanzado30→90 intenta guardar30; Entradas arrastra0.3/8 frente a0.9/16. Los controles con remount recuperan los valores adecuados. Key es control, no diseño completo de borradores y cambios sin guardar.
2. **Doble guardado reproducido en padre real:** Salidas manda primero `{breakevenEnabled,dynamicTakeProfit,takeProfitPct:"4"}`; el callback padre vuelve a mutar con `{breakEvenEnabled,dynamicTpEnabled,takeProfitPct:4}`. Avanzado duplica con el mismo payload. Se comprobaron invocaciones a hooks sustituidos, no dos PATCH exitosos a DB.
3. **Actualización perdida a nivel de payload reproducida:** DynamicDistancePanel recibe agresividad50/ATR1. Editar80 y después ATR2 sin nuevo props genera `{80,1}` seguido de `{50,2}`. El repositorio hace SET del JSON, sin control de versión en esta ruta. La pérdida efectiva con respuestas concurrentes de DB no se ensayó aquí; el riesgo está respaldado por payload y ruta.
4. **Doble modal real reproducido:** abrir cierre manual monta dos headings de confirmación. No se pulsó confirmar ni se llamó a mutaciones financieras. La duplicación de TimeStop está verificada estáticamente aparte.
5. **Fee cero incorrecta reproducida:** `parseFloat(feeTakerPct) || 0.09` transforma0 en0.09. Usar validación de finitud/rango; no tratar cero como ausencia.
6. **Errores ocultos reproducidos:** ConfigTab ignora el error del hook; sin data muestra Cargando. El manejo de 401/403/timeout/vacío debe ser uniforme y distinto de datos aún cargando.

### C. Contratos y datos presentados como efectivos

- `/config/effective` fija source="sliders" y deriva desde sliders (ROUTES141–174), aunque el modo dinámico tiene otra rama. Debe consultar el mismo resolvedor efectivo, sin recalcular una versión paralela.
- `maxSafetyOrders` se lee pero no se usa en el guard de checkSafetyBuy. Baseline limita con safetyOrders.length+1; candidato con longitud del plan ATRP si existe, y legacy como fallback. Cambiar el slider no demuestra que cambie el máximo real.
- Mensajes “floor de sliders” y “no activos mientras Asistida” son demasiado generales. El resolvedor dinámico devuelve distancia aplicada y usa sliders como fallback si bloqueado; safety puede aplicar dinámica con assisted+dynamic_hybrid.
- General y Compras muestran controles superpuestos. `entryUiJson.smartAdjustmentEnabled` no debe presentarse como autoridad universal: el caller fuerzafalse; full/assisted/enforcement tienen reglas distintas. Conservar el desglose de cada decisión.
- Guardar trailingMarginPct propaga trailingPct a ciclos trailing_active (REPO139–165). Los ciclos abiertos **no están congelados por un snapshot** hoy. Cualquier diseño que lo prometa necesita implementación y migración explícitas.
- El acceso entry-patience/rebound/quality/size navega a Compras, pero busca idca-config-entry, que está bajo General. Advanced busca idca-config-advanced, ausente en Avanzado. Corregir rutas semánticas y foco; no acumular reintentos de scroll.
- Ayuda y previews deben usar la misma semántica. En editar importado, −2% de próxima compra y ×1.2 de reserva son fórmulas locales fijas; no son el plan calculado del motor.

### D. PnL, score y trazabilidad

Acepto la réplica camelCase de la entrega: expectancy **−21.2942**, distinta de snake **−21.2939** con fórmula del endpoint. La réplica no certifica corrección contable. La compra phantom_voided del ciclo24 sigue entrando al perder el estado en la normalización; excluir solo esa fila cambia40W/7L a41W/6L en el control ya publicado. No tomar ese control como contabilidad definitiva.

El Historial general usa un recorte global de500 órdenes mientras el detalle consulta el ciclo completo. El control previo demostró que una población incompleta puede producir140 frente a40. Debe existir un único resultado contable por ciclo con completitud, fuente, elegibilidad y warnings; sumar únicamente poblaciones explícitas.

El score45/100 combina puntos fijos por win rate, profit factor, expectancy en USD y tamaño de muestra. No incluye el no realizado en esa fórmula; etiqueta riesgo a partir del mismo score. “Muestra suficiente” desde20 ciclos no acredita capacidad de optimización. No es una probabilidad de ganar, ni mide cuánto riesgo puedes permitirte, ni da parámetros nuevos.

MFE/MAE existe en la evidencia previa (16/47 ciclos cerrados con alguna muestra). No inventar cobertura continua ni atribuir al par lo que es agregado. Las recompras cambian denominador/promedio: conservar máximos/mínimos de precio y PnL con capital/cantidad/promedio/timestamp en cada observación; distinguir trayectoria antes/después de cada fill. Histórico sin muestras debe indicar cobertura incompleta, sin fabricar extremos.

## Simplificación propuesta

### Interfaz operativa

Mantener cuatro decisiones humanas, expresadas en grupos claros:

1. **Capital autorizado**, con disponible, comprometido y reservado separados.
2. **Límites de riesgo**, con denominador único y límites globales/por par explícitos. El sistema no puede ampliarlos automáticamente.
3. **Perfil de gestión**, versionado y con vista previa de parámetros efectivos. Inicialmente perfiles deterministas curados; no autoaprendizaje con el score45.
4. **Horizonte y política de salida**, distinguiendo seguimiento temporal de una orden de vender. Cambiar horizonte no debe liquidar posiciones implícitamente.

Los modos REAL/SIMULACIÓN y la pausa siguen visibles como controles operativos; no son parte de un perfil que pueda activarlos por accidente. BTC/ETH conservan valores efectivos específicos y motivos comprensibles.

### Destino de controles

| Grupo actual | Decisión propuesta | Condición |
|---|---|---|
| Dinero/exposición/drawdown | Conservar y aclarar | Validación server-side, unidades y denominador explícitos |
| Asistida/Dinámica/Distancia/Confluencia | Fusionar en un resolvedor | Una entrada versionada; fuente, ajustes y bloqueos visibles |
| MinDip/rebote/TB | Calcular según fase y mostrar resultado | Separar armamiento, rebote confirmado, compra inicial y safety |
| Ladder/safety/maxOrders | Un único plan efectivo por ciclo | Límite deriva del plan; compatibilidad legacy acreditada antes de retirarla |
| TP/BE/trailing | Una política de salida | Mostrar activaciones y stop efectivo, no un único “objetivo” ambiguo |
| Plus/Recovery | Política avanzada explícita | Presupuesto y límites compartidos; no activar por cambiar perfil |
| Scheduler | Gestionar automáticamente dentro de límites | Derivar de estado; permitir lectura y override controlado |
| Ejecución preview TWAP/child | Retirar del editor operativo hasta existir | Conservar documentación separada; no confundir con fees efectivos |
| Fees | Conservar fuente y override validado | Cero permitido si válido; no hardcodear0.09 en cada modal |
| protectPrincipal/reinvestMode/maxCombined | No ofrecer garantía sin consumidor | Demostrar uso de cada campo antes de mantenerlo como control efectivo |
| Alertas | Un centro con destino IDCA directo | Eliminar enlace circular y duplicidad de ajustes |
| Logs/terminal/eventos/diagnóstico | Un área de actividad con vista técnica | Búsqueda global/paginada y ámbito de datos explícito |
| Score/autotuning | Mantener como diagnóstico, no actuador | Corregir contabilidad, cobertura y cohortes antes de evaluar aprendizaje |

### Contrato que evita volver a duplicar cálculos

El diseño debe producir un objeto efectivo por par/ciclo con: schemaVersion, policyVersion, configRevision, pair, cycleId, generation, inputs con source/asOf/calidad, límites duros, plan de compras, política de salida, parámetros derivados, overrides y reasonCodes. UI, diagnóstico, previews y motor consumen el mismo resultado. Preview no guarda; Apply valida revisión esperada y devuelve el objeto aceptado. Evitar enviar todo un JSON derivado de una respuesta vieja.

La adaptación determinista puede usar ATR, régimen, liquidez/fees y exposición existentes en caché, siempre dentro de límites explícitos. Los fallbacks deben figurar en la decisión. No implica comprar por caída o vender por score.

### Compatibilidad y migración

| Estado | Tratamiento diseñado, aún no implementado |
|---|---|
| Ciclos nuevos después de activar una política | Guardar snapshot/version y plan efectivo al abrir |
| Ciclos abiertos existentes | Generación0: conservar semántica actual; no inventar snapshot histórico ni recalcular silenciosamente |
| Cambio de límites duros con posiciones abiertas | Mostrar antes/después y efecto sobre nuevas compras y gestión de salidas; nunca relajar automáticamente |
| Configuración legacy sin consumidor | Retener para trazabilidad durante transición; retirar del editor, no borrar registros históricos |
| Prueba del resolvedor nuevo | Sombra sin órdenes, con comparación de decisiones sobre las mismas entradas y sin modificar el motor actual |
| Reversión | Restaurar política/versionado de configuración; preservar fills, reservas, historial y límites de protección |

La tabla de migración de valores reales actuales y cohortes abiertas debe materializarla Cascade con la captura autorizada. Este informe no la inventa ni presenta una configuración propuesta como aplicada.

## Contraauditoría documental de adf3616

Aceptados: réplica camelCase, documentación de phantom_voided, correcciones de defaults80/50/15, fuentes44+2+1 y contraste previo de auth candidata. El harness MiniSalidas3/3 sirve como smoke; las13 pruebas de esta entrega lo superan montando código real, incluido padre y doble modal.

El informe anterior sigue siendo contradictorio: §4 L135 dice que reconcile-cycles replica exactamente; L145 atribuye la diferencia a redondeo genérico; L147 iguala expectancy×47 a suma exacta. §8 y §10 siguen diciendo que falta harness, auth y que Vite impide verificar procedencia, mientras §11 rectifica esos puntos. También declara sin efecto un grupo por no demostrar consumidor. Debe quedar una única versión vigente: no añadir otra adenda al final dejando afirmaciones refutadas arriba.

## Cierre y continuación acotada

Esta entrega completa, para el SHA adf3616, la contraauditoría de código de las superficies inventariadas y aporta13 reproducciones DOM. **No cierra** recorrido visual servido, autenticación E2E, correspondencia bundle↔fuente, concurrencia real de DB ni validación de todos los modales y errores.

Cascade debe incorporar estas evidencias a la auditoría vigente, consolidar el informe, completar el recorrido visual pendiente mediante sus accesos autorizados y preparar la corrección única: transporte auth, guardados/versionado, estado por par, modales, contrato efectivo/PnL y navegación. Antes de implementar simplificación, entregar contrato y migración concreta revisables. No repetir pruebas ya aceptadas salvo cambios relevantes. Sin tocar operación real ni desplegar dentro de esta orden de auditoría.

[UI]: https://github.com/luisdepargabitcon/Kraken-Autotrade/blob/adf36161e0c8455568c3136b84df7cdd7be1e64d/client/src/pages/InstitutionalDca.tsx
[HOOKS]: https://github.com/luisdepargabitcon/Kraken-Autotrade/blob/adf36161e0c8455568c3136b84df7cdd7be1e64d/client/src/hooks/useInstitutionalDca.ts
[ROUTES]: https://github.com/luisdepargabitcon/Kraken-Autotrade/blob/adf36161e0c8455568c3136b84df7cdd7be1e64d/server/routes/institutionalDca.routes.ts
[ENGINE]: https://github.com/luisdepargabitcon/Kraken-Autotrade/blob/adf36161e0c8455568c3136b84df7cdd7be1e64d/server/services/institutionalDca/IdcaEngine.ts
[REPO]: https://github.com/luisdepargabitcon/Kraken-Autotrade/blob/adf36161e0c8455568c3136b84df7cdd7be1e64d/server/services/institutionalDca/IdcaRepository.ts
[NAV]: https://github.com/luisdepargabitcon/Kraken-Autotrade/blob/adf36161e0c8455568c3136b84df7cdd7be1e64d/client/src/hooks/useIdcaNavigation.ts
