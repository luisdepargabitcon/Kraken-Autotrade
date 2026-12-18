# ORIÓN — Plan de intervención de servidor (paquete revisable, NO ejecutado)

Documento de despliegue preparado para autorización expresa del propietario.
**Nada desplegado ni ejecutado en VPS o base de datos.** Paquete concreto,
checksums completos, pasos y rollback: `deploy/orion/MANIFEST.md`.

## Estado desplegado verificado (prechecks de solo lectura, 03/12/2026)

- **Gateway BFF**: `nexa-readonly.service` en `/opt/nexa-ro/bff`, puerto
  `127.0.0.1:3101`. Su SHA-256 es **idéntico** al blob de `5f53923` →
  confirma que el `403 route_not_allowed` del Pixel 9 viene de su
  `READ_ROUTES` (sin `/api/orion/*`, sin `X-Orion-Contract` en CORS).
- **Upstream** (destino `NXV2_UPSTREAM=http://127.0.0.1:3020`): contenedor
  `krakenbot-staging-app` (`/opt/krakenbot-staging`), fuente **`3ae1831`**.
  **No tiene ORIÓN montado** (`/api/orion/health` → 404) ni authV2 ni
  `getPricePoint`. Es el bot de *staging* al que apunta el BFF; el bot de
  producción (`kraken-bot-app`, :3000) no forma parte del paquete.
- `devices.json` en `/var/lib/nexa-ro` legible (600 `nexa-ro`), sin mostrar.
- Corrección: la base real del upstream es `3ae1831`, no `5f53923` — el
  paquete fue **regenerado** desde esa base.

## Etapas

- **A — Gateway**: `deploy/orion/read-only-server.orion-readonly.mjs`
  construido sobre la versión desplegada verificada. 7 cambios:
  allowlist `/api/orion/*`, roles `read`/`fisco:read`, par codificado, CORS
  `X-Orion-Contract`, `deviceId` en `/api/v2/auth/session`, forward del
  Bearer solo en orion, y **`/api/v2/auth/unpair` revocable** (revoca y
  purga sesiones; el código permanente no se consume ni rota — la APK
  0.3.3 ya llama a esta ruta y con ella «Desvincular» funciona).
- **B — Upstream**: 8 archivos nuevos (authV2 authority/enforcement/
  policy/service/runtime/drizzle-store, `orionSetup`, `orion.routes.ts`) +
  `routes.ts.patch` (1 hunk: enforcement acotado a `/api/orion/*` +
  `setupOrion`). Sin migraciones, sin motor IDCA, sin avisos
  (`ORION_NOTIFICATIONS` sin definir → cero productor/scan/dispatcher).
  Requiere `NXV2_GATEWAY_AUTHORITY_ORIGIN=http://127.0.0.1:3101`.
- **C — Avisos/push**: fuera de este paquete; autorización específica.

## Variante de solo lectura verificada

`orionSetup(notificationsEnabled:false)`: no instancia ni importa los
módulos de avisos, cero timers, cero escrituras. Avisos → `503
notifications_unavailable`, push → no registrado. `orion.routes.ts`
degrada a `getFreshTickerSnapshot` en la base `3ae1831` (`providerTs:null`
honesto). Probado: `orionReadOnlySetup.test.ts` + `orionGatewayMinimal.test.ts`.

## Prechecks

Ya ejecutados en solo lectura (resultado en MANIFEST). Antes de la
aplicación solo queda: backups verificados por checksum (post-autorización)
y confirmación del arranque/restart del servicio app del compose.

## Aplicación y rollback

Orden: backups → A (restart `nexa-readonly`) → matriz → B (archivos +
patch + `NXV2_GATEWAY_AUTHORITY_ORIGIN` + rebuild/restart del contenedor
staging) → matriz completa. Parar si: upstream no arranca/healthy, bot
alterado, 5xx sostenidos o vínculo roto. Rollback: `.bak` + restart (A);
`git apply -R` + borrar archivos nuevos + rebuild + restart (B).
`devices.json` y código permanente intactos en cualquier escenario.

## Estado

**SIN APROBAR** hasta TANGO y validación del propietario en Pixel 9.
