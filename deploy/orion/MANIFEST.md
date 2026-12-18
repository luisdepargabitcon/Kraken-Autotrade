# ORIÓN — Paquete de despliegue de solo lectura (NO ejecutado)

Paquete regenerado tras los **prechecks de solo lectura ejecutados en el VPS**
(root@5.250.184.18, 03/12/2026). Nada fue escrito ni modificado en el VPS ni
en la base de datos.

## Estado desplegado verificado (solo lectura, sin secretos)

| Componente | Valor verificado |
|---|---|
| Gateway BFF | `/opt/nexa-ro/bff/read-only-server.mjs`, servicio `nexa-readonly.service`, escucha `127.0.0.1:3101` |
| BFF SHA-256 desplegado | `c64bd1372ee797d31a1e9f7f4dace985d7f95aeef3e254256ff09417f67f45ac` — **idéntico** al blob de `5f53923` ✓ |
| Upstream del BFF | `NXV2_UPSTREAM=http://127.0.0.1:3020` → docker-proxy → contenedor **`krakenbot-staging-app`** (compose `/opt/krakenbot-staging`) |
| Fuente del upstream | `/opt/krakenbot-staging` git HEAD **`3ae18319b8c0b68c9374241db65f8ef9bdd39a57`** (imagen del 20-sep-2026; ancestro de esta rama) |
| ORIÓN en upstream | **NO montado**: `/api/orion/health` → 404; sin authV2 ni `getPricePoint`; `fisco_*` e `institutional_dca_cycles` sí existen |
| `devices.json` | `/var/lib/nexa-ro/devices.json`, 600 `nexa-ro:nexa-ro`, **legible** (no mostrado ni copiado) |
| Salud | upstream `GET /api/health` → 200; BFF responde 401 sin sesión (auth antes que allowlist, como se esperaba) |
| Red del contenedor | `krakenbot-staging_krakenbot-staging-net`, contenedor `172.19.0.3`, gateway/host `172.19.0.1` |
| Conectividad contenedor→BFF | **Probada desde dentro del contenedor**: `http://127.0.0.1:3101` → ECONNREFUSED; `http://172.19.0.1:3101` → ECONNREFUSED; `host.docker.internal` → ENOTFOUND. El BFF solo escucha en loopback del host: el contenedor no puede validar sesiones hasta que A añada el bind de bridge |

Corrección respecto al paquete anterior: la base del upstream real es
`3ae1831` (no `5f53923`); el paquete fue **regenerado** desde esa base.

## Etapa A — Gateway BFF (sobre la versión desplegada verificada)

Archivo: `read-only-server.orion-readonly.mjs`
SHA-256: `446e4b8b240189ac74b152e5bae179e9f1ede5fe835dd7e1d93d0f2aa761b555`

Construido **desde la versión desplegada** (SHA `c64bd137…45ac`), solo con
los cambios indispensables para lectura ORIÓN + desvinculación revocable:

| Cambio | Indispensable porque… |
|---|---|
| `READ_ROUTES` +5 patrones `/api/orion/*` | sin ellos, 403 `route_not_allowed` |
| `FISCO` ampliado a `orion/v1/fiscal/` + check `read` | sin esto, fiscal sería accesible sin `fisco:read` (regresión de permiso) |
| `isReadPath` acepta par codificado `…%2FUSD` en orion market | sin esto, ticker/candles 403 |
| CORS `X-Orion-Contract` | sin esto, preflight WebView rechazado |
| `/api/v2/auth/session` devuelve `deviceId` | la autoridad authV2 del upstream valida UUID |
| `Authorization` reenviado solo en `/api/orion/*` | sin esto, upstream 401 |
| **`POST /api/v2/auth/unpair`** (revocable) | revoca el dispositivo en `devices.json` y purga sus sesiones/desafíos; el código permanente NO se consume ni rota — el mismo código permite re-vincular |
| **Bind adicional `NXV2_CONTAINER_BIND`** | listener extra SOLO si la variable es IPv4 privada/loopback (p. ej. `172.19.0.1`, el bridge docker verificado): el upstream contenedor alcanza el BFF sin exponerlo públicamente — la red docker bridge no es enrutable desde internet |

**NO incluido** (diferido, no indispensable): `serializePair`, re-canje
idempotente, `isUuid` estricto, inyección `now()`, trim de código, roles
refrescados desde `devices` por request.

Verificado por `orionGatewayMinimal.test.ts` (4/4): contrato de
vinculación/sesión idéntico, `devices.json` preservado, forward del Bearer
solo en `/api/orion/*`, `fisco_read_permission_required`, `route_not_allowed`
en no listadas, y **unpair revoca + re-vincula con el mismo código**.

Instalación: `systemctl restart nexa-readonly.service` tras sustituir el
archivo (ver pasos abajo). Rollback = restaurar `.bak` + mismo restart.

## Etapa B — Upstream de solo lectura (transplante sobre `3ae1831`)

El upstream desplegado **no tiene ningún código ORIÓN ni authV2**: el paquete
añade los archivos completos y el parche acotado — no modifica ningún archivo
existente salvo `server/routes.ts` (vía parche).

Archivos nuevos a instalar (contenido = blobs git de esta rama con normalización LF, SHA-256 completos):

| Archivo destino | SHA-256 |
|---|---|
| `server/services/authV2/authV2GatewayAuthority.ts` | `a2a11eaa7feb8b9d4099075b1b12362107cfd8f1d79623fe957ae7e2da63df59` |
| `server/services/authV2/authV2Enforcement.ts` | `c62e65c5232b888295a56ce3d272e8faed97e2216c25e501ba3a42061696e003` |
| `server/services/authV2/authV2Policy.ts` | `1ca2f8b55af14fd7ec2865b8985b3b2a6d808a7aef4d8227b507eb679a43d490` |
| `server/services/authV2/authV2Service.ts` | `ca9b1f5fe1962fe1b7a59938f4fb8f8b84386725900036cf5599dd008acb2836` |
| `server/services/authV2/authV2Runtime.ts` | `d81a8ea10fb879b2741256914bf3be8850afbbcd6176d21005fb866f22180f95` |
| `server/services/authV2/authV2DrizzleStore.ts` | `9cf3a7a096f3f99682dc0ce9f0b0183892f616c750d07e7d1febee54b1022848` |
| `server/services/orion/orionSetup.ts` | `f5a8d738a34a73811f7bee534e9c8066acd5e9875cd03fc518c0fa86704ec4b9` |
| `server/routes/orion.routes.ts` | `779b82a4a8206be4974cf44456286a02bd20e6ea2b1729d064a4d052b7bfcf85` |
| `routes.ts.patch` (1 hunk en `server/routes.ts`) | `e73528f8140fdd5a7c9a90f7b62f29e23fa5423ede82bf560a1585acaf04e68a` |

`routes.ts.patch` inserta un único bloque tras las rutas IDCA: enforcement
**acotado a `/api/orion/*`** (el resto de rutas conserva exactamente el
comportamiento previo — el BFF no envía Bearer en rutas legacy y estas no
deben empezar a exigir sesión) + registro vía `setupOrion` con
`notificationsEnabled: process.env.ORION_NOTIFICATIONS === '1'`.
**Verificado**: `git apply --check` y `git apply` aplican limpio sobre el
`server/routes.ts` de `3ae1831`.

**Trasplante completo probado sobre la base real** (worktree aislado de
`3ae1831` + exactamente los 8 archivos + parche, sin nada más de la rama):
- `tsc --noEmit` sobre toda la base trasplantada: **exit 0, 0 errores**
  (antes de la corrección fallaba: tipos de avisos y `getPricePoint`
  inexistentes en `3ae1831` — corregido con tipos estructurales, imports
  dinámicos de especificador variable y detección de método).
- `orionReadOnlySetup.test.ts` ejecutado en el worktree: **2/2** — arranque
  de solo lectura sin tablas de avisos, cero timers/scans, datos 200, avisos
  503, ticker degradado vía `getFreshTickerSnapshot`.
- Compatibilidad del bot previo: `idcaCyclePnl` + `idcaBalanceGuard` de la
  propia base **29/29** tras el trasplante.

**Sin `ORION_NOTIFICATIONS` definido**: cero productor, cero scans, cero
dispatcher, cero escrituras de avisos (los módulos ni se importan — test
`orionReadOnlySetup.test.ts`). Las rutas de avisos responden
`503 notifications_unavailable`; las de push no se registran.

**Sin migraciones**: ni `097` ni `add_orion_notifications.sql` son
necesarias ni se aplican en B. Las tablas `nexa_auth_*` tampoco se
requieren: `ResilientAuthV2Store` degrada a memoria (solo afecta a rutas
`/api/orion/*` sin autoridad de gateway configurada → 401).

`orion.routes.ts` se auto-adapta a la base: usa `getPricePoint` si existe;
en `3ae1831` degrada a `getFreshTickerSnapshot` con `providerTs:null`
honesto (test incluido).

Variables de entorno obligatorias:
- En el upstream (contenedor): `NXV2_GATEWAY_AUTHORITY_ORIGIN=http://172.19.0.1:3101`
  — **no** `127.0.0.1` (dentro del contenedor es el propio contenedor, probado
  ECONNREFUSED). La autoridad acepta orígenes IPv4 privados/loopback y rechaza
  cualquier otro (`AUTHORITY_MUST_BE_PRIVATE_ORIGIN`).
- En el servicio BFF (`nexa-readonly.service`): `NXV2_CONTAINER_BIND=172.19.0.1`
  — bind adicional solo en el bridge docker verificado; el BFF sigue siendo
  inalcanzable desde internet (la red `172.19.0.0/16` es interna del host).

**NO incluido** (fuera de B): `OrionNotification*`, `OrionPushDispatcher`,
migración 097, VAPID/FCM, motor IDCA y cualquier otro cambio de la rama.

## Desvinculación revocable — mecanismo que funcionará en la APK publicada

La APK 0.3.3 llama `POST /api/v2/auth/unpair` en el **BFF**. La variante A lo
implementa: marca `devices[deviceId].revoked=true` persistiendo
`devices.json`, borra sus sesiones y desafíos, y devuelve `ok:true`. El
cliente limpia sesión local. El código permanente no se consume ni rota: el
mismo código permite re-vincular después (probado en test). Si el servidor
no responde, el cliente NO borra el vínculo (conserva la instalación).

## Impacto sobre el bot real

- **A**: `systemctl restart nexa-readonly.service` — solo el BFF (proceso
  node de ~200 líneas de lógica). El bot no se toca.
- **B**: el upstream es el contenedor `krakenbot-staging-app`
  (`/opt/krakenbot-staging`, compose). Instalar los archivos dentro del
  árbol fuente + aplicar el parche + **rebuild** de la imagen /
  `docker compose restart` del servicio app. Es un reinicio del proceso del
  bot **staging** (el BFF apunta a él; el bot de producción en `kraken-bot-app`
  puerto 3000 no se toca). Riesgo: los archivos nuevos son aislados y de
  solo lectura; el único archivo existente modificado es `routes.ts` vía un
  hunk que añade un bloque sin tocar código previo. Cambio neto frente al
  estado actual: ninguna funcionalidad previa se altera; se añaden rutas
  GET `/api/orion/*` protegidas por autoridad del gateway.
- `devices.json`, código permanente, sesiones y el vínculo del Pixel 9:
  intactos en todo momento.

## Prechecks ya ejecutados (solo lectura) — resultado

- [x] Procesos/servicios identificados: `nexa-readonly.service` (BFF) y
      contenedor `krakenbot-staging-app` (upstream del BFF).
- [x] BFF SHA-256 == `c64bd137…45ac` (versión `5f53923`, confirmada).
- [x] Upstream fuente = `3ae1831` (git HEAD en `/opt/krakenbot-staging`).
- [x] `devices.json` legible, permisos 600 `nexa-ro` — sin mostrar/copiar.
- [x] `GET /api/health` upstream 200; `/api/orion/health` 404 (ORIÓN ausente).
- [x] Capacidad de backup: directorio `/opt/nexa-ro/bff` y árbol fuente
      accesibles (la creación de copias queda para post-autorización).

## Aplicación (tras autorización expresa)

1. Backups verificados por checksum: `read-only-server.mjs.bak-FECHA` y
   copia de `devices.json` fuera del árbol de despliegue.
2. Instalar la variante BFF + añadir `NXV2_CONTAINER_BIND=172.19.0.1` al
   entorno del servicio; `systemctl restart nexa-readonly.service`;
   comprobar `/api/health` y, **desde dentro del contenedor**,
   `fetch('http://172.19.0.1:3101/api/health')` → respuesta HTTP (no
   ECONNREFUSED). **Nota**: tras A sola, las rutas `/api/orion/*` pasan la
   allowlist pero el upstream sigue sin montarlas (404/502) — A no es la
   solución de los datos por sí sola.
3. En `/opt/krakenbot-staging`: copiar los 8 archivos nuevos,
   `git apply routes.ts.patch`, definir
   `NXV2_GATEWAY_AUTHORITY_ORIGIN=http://172.19.0.1:3101` en el entorno del
   servicio app (compose `environment`/env file), rebuild + restart del
   contenedor app.
4. Matriz por ruta completa con la sesión del Pixel 9 + `docker logs`
   del arranque (buscar `ORION routes registered (notifications read-only)`
   y ausencia de errores): 200 con sesión real, 401 sin sesión, 403 por rol
   (`fisco_read_permission_required`), revocación vía `unpair` (401 posterior)
   y re-vinculación con el mismo código permanente (200). Verificación física
   en el Pixel 9 obligatoria antes de cualquier aprobación.

## Umbrales de parada y rollback

Parar y revertir si: el upstream no arranca, el contenedor no queda healthy,
el bot se comporta distinto, 5xx sostenidos o el vínculo falla.

- **A**: restaurar `read-only-server.mjs.bak`, `systemctl restart nexa-readonly`.
- **B**: `git apply -R routes.ts.patch` + borrar los 8 archivos nuevos,
  rebuild, restart. Ninguna migración que revertir (no hay).
- En todo caso `devices.json` y el código permanente permanecen intactos;
  el vínculo del Pixel 9 sobrevive al rollback.

## Etapa C (aparte, autorización específica)

`add_orion_notifications.sql` + migración 097 + `ORION_NOTIFICATIONS=1` +
VAPID/FCM + dispatcher. Fuera de este paquete.

Estado: **SIN APROBAR** — preparado y probado en aislamiento, no ejecutado.
