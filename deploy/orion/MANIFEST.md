# ORIÓN — Paquete de despliegue de solo lectura (NO ejecutado)

Base del despliegue identificada: **`5f53923`** (`ORION-WP4`). La evidencia del
Pixel 9 (403 `route_not_allowed`, CORS sin `X-Orion-Contract`, roles en sesión)
coincide con el BFF de ese SHA. **Precheck obligatorio**: verificar que el
archivo y el build desplegados corresponden realmente a `5f53923` antes de
aplicar nada; si difieren, regenerar este paquete desde el SHA real.

## Etapa A — Gateway BFF

Archivo: `read-only-server.orion-readonly.mjs`
SHA-256: `35ded7b96b8d608f4112468e16b9b42cb20031dd9d69c5aa4927576db6962d0b`

Construido **desde la versión desplegada** (`git show 5f53923:...`, SHA-256
`c64bd137…45ac`), NO desde el candidato completo. Cambios aplicados y nada más:

| Cambio | Indispensable porque… |
|---|---|
| `READ_ROUTES` +5 patrones `/api/orion/*` | sin ellos, 403 `route_not_allowed` |
| `FISCO` ampliado a `orion/v1/fiscal/` + check `read` para el resto de orion | sin esto, las rutas fiscales serían accesibles sin `fisco:read` (regresión de permiso) |
| `isReadPath` acepta par codificado `…%2FUSD` en orion market | sin esto, ticker/candles 403 |
| CORS `X-Orion-Contract` | sin esto, preflight WebView rechazado |
| `/api/v2/auth/session` devuelve `deviceId` | la autoridad authV2 del upstream valida UUID |
| `Authorization` reenviado al upstream solo en `/api/orion/*` | sin esto, upstream 401 |

**Deliberadamente NO incluido** (cambios del candidato no indispensables,
diferidos): `serializePair`, re-canje idempotente, `/api/v2/auth/unpair`,
`isUuid` estricto, inyección `now()`, trim del código, roles desde
`devices` en cada request. Consecuencia conocida: «desvincular» desde la app
devolverá 405 hasta una etapa posterior.

Verificar el diff: `diff <(git show 5f53923:nexa-v2/bff/read-only-server.mjs) deploy/orion/read-only-server.orion-readonly.mjs`.

## Etapa B — Upstream de solo lectura (transplante sobre `5f53923`)

El upstream desplegado ya contiene `orion.routes.ts` y authV2 base, pero:
(1) no puede validar sesiones ORIÓN (sin `authV2GatewayAuthority`),
(2) arranca productor/scan/dispatcher de avisos **incondicionalmente**, y
(3) carece de `fiscal/lots` y `fiscal/reports`.

Archivos a trasplantar (contenido = rama `feature/orion-apk-20261128`):

| Archivo | SHA-256 | Tipo |
|---|---|---|
| `upstream/server/services/authV2/authV2GatewayAuthority.ts` | `c60f7003…e13e` | nuevo |
| `upstream/server/services/authV2/authV2Enforcement.ts` | `c62e65c5…e003` | +14 líneas |
| `upstream/server/services/authV2/authV2Policy.ts` | `1ca2f8b5…d490` | +1 línea |
| `upstream/server/services/authV2/authV2Service.ts` | `ca9b1f5f…2836` | +1 línea |
| `upstream/server/routes/orion.routes.ts` | `36f3ca60…6489` | reemplazo |
| `upstream/server/services/orion/orionSetup.ts` | `01230119…03a9` | nuevo |
| `upstream/routes.ts.patch` | `539f2873…9bb2` | 2 hunks sobre `server/routes.ts` de `5f53923` |

`routes.ts.patch` aplica: (a) wiring de la autoridad del gateway
(`NXV2_GATEWAY_AUTHORITY_ORIGIN` + proxy) y (b) sustituye el bloque ORIÓN
incondicional por `setupOrion(...)` con `notificationsEnabled:
process.env.ORION_NOTIFICATIONS === '1'`.

**Sin `ORION_NOTIFICATIONS` definido** el arranque es de solo lectura:
cero productor, cero scans, cero dispatcher, cero escrituras en tablas de
avisos (módulos ni siquiera importados — verificado por
`orionReadOnlySetup.test.ts`). Las rutas de avisos responden
`503 notifications_unavailable`; las de push no se registran.

**Sin migraciones**: ni `097` ni `add_orion_notifications.sql` son
necesarias ni recomendadas en esta etapa. Los módulos de avisos del
desplegado quedan sin usar (el bloque que los instanciaba se reemplaza).

**NO incluido** (queda fuera de B): cambios de
`OrionNotificationService/Producer/PushDispatcher`/`OrionRuntime`, migración
097, push, y cualquier cambio del motor IDCA u otro motor.

Variable de entorno nueva: `NXV2_GATEWAY_AUTHORITY_ORIGIN=<origen del BFF>`
(obligatoria; sin ella las rutas `/api/orion/*` usan la autoridad local y las
sesiones del gateway no validarán → 401).

## Impacto sobre el bot real

- Etapa A: reinicio del proceso BFF. Sin efecto en el bot.
- Etapa B: reinicio del proceso upstream en ventana acordada. Los archivos
  trasplantados son de solo lectura; `orionSetup` con avisos deshabilitados
  **elimina** el scan cada 5 min y el dispatcher que la versión desplegada
  arranca incondicionalmente (menos trabajo, no más).
- `devices.json`, código permanente, sesiones y pares del Pixel 9: intactos
  en todo momento (ningún archivo del paquete los toca).

## Prechecks (SOLO LECTURA, sin escribir nada en el VPS)

- [ ] `sha256sum` del BFF desplegado == `c64bd137…45ac` (base `5f53923`).
- [ ] Identificar proceso/servicio del BFF y del upstream, puertos, rutas de
      archivos y método de arranque (systemd/pm2/node directo).
- [ ] Confirmar que `devices.json` existe y es legible (sin copiarlo aún).
- [ ] `GET /api/health` del upstream; estado del bot real.
- [ ] Verificar que existe capacidad de backup (espacio, permisos de
      escritura del usuario de despliegue) — sin crear copias todavía.
- [ ] Confirmar `NXV2_GATEWAY_AUTHORITY_ORIGIN` resoluble desde el upstream.

## Aplicación (tras autorización)

1. Backup: copia del `read-only-server.mjs` desplegado (`*.bak-AAAA-MM-DD`) y
   de `devices.json` (fuera del árbol de despliegue). Verificar integridad
   de ambas copias (checksum) antes de continuar.
2. Instalar `read-only-server.orion-readonly.mjs` como el archivo del BFF;
   reiniciar el proceso BFF. Comprobar `GET /api/health` 200.
3. Trasplantar los 6 archivos + aplicar `routes.ts.patch`
   (`patch -p1 --dry-run` primero; debe aplicar limpio sobre `5f53923`).
   Definir `NXV2_GATEWAY_AUTHORITY_ORIGIN`. Recompilar si el proceso usa
   build (`npm run build` o equivalente del despliegue) y reiniciar el
   upstream en ventana acordada.
4. Matriz de verificación por ruta con la sesión real del Pixel 9 (ver
   PLAN_SERVIDOR.md). Uso normal del bot: procesos, logs, ciclo activo.

## Umbrales de parada y rollback

Parar y revertir si: el upstream no arranca, el bot se comporta distinto,
5xx sostenidos, o el vínculo del Pixel 9 falla.

- **A**: restaurar `read-only-server.mjs` desde `.bak`, reiniciar BFF.
- **B**: revertir los 6 archivos + `patch -R routes.ts.patch` (o restaurar
  los originales respaldados), rebuild, reinicio. Sin cambios de esquema.
- En todo caso `devices.json` y el código permanente permanecen intactos; el
  vínculo del Pixel 9 sobrevive al rollback.

## Etapa C (aparte, autorización específica)

`add_orion_notifications.sql` + migración 097 + `ORION_NOTIFICATIONS=1` +
VAPID/FCM + dispatcher. Preparada en la rama; fuera de este paquete.

Estado: **SIN APROBAR** — preparado y probado en aislamiento, no ejecutado.
