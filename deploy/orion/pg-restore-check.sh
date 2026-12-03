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
#   - El backup del host se escribe en un temporal EXCLUSIVO de esta ejecución
#     (mktemp: DUMP_FILE.partial.XXXXXX, creación atómica) y solo se promueve a
#     DUMP_FILE (mv -n, sin clobber) tras verificar tamaño, catálogo, checksum
#     y restauración. Un DUMP_FILE o un .partial preexistente NUNCA se
#     sobrescribe ni se borra.
#   - El directorio temporal del contenedor se crea con mkdir ATÓMICO (sin -p);
#     si ya existe se aborta sin tocarlo. La limpieza borra solo los archivos
#     creados por esta ejecución y usa rmdir (nunca rm -rf).
#   - El DROP de la desechable y la verificación de su ausencia son parte de la
#     condición de éxito: si fallan, exit != 0, sin "ENSAYO COMPLETO", se
#     muestra el nombre de la base residual y el backup íntegro se conserva.
#   - Igual el borrado y la verificación de ausencia de los temporales propios
#     del contenedor (dump + directorio): si rm/rmdir fallan o la ruta sigue
#     existiendo, exit != 0, sin "ENSAYO COMPLETO", rutas residuales exactas y
#     «NO continuar hacia 098»; el backup del host se conserva.
#   - Un fallo de `docker exec` al comprobar la ausencia NO equivale a ausencia:
#     la comprobación debe terminar con código 0 y responder "absent"; si no,
#     la ruta se informa como NO VERIFICADA, exit != 0 y sin "ENSAYO COMPLETO".
#   - El trap limpia SIEMPRE lo propio: DROP solo de la desechable creada aquí,
#     temporales propios del contenedor y del host. El backup verificado se
#     conserva.
#   - Antes del dump se comprueba escritura y espacio de CONTAINER_TMP (puede
#     ser otro filesystem que PGDATA). El exit de pg_restore -l se captura por
#     separado del recuento de tablas.
set -euo pipefail

: "${SRC_DB:?SRC_DB obligatorio}"
: "${DUMP_FILE:?DUMP_FILE obligatorio (ruta del .dump en el HOST)}"
PG_USER="${PG_USER:-postgres}"
PG_CONTAINER="${PG_CONTAINER:-}"
SENTINEL_TABLE="${SENTINEL_TABLE:-institutional_dca_cycles}"
PGDATA_DF="${PGDATA_DF:-/var/lib/postgresql/data}"
CONTAINER_TMP="${CONTAINER_TMP:-/tmp}"
HOST_DUMP="$DUMP_FILE"
HOST_PARTIAL=""   # se fija con mktemp; vacío = nada propio que borrar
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

CREATED=0; CDIR_MADE=0; CDUMP_MADE=0

# DROP de la desechable PROPIA + verificación de ausencia. Devuelve 0 solo si
# el DROP terminó bien Y la base ya no figura en pg_database. Nunca toca otra base.
drop_scratch(){
  psqlx $PSQL_ADMIN -c "DROP DATABASE IF EXISTS \"${DB}\";" || return 1
  local left
  left="$(psqlx $PSQL_ADMIN -tAc "SELECT count(*) FROM pg_database WHERE datname='${DB}';" | tr -d '[:space:]')" || return 1
  [ "$left" = "0" ] || return 1
  CREATED=0
}
residual_msg(){
  printf 'ERROR: la base desechable RESIDUAL "%s" no pudo borrarse o no se pudo verificar su ausencia. NO continuar hacia 098. Revisar y borrar SOLO esa base manualmente: DROP DATABASE "%s";
' "$DB" "$DB" >&2
  [ -n "${HOST_DUMP_PROMOTED:-}" ] && printf 'INFO: el backup verificado del host se conserva íntegro en %s
' "$HOST_DUMP" >&2
}

# Borra SOLO los temporales propios del contenedor (dump + directorio) y VERIFICA
# su ausencia. Devuelve 0 solo si ambos han desaparecido; CTR_RESIDUAL lista las
# rutas exactas que quedan.
# Estado de una ruta del contenedor: 0=ausente VERIFICADA, 1=presente, 2=NO VERIFICADA.
# Un fallo de `docker exec` (daemon caído, contenedor parado, exit 125/126/127…)
# NUNCA se interpreta como ausencia: la comprobación debe terminar con código 0
# y responder exactamente "absent" o "present".
ctr_state(){
  local out rc=0
  out="$(cexec sh -c 'if [ -e "$1" ]; then echo present; else echo absent; fi' _ "$1")" || rc=$?
  [ "$rc" = "0" ] || return 2
  case "$(printf '%s' "$out" | tr -d '[:space:]')" in
    absent) return 0 ;;
    present) return 1 ;;
    *) return 2 ;;
  esac
}
# Borra SOLO los temporales propios del contenedor (dump + directorio) y VERIFICA
# su ausencia con ctr_state. Devuelve 0 solo si ambos están ausentes VERIFICADOS;
# CTR_RESIDUAL lista las rutas que siguen presentes o cuya ausencia no se pudo verificar.
clean_ctr(){
  CTR_RESIDUAL=""
  local st
  if [ "$CDUMP_MADE" = "1" ]; then
    cexec rm -f "$CDUMP" || true
    st=0; ctr_state "$CDUMP" || st=$?
    case "$st" in
      0) CDUMP_MADE=0 ;;
      1) CTR_RESIDUAL="$CDUMP" ;;
      *) CTR_RESIDUAL="$CDUMP [NO VERIFICADA: fallo de docker exec al comprobar]" ;;
    esac
  fi
  if [ "$CDIR_MADE" = "1" ]; then
    case "$CDIR" in
      */orion_pgcheck_${RUN_ID}) cexec rmdir "$CDIR" || true ;;
    esac
    st=0; ctr_state "$CDIR" || st=$?
    case "$st" in
      0) CDIR_MADE=0 ;;
      1) CTR_RESIDUAL="${CTR_RESIDUAL:+$CTR_RESIDUAL; }$CDIR" ;;
      *) CTR_RESIDUAL="${CTR_RESIDUAL:+$CTR_RESIDUAL; }$CDIR [NO VERIFICADA: fallo de docker exec al comprobar]" ;;
    esac
  fi
  [ -z "$CTR_RESIDUAL" ]
}
ctr_residual_msg(){
  printf 'ERROR: temporales propios RESIDUALES o NO VERIFICADOS en el contenedor (%s): %s. NO continuar hacia 098. Borrar manualmente SOLO esas rutas.
' "${PG_CONTAINER:-local}" "$CTR_RESIDUAL" >&2
  [ -n "${HOST_DUMP_PROMOTED:-}" ] && printf 'INFO: el backup verificado del host se conserva íntegro en %s
' "$HOST_DUMP" >&2
}

cleanup(){
  rc=$?
  set +e
  if [ "$CREATED" = "1" ]; then
    say "DROP DATABASE ${DB} (solo la desechable creada por esta ejecución)"
    if ! drop_scratch; then residual_msg; [ "$rc" = "0" ] && rc=1; fi
  fi
  if ! clean_ctr; then ctr_residual_msg; [ "$rc" = "0" ] && rc=1; fi
  if [ -n "$HOST_PARTIAL" ]; then rm -f "$HOST_PARTIAL"; fi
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

# 3) Temporal del contenedor: permisos y espacio ANTES del dump (CONTAINER_TMP
#    puede estar en un filesystem distinto de PGDATA), y mkdir atómico.
CTMP_PARENT="$(dirname "$CDIR")"
cexec test -d "$CTMP_PARENT" && cexec test -w "$CTMP_PARENT" || die "CONTAINER_TMP ($CTMP_PARENT) inexistente o sin escritura"
CTMP_KB="$(cexec df -Pk "$CTMP_PARENT" | awk 'NR==2{print $4}')"
echo "libre_CONTAINER_TMP=${CTMP_KB}KB requerido≈${NEED_KB}KB"
[ "${CTMP_KB:-0}" -gt "$NEED_KB" ] || die "espacio insuficiente en CONTAINER_TMP (${CTMP_KB:-0}KB < ${NEED_KB}KB)"
cexec mkdir "$CDIR" || die "el directorio temporal $CDIR ya existe o no se pudo crear: no se toca"
CDIR_MADE=1

# 3b) Dump DENTRO del contenedor (ruta de contenedor) y verificación allí.
say "pg_dump -Fc $SRC_DB -> ${PG_CONTAINER:-local}:$CDUMP"
CDUMP_MADE=1
dumpx -Fc -f "$CDUMP" "$SRC_DB"
CSIZE="$(fsize "$CDUMP" | tr -d '[:space:]')"
[ "${CSIZE:-0}" -gt 1024 ] || die "dump sospechoso: solo ${CSIZE:-0} bytes"
LIST_RC=0; LIST_OUT="$(restx -l "$CDUMP")" || LIST_RC=$?
[ "$LIST_RC" = "0" ] || die "pg_restore -l terminó con código $LIST_RC — dump no verificado"
TABLES="$(printf '%s
' "$LIST_OUT" | awk '/TABLE /{n++} END{print n+0}')"
[ "${TABLES:-0}" -gt 0 ] || die "pg_restore -l no lista tablas — dump no verificado"
CSUM="$(cexec sha256sum "$CDUMP" | awk '{print $1}')"
[ -n "$CSUM" ] || die "no se pudo calcular el SHA-256 en el contenedor"
echo "dump (contenedor) OK: ${CSIZE} bytes, ${TABLES} tablas, sha256=${CSUM}"

# 4) Copia al HOST (docker cp) y comparación de checksum.
HOST_PARTIAL="$(mktemp "${HOST_DUMP}.partial.XXXXXX")" || die "no se pudo crear el temporal exclusivo del host"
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
mv -n "$HOST_PARTIAL" "$HOST_DUMP"
if [ -e "$HOST_PARTIAL" ]; then die "DUMP_FILE apareció durante la ejecución (otra ejecución concurrente): no se sobrescribe"; fi
HOST_PARTIAL=""; HOST_DUMP_PROMOTED=1

# 9) La desechable debe estar BORRADA y verificada ausente ANTES de declarar éxito.
#    Si no: exit != 0, sin "ENSAYO COMPLETO", el backup íntegro del host se conserva.
say "DROP DATABASE ${DB} + verificación de ausencia"
if ! drop_scratch; then residual_msg; exit 1; fi
say "Limpieza y verificación de ausencia de los temporales propios del contenedor"
if ! clean_ctr; then ctr_residual_msg; exit 1; fi
say "ENSAYO COMPLETO — backup host: $HOST_DUMP sha256=$HSUM (base desechable ${DB} y temporales del contenedor borrados y verificados ausentes)"
