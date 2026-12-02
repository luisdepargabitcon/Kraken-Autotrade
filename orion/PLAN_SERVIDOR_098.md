# Plan de servidor — migración 098 (IDCA cycle trace) + contrato ORIÓN nuevo

Estado: BORRADOR para revisión. **Nada ejecutado en VPS ni DB real.**
Corregido según TANGO 7360603558 y 7360891313: el staging **ya tiene A+B
desplegadas** (evidencia 7329963539) — este plan NO reaplica la etapa B ni
usa su rollback; solo añade el delta necesario para el contrato nuevo.

**Etapa C / migración 097 (triggers `orion_domain_events`) queda
EXPRESAMENTE EXCLUIDA** (§7 es solo análisis separado).

## 0. Artefactos y SHAs

| Elemento | Valor |
|---|---|
| Migración | `db/migrations/098_idca_cycle_trace.sql` (repo backend, PR #23 @ `4b983cb5153e3d0a24ae5663416359feb5f1b296`) |
| Contrato nuevo | `GET /api/orion/v1/idca/cycles` con `executions`/`reasons`/`exitContext`/`coverage`/observaciones/`entry_source` + `GET /api/orion/v1/market/context/:pair` (adenda Mercado 7360792716) |
| Archivos del delta ORIÓN | `server/routes/orion.routes.ts` @ PR #25 (SHA-256 `0e0c6c762449e3e8cf85127a8998b397eeb40b0700aace7f96b98ee77e6f93e3`) + `server/services/orion/orionMarketContext.ts` (**archivo nuevo**, SHA-256 `1db2decb86e889e532f6d485abeb6b218e21b662ec6ce9381e4bd5d672ba2c0e`) |
| Versión ORIÓN instalada en staging | `deploy/orion/upstream/server/routes/orion.routes.ts` del paquete `e9b50a0`, SHA-256 `779b82a4a8206be4974cf44456286a02bd20e6ea2b1729d064a4d052b7bfcf85` (checksum verificado en servidor según MANIFEST) |
| APK QA | release [`orion-v0.4.4-qa`](https://github.com/luisdepargabitcon/Kraken-Autotrade/releases) (asset y SHA en la release; versionCode 11, firma `febafa0b…3b13a` idéntica a 0.4.x → actualización conserva datos/vínculo) |

**Dependencia dura**: el `orion.routes.ts` nuevo consulta
`idca_cycle_observations` y `institutional_dca_orders.entry_source` →
**098 debe estar aplicada y verificada ANTES de activar los archivos
nuevos**. El contexto de Mercado NO depende de 098 (se calcula sobre
velas) pero viaja en el mismo archivo.

**Simulación de trasplante ejecutada** (evidencia local, sin VPS): worktree
aislado en `3ae1831` + los 8 archivos/patch A+B + los 2 archivos nuevos +
`098_idca_cycle_trace.sql` en PGlite:
- `tsc --noEmit` sobre el árbol trasplantado: **0 errores**.
- Contrato autenticado read-only: **8/8** — `/idca/cycles` con
  entrySource/observaciones/executions/reasons/exitContext/coverage,
  `/idca/status`, `/market/context` (ok BTC / unavailable ETH),
  `/market/ticker`, `/market/candles`, avisos 503, 401 sin sesión.
- Rollback a A+B sobre el mismo esquema con 098: **2/2** — contrato
  anterior intacto, `/market/context` 404, los objetos 098 no estorban.

**Detalle del migrador**: `script/migrate.ts` ejecuta cada archivo con
`tryExecuteFile`, que captura errores y solo los anota — un fallo de 098
no detiene el arranque. Los postchecks de existencia son obligatorios.

## 1. STAGING — `krakenbot-staging` (A+B YA instaladas)

VPS `root@5.250.184.18`, árbol `/opt/krakenbot-staging`, compose
`docker-compose.staging.yml`. Estado instalado (evidencia 7329963539):
git HEAD `3ae1831` + WIP desplegado = 8 archivos nuevos + `routes.ts.patch`
aplicado + `NXV2_GATEWAY_AUTHORITY_ORIGIN=http://172.19.0.1:3101` en compose
+ BFF `read-only-server.mjs` modificado (SHA `446e4b8b…b555`) + app
reconstruida y healthy. **Ese WIP es la instalación viva: no tocarlo.**

- DB: contenedor `krakenbot-staging-db` (postgres:16-alpine), usuario
  `krakenstaging`, base `krakenbot_staging`, puerto host `5435`.
- App: `krakenbot-staging-app` (`3020:5000`); rebuild selectivo con
  `docker compose -f docker-compose.staging.yml up -d --build --no-deps`
  (DB intacta — precedente del despliegue A+B).

### 1.1 Prechecks — inventario read-only del estado instalado (no asumir nada)

```bash
ssh root@5.250.184.18
docker ps --format '{{.Names}}\t{{.Status}}' | grep krakenbot-staging

# 1) WIP instalado: HEAD tracked + archivos del paquete presentes
git -C /opt/krakenbot-staging rev-parse HEAD                 # esperado: 3ae1831…
git -C /opt/krakenbot-staging status --short | head -30      # WIP conocido, anotar

# 2) Versión realmente instalada del contrato (debe ser la del paquete, NO la nueva)
sha256sum /opt/krakenbot-staging/server/routes/orion.routes.ts
#   esperado AHORA: 779b82a4a8206be4974cf44456286a02bd20e6ea2b1729d064a4d052b7bfcf85
#   orionMarketContext.ts NO debe existir todavía:
test ! -f /opt/krakenbot-staging/server/services/orion/orionMarketContext.ts && echo "ausente OK"

# 3) Compose con la variable de autoridad (sin mostrar secretos)
grep -n "NXV2_GATEWAY_AUTHORITY_ORIGIN" /opt/krakenbot-staging/docker-compose.staging.yml

# 4) Estado real de 098 — NO asumir NULL; cualquier combinación es posible
docker exec krakenbot-staging-db psql -U krakenstaging -d krakenbot_staging -tAc \
  "SELECT to_regclass('idca_cycle_observations');"
docker exec krakenbot-staging-db psql -U krakenstaging -d krakenbot_staging -tAc \
  "SELECT column_name FROM information_schema.columns \
   WHERE table_name='institutional_dca_orders' AND column_name='entry_source';"
#   esperado hoy: NULL + 0 filas. Si aparece algo distinto → PARAR y reportar
#   (el SQL es idempotente y convergería, pero un estado parcial/inesperado
#   exige inspección de \d+ antes de aplicar).

# 5) Espacio en el host y dentro del contenedor db para el dump (~4 GB)
df -h /opt/krakenbot-staging
docker exec krakenbot-staging-db df -h /tmp
```

### 1.2 Backup de DB con restauración ENSAYADA en DB desechable

`pg_restore -l` solo prueba que el catálogo es legible — **no** que la
restauración completa funcione. El ensayo se hace en una base **desechable**
del mismo postgres (`restore_check_098`), sin tocar `krakenbot_staging` ni
ninguna otra base real; se borra al terminar.

```bash
TS=$(date +%Y%m%d_%H%M%S)
BKDIR=/opt/krakenbot-staging/backups
BK=$BKDIR/staging_pre_098_${TS}.dump
set -o pipefail   # bash; si se usa sh, ejecutar los dos pasos por separado
docker exec krakenbot-staging-db pg_dump -U krakenstaging -Fc krakenbot_staging > "$BK"
echo "pg_dump exit: $?"        # con pipefail un fallo de pg_dump rompe el pipeline
sha256sum "$BK" && ls -lh "$BK"                            # checksum + tamaño anotados

# pg_restore (formato custom) necesita entrada seekable: copiar dentro del
# contenedor (precheck §1.1-5 ya verificó espacio en /tmp):
docker cp "$BK" krakenbot-staging-db:/tmp/pre_098_${TS}.dump
docker exec krakenbot-staging-db pg_restore -l /tmp/pre_098_${TS}.dump \
  | grep -c "TABLE "                                          # >0 y sin ERROR

# 2) Restauración real en base desechable + comparación de inventario:
docker exec krakenbot-staging-db psql -U krakenstaging -d postgres \
  -c "DROP DATABASE IF EXISTS restore_check_098; CREATE DATABASE restore_check_098;"
docker exec krakenbot-staging-db pg_restore -U krakenstaging -d restore_check_098 \
  --no-owner /tmp/pre_098_${TS}.dump
docker exec krakenbot-staging-db psql -U krakenstaging -d restore_check_098 -tAc \
  "SELECT count(*) FROM institutional_dca_cycles;" \
  > /tmp/rc_cycles.txt
docker exec krakenbot-staging-db psql -U krakenstaging -d krakenbot_staging -tAc \
  "SELECT count(*) FROM institutional_dca_cycles;" > /tmp/src_cycles.txt
diff /tmp/rc_cycles.txt /tmp/src_cycles.txt && echo "CONTEOS IGUALES"
docker exec krakenbot-staging-db psql -U krakenstaging -d postgres \
  -c "DROP DATABASE restore_check_098;"                      # limpieza del desechable
docker exec krakenbot-staging-db rm -f /tmp/pre_098_${TS}.dump
```

Criterio de parada: `pg_dump` exit ≠ 0, checksum no anotado, `pg_restore -l`
fallido, restauración con ERROR, o conteos distintos → **no aplicar 098**.

Copia del archivo que se va a sustituir (rollback = estado A+B actual):

```bash
cp /opt/krakenbot-staging/server/routes/orion.routes.ts \
   /opt/krakenbot-staging/server/routes/orion.routes.ts.bak-pre098-${TS}
sha256sum /opt/krakenbot-staging/server/routes/orion.routes.ts.bak-pre098-${TS}
#   debe ser 779b82a4…cf85 — si no, PARAR: la instalación no es la esperada.
```

### 1.3 Aplicación de 098 (manual, psql — migrate.ts de 3ae1831 no la conoce)

```bash
git -C <clone> show 4b983cb5153e3d0a24ae5663416359feb5f1b296:db/migrations/098_idca_cycle_trace.sql > /tmp/098.sql
sha256sum /tmp/098.sql                                       # anotar
docker cp /tmp/098.sql krakenbot-staging-db:/tmp/098.sql
docker exec krakenbot-staging-db psql -U krakenstaging -d krakenbot_staging \
  -v ON_ERROR_STOP=1 -f /tmp/098.sql                        # sin ERROR
```

### 1.4 Postchecks DB (obligatorios)

```bash
docker exec krakenbot-staging-db psql -U krakenstaging -d krakenbot_staging -c "\d idca_cycle_observations"
docker exec krakenbot-staging-db psql -U krakenstaging -d krakenbot_staging -c \
  "SELECT column_name, data_type, is_nullable FROM information_schema.columns \
   WHERE table_name='institutional_dca_orders' AND column_name='entry_source';"
docker exec krakenbot-staging-db psql -U krakenstaging -d krakenbot_staging -c \
  "SELECT count(*) FROM idca_cycle_observations;"            # 0, sin error
```

### 1.5 Cambio selectivo del contrato (2 archivos; sin tocar el resto del WIP)

```bash
# 1) Sustituir SOLO orion.routes.ts por la versión del PR #25:
git -C <clone> show 33b0a23:server/routes/orion.routes.ts > /tmp/orion.routes.ts
#    (o el SHA final del PR #25 vigente en el momento de aplicar — registrar)
sha256sum /tmp/orion.routes.ts      # verificar contra el SHA del PR
cp /tmp/orion.routes.ts /opt/krakenbot-staging/server/routes/orion.routes.ts
sha256sum /opt/krakenbot-staging/server/routes/orion.routes.ts   # reverificar en sitio

# 2) Añadir el módulo nuevo de contexto de mercado:
git -C <clone> show <SHA PR #25>:server/services/orion/orionMarketContext.ts \
  > /opt/krakenbot-staging/server/services/orion/orionMarketContext.ts
sha256sum /opt/krakenbot-staging/server/services/orion/orionMarketContext.ts

# NO tocar: routes.ts, authV2*, orionSetup.ts, compose, BFF, ni ningún otro archivo.
cd /opt/krakenbot-staging && docker compose -f docker-compose.staging.yml up -d --build --no-deps
```

### 1.6 Postchecks app/rutas

```bash
docker ps --format '{{.Names}}\t{{.Status}}' | grep krakenbot-staging-app   # Up/healthy
docker logs krakenbot-staging-app --since 10m 2>&1 | grep -iE "orion|error" | tail -20
# Matriz de rutas (sesión real del Pixel 9, como en la evidencia A+B):
#   /api/orion/v1/idca/cycles → 200 con executions/reasons/exitContext/coverage
#   /api/orion/v1/idca/status, /market/ticker, /market/candles → 200
#   /api/orion/v1/market/context/BTC%2FUSD → 200 evaluation ok|unavailable honesto
#   sin sesión → 401 auth_required (deny-by-default intacto)
```

### 1.7 Orden único (staging)

prechecks inventario (§1.1) → backup DB + restauración ensayada + copia del
archivo (§1.2) → aplicar 098 (§1.3) → postchecks DB (§1.4) → cambio
selectivo de 2 archivos (§1.5) → postchecks app/rutas (§1.6).
**Si cualquier paso falla: PARAR antes del siguiente.**

### 1.8 Rollback staging — vuelve al estado A+B actual, no al anterior

```bash
# 1) Restaurar el orion.routes.ts respaldado en §1.2 (SHA 779b82a4…cf85):
cp /opt/krakenbot-staging/server/routes/orion.routes.ts.bak-pre098-${TS} \
   /opt/krakenbot-staging/server/routes/orion.routes.ts
sha256sum /opt/krakenbot-staging/server/routes/orion.routes.ts   # = 779b82a4…
# 2) Quitar el módulo nuevo (no existía en A+B; sin otros importadores):
rm /opt/krakenbot-staging/server/services/orion/orionMarketContext.ts
cd /opt/krakenbot-staging && docker compose -f docker-compose.staging.yml up -d --build --no-deps
# Verificar: mismas comprobaciones de §1.6 con la versión anterior.
# Simulado en worktree 3ae1831+098: contrato A+B 2/2 verde, /market/context 404.
```

- El BFF, `devices.json`, compose y los otros 7 archivos del paquete **no se
  tocan en ningún escenario** — no se usa `git apply -R` ni se borran
  archivos del paquete.
- Los objetos 098 quedan en la DB (aditivos, `IF NOT EXISTS`); el contrato
  anterior no los consulta → inofensivos (verificado en simulación).
  Reversión de esquema (`DROP TABLE`/`DROP COLUMN`) solo como paso separado
  y autorizado con el dump de §1.2.

## 2. Alcance de los datos tras este paso (staging)

- `idca_cycle_observations` queda **vacía** hasta que el motor IDCA de PR
  #23 (escritor) se despliegue por intervención **separada y autorizada** —
  este paquete solo instala el lector. `favorable`/`adverse` llegarán
  `null` en `/idca/cycles` mientras tanto.
- `institutional_dca_orders.entry_source` queda **NULL** para operaciones
  nuevas del staging hasta el mismo despliegue del motor; las compras
  históricas no se reconstruyen.
- `executions`/`reasons`/`exitContext` muestran lo que ya existe en
  `institutional_dca_orders`/`institutional_dca_events` (datos reales
  previos); no se afirma trazabilidad completa.
- `/market/context` funciona desde el primer momento: se calcula sobre
  velas del `MarketDataService`, sin depender de 098 ni del motor.

## 3. PRODUCCIÓN — `kraken-bot-app`

Realidad verificada del compose (`docker-compose.yml`): servicio `app`
(`node:20-alpine`, `kraken-bot-app`, `3000:5000`) + `postgres`
(`kraken-bot-db`, postgres:16-alpine, usuario `krakenbot`, base `krakenbot`).
Volumen bind `/share/ZFS37_DATA/share/Container/krakenbot:/app` — **el
código fuente vive en el NAS, no en una imagen**; `node_modules` es volumen
nombrado aparte.

**Mecanismo de arranque real** (en CADA start del contenedor):
`apk add docker-cli git && npm install --include=dev && npx tsx
script/build.ts && npx tsx script/migrate.ts && npm start`. Consecuencias:

- El deploy = actualizar el árbol en `/share/ZFS37_DATA/share/Container/krakenbot`
  + `docker compose restart`/`up -d` → npm install + build + migrate +
  start completos (minutos de indisponibilidad; planificar ventana).
- 098 se aplica **automáticamente** por `script/migrate.ts` (~línea 1228,
  registrada como `idca_cycle_trace`) en ese arranque — siempre que el
  árbol desplegado la contenga (PR #23 mergeado).
- `tryExecuteFile` traga errores → postchecks de existencia obligatorios.
- `npm install` en cada arranque: un `package.json`/`package-lock` distinto
  al actual puede cambiar dependencias — verificar diff antes de aprobar.

### 3.1 Prechecks producción (read-only)

```bash
docker inspect kraken-bot-app --format '{{json .Mounts}}'   # confirmar bind /app
git -C /share/ZFS37_DATA/share/Container/krakenbot rev-parse HEAD 2>/dev/null \
  || echo "NO es repo git — el árbol se gestiona por copia"   # ANOTAR resultado
git -C /share/ZFS37_DATA/share/Container/krakenbot status --short 2>/dev/null | head -30
# Diff de dependencias entre el árbol actual y el candidato (npm install corre en cada arranque):
diff /share/ZFS37_DATA/share/Container/krakenbot/package.json <(git -C <clone> show <SHA>:package.json) \
  && diff /share/ZFS37_DATA/share/Container/krakenbot/package-lock.json <(git -C <clone> show <SHA>:package-lock.json) \
  && echo "deps idénticas" || echo "REVISAR diff de dependencias antes de aprobar"
docker exec kraken-bot-db psql -U krakenbot -d krakenbot -tAc \
  "SELECT to_regclass('idca_cycle_observations');"
docker exec kraken-bot-db psql -U krakenbot -d krakenbot -tAc \
  "SELECT column_name FROM information_schema.columns \
   WHERE table_name='institutional_dca_orders' AND column_name='entry_source';"
# Estado del motor (SHADOW/REAL) y última reconciliación — registrar, NO tocar.
docker ps --format '{{.Names}}\t{{.Status}}' | grep kraken-bot
```

### 3.2 Backups verificables

```bash
TS=$(date +%Y%m%d_%H%M%S)
SRC=/share/ZFS37_DATA/share/Container
# DB — formato custom + restauración ensayada en base desechable del MISMO postgres.
# pg_restore necesita entrada seekable → el dump vive en el host y se copia al
# contenedor para verificar/restaurar (comprobar espacio en /tmp antes, ~4 GB):
docker exec kraken-bot-db pg_dump -U krakenbot -Fc krakenbot > $SRC/krakenbot/backups/prod_pre_098_${TS}.dump
echo "pg_dump exit: $?"
sha256sum $SRC/krakenbot/backups/prod_pre_098_${TS}.dump
docker cp $SRC/krakenbot/backups/prod_pre_098_${TS}.dump kraken-bot-db:/tmp/prod_pre_098_${TS}.dump
docker exec kraken-bot-db pg_restore -l /tmp/prod_pre_098_${TS}.dump | grep -c "TABLE "
docker exec kraken-bot-db psql -U krakenbot -d postgres -c \
  "DROP DATABASE IF EXISTS restore_check_098; CREATE DATABASE restore_check_098;"
docker exec kraken-bot-db pg_restore -U krakenbot -d restore_check_098 --no-owner /tmp/prod_pre_098_${TS}.dump
docker exec kraken-bot-db psql -U krakenbot -d restore_check_098 -tAc \
  "SELECT count(*) FROM institutional_dca_cycles;" > /tmp/rc.txt
docker exec kraken-bot-db psql -U krakenbot -d krakenbot -tAc \
  "SELECT count(*) FROM institutional_dca_cycles;" > /tmp/src.txt
diff /tmp/rc.txt /tmp/src.txt && echo "CONTEOS IGUALES"
docker exec kraken-bot-db psql -U krakenbot -d postgres -c "DROP DATABASE restore_check_098;"
docker exec kraken-bot-db rm -f /tmp/prod_pre_098_${TS}.dump

# Árbol fuente — copia completa previa al cambio. --exclude ANTES del operando
# (GNU tar no aplica exclusiones colocadas después de la ruta):
tar --exclude='krakenbot/node_modules' -czf $SRC/krakenbot_backups/app_pre_098_${TS}.tar.gz \
  -C $SRC krakenbot
sha256sum $SRC/krakenbot_backups/app_pre_098_${TS}.tar.gz
tar -tzf $SRC/krakenbot_backups/app_pre_098_${TS}.tar.gz | wc -l   # listing no vacío
```

### 3.3 Aplicación — solo tras merge del PR #23 y ventana acordada

1. Confirmar SHA aprobado (candidato actual `4b983cb…`; registrar el merge real).
2. Actualizar el árbol `/app` al SHA aprobado (mecanismo según §3.1: `git
   pull` si es repo; copia verificada por checksums si no lo es).
3. `docker compose up -d` (o `restart`) → arranque ejecuta npm install +
   build + **migrate (098 automática)** + start.
4. Postchecks: logs `[migrate] idca_cycle_trace applied` y sin `note:`;
   queries de §3.1 ahora con tabla+columna; health `:3000`; reconciliación
   IDCA de arranque normal; modo del motor sin cambios.

### 3.4 Rollback producción — restauración exacta del árbol en ventana de parada

```bash
# 1) Parar el servicio app (la DB sigue intacta):
cd <dir-compose-producción> && docker compose stop app
# 2) Sustituir el árbol por la copia previa verificada (el tar extrae krakenbot/):
mv $SRC/krakenbot $SRC/krakenbot.failed-098-${TS}      # conserva evidencia del estado fallido
tar -xzf $SRC/krakenbot_backups/app_pre_098_${TS}.tar.gz -C $SRC
# 3) Arrancar: npm install+build+migrate del código anterior (migrate idempotente):
docker compose up -d app
# 4) Verificar: health :3000, logs sin errores, queries de estado, motor normal.
# Reversión de esquema solo como paso separado y autorizado con el dump de §3.2.
```

El `mv` previo preserva el árbol fallido para diagnóstico y permite volver
sin re-extraer. Nunca `DROP` de esquema dentro del rollback rápido.

## 4. Criterios de parada (ambos entornos)

Parar y reportar si: backup no verifica (pg_dump exit ≠0, `pg_restore -l`
fallido, restauración con ERROR o conteos distintos, tar sin listing,
checksum no anotado); precheck encuentra 098 en estado parcial/inesperado;
checksum del `orion.routes.ts` instalado ≠ `779b82a4…` (la instalación A+B
no es la documentada); `psql` devuelve ERROR; el contenedor no arranca
healthy; logs muestran `note:` del migrador; 5xx sostenidos o vínculo ORIÓN
roto; en producción, diff de `package.json`/lock no previsto o motor en
estado no esperado.

## 5. Lo que este plan NO autoriza

- No toca etapa C ni migración 097; no reaplica ni revierte etapas A/B.
- No despliega los escritores del motor IDCA de PR #23 (intervención
  separada); no activa REAL ni modifica configuración de trading ni
  `devices.json`.
- No borra ni revierte objetos de esquema sin autorización expresa.
- No ejecuta nada en VPS/DB sin la autorización específica que se solicita.

## 6. Autorización solicitada

- **Staging**: backup + restauración ensayada + 098 manual en
  `krakenbot_staging` + sustitución selectiva de `orion.routes.ts` +
  `orionMarketContext.ts` nuevo + rebuild `--no-deps`, con rollback al
  estado A+B actual (§1.8).
- **Producción**: solo después de la evidencia staging y con plan revisado
  de nuevo: backup DB+árbol + deploy del SHA aprobado con auto-migración
  en arranque + rollback por restauración del árbol (§3.4).

## 7. Análisis separado — triggers de 097 (NO incluido arriba)

`db/migrations/097_orion_notification_domain_outbox.sql` crea triggers que
insertan en `orion_domain_events` sobre tablas calientes. Revisión exigida
antes de la etapa C: atomicidad del INSERT al outbox dentro de la
transacción de negocio (un fallo aborta la orden/ciclo salvo handler),
amplificación de escritura/locks, rollback real (`DROP TRIGGER`/`DROP
FUNCTION`), y dependencia de que `orion_domain_events` exista en destino.
Requiere lectura del SQL y prueba en staging aislada antes de cualquier
autorización de etapa C.
