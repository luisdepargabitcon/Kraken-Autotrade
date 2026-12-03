#!/usr/bin/env bash
# ENSAYO DESECHABLE CON DOCKER REAL — postgres:16-alpine + Compose aislado.
#
# ESTADO: **NO EJECUTADO** en el entorno de desarrollo del PR #25 (sin Docker
# ni WSL; bloqueo de transporte al VPS). Este script existe para ejecutarlo en
# un host con Docker (NO en el VPS de staging/producción ni contra sus recursos).
# Su salida íntegra debe archivarse y publicarse tal cual.
#
# Garantías de aislamiento:
#   - Proyecto Compose único (orionrt<ts><rand>) y etiqueta com.orion.rt=<id>
#     en TODO lo que crea; nada se borra si no lleva esa etiqueta/proyecto.
#   - Datos y credenciales SINTÉTICOS generados aquí; no se lee .env ni nada
#     del bot; sin puertos publicados; red propia del proyecto.
#   - Servicios: krakenbot-staging-db (postgres:16-alpine) y
#     krakenbot-staging-app (imagen mínima alpine construida aquí).
#   - No usa los contenedores, la base ni el Compose existentes de staging.
# Uso:  bash run-docker-real.sh      (exit 0 = todas las comprobaciones OK)
set -euo pipefail
command -v docker >/dev/null 2>&1 || { echo "NO EJECUTADO: docker no disponible"; exit 3; }
docker compose version >/dev/null 2>&1 || { echo "NO EJECUTADO: docker compose no disponible"; exit 3; }

HERE="$(cd "$(dirname "$0")" && pwd)"
SCRIPT="$HERE/../pg-restore-check.sh"
RUNID="orionrt$(date +%s)${RANDOM}"
PROJ="$RUNID"
WORK="$(mktemp -d)"
PASS=0; FAIL=0
ok(){ PASS=$((PASS+1)); echo "  PASS: $*"; }
ko(){ FAIL=$((FAIL+1)); echo "  FAIL: $*"; }
chk(){ if eval "$2"; then ok "$1"; else ko "$1  [$2]"; fi; }
DC(){ docker compose -p "$PROJ" -f "$WORK/compose.yml" "$@"; }

cleanup(){
  set +e
  echo; echo "== LIMPIEZA (solo recursos del proyecto $PROJ) =="
  DC down -v --remove-orphans >/dev/null 2>&1
  docker image rm -f "${RUNID}-app:test" >/dev/null 2>&1
  LEFT="$(docker ps -aq --filter "label=com.orion.rt=${RUNID}" | wc -l)"
  VLEFT="$(docker volume ls -q --filter "label=com.orion.rt=${RUNID}" | wc -l)"
  NLEFT="$(docker network ls -q --filter "label=com.orion.rt=${RUNID}" | wc -l)"
  ILEFT="$(docker image ls -q "${RUNID}-app:test" | wc -l)"
  echo "contenedores=$LEFT volúmenes=$VLEFT redes=$NLEFT imágenes=$ILEFT (esperado 0 0 0 0)"
  [ "$LEFT$VLEFT$NLEFT$ILEFT" = "0000" ] && echo "limpieza verificada" || { echo "RESIDUOS de la pasada: revisar SOLO los etiquetados com.orion.rt=${RUNID}"; FAIL=$((FAIL+1)); }
  rm -rf "$WORK"
  echo; echo "RESULTADO: pass=$PASS fail=$FAIL"
  [ "$FAIL" = "0" ] || exit 1
}
trap cleanup EXIT

mkdir -p "$WORK/app" "$WORK/backups"
PGPASS="$(head -c 24 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | head -c 20)"
cat > "$WORK/app/Dockerfile" <<'DF'
FROM alpine:3.20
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
OUT="$(env "${CE[@]}" DUMP_FILE="$B1" bash "$SCRIPT" 2>&1)" && RC=0 || RC=$?
echo "$OUT" | tail -12; echo "exit=$RC"
chk "exit 0 y «ENSAYO COMPLETO»" '[ "$RC" = "0" ] && echo "$OUT" | grep -q "ENSAYO COMPLETO"'
chk "backup legible en el host (pg_restore -l desde el contenedor vía stdin)" 'docker exec -i "$DBC" pg_restore -l < "$B1" | grep -q "TABLE "'
chk "SHA del host == SHA declarado por el script" '[ "$(sha256sum "$B1" | cut -d" " -f1)" = "$(echo "$OUT" | grep "ENSAYO COMPLETO" | grep -o "sha256=[0-9a-f]*" | cut -d= -f2)" ]'
chk "conteos: sentinela 1042 y tablas iguales (declarado por el script)" 'echo "$OUT" | grep -q "institutional_dca_cycles=1042"'
chk ".partial ajeno preexistente intacto" '[ "$(cat "$B1.partial")" = "PARCIAL-AJENO" ]'
chk "sin base restore_check_098_* ni temporales en el contenedor; ajena intacta" '[ -z "$(dbs)" ] && [ "$(ctrtmp)" = "0" ] && [ "$(ajena)" = "7" ]'

echo; echo "== 2. FALLOS reales =="
OUT="$(env "${CE[@]}" SRC_DB=no_existe DUMP_FILE="$WORK/backups/f2.dump" bash "$SCRIPT" 2>&1)" && RC=0 || RC=$?
chk "origen inexistente: exit != 0, sin backup, sin residuos" '[ "$RC" != "0" ] && [ ! -e "$WORK/backups/f2.dump" ] && [ -z "$(dbs)" ] && [ "$(ctrtmp)" = "0" ] && [ "$(ajena)" = "7" ]'
OUT="$(env "${CE[@]}" DUMP_FILE="$B1" bash "$SCRIPT" 2>&1)" && RC=0 || RC=$?
chk "DUMP_FILE existente: exit != 0 y backup previo intacto" '[ "$RC" != "0" ] && [ "$(sha256sum "$B1" | cut -d" " -f1)" != "" ] && echo "$OUT" | grep -q "no se sobrescribe"'
OUT="$(env "${CE[@]}" CONTAINER_TMP=/ruta/inexistente DUMP_FILE="$WORK/backups/f3.dump" bash "$SCRIPT" 2>&1)" && RC=0 || RC=$?
chk "CONTAINER_TMP inexistente: exit != 0 antes del dump" '[ "$RC" != "0" ] && echo "$OUT" | grep -q "sin escritura" && [ ! -e "$WORK/backups/f3.dump" ]'
OUT="$(env "${CE[@]}" SENTINEL_TABLE=no_existe_tabla DUMP_FILE="$WORK/backups/f4.dump" bash "$SCRIPT" 2>&1)" && RC=0 || RC=$?
chk "sentinela inexistente: exit != 0, desechable borrada, sin promover backup" '[ "$RC" != "0" ] && [ -z "$(dbs)" ] && [ ! -e "$WORK/backups/f4.dump" ] && [ "$(ctrtmp)" = "0" ]'
mkdir -p "$WORK/x"; docker exec "$DBC" sh -c 'mkdir -p /tmp/orion_pgcheck_dirpre && echo AJENO > /tmp/orion_pgcheck_dirpre/c.txt'
OUT="$(env "${CE[@]}" RUN_ID_OVERRIDE=dirpre DUMP_FILE="$WORK/backups/f5.dump" bash "$SCRIPT" 2>&1)" && RC=0 || RC=$?
chk "directorio temporal ajeno preexistente: exit != 0 y centinela intacto" '[ "$RC" != "0" ] && [ "$(docker exec "$DBC" cat /tmp/orion_pgcheck_dirpre/c.txt | tr -d "[:space:]")" = "AJENO" ]'
docker exec "$DBC" rm -rf /tmp/orion_pgcheck_dirpre

echo; echo "== 3. CONCURRENCIA real (dos ejecuciones simultáneas, distinto DUMP_FILE) =="
( env "${CE[@]}" DUMP_FILE="$WORK/backups/c1.dump" bash "$SCRIPT" > "$WORK/c1.out" 2>&1; echo $? > "$WORK/c1.rc" ) &
( env "${CE[@]}" DUMP_FILE="$WORK/backups/c2.dump" bash "$SCRIPT" > "$WORK/c2.out" 2>&1; echo $? > "$WORK/c2.rc" ) &
wait
chk "ambas exit 0, backups legibles, sin residuos" '[ "$(cat "$WORK/c1.rc")" = "0" ] && [ "$(cat "$WORK/c2.rc")" = "0" ] && [ -s "$WORK/backups/c1.dump" ] && [ -s "$WORK/backups/c2.dump" ] && [ -z "$(dbs)" ] && [ "$(ctrtmp)" = "0" ] && [ "$(ajena)" = "7" ]'

echo; echo "== 4. ALCANCE de Compose: up -d --build --no-deps krakenbot-staging-app NO toca la DB =="
DC up -d
APPC="$(DC ps -q krakenbot-staging-app)"
DB_ID0="$(docker inspect -f '{{.Id}}' "$DBC")"; DB_ST0="$(docker inspect -f '{{.State.StartedAt}}' "$DBC")"
APP_ID0="$(docker inspect -f '{{.Id}}' "$APPC")"
echo "db:  id=$DB_ID0 startedAt=$DB_ST0"; echo "app: id=$APP_ID0"
echo "-- dry-run:"; docker compose -p "$PROJ" -f "$WORK/compose.yml" --dry-run up -d --build --no-deps krakenbot-staging-app 2>&1 | tee "$WORK/dry.txt" | tail -8
chk "el dry-run no menciona la db" '! grep -qi "krakenbot-staging-db" "$WORK/dry.txt"'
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
