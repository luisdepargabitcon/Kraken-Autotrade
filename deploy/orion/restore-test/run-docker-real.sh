#!/usr/bin/env bash
# ENSAYO DESECHABLE CON DOCKER REAL — postgres:16-alpine + Compose aislado.
#
# Puede ejecutarse en cualquier host con Docker, INCLUIDO el VPS (autorizado por el
# propietario), porque solo crea recursos NUEVOS y aislados:
#   - proyecto Compose único (orionrt<ts><rand>), etiqueta com.orion.rt=<id> en
#     contenedores, volumen, red e imagen propia (LABEL en el Dockerfile);
#   - sin puertos publicados, sin nombres fijos de contenedor, sin mounts de rutas
#     del bot/staging/producción; directorio de trabajo en mktemp propio;
#   - credenciales y datos SINTÉTICOS generados aquí; no se lee .env;
#   - no instala ni reconfigura Docker; no hace prune global; la imagen base
#     compartida postgres:16-alpine no se borra.
# Servicios: krakenbot-staging-db (postgres:16-alpine) y krakenbot-staging-app
# (imagen mínima alpine construida aquí) — solo dentro del proyecto desechable.
# Logs completos y conservados: $LOGDIR (por defecto ./logs/<RUNID> junto al script),
# fuera del directorio temporal que se borra. Exit 0 = todo OK y limpieza verificada.
# Uso:  bash run-docker-real.sh
set -euo pipefail
command -v docker >/dev/null 2>&1 || { echo "NO EJECUTADO: docker no disponible"; exit 3; }
docker compose version >/dev/null 2>&1 || { echo "NO EJECUTADO: docker compose no disponible"; exit 3; }

HERE="$(cd "$(dirname "$0")" && pwd)"
SCRIPT="$HERE/../pg-restore-check.sh"
. "$HERE/runner-cleanup.lib.sh"
RUNID="orionrt$(date +%s)${RANDOM}"
PROJ="$RUNID"
LOGDIR="${LOGDIR:-$HERE/logs/$RUNID}"
mkdir -p "$LOGDIR" || { echo "NO EJECUTADO: no puedo crear LOGDIR $LOGDIR"; exit 3; }
exec > >(tee -a "$LOGDIR/run.log") 2>&1
WORK="$(mktemp -d)"
PASS=0; FAIL=0
ok(){ PASS=$((PASS+1)); echo "  PASS: $*"; }
ko(){ FAIL=$((FAIL+1)); echo "  FAIL: $*"; }
chk(){ if eval "$2"; then ok "$1"; else ko "$1  [$2]"; fi; }
DC(){ docker compose -p "$PROJ" -f "$WORK/compose.yml" "$@"; }
rt_down(){ [ -f "$WORK/compose.yml" ] || return 0; DC down -v --remove-orphans; }
# Ejecuta un caso guardando SIEMPRE salida completa y exit en $LOGDIR (no se sobrescriben).
runcase(){ local n="$1"; shift; RC=0; "$@" > "$LOGDIR/$n.out" 2>&1 || RC=$?; echo "$RC" > "$LOGDIR/$n.rc"; OUT="$(cat "$LOGDIR/$n.out")"; echo "  [$n] exit=$RC (log: $LOGDIR/$n.out)"; }
legible(){ local r=0; docker exec -i "$DBC" pg_restore -l < "$1" > "$LOGDIR/legible.$(basename "$1").out" 2>&1 || r=$?; [ "$r" = "0" ] && grep -q "TABLE " "$LOGDIR/legible.$(basename "$1").out"; }

cleanup(){
  local orig=$?
  trap - EXIT
  set +e
  echo; echo "== LIMPIEZA VERIFICADA (solo recursos etiquetados com.orion.rt=$RUNID) =="
  rt_cleanup "$RUNID" | tee "$LOGDIR/cleanup.log"
  local crc=${PIPESTATUS[0]}
  if [ "$crc" != "0" ]; then FAIL=$((FAIL+1)); echo "LIMPIEZA NO VERIFICADA: no se puede afirmar que el entorno quedó limpio."; fi
  rm -rf "$WORK" || { echo "AVISO: no se pudo borrar el temporal propio $WORK"; FAIL=$((FAIL+1)); }
  echo; echo "RESULTADO: pass=$PASS fail=$FAIL skip=0 exit_original=$orig cleanup_exit=$crc"
  echo "Logs conservados en: $LOGDIR"
  [ "$orig" != "0" ] && exit "$orig"
  [ "$FAIL" = "0" ] && [ "$crc" = "0" ] || exit 1
  exit 0
}
trap cleanup EXIT
trap 'exit 143' TERM
trap 'exit 130' INT

echo "== INVENTARIO previo (solo lectura) =="
date -u +%FT%TZ; uname -a
df -Pk "${DOCKER_ROOT_DIR:-/var/lib/docker}" 2>/dev/null | tail -1 || df -Pk / | tail -1
docker info --format 'docker {{.ServerVersion}} contenedores={{.Containers}} imágenes={{.Images}} root={{.DockerRootDir}}' || { echo "docker info falló: no se puede inventariar"; exit 3; }
FREE_KB="$(df -Pk "$(docker info --format '{{.DockerRootDir}}' 2>/dev/null || echo /)" 2>/dev/null | awk 'NR==2{print $4}')"
[ -n "$FREE_KB" ] && [ "$FREE_KB" -ge 1500000 ] || { echo "NO EJECUTADO: espacio libre insuficiente en el root de Docker (${FREE_KB:-?} KB < 1500000 KB)"; exit 3; }
docker image inspect postgres:16-alpine >/dev/null 2>&1 && echo "imagen base postgres:16-alpine: ya presente (se conserva)" || echo "imagen base postgres:16-alpine: se descargará (compartida, no se borra)"

mkdir -p "$WORK/app" "$WORK/backups"
PGPASS="$(head -c 24 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | head -c 20)"
cat > "$WORK/app/Dockerfile" <<DF
FROM alpine:3.20
LABEL com.orion.rt="${RUNID}"
COPY marker.txt /marker.txt
CMD ["sh","-c","sleep 100000"]
DF
echo "v1" > "$WORK/app/marker.txt"
cat > "$WORK/compose.yml" <<YML
services:
  krakenbot-staging-db:
    image: postgres:16-alpine
    labels: { com.orion.rt: "${RUNID}" }
    environment:
      POSTGRES_USER: synth
      POSTGRES_PASSWORD: "${PGPASS}"
      POSTGRES_DB: synthdb
    volumes: [ "dbdata:/var/lib/postgresql/data" ]
    healthcheck:
      test: ["CMD-SHELL","pg_isready -U synth -d synthdb"]
      interval: 2s
      timeout: 3s
      retries: 30
  krakenbot-staging-app:
    build: ./app
    image: ${RUNID}-app:test
    labels: { com.orion.rt: "${RUNID}" }
    depends_on: { krakenbot-staging-db: { condition: service_healthy } }
volumes:
  dbdata:
    labels: { com.orion.rt: "${RUNID}" }
networks:
  default:
    labels: { com.orion.rt: "${RUNID}" }
YML

echo "== VERSIONES =="; docker version --format 'docker server {{.Server.Version}}'; docker compose version
echo "== servicios del compose aislado =="; DC config --services
chk "el compose aislado define exactamente krakenbot-staging-app y krakenbot-staging-db" '[ "$(DC config --services | sort | tr "\n" " ")" = "krakenbot-staging-app krakenbot-staging-db " ]'

echo; echo "== ARRANQUE de la DB sintética (solo db) =="
DC up -d krakenbot-staging-db
DBC="$(DC ps -q krakenbot-staging-db)"
for i in $(seq 1 40); do [ "$(docker inspect -f '{{.State.Health.Status}}' "$DBC")" = "healthy" ] && break; sleep 2; done
chk "db healthy" '[ "$(docker inspect -f "{{.State.Health.Status}}" "$DBC")" = "healthy" ]'
dpsql(){ docker exec "$DBC" psql -v ON_ERROR_STOP=1 -U synth "$@"; }
dpsql -d synthdb -q -c "CREATE TABLE institutional_dca_cycles(id serial primary key, pair text, note text); INSERT INTO institutional_dca_cycles(pair,note) SELECT 'BTC/USD', repeat('x',200) FROM generate_series(1,1042); CREATE TABLE institutional_dca_orders(id serial primary key, v int); INSERT INTO institutional_dca_orders(v) SELECT g FROM generate_series(1,500) g;"
dpsql -d postgres -q -c "CREATE DATABASE ajena_sintetica;"
dpsql -d ajena_sintetica -q -c "CREATE TABLE intocable(id int); INSERT INTO intocable SELECT generate_series(1,7);"
echo "PostgreSQL: $(dpsql -d postgres -tAc 'SHOW server_version;')"

CE=(PG_CONTAINER="$DBC" PG_USER=synth SRC_DB=synthdb CONTAINER_TMP=/tmp PGDATA_DF=/var/lib/postgresql/data SENTINEL_TABLE=institutional_dca_cycles)
ajena(){ dpsql -d ajena_sintetica -tAc "SELECT count(*) FROM intocable;" | tr -d '[:space:]'; }
dbs(){ dpsql -d postgres -tAc "SELECT datname FROM pg_database WHERE datname LIKE 'restore_check_098_%';"; }
ctrtmp(){ docker exec "$DBC" sh -c 'ls /tmp | grep -c orion_pgcheck_ || true' | tr -d '[:space:]'; }

echo; echo "== 1. ÉXITO: pg-restore-check.sh con docker cp REAL =="
B1="$WORK/backups/ok.dump"; printf 'PARCIAL-AJENO' > "$B1.partial"
runcase c1_exito env "${CE[@]}" DUMP_FILE="$B1" bash "$SCRIPT"
cat "$LOGDIR/c1_exito.out"
chk "exit 0 y «ENSAYO COMPLETO»" '[ "$RC" = "0" ] && echo "$OUT" | grep -q "ENSAYO COMPLETO"'
chk "backup legible en el host (pg_restore -l exit 0 + TABLE, vía stdin en el contenedor)" 'legible "$B1"'
chk "SHA del host == SHA declarado por el script" '[ "$(sha256sum "$B1" | cut -d" " -f1)" = "$(echo "$OUT" | grep "ENSAYO COMPLETO" | grep -o "sha256=[0-9a-f]*" | cut -d= -f2)" ]'
chk "conteos: sentinela 1042 y tablas iguales (declarado por el script)" 'echo "$OUT" | grep -q "institutional_dca_cycles=1042"'
chk ".partial ajeno preexistente intacto" '[ "$(cat "$B1.partial")" = "PARCIAL-AJENO" ]'
chk "sin base restore_check_098_* ni temporales en el contenedor; ajena intacta" '[ -z "$(dbs)" ] && [ "$(ctrtmp)" = "0" ] && [ "$(ajena)" = "7" ]'

echo; echo "== 2. FALLOS reales =="
runcase f2_origen_inexistente env "${CE[@]}" SRC_DB=no_existe DUMP_FILE="$WORK/backups/f2.dump" bash "$SCRIPT"
chk "origen inexistente: exit != 0, sin backup, sin residuos" '[ "$RC" != "0" ] && [ ! -e "$WORK/backups/f2.dump" ] && [ -z "$(dbs)" ] && [ "$(ctrtmp)" = "0" ] && [ "$(ajena)" = "7" ]'
SHA_B1_ANTES="$(sha256sum "$B1" | cut -d" " -f1)"; MT_B1_ANTES="$(stat -c %Y "$B1")"
runcase f1b_dump_existente env "${CE[@]}" DUMP_FILE="$B1" bash "$SCRIPT"
chk "DUMP_FILE existente: exit != 0, mensaje y backup previo con el MISMO SHA/mtime" '[ "$RC" != "0" ] && [ "$(sha256sum "$B1" | cut -d" " -f1)" = "$SHA_B1_ANTES" ] && [ "$(stat -c %Y "$B1")" = "$MT_B1_ANTES" ] && echo "$OUT" | grep -q "no se sobrescribe"'
runcase f3_tmp_inexistente env "${CE[@]}" CONTAINER_TMP=/ruta/inexistente DUMP_FILE="$WORK/backups/f3.dump" bash "$SCRIPT"
chk "CONTAINER_TMP inexistente: exit != 0 antes del dump" '[ "$RC" != "0" ] && echo "$OUT" | grep -q "sin escritura" && [ ! -e "$WORK/backups/f3.dump" ]'
runcase f4_sentinela_inexistente env "${CE[@]}" SENTINEL_TABLE=no_existe_tabla DUMP_FILE="$WORK/backups/f4.dump" bash "$SCRIPT"
chk "sentinela inexistente: exit != 0, desechable borrada, sin promover backup" '[ "$RC" != "0" ] && [ -z "$(dbs)" ] && [ ! -e "$WORK/backups/f4.dump" ] && [ "$(ctrtmp)" = "0" ]'
mkdir -p "$WORK/x"; docker exec "$DBC" sh -c 'mkdir -p /tmp/orion_pgcheck_dirpre && echo AJENO > /tmp/orion_pgcheck_dirpre/c.txt'
runcase f5_dir_ajeno env "${CE[@]}" RUN_ID_OVERRIDE=dirpre DUMP_FILE="$WORK/backups/f5.dump" bash "$SCRIPT"
chk "directorio temporal ajeno preexistente: exit != 0 y centinela intacto" '[ "$RC" != "0" ] && [ "$(docker exec "$DBC" cat /tmp/orion_pgcheck_dirpre/c.txt | tr -d "[:space:]")" = "AJENO" ]'
docker exec "$DBC" rm -rf /tmp/orion_pgcheck_dirpre

echo; echo "== 3. CONCURRENCIA real (dos ejecuciones simultáneas, distinto DUMP_FILE) =="
( R=0; env "${CE[@]}" DUMP_FILE="$WORK/backups/c1.dump" bash "$SCRIPT" > "$LOGDIR/conc1.out" 2>&1 || R=$?; echo $R > "$LOGDIR/conc1.rc" ) &
PID_C1=$!
( R=0; env "${CE[@]}" DUMP_FILE="$WORK/backups/c2.dump" bash "$SCRIPT" > "$LOGDIR/conc2.out" 2>&1 || R=$?; echo $R > "$LOGDIR/conc2.rc" ) &
PID_C2=$!
wait "$PID_C1" "$PID_C2" || true   # nunca «wait» a secas: esperaría también al tee de la redirección de logs
echo "  [conc1] exit=$(cat "$LOGDIR/conc1.rc") [conc2] exit=$(cat "$LOGDIR/conc2.rc") (logs completos en $LOGDIR)"
chk "ambas exit 0, backups legibles, sin residuos" '[ "$(cat "$LOGDIR/conc1.rc")" = "0" ] && [ "$(cat "$LOGDIR/conc2.rc")" = "0" ] && legible "$WORK/backups/c1.dump" && legible "$WORK/backups/c2.dump" && [ -z "$(dbs)" ] && [ "$(ctrtmp)" = "0" ] && [ "$(ajena)" = "7" ]'

echo; echo "== 4. ALCANCE de Compose: up -d --build --no-deps krakenbot-staging-app NO toca la DB =="
DC up -d
APPC="$(DC ps -q krakenbot-staging-app)"
DB_ID0="$(docker inspect -f '{{.Id}}' "$DBC")"; DB_ST0="$(docker inspect -f '{{.State.StartedAt}}' "$DBC")"
APP_ID0="$(docker inspect -f '{{.Id}}' "$APPC")"
echo "db:  id=$DB_ID0 startedAt=$DB_ST0"; echo "app: id=$APP_ID0"
echo "-- dry-run:"; docker compose -p "$PROJ" -f "$WORK/compose.yml" --dry-run up -d --build --no-deps krakenbot-staging-app 2>&1 | tee "$LOGDIR/dry-run.txt" | tail -8
chk "el dry-run no menciona la db" '! grep -qi "krakenbot-staging-db" "$LOGDIR/dry-run.txt"'
echo "v2" > "$WORK/app/marker.txt"   # cambio real de la app → reconstrucción
DC up -d --build --no-deps krakenbot-staging-app
APPC1="$(DC ps -q krakenbot-staging-app)"
DB_ID1="$(docker inspect -f '{{.Id}}' "$(DC ps -q krakenbot-staging-db)")"; DB_ST1="$(docker inspect -f '{{.State.StartedAt}}' "$(DC ps -q krakenbot-staging-db)")"
APP_ID1="$(docker inspect -f '{{.Id}}' "$APPC1")"
echo "db:  id=$DB_ID1 startedAt=$DB_ST1"; echo "app: id=$APP_ID1"
chk "la app SÍ se recreó (ID distinto, contenido v2)" '[ "$APP_ID1" != "$APP_ID0" ] && [ "$(docker exec "$APPC1" cat /marker.txt | tr -d "[:space:]")" = "v2" ]'
chk "la DB NO cambió: mismo ID y mismo StartedAt" '[ "$DB_ID1" = "$DB_ID0" ] && [ "$DB_ST1" = "$DB_ST0" ]'
chk "los datos sintéticos de la DB siguen ahí (1042 filas)" '[ "$(dpsql -d synthdb -tAc "SELECT count(*) FROM institutional_dca_cycles;" | tr -d "[:space:]")" = "1042" ]'
echo "-- rollback acotado a la app (marker v1):"
echo "v1" > "$WORK/app/marker.txt"
DC up -d --build --no-deps krakenbot-staging-app
chk "rollback: app con v1 y DB intacta (mismo ID/StartedAt)" '[ "$(docker exec "$(DC ps -q krakenbot-staging-app)" cat /marker.txt | tr -d "[:space:]")" = "v1" ] && [ "$(docker inspect -f "{{.Id}} {{.State.StartedAt}}" "$(DC ps -q krakenbot-staging-db)")" = "$DB_ID0 $DB_ST0" ]'
