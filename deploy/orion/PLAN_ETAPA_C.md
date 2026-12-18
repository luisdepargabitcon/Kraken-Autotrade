# ORIÓN — Plan exacto de la etapa C (avisos, migración 097, push)

**SHAs exactos del paquete (verificar antes de cualquier paso)**:
- Base desplegada del upstream staging: `3ae1831` (+ trasplante A+B de la intervención anterior, ya verificado en servidor).
- Motor/backend candidato (PR #23): HEAD exacto registrado en la matriz de la issue #22 al publicarse; checkout reproducible: `git fetch origin pull/23/head && git checkout <SHA-exacto-de-la-matriz>` — nunca la rama flotante.
- Backend ORIÓN/gateway (PR #25): HEAD exacto registrado en la matriz de la issue #24; mismo procedimiento de checkout por SHA.
- Si en el momento de la intervención los HEAD han avanzado, los SHAs de este plan quedan **caducados** y hay que regenerar el paquete y las pruebas antes de seguir.

**Estado: PROPUESTA — no ejecutado. Requiere autorización expresa e independiente.**
Las etapas A+B (gateway + lectura) ya están desplegadas y verificadas; este documento NO autoriza ni ejecuta nada. El push real no se declara operativo hasta completar la verificación física en el Pixel 9.

## 0. Qué despliega la etapa C

1. Migración aditiva `migrations/add_orion_notifications.sql` (3 tablas aisladas de ORIÓN: `orion_notifications`, `orion_push_subscriptions`, `orion_notification_state`).
2. Migración `db/migrations/097_orion_notification_domain_outbox.sql` (outbox causal: tabla `orion_domain_events`, tabla `orion_notification_deliveries`, tabla `orion_push_preferences`, **3 funciones y 3 triggers sobre tablas del bot**).
3. Arranque del productor/escáner y del dispatcher push con `ORION_NOTIFICATIONS=1` en el contenedor de staging.
4. Variables VAPID/FCM en el entorno del contenedor.
5. APK 0.4.0-qa ya publicada no requiere cambios de servidor para las pantallas; los avisos push sí dependen de esta etapa.

## 1. Análisis de reversibilidad de la migración 097 (crítico)

**Borrar las tablas NO constituye un rollback.** La 097 instala triggers sobre tablas del dominio del bot:

| Trigger | Tabla del bot | Evento |
|---|---|---|
| `orion_order_filled_outbox` | `institutional_dca_orders` | INSERT / UPDATE de `execution_status`,`voided_at` |
| `orion_cycle_closed_outbox` | `institutional_dca_cycles` | INSERT / UPDATE de `status`,`closed_at`,`total_quantity`,`realized_pnl_usd`,`close_reason` |
| `orion_fisco_persisted_outbox` | `fisco_operations` | INSERT |

Consecuencias:

- **Si se borra `orion_domain_events` sin quitar los triggers, cada fill de orden, cierre de ciclo o persistencia fiscal fallará** con `relation "orion_domain_events" does not exist` → el bot real dejaría de registrar operaciones. Riesgo severo.
- Mientras los triggers existen, cada escritura del bot hace un INSERT adicional en el outbox dentro de la misma transacción. Impacto medido: una fila pequeña por evento causal; no hay escrituras en tablas del bot ni lecturas extra. El volumen es proporcional a la actividad real (fills/cierres/persistencias), no continuo.
- Si la función fallara (p. ej. JSON inválido — no es posible con `jsonb_build_object`), la escritura del bot fallaría con ella. El código de trigger no consulta ni modifica datos del bot: solo inserta en el outbox.

### Rollback correcto de la 097 (orden obligatorio)

```sql
-- 1) Quitar triggers PRIMERO (desacopla al bot)
DROP TRIGGER IF EXISTS orion_order_filled_outbox ON institutional_dca_orders;
DROP TRIGGER IF EXISTS orion_cycle_closed_outbox ON institutional_dca_cycles;
DROP TRIGGER IF EXISTS orion_fisco_persisted_outbox ON fisco_operations;
-- 2) Quitar funciones
DROP FUNCTION IF EXISTS orion_emit_order_filled_event();
DROP FUNCTION IF EXISTS orion_emit_cycle_closed_event();
DROP FUNCTION IF EXISTS orion_emit_fisco_persisted_event();
-- 3) Solo entonces borrar tablas ORIÓN (opcional; son aisladas y no estorban)
DROP TABLE IF EXISTS orion_notification_deliveries;
DROP TABLE IF EXISTS orion_domain_events;
DROP TABLE IF EXISTS orion_push_preferences;
```

Verificación post-rollback: `INSERT`/`UPDATE` de prueba controlada en una copia — nunca en producción — o, en producción, observar que el bot sigue registrando fills con normalidad (métrica objetiva: siguiente ciclo de ejecución del scheduler sin errores en logs).

### Rollback con reverse-migration reprobada

Antes de aplicar la 097 en cualquier entorno, el script de rollback anterior debe ejecutarse en un **PostgreSQL real desechable multiconexión** (no solo PGlite, que serializa en una conexión y no reproduce concurrencia real): aplicar 097 → aplicar rollback → verificar que INSERT/UPDATE en las tres tablas del bot funcionan, incluida escritura concurrente desde varias conexiones. Evidencia de esta prueba: matriz de la issue #24 (verificación con PostgreSQL embebido desechable). Sin esa prueba previa, la migración no se considera reversible y no debe aplicarse.

## 2. Plan de staging (contenedor `krakenbot-staging-app`, `/opt/krakenbot-staging`)

### Copias previas (verificadas por checksum antes de seguir)
1. Backup lógico de las tablas afectadas: `pg_dump` de `institutional_dca_orders`, `institutional_dca_cycles`, `fisco_operations` (solo esquema+datos de esas tablas, fichero fuera del contenedor).
2. Captura del estado del árbol de trabajo SIN `git stash` (prohibido por AGENTS.md: destruye WIP ajeno). Procedimiento reproducible de preservación de WIP:
   - `git -C /opt/krakenbot-staging rev-parse HEAD` → registrar SHA exacto (esperado: base `3ae1831` + trasplante A+B ya verificado; documentar el SHA real observado antes de actuar).
   - `git -C /opt/krakenbot-staging status --porcelain` → listado de archivos modificados sin seguimiento.
   - **Copia física fuera del repo**: `cp -a` de cada archivo modificado a `/root/orion-backups/<fecha>/wip/` conservando rutas relativas, más `git diff` completo a `/root/orion-backups/<fecha>/wip.patch` y `git diff --staged` si existe. Los archivos sin seguimiento se copian igualmente.
   - Restauración de WIP (si fuera necesaria): copiar de vuelta los archivos y/o `git apply wip.patch`. Nunca `git stash pop`: el stash no sobrevive a recreaciones de contenedor ni es auditable.
3. Snapshot del volumen o `pg_dump` completo de staging si el tamaño lo permite.

### Pasos exactos
1. Aplicar `add_orion_notifications.sql` si no está aplicada (idempotente).
2. Aplicar `097_orion_notification_domain_outbox.sql` en una transacción; verificar: `\d institutional_dca_orders` muestra el trigger; INSERT de prueba sintética en transacción con ROLLBACK genera evento en el outbox.
3. Añadir `ORION_NOTIFICATIONS=1` y claves VAPID/FCM al entorno del contenedor (sin commitear secretos; fichero `.env` local del host).
4. `docker compose -f docker-compose.staging.yml up -d --build --no-deps app` (recreate completo, no restart).
5. Validaciones post-arranque:
   - Log `[startup] ORION notifications active` (o equivalente) y ausencia de errores de scan en 10 min.
   - `select count(*)` del outbox crece solo con eventos reales del bot; sin escrituras masivas históricas (watermark inicial).
   - Bot operando con normalidad: scheduler ejecutando ciclos, sin errores en logs.
   - `/api/orion/notifications` con sesión real: 200 con lista (posiblemente vacía).
   - Simulación controlada: ciclo SHADOW de prueba genera aviso de apertura/cierre etiquetado **simulación**; ningún aviso se presenta como real.
6. Criterio de aceptación de staging: 24 h sin errores de scan/dispatcher y sin impacto medible en el bot.

### Criterios de parada en staging
- Cualquier error de escritura en tablas del bot atribuible a triggers.
- Scan del productor en bucle de errores (>3 fallos consecutivos en logs).
- Crecimiento anómalo del outbox (miles de filas/hora sin actividad real).
→ Parada = quitar `ORION_NOTIFICATIONS` y recreate. La 097 puede quedar aplicada sin daño (los triggers solo insertan en outbox); el rollback de triggers solo si se decide retirar la migración.

## 3. Plan de producción (bot real `:3000`)

**Solo tras validación de staging y autorización expresa separada.** Mismos pasos con diferencias:

1. Ventana acordada de baja actividad; aviso previo de reinicio.
2. Backup `pg_dump` completo de producción verificado (se prueba restauración parcial en efímero antes de la ventana).
3. Aplicar migraciones en transacción única con `lock_timeout` bajo (p. ej. `SET lock_timeout='5s'`) para no bloquear al bot: si la migración no obtiene bloqueo, aborta sin daño y se reintenta.
4. El arranque con `ORION_NOTIFICATIONS=1` inicializa el watermark sin lluvia de históricos (probado: test «arranque inicial sin lluvia»).
5. Verificación física en el Pixel 9: recepción real de aviso push de una operación real o simulación controlada — solo entonces el push puede declararse operativo.

### Reversión en producción
- Fallo en migración: la transacción aborta sola; no hay estado parcial.
- Fallo post-arranque: quitar `ORION_NOTIFICATIONS` + recreate (vuelve al comportamiento de lectura actual, ya verificado).
- Retirada de la 097: ejecutar el rollback de la sección 1 en su orden exacto; verificar operación normal del bot.

## 4. Lo que este plan NO incluye

- Despliegue del motor IDCA corregido (PR #23): es un paquete separado con su propia autorización; **el bot operativo NO incorpora esas correcciones hasta que se verifique un despliegue autorizado**.
- Ningún cambio en REAL/SHADOW: ORIÓN es solo lectura y los avisos son informativos.
- Ningún merge de PR: ambas permanecen en borrador.
