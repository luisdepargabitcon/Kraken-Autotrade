# ORIÓN 0.1.0-qa — informe de implementación (aislado, SIN APROBAR)

**Rama:** `feature/orion-apk-20261128` · **Base:** `e4e7747` + merge de `feature/nexa-integral-20261127` (bloqueantes backend `5b57c29` incluidos) · **Estado:** SIN APROBAR — pendiente de TANGO y validación del propietario en Pixel 9.

## Alcance implementado

### 1. Backend (dentro de la rama ORIÓN, sin duplicar servicios)

| Pieza | Archivo | Garantías |
|---|---|---|
| Centro durable de avisos | `server/services/orion/OrionNotificationService.ts` | Deduplicación por `event_key` UNIQUE; vigencia por tipo (apertura 7 d, cierre 30 d, oportunidad 12 h, fiscal permanente); jamás se descarta un aviso por fallo de push |
| Productor de los 4 avisos | `server/services/orion/OrionNotificationProducer.ts` | Traduce hechos persistidos: apertura reconciliada (ciclo activo con compra), cierre total confirmado (**residual 0.999/1 NO genera cierre**), oportunidad deduplicada por par+día UTC, operación fiscal persistida. Scan idempotente tras reinicio |
| Push con app cerrada | `server/services/orion/OrionPushDispatcher.ts` | Web Push VAPID; reintentos acotados (5); suscripciones muertas (404/410) podadas; sin VAPID los avisos quedan `disabled` pero visibles al abrir la app |
| Contratos versionados | `server/routes/orion.routes.ts` | `/api/orion/v1/idca|market|fiscal/*` + `/api/orion/notifications` + `/api/orion/push/*` — solo lectura, nombres estables, ausente = null jamás 0 |
| Vinculación | `authV2Service.redeemPermanentPersonalCode` | Código personal permanente configurado solo en servidor (`ORION_PERSONAL_CODE`); timing-safe; roles `read`; idempotente por dispositivo; conflicto de clave → 409; jamás en logs ni respuestas |
| Política | `authV2Policy.ts` | GET `/api/orion` → permiso `read`; POST push → sesión autenticada; ninguna ruta ORIÓN concede control ni admin |
| Migración | `migrations/add_orion_notifications.sql` | Idempotente (IF NOT EXISTS); 3 tablas nuevas, ninguna existente modificada |

### 2. Aplicación (orion/web + Android)

- **4 pantallas de solo lectura:** Inicio (cartera + IDCA + avisos recientes), IDCA (posiciones con detalle/zona/mini-grid + historial), Mercado (gráfico SVG con sonda táctil, timeframes 15m/1h/4h/1d, rango por fechas), Fiscal (resumen + operaciones + ficha detallada).
- **Español natural; jamás null/NaN/undefined en pantalla.** Bug real detectado y corregido por test: `Number(null)=0` mostraba valores ausentes como `0,00 US$` — corregido en cliente y backend.
- **Vinculación:** flujo pair/redeem + session/challenge/redeem del contrato auth v2 auditado. El código personal se usa una sola vez en memoria; no se persiste, no se muestra tras vincular, no aparece en logs. Sesión renovada por firma de challenge sin volver a pedir el código.
- **Avisos locales:** centro persistente con deduplicación por eventKey, vigencia, descarte durable (no reaparecen aunque el servidor reenvíe), badge de no leídos.
- **Push:** service worker (`sw.js`) recibe push con la app cerrada y enfoca/abre la app al pulsar. Sin caché de datos financieros en el SW.
- **Sin ningún control de trading:** escaneo automatizado del paquete — cero referencias a ejecución de órdenes, modos, kill-switch o escritura.

### 3. Identidad Android
- applicationId `com.orion.autotrade.qa` (QA) — namespace propio `com.orion.autotrade`, app distinta de NEXA instalable en paralelo.
- Firma QA persistente propia (`CN=Orion QA`), keystore local gitignored con backup fuera del repo (`D:/orion-build/keystore-backup/`). Las actualizaciones de ORIÓN conservan vínculo y datos por firma estable. **No es firma de producción.**

## Pruebas exactas

| Suite | Resultado |
|---|---|
| Notificaciones PGlite (matriz #24: evento único, duplicados, reinicio, vigencia, 0.999/1, 1/1, push retry/fallo/podada) | **19/19 verde** |
| Código personal permanente + política de rutas | **12/12 verde** |
| Cliente web (formato honesto, validación base, normalización, dedup/vigencia/descarte) | **8/8 verde** |
| Auth v2 completa (regresión) | **56/56 verde** |
| IDCA atomic apply PGlite (regresión post-merge) | **16/16 verde** |
| `tsc --noEmit` | exit 0 |

## Artefactos (release `orion-v0.1.0-qa`)
- APK `orion-0.1.0-qa.apk` — SHA-256 `88d0bca454201833f4fb9359c9b055f99df080897d0ac2e1481e264a0e01e900`
- ZIP web — SHA-256 `abf40ffba1f59105fb9d165a9f434f4310b35cca2f847fa33a7e9379937ba88a`
- Certificado: `CN=Orion QA` SHA-256 `febafa0befd83052cfa6efca5b67b8e780ecffe92d37325996cb4ccf3cd3b13a`

## Pendientes honestos (NO declarados como resueltos)
1. **Conexión de datos real no verificada** — requiere backend desplegado con `ORION_PERSONAL_CODE` configurado y migración aplicada. La orden prohíbe despliegue sin autorización.
2. **Validación en Pixel 9** — instalación, vinculación real, zoom/gráficos, avisos en dispositivo.
3. **Push VAPID** — requiere generar claves `ORION_VAPID_PUBLIC_KEY/PRIVATE_KEY` en el servidor (librería `web-push` como dependencia opcional; el dispatcher degrada a visible-al-abrir sin ellas, nunca pierde avisos).
4. **Cableado de oportunidad en tiempo real** — el productor publica vía `publishOpportunity()` cuando el motor la señale; el gancho desde el motor IDCA está expuesto pero la invocación en caliente requiere integración con el scheduler de evaluación del motor (implementable en cuanto TANGO valide el contrato).
5. **Marcador biométrico/PIN local** — la dependencia está presente pero la protección local de apertura es pendiente de diseño de UX.
6. Regresión completa del backend heredado (7377 tests) no repetida: el merge no tocó código fuera de `orion/*` y las rutas nuevas; las suites afectadas verificadas en verde.
