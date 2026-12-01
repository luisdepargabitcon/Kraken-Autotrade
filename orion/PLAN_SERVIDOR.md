# ORIÓN — Plan de intervención de servidor (paquete revisable, NO ejecutado)

Documento de despliegue preparado para autorización expresa del propietario.
**Nada de esto está desplegado ni ejecutado en VPS o base de datos reales.**
El paquete concreto, checksums, pasos de aplicación y rollback viven en
`deploy/orion/MANIFEST.md`.

## Diagnóstico real del estado desplegado (evidencia Pixel 9, 02/12/2026)

- El gateway BFF desplegado corresponde al commit `5f53923` (WP4): su
  `READ_ROUTES` no incluye `/api/orion/*` ni `X-Orion-Contract` en CORS.
  Flujo real: sesión válida → `isReadPath` falso → `403 route_not_allowed`.
- Corrección de un diagnóstico previo erróneo: un **401 sin sesión NO prueba
  que la ruta exista** — la autenticación se evalúa antes que la allowlist.
- El **upstream** desplegado (mismo SHA `5f53923`) ya contiene
  `orion.routes.ts` y authV2 base, pero (a) no puede validar sesiones del
  gateway (falta `authV2GatewayAuthority`), (b) arranca productor/scan/
  dispatcher de avisos **incondicionalmente**, y (c) no tiene
  `fiscal/lots` ni `fiscal/reports`.
- La APK 0.3.3 muestra `route_not_allowed` como «El servidor todavía no
  ofrece esta sección», distinto de permiso denegado, sesión inválida y sin
  conexión. (La 0.3.2 anterior NO contenía este cambio.)

## Variante de solo lectura: sin avisos ni push de verdad

`server/services/orion/orionSetup.ts` registra ORIÓN en dos modos:

- **`notificationsEnabled` falso** (`ORION_NOTIFICATIONS` sin definir):
  solo rutas GET de datos. No instancia ni importa
  `OrionNotificationService/Producer/PushDispatcher/OrionRuntime`, no
  programa `setInterval`/`setTimeout`, no escribe en ninguna tabla.
  Las rutas de avisos responden `503 notifications_unavailable` y las de
  push no se registran. Probado por `orionReadOnlySetup.test.ts` (arranque
  sin tablas de avisos, cero timers, 200 en datos, 503 en avisos, 404 en
  push).
- **`notificationsEnabled` = true** (`ORION_NOTIFICATIONS=1`): además
  servicio de avisos, productor causal y dispatcher (etapa C).

## Etapas (detalle y checksums en `deploy/orion/MANIFEST.md`)

- **A — Gateway**: `deploy/orion/read-only-server.orion-readonly.mjs`,
  construido sobre la versión desplegada con solo 6 cambios indispensables;
  pairing/sesiones/`devices.json` byte a byte igual. Diferidos: `unpair`,
  re-canje idempotente, `serializePair`.
- **B — Upstream de solo lectura**: 6 archivos trasplantados +
  `routes.ts.patch` (2 hunks) sobre `5f53923`. Sin migraciones, sin motor
  IDCA, sin avisos. Requiere `NXV2_GATEWAY_AUTHORITY_ORIGIN`.
- **C — Avisos/push**: `add_orion_notifications.sql` + migración 097 +
  `ORION_NOTIFICATIONS=1` + VAPID/FCM. Autorización específica aparte.

## Prechecks (SOLO LECTURA — nada de escrituras ni backups todavía)

- [ ] `sha256sum` del BFF y del build desplegados == base `5f53923`
      (BFF esperado: `c64bd137…45ac`). Si difieren → regenerar el paquete.
- [ ] Identificar proceso/servicio del BFF y del upstream, puertos, rutas y
      método de arranque; `GET /api/health` del upstream; estado del bot.
- [ ] Confirmar que `devices.json` existe y es legible (sin copiarlo).
- [ ] Verificar capacidad de backup (espacio/permisos), sin crear copias.
- [ ] Confirmar `NXV2_GATEWAY_AUTHORITY_ORIGIN` resoluble desde el upstream.

## Aplicación y rollback (tras autorización)

Orden: backups verificados → A (BFF) → matriz de rutas → B (upstream) →
matriz completa. C solo con autorización aparte. Umbrales de parada:
upstream no arranca, bot alterado, 5xx sostenidos o vínculo roto →
restaurar `.bak` / revertir transplante (`patch -R` + archivos
respaldados) y reiniciar. `devices.json` y código permanente intactos en
cualquier escenario. Detalle exacto en `deploy/orion/MANIFEST.md`.

## Matriz de verificación post-despliegue (por ruta, con sesión real)

| Ruta | Esperado |
|---|---|
| `/api/orion/v1/idca/cycles`, `/idca/status` | 200 + JSON + `ts` fresco |
| `/api/orion/v1/market/ticker|candles/BTC%2FUSD` | 200 (par codificado) o `price:null` honesto |
| `/api/orion/v1/fiscal/summary|operations|lots|reports`, `/operations/:id` | 200 + datos reales; 400 filtros; 404 id ausente |
| `/api/orion/notifications`, `/unread-count` | `503 notifications_unavailable` (etapa B sin avisos) |
| `/api/orion/market/snapshot`, `/api/orion/health` | 200 |
| Sin token | 401 en todas |
| Sin `fisco:read` → fiscal | 403 `fisco_read_permission_required` |
| Sin `read` → resto orion | 403 `read_permission_required` |
| Ruta no listada | 403 `route_not_allowed` / 404 upstream |

## Estado

**SIN APROBAR** hasta nueva revisión TANGO y validación del propietario en
Pixel 9. Paquete preparado y probado en aislamiento; ejecución pendiente de
autorización expresa.
