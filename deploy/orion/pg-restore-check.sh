#!/usr/bin/env bash
# pg-restore-check.sh — backup verificable + restauración ENSAYADA en una base
# desechable única. Soporta dos modos con rutas SEPARADAS:
#
#   Modo contenedor (staging/producción): PG_CONTAINER=<nombre>
#     * El dump se genera DENTRO del contenedor (CONTAINER_TMP, ruta del
#       contenedor), se lista y restaura allí, y se copia al host con
#       `docker cp` a HOST_DUMP (ruta del host). Nunca se pasa una ruta del
#       host a un comando ejecutado en el contenedor, ni viceversa.
#     * Se compara SHA-256 contenedor↔host tras la copia.
#   Modo local (ensayo): sin PG_CONTAINER, psql/pg_dump/pg_restore del PATH.
#
# Variables:
#   SRC_DB          base origen (obligatoria)
#   DUMP_FILE       ruta DEL HOST del backup final (obligatoria; no debe existir)
#   PG_CONTAINER    nombre del contenedor PostgreSQL (opcional)
#   PG_USER         usuario PG (por defecto postgres)
#   SENTINEL_TABLE  tabla cuya cuenta se compara (por defecto institutional_dca_cycles)
#   PGDATA_DF       ruta (en el contenedor o local) para medir espacio de datos
#   CONTAINER_TMP   directorio temporal EN EL CONTENEDOR (por defecto /tmp)
#
# Garantías:
#   - set -euo pipefail; cualquier paso fallido aborta con exit != 0.
#   - Nombre de base desechable único; si colisiona se aborta SIN tocarla.
#   - La base desechable se CREA solo después de verificar dump, copia y
#     espacio; CREATE y DROP en invocaciones psql separadas.
#   - El backup del host se escribe como DUMP_FILE.partial y solo se renombra
#     a DUMP_FILE tras verificar tamaño, catálogo, checksum y restauración.
#     Un DUMP_FILE existente nunca se sobrescribe.
#   - El trap limpia SIEMPRE (éxito o fallo): DROP solo de la desechable
#     creada por esta ejecución, borrado del temporal propio del contenedor y
#     del .partial propio del host. El backup verificado del host se conserva.
set -euo pipefail

: "${SRC_DB:?SRC_DB obligatorio}"
: "${DUMP_FILE:?DUMP_FILE obligatorio (ruta del .dump en el HOST)}"
PG_USER="${PG_USER:-postgres}"
PG_CONTAINER="${PG_CONTAINER:-}"
SENTINEL_TABLE="${SENTINEL_TABLE:-institutional_dca_cycles}"
PGDATA_DF="${PGDATA_DF:-/var/lib/postgresql/data}"
CONTAINER_TMP="${CONTAINER_TMP:-/tmp}"
HOST_DUMP="$DUMP_FILE"
HOST_PARTIAL="${HOST_DUMP}.partial"
PSQL_ADMIN="-d postgres"

if [ -n "$PG_CONTAINER" ]; then
  psqlx(){ docker exec "$PG_CONTAINER" psql -v ON_ERROR_STOP=1 -U "$PG_USER" "$@"; }
  dumpx(){ docker exec "$PG_CONTAINER" pg_dump -U "$PG_USER" "$@"; }
  restx(){ docker exec "$PG_CONTAINER" pg_restore -U "$PG_USER" "$@"; }
  cexec(){ docker exec "$PG_CONTAINER" "$@"; }
else
  psqlx(){ psql -v ON_ERROR_STOP=1 -U "$PG_USER" "$@"; }
  dumpx(){ pg_dump -U "$PG_USER" "$@"; }
  restx(){ pg_restore -U "$PG_USER" "$@"; }
  cexec(){ "$@"; }
fi

say(){ printf '\n== %s ==\n' "$*"; }
die(){ printf 'ERROR: %s\n' "$*" >&2; exit 1; }
fsize(){ cexec stat -c %s "$1"; }

RUN_ID="${RUN_ID_OVERRIDE:-$(date +%s)_${RANDOM}${RANDOM}}"
DB="restore_check_098_${RUN_ID}"
# Ruta del dump DENTRO del contenedor (en modo local es una ruta local propia).
if [ -n "$PG_CONTAINER" ]; then
  CDIR="${CONTAINER_TMP%/}/orion_pgcheck_${RUN_ID}"
else
  CDIR="${TMPDIR:-/tmp}/orion_pgcheck_${RUN_ID}"
fi
CDUMP="${CDIR}/backup.dump"

CREATED=0; CDIR_MADE=0
cleanup(){
  rc=$?
  set +e
  if [ "$CREATED" = "1" ]; then
    say "DROP DATABASE ${DB} (solo la desechable creada por esta ejecución)"
    psqlx $PSQL_ADMIN -c "DROP DATABASE \"${DB}\";" || echo "WARN: no se pudo borrar ${DB} — borrarla manualmente" >&2
  fi
  if [ "$CDIR_MADE" = "1" ]; then
    case "$CDIR" in
      */orion_pgcheck_${RUN_ID}) cexec rm -rf "$CDIR" || echo "WARN: no se pudo borrar $CDIR en el contenedor" >&2 ;;
    esac
  fi
  [ -f "$HOST_PARTIAL" ] && rm -f "$HOST_PARTIAL"
  exit $rc
}
trap cleanup EXIT

# 0) Precondiciones del HOST.
[ ! -e "$HOST_DUMP" ] || die "DUMP_FILE ya existe en el host ($HOST_DUMP): no se sobrescribe"
HOST_DIR="$(dirname "$HOST_DUMP")"
[ -d "$HOST_DIR" ] && [ -w "$HOST_DIR" ] || die "directorio de backup del host inexistente o sin escritura: $HOST_DIR"

# 1) Nombre único + no-colisión (sin crear nada todavía).
echo "DB desechable de esta ejecución: $DB"
EXISTS="$(psqlx $PSQL_ADMIN -tAc "SELECT count(*) FROM pg_database WHERE datname='${DB}';" | tr -d '[:space:]')"
[ "$EXISTS" = "0" ] || die "colisión: ya existe la base $DB — abortando sin tocarla"

# 2) Espacio: tamaño origen → host (dump) y contenedor (temporal + restauración).
SRC_BYTES="$(psqlx -d "$SRC_DB" -tAc "SELECT pg_database_size('${SRC_DB}');" | tr -d '[:space:]')"
[ -n "$SRC_BYTES" ] || die "no se pudo medir la base origen $SRC_DB"
NEED_KB=$(( SRC_BYTES / 1024 * 12 / 10 + 1024 ))
HOST_AVAIL_KB="$(df -Pk "$HOST_DIR" | awk 'NR==2{print $4}')"
echo "origen=${SRC_BYTES}B requerido≈${NEED_KB}KB libre_host=${HOST_AVAIL_KB}KB"
[ "${HOST_AVAIL_KB:-0}" -gt "$NEED_KB" ] || die "espacio insuficiente en el host para el backup (${HOST_AVAIL_KB}KB < ${NEED_KB}KB)"

# 3) Dump DENTRO del contenedor (ruta de contenedor) y verificación allí.
say "pg_dump -Fc $SRC_DB -> ${PG_CONTAINER:-local}:$CDUMP"
cexec mkdir -p "$CDIR"; CDIR_MADE=1
dumpx -Fc -f "$CDUMP" "$SRC_DB"
CSIZE="$(fsize "$CDUMP" | tr -d '[:space:]')"
[ "${CSIZE:-0}" -gt 1024 ] || die "dump sospechoso: solo ${CSIZE:-0} bytes"
TABLES="$(restx -l "$CDUMP" | grep -c 'TABLE ' || true)"
[ "${TABLES:-0}" -gt 0 ] || die "pg_restore -l no lista tablas — dump no verificado"
CSUM="$(cexec sha256sum "$CDUMP" | awk '{print $1}')"
[ -n "$CSUM" ] || die "no se pudo calcular el SHA-256 en el contenedor"
echo "dump (contenedor) OK: ${CSIZE} bytes, ${TABLES} tablas, sha256=${CSUM}"

# 4) Copia al HOST (docker cp) y comparación de checksum.
if [ -n "$PG_CONTAINER" ]; then
  docker cp "$PG_CONTAINER:$CDUMP" "$HOST_PARTIAL"
else
  cp "$CDUMP" "$HOST_PARTIAL"
fi
HSUM="$(sha256sum "$HOST_PARTIAL" | awk '{print $1}')"
[ "$HSUM" = "$CSUM" ] || die "checksum host (${HSUM}) != contenedor (${CSUM}) — copia corrupta"
echo "copia al host verificada: sha256=${HSUM}"

# 5) Espacio de datos de PG para la restauración (volumen del contenedor).
AVAIL_KB="$(cexec df -Pk "$PGDATA_DF" | awk 'NR==2{print $4}')"
NEED_PG_KB=$(( (SRC_BYTES + CSIZE) / 1024 * 12 / 10 + 1024 ))
echo "libre_PGDATA=${AVAIL_KB}KB requerido≈${NEED_PG_KB}KB"
[ "${AVAIL_KB:-0}" -gt "$NEED_PG_KB" ] || die "espacio insuficiente en PGDATA (${AVAIL_KB}KB < ${NEED_PG_KB}KB)"

# 6) Crear desechable (invocación separada) y restaurar DESDE la ruta del contenedor.
say "CREATE DATABASE $DB"
psqlx $PSQL_ADMIN -c "CREATE DATABASE \"${DB}\";"
CREATED=1
restx -d "$DB" --no-owner "$CDUMP"

# 7) Inventario: sentinela + número de tablas de usuario.
A="$(psqlx -d "$DB" -tAc "SELECT count(*) FROM ${SENTINEL_TABLE};" | tr -d '[:space:]')"
B="$(psqlx -d "$SRC_DB" -tAc "SELECT count(*) FROM ${SENTINEL_TABLE};" | tr -d '[:space:]')"
[ "$A" = "$B" ] || die "conteo de ${SENTINEL_TABLE} difiere: restaurada=$A origen=$B"
TA="$(psqlx -d "$DB" -tAc "SELECT count(*) FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE';" | tr -d '[:space:]')"
TB="$(psqlx -d "$SRC_DB" -tAc "SELECT count(*) FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE';" | tr -d '[:space:]')"
[ "$TA" = "$TB" ] || die "número de tablas difiere: restaurada=$TA origen=$TB"
echo "restauración verificada: ${SENTINEL_TABLE}=$A, tablas=$TA en ambas"

# 8) Solo ahora el backup del host pasa a definitivo.
mv "$HOST_PARTIAL" "$HOST_DUMP"
say "ENSAYO COMPLETO — backup host: $HOST_DUMP sha256=$HSUM"
