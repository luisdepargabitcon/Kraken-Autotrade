# Plan de servidor — migración 098 (IDCA cycle trace)

Estado: BORRADOR para revisión. **Nada ejecutado en VPS ni DB real.**
Origen: contraauditoría comentario 7360079113 (versión corregida con rutas,
SHAs, servicios y comandos verificables por entorno).

**Etapa C / migración 097 (triggers `orion_domain_events`) queda
EXPRESAMENTE EXCLUIDA** de esta intervención. Ver §6 solo como análisis
separado.

## 0. Artefactos y SHAs

| Elemento | Valor |
|---|---|
| Migración | `db/migrations/098_idca_cycle_trace.sql` (repo backend, PR #23) |
| HEAD candidato backend | `4b983cb5153e3d0a24ae5663416359feb5f1b296` |
| Registro en migrador | `script/migrate.ts` ~línea 1228, label `idca_cycle_trace`, `tryExecuteFile` (idempotente, `IF NOT EXISTS`) |
| HEAD candidato ORIÓN | `d90d31ea031a1c8dcc4cc53c8f49d6f85a679ac1` (PR #25) |
| Contrato que la requiere | `GET /api/orion/v1/idca/cycles` — lee `idca_cycle_observations` (favorable/adverse) y `institutional_dca_orders.entry_source` (`orion.routes.ts` líneas ~184-188, ~216, ~244) |
| APK QA | release [`orion-v0.4.3-qa`](https://github.com/luisdepargabitcon/Kraken-Autotrade/releases/tag/orion-v0.4.3-qa), asset `orion-0.4.3-qa.apk`, SHA-256 `c29b2a00f82d032ab44d1cbae6fdf559c7e83c2f938c3c7daf195754a11c7250`, versionCode 10, firma `febafa0b…3b13a` (idéntica a 0.4.2 → actualización conserva datos/vínculo) |

**Detalle crítico del migrador**: `tryExecuteFile` captura errores y solo
los registra como `[migrate] … note:` — un fallo de 098 **no detiene el
arranque** del contenedor. Por eso los postchecks de existencia son
obligatorios, no opcionales.

## 1. Entorno STAGING — `krakenbot-staging`

VPS `root@5.250.184.18`, árbol `/opt/krakenbot-staging`, compose
`docker-compose.staging.yml`. Fuente desplegada base `3ae1831` (NO contiene
098 ni el registro en `migrate.ts`): el contrato ORIÓN llega por el
transplante de `deploy/orion/MANIFEST.md` (etapa B). Por tanto **098 se
aplica manualmente por psql** en la DB de staging antes de activar el
contrato de lectura.

- DB: contenedor `krakenbot-staging-db` (postgres:16-alpine), usuario
  `krakenstaging`, base `krakenbot_staging`, puerto host `5435`.
- App: contenedor `krakenbot-staging-app` (`3020:5000`), reinicio con
  `docker compose -f docker-compose.staging.yml up -d --build` (solo app,
  `--no-deps`, DB intacta — precedente BITACORA).

### 1.1 Prechecks (solo lectura, antes de tocar nada)

```bash
ssh root@5.250.184.18
docker ps --format '{{.Names}}' | grep krakenbot-staging   # db + app sanos
docker exec krakenbot-staging-db psql -U krakenstaging -d krakenbot_staging -c \
  "SELECT to_regclass('idca_cycle_observations');"          # esperado: NULL
docker exec krakenbot-staging-db psql -U krakenstaging -d krakenbot_staging -c \
  "SELECT column_name FROM information_schema.columns \
   WHERE table_name='institutional_dca_orders' AND column_name='entry_source';"
                                                                # esperado: 0 filas
df -h /opt/krakenbot-staging                                # espacio para backup
git -C /opt/krakenbot-staging rev-parse HEAD                # esperado: 3ae1831…
```

### 1.2 Backup verificado

```bash
BK=/opt/krakenbot-staging/backups/staging_pre_098_$(date +%Y%m%d_%H%M%S).sql.gz
docker exec krakenbot-staging-db pg_dump -U krakenstaging -d krakenbot_staging \
  | gzip > "$BK"
gzip -t "$BK" && sha256sum "$BK" && ls -lh "$BK"           # anotar checksum
```

Criterio: archivo no vacío, `gzip -t` OK, checksum registrado. Precedente:
`staging_pre_v31_migration.sql` (~4.1 GB).

### 1.3 Aplicación de 098 (manual, psql)

```bash
# Copiar el SQL exacto del commit candidato (no del árbol staging, que es 3ae1831):
git -C <clone local> show 4b983cb5153e3d0a24ae5663416359feb5f1b296:db/migrations/098_idca_cycle_trace.sql > /tmp/098_idca_cycle_trace.sql
sha256sum /tmp/098_idca_cycle_trace.sql                     # anotar
docker cp /tmp/098_idca_cycle_trace.sql krakenbot-staging-db:/tmp/098.sql
docker exec krakenbot-staging-db psql -U krakenstaging -d krakenbot_staging \
  -v ON_ERROR_STOP=1 -f /tmp/098.sql                        # debe terminar sin ERROR
```

### 1.4 Postchecks read-only (obligatorios)

```bash
docker exec krakenbot-staging-db psql -U krakenstaging -d krakenbot_staging -c \
  "\d idca_cycle_observations"                              # tabla existe
docker exec krakenbot-staging-db psql -U krakenstaging -d krakenbot_staging -c \
  "SELECT column_name, data_type, is_nullable FROM information_schema.columns \
   WHERE table_name='institutional_dca_orders' AND column_name='entry_source';"
                                                                # text, nullable
docker exec krakenbot-staging-db psql -U krakenstaging -d krakenbot_staging -c \
  "SELECT count(*) FROM idca_cycle_observations;"            # 0, sin error
```

### 1.5 Orden completo staging

backup verificado → prechecks → 098 manual → postchecks → **después**,
en autorización separada, etapa B del MANIFEST (archivos upstream +
`routes.ts.patch` + rebuild/restart solo app) → matriz de rutas
`/api/orion/v1/*` con la sesión del Pixel 9.

### 1.6 Rollback staging

- **Contrato/código**: procedimiento del MANIFEST (`git apply -R` del patch,
  borrar archivos nuevos, rebuild + restart). La 098 aditiva no estorba al
  código anterior.
- **Esquema**: NO revertir como parte del rollback rápido. Reversión de
  esquema (`DROP TABLE idca_cycle_observations`, `ALTER TABLE
  institutional_dca_orders DROP COLUMN entry_source`) solo como paso
  separado y autorizado, con backup fresco.

## 2. Entorno PRODUCCIÓN — `kraken-bot-app`

Compose `docker-compose.yml`: `kraken-bot-app` (app) + `kraken-bot-db`
(postgres:16, usuario `krakenbot`, base `krakenbot`). **El directorio de
despliegue en el VPS no está verificado en este documento**: el primer
precheck debe localizarlo (`docker inspect krakenbot-app` → mounts/workdir)
y registrarlo antes de continuar. El bot de producción no es upstream del
BFF ORIÓN; aquí solo corre el motor IDCA que escribe `entry_source` y las
observaciones.

### 2.1 Prechecks (solo lectura)

```bash
docker ps --format '{{.Names}}\t{{.Status}}' | grep kraken-bot
docker inspect kraken-bot-app --format '{{.Config.Image}} {{index .Config.Labels "com.docker.compose.project.working_dir"}}'
docker exec kraken-bot-db psql -U krakenbot -d krakenbot -c \
  "SELECT to_regclass('idca_cycle_observations');"            # esperado: NULL
docker exec kraken-bot-db psql -U krakenbot -d krakenbot -c \
  "SELECT column_name FROM information_schema.columns \
   WHERE table_name='institutional_dca_orders' AND column_name='entry_source';"
                                                                # esperado: 0 filas
# Anotar imagen/SHA actualmente desplegado y estado del modo del motor.
```

### 2.2 Backup verificado

```bash
BK=/opt/<dir-de-despliegue>/backups/prod_pre_098_$(date +%Y%m%d_%H%M%S).sql.gz   # ruta tras precheck
docker exec kraken-bot-db pg_dump -U krakenbot -d krakenbot | gzip > "$BK"
gzip -t "$BK" && sha256sum "$BK" && ls -lh "$BK"
```

### 2.3 Aplicación — arranque automático (no psql manual)

En producción 098 llega **dentro del código del PR #23**: `script/migrate.ts`
(~línea 1228) la registra y el contenedor la ejecuta en cada arranque
(`Dockerfile` CMD `npx tsx script/migrate.ts && npm start`; comando
equivalente en `docker-compose.yml`). Por tanto:

1. Merge del PR #23 (SHA exacto a registrar; candidato actual `4b983cb`).
2. En el directorio de despliegue: `git pull` al SHA aprobado.
3. `docker compose up -d --build` (solo servicio app, `--no-deps` si el
   compose lo permite) — el contenedor ejecuta migrate → `npm start`.
4. **Postchecks obligatorios** (el migrador traga errores): repetir las
   queries de §2.1 esperando tabla + columna; revisar `docker logs
   kraken-bot-app` buscando `[migrate] idca_cycle_trace applied` y ausencia
   de `note:`; health del servicio y ciclos IDCA legibles.

No ejecutar el SQL a mano en producción: el mecanismo canónico es el
migrador del arranque, así el ledger y el orden quedan unificados.

### 2.4 Rollback producción

- `git checkout <SHA anterior>` + `docker compose up -d --build` + restart.
  El código anterior ignora los objetos 098 (aditivos, nullable).
- Reversión de esquema solo como paso separado y autorizado con backup
  fresco; nunca dentro del rollback rápido.

## 3. Criterios de parada (ambos entornos)

Parar y reportar si: backup no verifica; precheck encuentra 098 ya aplicada
(estado inesperado → investigar antes de seguir); `psql` devuelve ERROR;
postcheck no muestra tabla/columna; el contenedor no arranca healthy; los
logs muestran `note:` del migrador; cualquier 5xx sostenido o vínculo ORIÓN
roto tras la etapa B.

## 4. Lo que este plan NO autoriza

- No toca etapa C ni migración 097.
- No activa REAL ni modifica configuración de trading.
- No borra ni revierte objetos de esquema sin autorización expresa.
- No ejecuta nada en VPS/DB sin la autorización específica que este
documento solicita.

## 5. Autorización solicitada

Autorización específica para: (a) backup + aplicación manual de 098 en
`krakenbot_staging` y posterior etapa B según MANIFEST; (b) backup + deploy
de PR #23 en producción con migración automática en arranque. Cada etapa
con sus prechecks/postchecks/rollback anteriores y evidencia registrada.

## 6. Análisis separado — triggers de 097 (NO incluido arriba)

`db/migrations/097_orion_notification_domain_outbox.sql` crea triggers que
insertan en `orion_domain_events` sobre tablas calientes. Revisión exigida
antes de la etapa C:

- Atomicidad: el INSERT al outbox comparte transacción con la escritura de
  negocio; un fallo aborta la orden/ciclo salvo `EXCEPTION` handler.
- Amplificación de escritura y locks en reconciliación/cierre.
- Rollback real: requiere `DROP TRIGGER`/`DROP FUNCTION`, no solo borrar
  tablas.
- Dependencia de esquema: exige `orion_domain_events` presente en destino.

Requiere lectura del SQL y prueba en staging aislada antes de cualquier
autorización de etapa C.
