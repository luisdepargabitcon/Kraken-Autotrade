# ORIÓN — Plan de compatibilidad y despliegue de servidor (0.3.0)

Documento de requisitos. **Nada de esto está desplegado**: toda acción sobre el
servidor real requiere autorización explícita del propietario.

## Requisitos del servidor para esta versión

1. **Migración 097 aplicada** (`db/migrations/097_orion_notification_domain_outbox.sql`).
   Sin ella, el productor de avisos no tiene outbox causal y no debe arrancar
   el servicio de notificaciones (degradar a avisos deshabilitados, nunca
   fallar el bot principal).
2. **Variables VAPID** (solo si se activa Web Push en navegador):
   `ORION_VAPID_PUBLIC_KEY`, `ORION_VAPID_PRIVATE_KEY`, `ORION_VAPID_CONTACT`.
   Sin ellas, `/api/orion/push/vapid-key` responde no disponible y los avisos
   se conservan como `disabled` — nunca bloquean el runtime del bot.
3. **FCM** para push nativo Android: la credencial de servicio FCM vive solo en
   el servidor; el cliente recibe el token vía plugin Capacitor. Sin FCM
   configurado, las suscripciones `android-fcm` quedan conservadas y el
   dispatcher las trata como no entregables — sin pérdida de avisos.
4. **Identidad/pairing único**: el gateway existente es la única autoridad de
   código permanente y sesiones. ORIÓN no introduce una segunda autoridad:
   `device_id` debe ser UUID v4 (el cliente ya lo garantiza y migra IDs
   antiguos), firma ECDSA P-256 en formato raw IEEE-P1363 (64 bytes), y los
   literales de error del contrato (`invalid_or_expired_code`).
5. **Permisos de solo lectura**: los dispositivos ORIÓN solo llevan `read` y
   `fisco:read`. Ninguna ruta ORIÓN reenvía escrituras financieras.
6. **Rutas de datos en el upstream**: el gateway desplegado ya acepta las rutas
   ORIÓN (todas responden 401 sin sesión — comprobado en vivo el 01/12/2026)
   y las reenvía al backend upstream. Si ese upstream no tiene montado
   `server/routes/orion.routes.ts` (código de esta rama), los datos reales no
   existen server-side: la intervención exacta es desplegar el backend
   candidato detrás del gateway, no cambiar rutas cliente.

## Prechecks antes de desplegar (requieren autorización)

- [ ] `npx tsc` sin errores en la rama.
- [ ] `vitest run server/services/orion/__tests__/orionNotifications.pglite.test.ts` en verde.
- [ ] `npm test` en `orion/` en verde.
- [ ] Backup/snapshot de la base de datos antes de aplicar la migración 097.
- [ ] Aplicar migración 097 en entorno de staging PGlite/Postgres equivalente.
- [ ] Verificar que el arranque siembra el watermark sin lluvia de avisos
      históricos (primer scan en log, conteo de outbox ≈ eventos nuevos).
- [ ] Verificar pairing end-to-end con un dispositivo real contra el gateway
      real (UUID, firma P1363, renovación, revocación).
- [ ] Verificar recepción push en Pixel 9 físico con la app cerrada.

## Rollback

- La migración 097 solo **añade** tablas de outbox/entrega; no modifica ni
  borra datos existentes. Rollback = desactivar el productor de avisos por
  configuración y, si se requiere, `DROP` de las tablas nuevas exclusivamente.
- El dispatcher push es best-effort: desactivarlo no afecta al bot ni a la
  persistencia de avisos.
- La APK conserva identidad `com.orion.autotrade` y firma QA continua; no se
  requiere desinstalar ni borrar datos de la app en ningún paso.

## Pendientes que NO puede cerrar el código

- Prueba física en Pixel 9 (emparejamiento + push FCM con app cerrada):
  requiere servidor compatible desplegado y autorización.
- Configuración real de VAPID/FCM: credenciales fuera del repositorio.
- Compatibilidad contra el gateway en producción: validable solo con acceso
  autorizado al servidor real.

Estado de la revisión: **SIN APROBAR** hasta nueva revisión TANGO y validación
del propietario en dispositivo físico.
