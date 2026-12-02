# Plan de servidor — migración 098 (IDCA cycle trace)

Estado: BORRADOR para revisión. **Nada ejecutado en VPS ni DB real.**
Corregido según TANGO 7360603558: el staging **ya tiene A+B desplegadas**
(evidencia: comentario 7329963539) — este plan NO reaplica la etapa B ni
usa su rollback; solo añade el delta necesario para el contrato nuevo.

**Etapa C / migración 097 (triggers `orion_domain_events`) queda
EXPRESAMENTE EXCLUIDA** (§6 es solo análisis separado).

## 0. Artefactos y SHAs

| Elemento | Valor |
|---|---|
| Migración | `db/migrations/098_idca_cycle_trace.sql` (repo backend, PR #23 @ `4b983cb5153e3d0a24ae5663416359feb5f1b296`) |
| Contrato nuevo | `GET /api/orion/v1/idca/cycles` con `executions`/`reasons`/`exitContext`/`coverage`, observaciones y `entry_source` — `server/routes/orion.routes.ts` @ PR #25 `333b9b2`, SHA-256 del archivo `6a1e1fdf7a240db6dcdd8c631fe3ed11c9f815c79579698cdd4d6e3f976f37db` |
| Versión ORIÓN instalada en staging | `deploy/orion/upstream/server/routes/orion.routes.ts` del paquete `e9b50a0`, SHA-256 `779b82a4a8206be4974cf44456286a02bd20e6ea2b1729d064a4d052b7bfcf85` (checksum verificado en servidor según MANIFEST) |
| APK QA | release [`orion-v0.4.3-qa`](https://github.com/luisdepargabitcon/Kraken-Autotrade/releases/tag/orion-v0.4.3-qa), asset `orion-0.4.3-qa.apk`, SHA-256 `c29b2a00f82d032ab44d1cbae6fdf559c7e83c2f938c3c7daf195754a11c7250`, versionCode 10, firma `febafa0b…3b13a` (idéntica a 0.4.2 → actualización conserva datos/vínculo) |

**Dependencia dura**: el `orion.routes.ts` nuevo consulta
`idca_cycle_observations` y `institutional_dca_orders.entry_source` →
**098 debe estar aplicada y verificada ANTES de activar el archivo nuevo**.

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
```

### 1.2 Backup de DB verificable (restaurabilidad probada sin tocar la DB)

```bash
TS=$(date +%Y%m%d_%H%M%S)
BK=/opt/krakenbot-staging/backups/staging_pre_098_${TS}.dump
set -o pipefail   # en bash; si se usa sh, ejecutar en dos pasos sin pipe
docker exec krakenbot-staging-db sh -c \
  "pg_dump -U krakenstaging -Fc -f /tmp/pre_098_${TS}.dump krakenbot_staging"
# Restaurabilidad: el TOC del formato custom lista todos los objetos —
# prueba de que el dump es legible y completo sin restaurar nada:
docker exec krakenbot-staging-db pg_restore -l /tmp/pre_098_${TS}.dump \
  | grep -c "TABLE DATA\|TABLE "                           # >0 y sin ERROR
docker cp krakenbot-staging-db:/tmp/pre_098_${TS}.dump "$BK"
sha256sum "$BK" && ls -lh "$BK"                            # checksum + tamaño anotados
# Copia de seguridad del archivo que se va a sustituir (rollback = estado A+B actual):
cp /opt/krakenbot-staging/server/routes/orion.routes.ts \
   /opt/krakenbot-staging/server/routes/orion.routes.ts.bak-pre098-${TS}
sha256sum /opt/krakenbot-staging/server/routes/orion.routes.ts.bak-pre098-${TS}
#   debe ser 779b82a4…cf85 — si no, PARAR: la instalación no es la esperada.
```

### 1.3 Aplicación de 098 (manual, psql — migrate.ts de 3ae1831 no la conoce)

```bash
# SQL exacto del commit candidato (no del árbol staging):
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

### 1.5 Cambio selectivo del contrato (sin tocar el resto del WIP)

```bash
# Sustituir SOLO orion.routes.ts por la versión del PR #25:
git -C <clone> show 333b9b2:server/routes/orion.routes.ts > /tmp/orion.routes.ts
sha256sum /tmp/orion.routes.ts      # debe ser 6a1e1fdf…f37db
cp /tmp/orion.routes.ts /opt/krakenbot-staging/server/routes/orion.routes.ts
sha256sum /opt/krakenbot-staging/server/routes/orion.routes.ts   # reverificar en sitio
# NO tocar: routes.ts, authV2*, orionSetup.ts, compose, BFF, ni ningún otro archivo.
cd /opt/krakenbot-staging && docker compose -f docker-compose.staging.yml up -d --build --no-deps
```

### 1.6 Postchecks app/rutas

```bash
docker ps --format '{{.Names}}\t{{.Status}}' | grep krakenbot-staging-app   # Up/healthy
docker logs krakenbot-staging-app --since 10m 2>&1 | grep -iE "orion|error" | tail -20
# Matriz de rutas (sesión real del Pixel 9, como en la evidencia A+B):
#   /api/orion/v1/idca/cycles → 200 con executions/reasons/exitContext/coverage
#   /api/orion/v1/idca/status, /market/*, /fiscal/* → 200
#   sin sesión → 401 auth_required (deny-by-default intacto)
```

### 1.7 Orden único (staging)

prechecks inventario (§1.1) → backup DB + archivo (§1.2) → aplicar 098
(§1.3) → postchecks DB (§1.4) → cambio selectivo del contrato (§1.5) →
postchecks app/rutas (§1.6). **Si cualquier paso falla: PARAR antes del
siguiente.**

### 1.8 Rollback staging — vuelve al estado A+B actual, no al anterior

```bash
# Restaura el orion.routes.ts respaldado en §1.2 (SHA 779b82a4…cf85):
cp /opt/krakenbot-staging/server/routes/orion.routes.ts.bak-pre098-${TS} \
   /opt/krakenbot-staging/server/routes/orion.routes.ts
sha256sum /opt/krakenbot-staging/server/routes/orion.routes.ts   # = 779b82a4…
cd /opt/krakenbot-staging && docker compose -f docker-compose.staging.yml up -d --build --no-deps
# Verificar: mismas comprobaciones de §1.6 con la versión anterior.
```

- El BFF, `devices.json`, compose y los otros 7 archivos del paquete **no se
  tocan en ningún escenario** — no se usa `git apply -R` ni se borran
  archivos del paquete.
- Los objetos 098 quedan en la DB (aditivos, `IF NOT EXISTS`); el contrato
  anterior no los consulta → inofensivos. Reversión de esquema
  (`DROP TABLE`/`DROP COLUMN`) solo como paso separado y autorizado con el
  dump de §1.2.

## 2. PRODUCCIÓN — `kraken-bot-app`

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

### 2.1 Prechecks producción (read-only)

```bash
docker inspect kraken-bot-app --format '{{json .Mounts}}'   # confirmar bind /app
git -C /share/ZFS37_DATA/share/Container/krakenbot rev-parse HEAD 2>/dev/null \
  || echo "NO es repo git — el árbol se gestiona por copia"   # ANOTAR resultado
git -C /share/ZFS37_DATA/share/Container/krakenbot status --short 2>/dev/null | head -30
docker exec kraken-bot-db psql -U krakenbot -d krakenbot -tAc \
  "SELECT to_regclass('idca_cycle_observations');"
docker exec kraken-bot-db psql -U krakenbot -d krakenbot -tAc \
  "SELECT column_name FROM information_schema.columns \
   WHERE table_name='institutional_dca_orders' AND column_name='entry_source';"
# Estado del motor (SHADOW/REAL) y última reconciliación — registrar, NO tocar.
docker ps --format '{{.Names}}\t{{.Status}}' | grep kraken-bot
```

### 2.2 Backups verificables

```bash
TS=$(date +%Y%m%d_%H%M%S)
# DB — formato custom + TOC como prueba de restaurabilidad:
docker exec kraken-bot-db sh -c \
  "pg_dump -U krakenbot -Fc -f /tmp/pre_098_${TS}.dump krakenbot"
docker exec kraken-bot-db pg_restore -l /tmp/pre_098_${TS}.dump | grep -c "TABLE "
docker cp kraken-bot-db:/tmp/pre_098_${TS}.dump \
  /share/ZFS37_DATA/share/Container/krakenbot/backups/prod_pre_098_${TS}.dump
sha256sum <ese archivo>
# Árbol fuente — copia completa previa al cambio (excluye node_modules, que es volumen):
tar -C /share/ZFS37_DATA/share/Container -czf \
  /share/ZFS37_DATA/share/Container/krakenbot_backups/app_pre_098_${TS}.tar.gz \
  krakenbot --exclude=node_modules
sha256sum <ese archivo> && tar -tzf <ese archivo> | wc -l   # listing no vacío
```

### 2.3 Aplicación — solo tras merge del PR #23 y ventana acordada

1. Confirmar SHA aprobado (candidato actual `4b983cb…`; registrar el merge real).
2. Actualizar el árbol `/app` al SHA aprobado (mecanismo según §2.1: `git
   pull` si es repo; copia verificada por checksums si no lo es).
3. `docker compose up -d` (o `restart`) → arranque ejecuta npm install +
   build + **migrate (098 automática)** + start.
4. Postchecks: logs `[migrate] idca_cycle_trace applied` y sin `note:`;
   queries de §2.1 ahora con tabla+columna; health `:3000`; reconciliación
   IDCA de arranque normal; modo del motor sin cambios.

### 2.4 Rollback producción — comprobable

```bash
# Restaurar el árbol previo desde el tar verificado de §2.2:
tar -xzf /share/ZFS37_DATA/share/Container/krakenbot_backups/app_pre_098_${TS}.tar.gz \
  -C /share/ZFS37_DATA/share/Container/   # recupera krakenbot/ tal cual
docker compose restart                      # npm install+build+migrate del código anterior
# migrate es idempotente y el código anterior ignora los objetos 098 → conviven.
# Verificar: health, logs sin errores, queries de estado.
```

Reversión de esquema solo como paso separado y autorizado con el dump de
§2.2. Nunca `DROP` dentro del rollback rápido.

## 3. Criterios de parada (ambos entornos)

Parar y reportar si: backup no verifica (pg_restore -l vacío/sin TOC, tar
sin listing, checksum no anotado); precheck encuentra 098 en estado
parcial/inesperado; checksum del `orion.routes.ts` instalado ≠ `779b82a4…`
(la instalación A+B no es la documentada); `psql` devuelve ERROR; el
contenedor no arranca healthy; logs muestran `note:` del migrador; 5xx
sostenidos o vínculo ORIÓN roto; en producción, diff de `package.json`/
lock no previsto o motor en estado no esperado.

## 4. Lo que este plan NO autoriza

- No toca etapa C ni migración 097; no reaplica ni revierte etapas A/B.
- No activa REAL ni modifica configuración de trading ni `devices.json`.
- No borra ni revierte objetos de esquema sin autorización expresa.
- No ejecuta nada en VPS/DB sin la autorización específica que se solicita.

## 5. Autorización solicitada

- **Staging**: backup + 098 manual en `krakenbot_staging` + sustitución
  selectiva de `orion.routes.ts` + rebuild `--no-deps`, con rollback al
  estado A+B actual (§1.8).
- **Producción**: solo después de la evidencia staging y con plan revisado
  de nuevo: backup DB+árbol + deploy del SHA aprobado con auto-migración
  en arranque + rollback por restauración del árbol (§2.4).

## 6. Análisis separado — triggers de 097 (NO incluido arriba)

`db/migrations/097_orion_notification_domain_outbox.sql` crea triggers que
insertan en `orion_domain_events` sobre tablas calientes. Revisión exigida
antes de la etapa C: atomicidad del INSERT al outbox dentro de la
transacción de negocio (un fallo aborta la orden/ciclo salvo handler),
amplificación de escritura/locks, rollback real (`DROP TRIGGER`/`DROP
FUNCTION`), y dependencia de que `orion_domain_events` exista en destino.
Requiere lectura del SQL y prueba en staging aislada antes de cualquier
autorización de etapa C.
