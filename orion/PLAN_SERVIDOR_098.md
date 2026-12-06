# Plan de servidor — migración 098 (IDCA cycle trace) + contrato ORIÓN nuevo

Estado: **DESPLEGADO EN STAGING el 2026-12-04** (autorización expresa del propietario, respuesta al comentario 7421084256). Evidencia en `deploy/orion/evidencia-staging/`: backup verificado con restauración real (SHA `ddeaf368…bc023d`, 302 tablas, sentinela 49 ciclos, 144 tablas en ambas), 098 aplicada sin errores, 3 archivos con SHAs verificados en sitio, BFF reiniciado y activo, app reconstruida solo con `--no-deps krakenbot-staging-app`, DB con ID y StartedAt idénticos (`7d1ca2db…` / `2026-08-13T14:07:51Z`), matriz de rutas autenticada 200 en contexto BTC/ETH con evaluation ok + idcaContext, ciclos/ticker/velas/fiscal 200, y controles 401/403/405/400 exactos. Residuo documentado: 2 dispositivos de verificación desechables revocados en devices.json (los 17 activos del propietario intactos). PRODUCCIÓN sigue sin tocar.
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
| Archivos del delta ORIÓN (app) | `server/routes/orion.routes.ts` @ PR #25 (SHA-256 `0153673aa548ac5a6c2c9dcd8f13440447d2532635af5039d00f0d784676a872`) + `server/services/orion/orionMarketContext.ts` (**archivo nuevo**, SHA-256 `0516337ca36f00d8881f20e4e2e99e7177b5606b718cf6142f6d2edfd903b86d`) |
| Archivo del delta BFF (OBLIGATORIO, TANGO 7361956780) | `/opt/nexa-ro/bff/read-only-server.mjs` ← `deploy/orion/read-only-server.orion-readonly.mjs` @ PR #25, SHA-256 `1418ac54964a2cdacc6dd3d0b45ed623578322df70dc7ed4bcb7f40325b16dee`. Sin este cambio el BFF responde **403 `route_not_allowed`** a `/market/context/*` y la APK nunca llega al upstream. Servicio `nexa-readonly.service` (systemd), restart `systemctl restart nexa-readonly`. |
| Versión ORIÓN instalada en staging | `deploy/orion/upstream/server/routes/orion.routes.ts` del paquete `e9b50a0`, SHA-256 `779b82a4a8206be4974cf44456286a02bd20e6ea2b1729d064a4d052b7bfcf85` (checksum verificado en servidor según MANIFEST) |
| BFF instalado en staging | `/opt/nexa-ro/bff/read-only-server.mjs`, SHA-256 `446e4b8b240189ac74b152e5bae179e9f1ede5fe835dd7e1d93d0f2aa761b555` (variante A, evidencia 7329963539) |
| APK QA | release [`orion-v0.4.10-qa`](https://github.com/luisdepargabitcon/Kraken-Autotrade/releases/tag/orion-v0.4.10-qa): etiqueta anotada → commit de compilación `424035a8a5761b5b5c59e2747e22d2094ae1c49f` (checkout limpio), versionCode 17, SHA-256 `7a26814075e3067ab99d4df30a74f9ae94349dd77855e9579152e5db110068b6` (descarga recalculada idéntica), firma `febafa0b…3b13a` (v2; idéntica a 0.4.8/0.4.9 → actualización in-place), manifest `PROCEDENCIA-0.4.10-qa.json`. Cambios cliente: ninguna respuesta 200 inválida (`{}`, `[]`, evaluation ausente/desconocida, ok sin zona, unavailable sin motivo) deja la nota sin causa; identidad visible «Interfaz 0.4.10 · 17». `0.4.7` OBSOLETA; 0.4.8/0.4.9 superadas (0.4.9 no cubría el objeto vacío). |

**Dependencia dura**: el `orion.routes.ts` nuevo consulta
`idca_cycle_observations` y `institutional_dca_orders.entry_source` →
**098 debe estar aplicada y verificada ANTES de activar los archivos
nuevos**. El contexto de Mercado NO depende de 098: se calcula sobre
velas y, además, embebe `idcaContext` reutilizando
`IdcaMarketContextService.getPreviewContext` (servicio ya presente en la
base `3ae1831`; si falla devuelve `{available:false}` sin bloquear la
ruta ni inventar datos). La semántica `idcaContext` es referencia del
motor IDCA, no la barra descriptiva de 4 zonas.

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
- BFF (TANGO 7361956780): E2E real cliente→BFF→upstream Express en ambas
  variantes (`deploy/orion` y `nexa-v2/bff`): sesión OK BTC/ETH decodificados,
  401 sin sesión, 403 en 6 rutas prohibidas, 405 en escritura, doble
  codificación rechazada por el upstream (400). **2/2 archivos de test**.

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
- App: `krakenbot-staging-app` (`3020:5000`). El rebuild se limita
  **explícitamente al servicio de la app** (TANGO 7374827972: `--no-deps` sin
  nombre de servicio NO acota la selección y podría recrear la DB). El nombre
  del servicio de Compose puede diferir del `container_name`: se obtiene en
  §1.1 con `docker compose config --services` y se usa literalmente
  (esperado: `krakenbot-staging-app`; el comando usa ese nombre literal y
  **solo** ese servicio — si `config --services` no lo lista exactamente así,
  PARAR y reportar, no sustituirlo por otro). **La DB
  `krakenbot-staging-db` no debe recrearse ni reiniciarse**: se comprueba con
  ID y `StartedAt` antes/después (§1.1 y §1.6).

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

# 5) Espacio en el host y dentro del contenedor db para el dump (~4 GB).
#    CONTAINER_TMP (/tmp del contenedor) puede estar en un filesystem distinto
#    de PGDATA: el script lo comprueba (escritura + espacio) ANTES del dump;
#    se anota aquí también:
df -h /opt/krakenbot-staging
docker exec krakenbot-staging-db df -h /tmp /var/lib/postgresql/data
docker exec krakenbot-staging-db sh -c 'test -w /tmp && echo "/tmp escribible"'

# 6) Alcance del despliegue de Compose (OBLIGATORIO antes de §1.5/§1.8):
cd /opt/krakenbot-staging
docker compose -f docker-compose.staging.yml config --services
#   Debe listar la app y la db; confirmar que existe EXACTAMENTE
#   el servicio krakenbot-staging-app (container_name idéntico). Si no existe
#   con ese nombre o es ambiguo → PARAR.
docker compose -f docker-compose.staging.yml up -d --build --no-deps --dry-run krakenbot-staging-app
#   La salida del dry-run solo puede mencionar krakenbot-staging-app; cualquier mención
#   de la db (Recreate/Restart/Stop) → PARAR.
# Instantánea de la DB para comparar tras el despliegue (anotar):
docker inspect -f '{{.Id}} {{.State.StartedAt}} {{.State.Status}}' krakenbot-staging-db
```

### 1.2 Backup de DB con restauración ENSAYADA — script verificado

`pg_restore -l` solo prueba que el catálogo es legible — **no** que la
restauración completa funcione. El ensayo se hace en una base **desechable
única** generada por ejecución, sin tocar `krakenbot_staging` ni ninguna
otra base; se borra al terminar (trap EXIT).

El procedimiento (`deploy/orion/pg-restore-check.sh`, PR #25) fue **rehecho**
tras el TANGO 7371354575: el script anterior (`5da5120`) generaba el dump en
el HOST y pasaba esa ruta a `docker exec … pg_restore`, que no la ve
(reproducido: `pg_restore: cannot access '<ruta host>': No such file`).
Ahora, en modo contenedor, las rutas están SEPARADAS:

- **Ruta del contenedor** (`CONTAINER_TMP`, p.ej. `/tmp/orion_pgcheck_<id>/backup.dump`):
  `pg_dump -Fc -f`, `pg_restore -l`, `sha256sum` y la restauración se ejecutan
  DENTRO del contenedor sobre esa ruta.
- **Ruta del host** (`DUMP_FILE`): se obtiene con `docker cp` a un temporal
  EXCLUSIVO (`mktemp` → `DUMP_FILE.partial.XXXXXX`, creación atómica), se
  compara SHA-256 contenedor↔host y solo tras restauración y conteos
  verificados se promueve a `DUMP_FILE` con `mv -n` (sin clobber). Un
  `DUMP_FILE` o un `.partial` preexistente NUNCA se sobrescribe ni se borra
  (TANGO 7374827972).
- **Temporal del contenedor**: `mkdir` atómico (sin `-p`); si
  `orion_pgcheck_<id>` ya existe se aborta sin tocarlo. Antes del dump se
  comprueba que `CONTAINER_TMP` existe, es escribible y tiene espacio
  (puede ser otro filesystem que PGDATA).
- `pg_restore -l`: el código de salida se captura por separado del recuento
  de tablas (un listado que imprime líneas `TABLE` pero sale con código ≠ 0
  aborta).
- Orden: no-colisión → espacio host → CONTAINER_TMP (permisos+espacio) →
  dump+lista+sha en contenedor → copia al host + checksum → espacio PGDATA →
  **CREATE** (psql separado) → restore → conteos (sentinela + nº de tablas) →
  promoción del backup.
- **El DROP de la desechable y la verificación de su ausencia (`pg_database`)
  son parte de la condición de éxito** (TANGO 7393019462): si fallan, el script
  sale con exit ≠ 0, NO imprime «ENSAYO COMPLETO», muestra el nombre de la base
  residual con la orden `NO continuar hacia 098`, conserva el backup íntegro
  del host y no toca ninguna otra base. **Ante cualquier exit ≠ 0 o ausencia
  de «ENSAYO COMPLETO» no se avanza a §1.3 (098).**
- **El borrado y la verificación de ausencia de los temporales propios del
  contenedor (dump + directorio) también condicionan el éxito** (TANGO
  7393744842): se ejecutan ANTES de «ENSAYO COMPLETO»; si `rm`/`rmdir` fallan
  (o salen 0 pero la ruta sigue existiendo) → exit ≠ 0, sin «ENSAYO COMPLETO»,
  rutas residuales exactas, «NO continuar hacia 098» y backup del host íntegro.
  Solo se tocan rutas propias (`orion_pgcheck_<RUN_ID>`).
- **Un fallo de `docker exec` al comprobar la ausencia NO es ausencia** (TANGO
  7393899178): la comprobación (`sh -c '[ -e "$1" ] …' → absent|present`) debe
  terminar con código 0 y responder exactamente `absent`. Si el comando falla
  (daemon caído, contenedor parado, exit 125/126/127…) la ruta se informa como
  `NO VERIFICADA`, exit ≠ 0, sin «ENSAYO COMPLETO» y «NO continuar hacia 098».
- `trap` en toda salida limpia SOLO lo propio: DROP de la desechable creada
  aquí, `rm -f` del dump propio + `rmdir` del directorio propio (nunca
  `rm -rf`), `rm -f` del temporal propio del host.

**Ensayo ejecutado** (`deploy/orion/restore-test/run-container-sim.sh`,
log `resultado-ensayo.log`): PostgreSQL 18.1 desechable real + shim `docker`
con sistemas de archivos host/contenedor separados (rutas `/ctr/*` solo
visibles "dentro"; cualquier ruta del host pasada a `exec` falla). **220 pass /
0 fail / 0 skip**: éxito contenedor y local; fallos de base origen, dump
truncado, listado, listado parcial (línea TABLE + exit ≠ 0), restauración,
`docker cp`, copia corrupta, espacio PGDATA, espacio y permisos de
CONTAINER_TMP (antes del dump), colisión (la base colisionante NO se borra),
DUMP_FILE existente, sentinela inexistente; `.partial` ajeno preexistente
(fallo previo, éxito y fallo tardío: intacto), directorio temporal ajeno
preexistente (intacto, incluso con el mismo nombre); concurrencia (dos
ejecuciones con distinto DUMP_FILE, dos con el MISMO DUMP_FILE → exactamente
una gana y el backup queda íntegro, una fallida junto a una buena); invariantes
tras cada caso (ninguna `restore_check_098_*` residual, base ajena intacta,
sin temporales propios, backup verificado conservado); y controles negativos:
el script de `5da5120` FALLA en modo contenedor y el de `bf6eac2` BORRA un
`.partial` ajeno (defecto reproducido). Añadidos (TANGO 7393019462): DROP fallido, verificación
de ausencia fallida, primer DROP fallido con reintento correcto (exit ≠ 0
igualmente), restauración + DROP fallidos; el control negativo de `432488b`
devuelve exit 0 con la base residual viva. Añadidos (TANGO 7393744842): fallo
de `rm`, fallo de `rmdir`, `rm` que sale 0 sin borrar, camino correcto con
verificación previa al mensaje final, y control negativo de `2deddbe`
(exit 0 con el dump residual en el contenedor). Añadidos (TANGO 7393899178):
caída de `docker exec` durante la verificación de ausencia, camino normal
final y control negativo de `f366027` (exit 0 con la ausencia sin verificar).

**Ensayo Docker real (autorizado como DESECHABLE por el propietario, #24
7394743351 / #22 7394743836, ejecutado bajo la autorización reiterada del
TANGO 7404392352): EJECUTADO en el VPS con recursos nuevos y aislados.**
Host: Ubuntu, Docker 29.2.0, Compose v5.0.1, imagen `postgres:16-alpine` ya
presente (compartida, no se borró). Proyecto Compose desechable único
`orionrt179637789031554` con etiqueta `com.orion.rt` en contenedores, volumen,
red e imagen propia; sin puertos, sin nombres fijos, sin mounts ni credenciales
del bot, sin tocar los contenedores/bases de staging/producción (inventario
previo: 13 contenedores ajenos en marcha; post-ensayo: los mismos 13 con los
mismos uptimes, `krakenbot-staging-db` StartedAt `2026-08-13T14:07:51Z` sin
cambios, y **cero** recursos con la etiqueta de la pasada en contenedores,
volúmenes, redes e imágenes). Resultado: **pass=19 fail=0 skip=0,
exit_original=0 cleanup_exit=0**, con «limpieza verificada» (cada consulta y
cada borrado con exit 0, verificación final de ausencia real). Cubre, con
Docker y `docker cp` REALES:
- éxito completo de `pg-restore-check.sh`: dump en el contenedor → validación
  `pg_restore -l` (exit real comprobado) → restauración en base desechable de
  nombre único → conteos sentinela `institutional_dca_cycles=1042` y 2 tablas
  → `docker cp` al host → SHA-256 del backup host
  `f510892e8bb3cda29fcb597764f9af6a2e9821ef775fe584cd503461ec38924d` igual al
  declarado por el script → backup legible de verdad (exit 0 + líneas TABLE)
  (el SHA `10e03fa0…91af6` corresponde a la pasada 1, interrumpida por el
  defecto de `wait`, y no se atribuye a esta);
- `.partial` ajeno preexistente intacto byte a byte tras un éxito;
- fallos con exit ≠ 0 y sin residuos: origen inexistente (exit 2), DUMP_FILE
  existente (exit 1, SHA y mtime del backup previo **idénticos antes/después**),
  CONTAINER_TMP inexistente, sentinela inexistente, directorio temporal ajeno
  preexistente (centinela `AJENO` intacto);
- concurrencia real: dos ejecuciones simultáneas, ambas exit 0, ambos dumps
  legibles de verdad (pg_restore -l exit 0 en cada uno), sin residuos, base
  ajena sintética con sus 7 filas intactas;
- alcance de Compose: `up -d --build --no-deps krakenbot-staging-app` — el
  dry-run no menciona la db, la app sí se recreó (ID nuevo, contenido v2),
  y **ID y StartedAt de la db idénticos antes/después** con sus 1042 filas
  intactas; rollback acotado a la app (marker v1) con la db igualmente intacta.
Logs completos por caso (salida + exit de cada proceso, no sobrescritos) en
`deploy/orion/restore-test/evidencia-docker-real/` del repo. Incidencia de la
primera pasada (documentada en `evidencia-docker-real/run1_interrumpida_por_wait/`):
`wait` sin argumentos esperaba también al `tee` de la redirección de logs y el
runner quedaba parado tras la concurrencia; corregido esperando solo los PID
propios (`wait "$PID_C1" "$PID_C2"`) y añadiendo traps TERM/INT que propagan el
exit. La limpieza verificada se probó además con docker simulado con estado
(`test-runner-cleanup.sh`, **10/10**: caída total del daemon, fallo de compose
down, borrado fallido, rm 0 engañoso, consulta final de verificación fallida —
en todos exit ≠ 0, sin «limpieza verificada» y con rutas/IDs de recuperación).
**LO QUE SIGUE SIENDO SIMULADO**: los 220 casos del shim (fallos de espacio,
permisos, concurrencia con mismo DUMP_FILE, `pg_restore -l` parcial, DROP
fallido, rm/rmdir, docker exec caído…). El ensayo real de arriba validó el
camino feliz, 5 fallos de requisitos, concurrencia distinta-DUMP_FILE y el
alcance de Compose con herramientas reales de `postgres:16-alpine` (busybox:
stat/sha256sum/df funcionaron). Los fallos destructivos de hardware del shim
(llenar el filesystem, quitar permisos) no son reproducibles sin riesgo en el
host compartido y quedan cubiertos solo por simulación; se compensan en la
operación real con el backup verificado ANTES de tocar nada y la parada ante
cualquier exit ≠ 0.

```bash
TS=$(date +%Y%m%d_%H%M%S)
BKDIR=/opt/krakenbot-staging/backups
BK=$BKDIR/staging_pre_098_${TS}.dump
mkdir -p "$BKDIR"

# Copiar el script verificado del PR #25 al servidor (una sola vez):
#   scp deploy/orion/pg-restore-check.sh root@5.250.184.18:/opt/krakenbot-staging/
sha256sum /opt/krakenbot-staging/pg-restore-check.sh   # registrar

# Ejecutar backup + ensayo de restauración en base desechable única:
SRC_DB=krakenbot_staging DUMP_FILE="$BK" \
PG_CONTAINER=krakenbot-staging-db PG_USER=krakenstaging \
SENTINEL_TABLE=institutional_dca_cycles \
CONTAINER_TMP=/tmp PGDATA_DF=/var/lib/postgresql/data \
bash /opt/krakenbot-staging/pg-restore-check.sh
# Éxito = "ENSAYO COMPLETO" + "copia al host verificada" + conteos iguales + DROP de la desechable.
# Cualquier ERROR/die intermedio → PARAR, no aplicar 098.

sha256sum "$BK" && ls -lh "$BK"                      # checksum + tamaño anotados
```

Copia de los archivos que se van a sustituir (rollback = estado A+B actual):

```bash
cp /opt/krakenbot-staging/server/routes/orion.routes.ts \
   /opt/krakenbot-staging/server/routes/orion.routes.ts.bak-pre098-${TS}
cp /opt/nexa-ro/bff/read-only-server.mjs \
   /opt/nexa-ro/bff/read-only-server.mjs.bak-pre098-${TS}
sha256sum /opt/krakenbot-staging/server/routes/orion.routes.ts.bak-pre098-${TS}
#   debe ser 779b82a4…cf85
sha256sum /opt/nexa-ro/bff/read-only-server.mjs.bak-pre098-${TS}
#   debe ser 446e4b8b…b555 — si no, PARAR: la instalación no es la esperada.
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

### 1.5 Cambio selectivo (3 archivos + servicio BFF; sin tocar el resto del WIP)

```bash
# 1) Sustituir SOLO orion.routes.ts por la versión del PR #25 vigente:
git -C <clone> show <SHA PR #25>:server/routes/orion.routes.ts > /tmp/orion.routes.ts
sha256sum /tmp/orion.routes.ts      # esperado 0153673a…a872 — registrar el real
cp /tmp/orion.routes.ts /opt/krakenbot-staging/server/routes/orion.routes.ts
sha256sum /opt/krakenbot-staging/server/routes/orion.routes.ts   # reverificar en sitio

# 2) Añadir el módulo nuevo de contexto de mercado:
git -C <clone> show <SHA PR #25>:server/services/orion/orionMarketContext.ts \
  > /opt/krakenbot-staging/server/services/orion/orionMarketContext.ts
sha256sum /opt/krakenbot-staging/server/services/orion/orionMarketContext.ts
#    esperado 0516337c…03b86d

# 3) BFF: allowlist + excepción %2F para /market/context (OBLIGATORIO —
#    sin él la APK recibe 403 route_not_allowed, TANGO 7361956780):
git -C <clone> show <SHA PR #25>:deploy/orion/read-only-server.orion-readonly.mjs \
  > /tmp/read-only-server.mjs
sha256sum /tmp/read-only-server.mjs   # esperado 1418ac54…6dee
cp /tmp/read-only-server.mjs /opt/nexa-ro/bff/read-only-server.mjs
sha256sum /opt/nexa-ro/bff/read-only-server.mjs   # reverificar en sitio
systemctl restart nexa-readonly       # recarga la allowlist; state devices.json intacto
systemctl is-active nexa-readonly     # debe ser active

# NO tocar: routes.ts, authV2*, orionSetup.ts, compose, devices.json, ni
# ningún otro archivo del paquete A+B.
cd /opt/krakenbot-staging && docker compose -f docker-compose.staging.yml up -d --build --no-deps krakenbot-staging-app
# Servicio literal krakenbot-staging-app (confirmado en §1.1(6)). NUNCA sin
# nombre de servicio ni con otro distinto (db, nexa-ro, etc.). Comprobar a continuación que la DB NO se tocó:
docker inspect -f '{{.Id}} {{.State.StartedAt}} {{.State.Status}}' krakenbot-staging-db
#   debe ser IDÉNTICO a la instantánea previa (mismo ID y mismo StartedAt).
#   Si cambió → PARAR y reportar (no reintentar el despliegue).
```

### 1.6 Postchecks app/rutas/BFF

```bash
docker ps --format '{{.Names}}\t{{.Status}}' | grep krakenbot-staging-app   # Up/healthy
docker logs krakenbot-staging-app --since 10m 2>&1 | grep -iE "orion|error" | tail -20
journalctl -u nexa-readonly --since "-5 min" --no-pager | tail -10
# Matriz de rutas (sesión real del Pixel 9, como en la evidencia A+B):
#   /api/orion/v1/idca/cycles → 200 con executions/reasons/exitContext/coverage
#   /api/orion/v1/idca/status, /market/ticker, /market/candles → 200
#   /api/orion/v1/market/context/BTC%2FUSD y ETH%2FUSD → 200 evaluation ok|unavailable
#   sin sesión → 401 auth_required (deny-by-default intacto en BFF y upstream)
#   ruta no autorizada (p.ej. /api/config/api) → 403 route_not_allowed del BFF
#   el BFF reenvía el par %2F al upstream, que lo decodifica a BTC/USD
```

### 1.7 Orden único (staging)

prechecks inventario (§1.1) → backup DB ensayado con script verificado +
copias `.bak-pre098` de `orion.routes.ts` y `read-only-server.mjs` (§1.2) →
aplicar 098 (§1.3) → postchecks DB (§1.4) → cambio selectivo de 3 archivos
+ restart `nexa-readonly` + rebuild app (§1.5) → postchecks app/rutas/BFF
(§1.6). **Si cualquier paso falla: PARAR antes del siguiente.**

### 1.8 Rollback staging — vuelve al estado A+B actual, no al anterior

```bash
# 1) Restaurar orion.routes.ts respaldado en §1.2 (SHA 779b82a4…cf85):
cp /opt/krakenbot-staging/server/routes/orion.routes.ts.bak-pre098-${TS} \
   /opt/krakenbot-staging/server/routes/orion.routes.ts
sha256sum /opt/krakenbot-staging/server/routes/orion.routes.ts   # = 779b82a4…
# 2) Quitar el módulo nuevo (no existía en A+B; sin otros importadores):
rm /opt/krakenbot-staging/server/services/orion/orionMarketContext.ts
# 3) Restaurar el BFF respaldado en §1.2 (SHA 446e4b8b…b555) y reiniciar:
cp /opt/nexa-ro/bff/read-only-server.mjs.bak-pre098-${TS} \
   /opt/nexa-ro/bff/read-only-server.mjs
sha256sum /opt/nexa-ro/bff/read-only-server.mjs   # = 446e4b8b…
systemctl restart nexa-readonly && systemctl is-active nexa-readonly
# 4) Rebuild de la app con el árbol restaurado:
cd /opt/krakenbot-staging && docker compose -f docker-compose.staging.yml up -d --build --no-deps krakenbot-staging-app
docker inspect -f '{{.Id}} {{.State.StartedAt}} {{.State.Status}}' krakenbot-staging-db
#   idéntico a la instantánea de §1.1(6): el rollback tampoco toca la DB.
# Verificar: mismas comprobaciones de §1.6 con la versión anterior —
#   /market/context debe volver a 403 route_not_allowed en el BFF.
# Simulado en worktree 3ae1831+098: contrato A+B 2/2 verde, /market/context 404.
# Rollback del BFF verificado por test: la allowlist anterior deniega context.
```

- `devices.json`, compose y los otros 7 archivos del paquete A+B **no se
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
mkdir -p $SRC/krakenbot/backups $SRC/krakenbot_backups

# DB — MISMO script verificado que staging (§1.2), modo contenedor:
# nombre único, CREATE/DROP separados, set -euo pipefail, espacio en PGDATA,
# restauración real en desechable + comparación + DROP solo de la desechable.
scp deploy/orion/pg-restore-check.sh root@<vps-prod>:/tmp/   # una sola vez
SRC_DB=krakenbot DUMP_FILE=$SRC/krakenbot/backups/prod_pre_098_${TS}.dump \
PG_CONTAINER=kraken-bot-db PG_USER=krakenbot \
SENTINEL_TABLE=institutional_dca_cycles \
CONTAINER_TMP=/tmp PGDATA_DF=/var/lib/postgresql/data \
bash /tmp/pg-restore-check.sh
sha256sum $SRC/krakenbot/backups/prod_pre_098_${TS}.dump   # anotar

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
3. `docker compose up -d app` (o `docker compose restart app`; siempre con
   el nombre del servicio, nunca la DB) → arranque ejecuta npm install +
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

Parar y reportar si: el script `pg-restore-check.sh` aborta en cualquier
paso (pg_dump exit ≠0, dump <1 KB, `pg_restore -l` sin tablas, ERROR en la
restauración, conteos distintos, espacio insuficiente en PGDATA); precheck
encuentra 098 en estado parcial/inesperado; checksum del `orion.routes.ts`
instalado ≠ `779b82a4…` o del `read-only-server.mjs` ≠ `446e4b8b…` (la
instalación A+B no es la documentada); `psql` devuelve ERROR;
`nexa-readonly` no queda `active` tras el restart; el contenedor no arranca
healthy; logs muestran `note:` del migrador; 5xx sostenidos, vínculo ORIÓN
roto o `/market/context` responde 403 tras el cambio de BFF; en producción,
diff de `package.json`/lock no previsto o motor en estado no esperado.

## 5. Lo que este plan NO autoriza

- No toca etapa C ni migración 097; no reaplica ni revierte etapas A/B.
- No despliega los escritores del motor IDCA de PR #23 (intervención
  separada); no activa REAL ni modifica configuración de trading ni
  `devices.json`.
- No borra ni revierte objetos de esquema sin autorización expresa.
- No ejecuta nada en VPS/DB sin la autorización específica que se solicita.

## 6. Autorización solicitada

- **Staging**: backup DB ensayado con `pg-restore-check.sh` + copias
  `.bak-pre098` + 098 manual en `krakenbot_staging` + sustitución selectiva
  de `orion.routes.ts` + `orionMarketContext.ts` nuevo + `read-only-server.mjs`
  del BFF (allowlist `market/context`) + `systemctl restart nexa-readonly`
  + rebuild `--no-deps`, con rollback al estado A+B actual (§1.8).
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
