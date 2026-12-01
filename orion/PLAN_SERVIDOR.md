# ORIÓN — Plan de intervención de servidor (paquete revisable, NO ejecutado)

Documento de despliegue preparado para autorización expresa del propietario.
**Nada de esto está desplegado ni ejecutado en VPS o base de datos reales.**

## Diagnóstico real del estado desplegado (evidencia Pixel 9, 02/12/2026)

- El gateway BFF desplegado es la versión anterior a ORIÓN. Su `READ_ROUTES`
  no incluye ninguna ruta `/api/orion/*` ni `X-Orion-Contract` en
  `Access-Control-Allow-Headers`.
- Flujo real observado: sesión válida → `isReadPath` falso →
  `403 {"error":"route_not_allowed"}` en Inicio, IDCA y Fiscal.
- Corrección de un diagnóstico previo erróneo: un **401 sin sesión NO prueba
  que la ruta exista** — la autenticación se evalúa antes que la allowlist.
- La APK 0.3.2 ya corrige el mensaje: `route_not_allowed` se muestra como
  «El servidor todavía no ofrece esta sección», distinto de permiso denegado
  (`forbidden`), sesión inválida (`auth`) y sin conexión (`unreachable`).

## Separación de etapas

### Etapa A — Gateway BFF (`nexa-v2/bff/read-only-server.mjs`)

- Cambio: sustituir el archivo desplegado por la versión candidata de esta
  rama (`feature/orion-apk-20261128`).
- Diff efectivo: `READ_ROUTES` + rutas `/api/orion/*` (idca, market, fiscal
  incl. `lots`/`reports`, notifications, snapshot, health), roles `read` /
  `fisco:read`, `X-Orion-Contract` en CORS, forward del `Authorization` al
  upstream para `/api/orion/*`.
- Dependencias: ninguna nueva (Node + express ya presentes).
- Afecta solo al proceso del BFF; el bot real no cambia.

### Etapa B — Upstream de solo lectura (proceso del bot)

- Cambio: desplegar el código candidato que monta `registerOrionRoutes`
  (`server/routes.ts`) + middleware authV2 (`authV2Enforcement`,
  `authV2GatewayAuthority`) con `NXV2_GATEWAY_AUTHORITY_ORIGIN` apuntando al
  gateway desplegado (su `/api/v2/auth/session` valida la sesión).
- Alcance mínimo: rutas GET de datos (idca, market, fiscal completo,
  snapshot, health). **No** requiere la migración 097 ni las tablas de
  avisos: `orion.routes.ts` no las toca en rutas de datos; las rutas de
  avisos responden `503 notifications_unavailable` si las tablas no existen.
  Opción recomendada: aplicar también `migrations/add_orion_notifications.sql`
  (idempotente, 3 tablas aisladas de ORIÓN) para que la lista de avisos ya
  funcione — sin outbox causal ni push.
- Dependencia de esquema: solo tablas ya existentes
  (`institutional_dca_cycles`, `fisco_operations`, `fisco_lots`,
  `fisco_disposals`, `fisco_summary`) + `MarketDataService`.
- **NO incluye** el motor IDCA ni cambios de concurrencia de esta rama.
- Impacto en el bot real: reinicio del proceso upstream en ventana acordada;
  las rutas nuevas son GET de solo lectura y el scan de avisos es best-effort
  (errores en log, nunca bloquea el runtime).

### Etapa C — Avisos y push (separada, autorización aparte)

- `migrations/add_orion_notifications.sql` (si no se aplicó en B) +
  `db/migrations/097_orion_notification_domain_outbox.sql` (outbox causal,
  entrega por dispositivo, preferencias) + VAPID/FCM + dispatcher.
- 097 solo **añade** tablas; rollback = desactivar productor/dispatcher y,
  si se requiere, `DROP` exclusivo de las tablas nuevas.

### Fuera de alcance

- Motor IDCA / concurrencia de esta rama: **no se despliega**.
- #26 (Market Intelligence, noticias): diferido, no se ejecuta.

## Prechecks (solo lectura, antes de cualquier cambio)

- [ ] Identificar proceso/servicio del BFF y del upstream (systemd/pm2), puertos y archivo desplegado; `sha256sum` comparado con el candidato.
- [ ] `GET /api/health` del upstream; estado del bot real.
- [ ] Backup del archivo BFF actual (`.bak`) y de `devices.json` (registro permanente — nunca se toca ni rota).
- [ ] Confirmar `NXV2_GATEWAY_AUTHORITY_ORIGIN` resoluble desde el upstream.

## Orden de despliegue propuesto

1. Etapa A (gateway) → reinicio del proceso BFF.
2. Etapa B (upstream) → reinicio del proceso del bot en ventana acordada.
3. Matriz de rutas (abajo) → si todo verde, fin de la intervención.
4. Etapa C solo con autorización posterior.

## Matriz de verificación post-despliegue (por ruta, con sesión real)

| Ruta | Esperado |
|---|---|
| `/api/orion/v1/idca/cycles`, `/idca/status` | 200 + JSON + `ts` fresco |
| `/api/orion/v1/market/ticker/BTC%2FUSD`, `/candles/BTC%2FUSD` | 200 (par codificado) o `price:null` honesto |
| `/api/orion/v1/fiscal/summary|operations|lots|reports`, `/operations/:id` | 200 + datos reales; 400 en filtros inválidos; 404 en id ausente |
| `/api/orion/notifications`, `/unread-count` | 200 o `503 notifications_unavailable` honesto |
| `/api/orion/market/snapshot`, `/api/orion/health` | 200 |
| Sin token → | 401 en todas |
| Sin `fisco:read` → rutas fiscal | 403 `fisco_read_permission_required` |
| Ruta no listada | 403 `route_not_allowed` (gateway) / 404 upstream |

## Umbrales de parada

- El bot real se comporta distinto, el upstream no arranca, 5xx sostenidos,
  o pérdida del vínculo → **parar y revertir inmediatamente**.

## Rollback

- A: restaurar `read-only-server.mjs.bak` + reiniciar BFF.
- B: redeploy del build anterior + reinicio. Sin cambios de esquema en esta
  etapa (o solo la migración aditiva de avisos).
- `devices.json` y el código permanente **no se tocan ni rotan** en ningún
  paso; el vínculo del Pixel 9 queda conservado.
- La APK conserva paquete y firma QA; no se requiere desinstalar.

## Estado

**SIN APROBAR** hasta nueva revisión TANGO y validación del propietario en
Pixel 9. Este paquete está preparado y probado en aislamiento; su ejecución
requiere autorización expresa.
