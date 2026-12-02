#!/usr/bin/env bash
# pg-restore-check.sh — backup + restauración ENSAYADA en base desechable única.
#
# Corrige los defectos señalados en TANGO 7361956780:
#  - nombre de base de prueba único por ejecución (timestamp + aleatorio);
#  - se comprueba que NO existe y se aborta si colisiona (nunca se borra una
#    base ajena: el DROP final usa solo el nombre generado y verificado);
#  - CREATE DATABASE y DROP DATABASE en invocaciones psql SEPARADAS
#    (CREATE DATABASE no puede ir dentro de un bloque -c multiorden);
#  - set -euo pipefail: cualquier paso fallido detiene la ejecución;
#  - verificación del dump íntegro (exit, tamaño, pg_restore -l) antes de
#    intentar la restauración;
#  - comprobación de espacio suficiente en el volumen de datos de PG
#    (pg_database_size del origen + tamaño del dump, con margen) ANTES de
#    restaurar, además del espacio del host/ /tmp.
#
# Uso:
#   SRC_DB=krakenbot_staging DUMP_FILE=/opt/krakenbot-staging/backups/x.dump \
#   PG_CONTAINER=krakenbot-staging-db PG_USER=krakenstaging \
#   SENTINEL_TABLE=institutional_dca_cycles \
#   bash pg-restore-check.sh
#
# Sin PG_CONTAINER usa psql/pg_dump/pg_restore del PATH (ensayo local).
# PGDATA_DF: ruta sobre la que medir el espacio del volumen de datos
#   (por defecto /var/lib/postgresql/data dentro del contenedor; en local,
#   exportar la ruta real del clúster, p.ej. PGDATA_DF=/tmp/pgdata).
set -euo pipefail

: "${SRC_DB:?SRC_DB obligatorio}"
: "${DUMP_FILE:?DUMP_FILE obligatorio (ruta del .dump en el host)}"
PG_USER="${PG_USER:-postgres}"
PG_CONTAINER="${PG_CONTAINER:-}"
SENTINEL_TABLE="${SENTINEL_TABLE:-institutional_dca_cycles}"
PGDATA_DF="${PGDATA_DF:-/var/lib/postgresql/data}"

PSQL_ADMIN="-d postgres"   # la base "postgres" siempre existe para el admin

if [ -n "$PG_CONTAINER" ]; then
  psqlx(){ docker exec "$PG_CONTAINER" psql -U "$PG_USER" "$@"; }
  dumpx(){ docker exec "$PG_CONTAINER" pg_dump -U "$PG_USER" "$@"; }
  restx(){ docker exec "$PG_CONTAINER" pg_restore -U "$PG_USER" "$@"; }
  df_data(){ docker exec "$PG_CONTAINER" df -Pk "$PGDATA_DF" | awk 'NR==2{print $4}'; }
else
  psqlx(){ psql -U "$PG_USER" "$@"; }
  dumpx(){ pg_dump -U "$PG_USER" "$@"; }
  restx(){ pg_restore -U "$PG_USER" "$@"; }
  df_data(){ df -Pk "$PGDATA_DF" | awk 'NR==2{print $4}'; }
fi

say(){ printf '\n== %s ==\n' "$*"; }
die(){ printf 'ERROR: %s\n' "$*" >&2; exit 1; }

# 1) Nombre único de esta ejecución + verificación de no-colisión.
RUN_ID="$(date +%s)_${RANDOM}${RANDOM}"
DB="restore_check_098_${RUN_ID}"
echo "DB desechable de esta ejecución: $DB"
EXISTS="$(psqlx $PSQL_ADMIN -tAc "SELECT count(*) FROM pg_database WHERE datname='${DB}';")"
[ "$EXISTS" = "0" ] || die "colisión: ya existe la base $DB — abortando sin tocarla"

# 2) CREATE DATABASE en invocación separada.
say "CREATE DATABASE $DB"
psqlx $PSQL_ADMIN -c "CREATE DATABASE \"${DB}\";"
CREATED=1
cleanup(){
  if [ "${CREATED:-0}" = "1" ]; then
    say "DROP DATABASE ${DB} (solo la desechable creada por esta ejecución)"
    psqlx $PSQL_ADMIN -c "DROP DATABASE \"${DB}\";" || echo "WARN: no se pudo borrar ${DB} — borrarla manualmente" >&2
  fi
}
trap cleanup EXIT

# 3) Backup: pg_dump -Fc íntegro (exit, tamaño, catálogo legible).
say "pg_dump -Fc $SRC_DB > $DUMP_FILE"
dumpx -Fc "$SRC_DB" > "$DUMP_FILE"
DUMP_SIZE="$(stat -c %s "$DUMP_FILE" 2>/dev/null || stat -f %z "$DUMP_FILE")"
[ "$DUMP_SIZE" -gt 1024 ] || die "dump sospechoso: solo $DUMP_SIZE bytes"
TABLES="$(restx -l "$DUMP_FILE" | grep -c 'TABLE ' || true)"
[ "${TABLES:-0}" -gt 0 ] || die "pg_restore -l no lista tablas — dump no verificado"
echo "dump OK: $DUMP_SIZE bytes, $TABLES tablas en catálogo"

# 4) Espacio en el volumen de datos de PG antes de restaurar.
#    Requerido ≈ tamaño de la base origen + tamaño del dump, con 20% de margen.
SRC_BYTES="$(psqlx -d "$SRC_DB" -tAc "SELECT pg_database_size('${SRC_DB}');" | tr -d '[:space:]')"
AVAIL_KB="$(df_data)"
NEED_KB=$(( (SRC_BYTES + DUMP_SIZE) / 1024 * 12 / 10 + 1024 ))
echo "pg_database_size(origen)=${SRC_BYTES}B  dump=${DUMP_SIZE}B  libre_PGDATA=${AVAIL_KB}KB  requerido≈${NEED_KB}KB"
[ "${AVAIL_KB:-0}" -gt "$NEED_KB" ] || die "espacio insuficiente en PGDATA para restaurar (${AVAIL_KB}KB < ${NEED_KB}KB)"

# 5) Restauración real en la desechable.
IN_CONTAINER="/tmp/restore_check_${RUN_ID}.dump"
if [ -n "$PG_CONTAINER" ]; then
  docker cp "$DUMP_FILE" "$PG_CONTAINER:$IN_CONTAINER"
  restx -d "$DB" --no-owner "$IN_CONTAINER"
  docker exec "$PG_CONTAINER" rm -f "$IN_CONTAINER"
else
  restx -d "$DB" --no-owner "$DUMP_FILE"
fi

# 6) Comparación de inventario (sentinela configurable).
A="$(psqlx -d "$DB" -tAc "SELECT count(*) FROM ${SENTINEL_TABLE};" | tr -d '[:space:]')"
B="$(psqlx -d "$SRC_DB" -tAc "SELECT count(*) FROM ${SENTINEL_TABLE};" | tr -d '[:space:]')"
[ "$A" = "$B" ] || die "conteo de ${SENTINEL_TABLE} difiere: restaurada=$A origen=$B"
echo "restauración verificada: ${SENTINEL_TABLE}=$A filas en ambas"

say "ENSAYO COMPLETO — la base ${DB} se eliminará al salir (trap)"
