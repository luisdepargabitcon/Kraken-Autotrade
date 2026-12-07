# Diagnóstico DOM de los componentes reales IDCA

Evidencia independiente para la revisión TANGO de `adf3616` (2026-12-06).
Es un paquete de auditoría aislado. No cambia el producto, sus parámetros ni el servidor.

## Reproducir

Desde este directorio, con Node 24 (ensayado con 24.22.3):

```sh
npm ci --ignore-scripts --no-audit --no-fund
node run-audit.mjs
```

El runner ejecuta las trece pruebas de diagnóstico y un control negativo, comprueba los códigos de salida y los contadores JSON de Vitest y guarda `results.json`, los dos logs y los informes JSON de cada ejecución. El control negativo cambia únicamente la expectativa del primer caso al valor correcto de ETH: tiene que fallar exactamente ese caso (exit 1, doce pasados y uno fallado). El runner termina con exit 0 solo si se obtienen ambos resultados esperados. `npm test` ejecuta únicamente el diagnóstico normal.

## Procedencia

`source/` contiene copias **sin modificar** de estos módulos del repositorio:

- `client/src/components/idca/SalidasTab.tsx`
- `client/src/components/idca/AvanzadoTab.tsx`
- `client/src/components/idca/EntradasTab.tsx`
- `client/src/components/idca/EjecucionTab.tsx`
- `client/src/pages/InstitutionalDca.tsx` (copia original; prepare-page.mjs genera una copia idéntica más cuatro exports para montar sus componentes internos).

Se compararon sus contenidos en el baseline `3ae18319b8c0b68c9374241db65f8ef9bdd39a57` y en el candidato `adf36161e0c8455568c3136b84df7cdd7be1e64d`: son iguales. `provenance.json` conserva los SHA de los blobs Git. Antes de ejecutar cualquier caso, `support/setup.ts` recalcula esos SHA incluyendo la cabecera Git y rechaza una copia distinta. No se monta un componente mínimo reescrito. El setup verifica también que la copia de prueba del módulo principal es exactamente el original más esos exports.

## Qué demuestran los trece casos

| Caso | Resultado diagnosticado |
|---|---|
| Salidas, cambio BTC→ETH conservando instancia | El guardado del componente intenta enviar TP 4 de BTC al par ETH, cuyo valor de entrada era 5.5. |
| Salidas, control con remount por key | El payload recupera 5.5 de ETH. |
| Avanzado, cambio BTC→ETH conservando instancia | El guardado intenta enviar cooldown 30 de BTC a ETH, cuyo valor era 90. |
| Avanzado, control con remount por key | El payload recupera 90 de ETH. |
| Entradas, primer guardado con configuración aggressive/80 | El payload usa balanced/50, inicializados por el componente. |
| Entradas, cambio BTC→ETH conservando instancia | Trailing y cobertura conservan 0.3/8 de BTC frente a 0.9/16 de ETH. |
| Entradas, control con remount por key | Los payloads recuperan trailing 0.9 y cobertura 16 de ETH. |
| Padre Adaptive + Salidas | Un clic produce dos invocaciones; la segunda usa takeProfitPct numérico y nombres breakEvenEnabled/dynamicTpEnabled distintos del primer payload. |
| Padre Adaptive + Avanzado | Un clic produce dos invocaciones de mutación. |
| Distancia, dos ajustes antes de refrescar props | El segundo JSON recupera agresividad 50 anterior, después de haber enviado 80. |
| CycleDetailRow, abrir cierre | Se montan dos confirmaciones; ninguna mutación se ejecuta. |
| ConfigTab, query en error sin datos | La pantalla continúa indicando Cargando. |
| Ejecución, fee taker configurada en cero | El payload de guardado la convierte en 0.09. |

Los PASS confirman la presencia del comportamiento defectuoso y sus controles. **No significan que esos defectos estén corregidos.** La key es un control de diagnóstico; no se propone como solución completa para formularios sucios, refrescos o concurrencia.

## Límites

- Se ejecutan cuatro módulos hijos de producción completos y el módulo principal con exports de prueba en React/DOM, sustituyendo hooks de datos/mutaciones, iconos y primitivas visuales. Los callbacks de guardado y el estado del módulo IDCA son los originales.
- Se observa el payload entregado al hook espía. No hay un PATCH HTTP real, una escritura a DB ni una orden de trading.
- `fetch`, XHR, WebSocket y EventSource se bloquean en el entorno DOM; cada caso exige cero intentos. Esto no es un aislamiento de red a nivel del sistema operativo. La instalación inicial de dependencias sí requiere el registro npm.
- La configuración y los precios de los fixtures son sintéticos. No se utiliza una sesión del usuario.
- Se montan AdaptiveTab, ConfigTab, DynamicDistancePanel y CycleDetailRow del módulo principal. El doble modal probado es el HTML de confirmación definido en CycleDetailRow; los componentes externos de otros modales son stand-ins. Radix/CSS reales, todas las pantallas, red autenticada, errores de un servidor real y correspondencia bundle desplegado no están certificados.
- El caso de concurrencia acredita los dos payloads emitidos antes de refrescar props. No ejecuta escrituras concurrentes en PostgreSQL ni afirma qué respuesta ganaría en un servidor real.
- La prueba de perfil balanced/50 es local a EntradasTab; no acredita que el motor haya recibido o aplicado dicho perfil en el servidor.
- Preparación: se corrigió una ruta de lectura del manifest que Vite transformaba a URL HTTP; esas ejecuciones de preparación no ejecutaron casos y no se contabilizan. Los logs entregados son las ejecuciones finales con comprobación de blobs activa.

## Integración

Incorporar únicamente este directorio de evidencia al PR de auditoría. Conservar el lockfile y no copiar `node_modules`. Para ampliar la cobertura, reutilizar estos límites y montar el código real con sus hooks sustituidos, documentando cada sustitución. Si una revisión cambia los módulos, obtener una nueva copia a SHA fijo y actualizar la procedencia; no alterar silenciosamente las copias para hacer pasar las pruebas.

Las primeras ejecuciones de ampliación detectaron duplicados en mocks de iconos, un locator de fees incorrecto y una expectativa demasiado estricta de igualdad entre los dos payloads de Salidas. Se corrigió el harness; el producto no se modificó. La diferencia real de nombres de campos se conserva como hallazgo y se comprueba explícitamente. Solo los resultados finales de results.json cuentan como evidencia.
