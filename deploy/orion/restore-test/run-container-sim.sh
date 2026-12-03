#!/usr/bin/env bash
# Ensayo del modo contenedor de pg-restore-check.sh con sistemas de archivos
# host/contenedor SEPARADOS (shim `docker` de esta carpeta) sobre un PostgreSQL
# desechable real. Uso:  bash run-container-sim.sh [ruta_pg_bin]
# Crea y borra SOLO su propio directorio temporal y su propio clúster.
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
SCRIPT="$HERE/../pg-restore-check.sh"
PGBIN="${1:-/c/Program Files/PostgreSQL/18/bin}"
export PATH="$PGBIN:$PATH"
WORK="$(mktemp -d -t orion_pgtest_XXXXXX)"
HOSTROOT="$WORK/host"; export CSANDBOX="$WORK/csb"; export HOST_FORBID="$HOSTROOT"
PGDATA="$WORK/pgdata"; PORT=55433
mkdir -p "$HOSTROOT/backups" "$CSANDBOX/ctr/tmp" "$CSANDBOX/ctr/pgdata" "$WORK/shimbin"
cp "$HERE/docker" "$WORK/shimbin/docker"; chmod +x "$WORK/shimbin/docker"
export PGHOST=127.0.0.1 PGPORT=$PORT PGUSER=postgres
PASS=0; FAIL=0
ok(){ PASS=$((PASS+1)); echo "  PASS: $*"; }
ko(){ FAIL=$((FAIL+1)); echo "  FAIL: $*"; }
chk(){ if eval "$2"; then ok "$1"; else ko "$1  [$2]"; fi; }
finish(){
  pg_ctl -D "$PGDATA" -m immediate stop >/dev/null 2>&1
  rm -rf "$WORK"
  echo; echo "RESULTADO: pass=$PASS fail=$FAIL skip=0"
  [ "$FAIL" = "0" ]
}
trap 'finish; exit $?' EXIT

initdb -D "$PGDATA" -U postgres -A trust >/dev/null 2>&1 || { echo "initdb falló"; exit 2; }
pg_ctl -D "$PGDATA" -o "-p $PORT -c listen_addresses=127.0.0.1" -l "$WORK/pg.log" -w start >/dev/null 2>&1 || { echo "pg_ctl start falló"; exit 2; }
psql -d postgres -c "CREATE DATABASE srcdb;" >/dev/null
psql -d postgres -c "CREATE DATABASE ajena_db;" >/dev/null
psql -d srcdb -q -c "CREATE TABLE institutional_dca_cycles(id serial primary key, pair text, note text); INSERT INTO institutional_dca_cycles(pair,note) SELECT 'BTC/USD', repeat('x',200) FROM generate_series(1,1042); CREATE TABLE institutional_dca_orders(id serial primary key, v int); INSERT INTO institutional_dca_orders(v) SELECT g FROM generate_series(1,500) g;"
psql -d ajena_db -q -c "CREATE TABLE intocable(id int); INSERT INTO intocable SELECT generate_series(1,7);"
echo "PostgreSQL: $(psql -d postgres -tAc 'SHOW server_version;')  origen: cycles=$(psql -d srcdb -tAc 'SELECT count(*) FROM institutional_dca_cycles;')"

dbs(){ psql -d postgres -tAc "SELECT datname FROM pg_database WHERE datname LIKE 'restore_check_098_%' ORDER BY 1;"; }
ajena(){ psql -d ajena_db -tAc "SELECT count(*) FROM intocable;" | tr -d '[:space:]'; }
ctr_leftovers(){ ls "$CSANDBOX/ctr/tmp" 2>/dev/null | grep -c orion_pgcheck_ || true; }
run(){ # run <nombre> <ENV=VAL...> -- (ejecuta el script con shim en PATH)
  local name="$1"; shift
  RC=0; OUT="$(env PATH="$WORK/shimbin:$PATH" "$@" bash "$SCRIPT" 2>&1)" || RC=$?
  echo "--- $name (exit=$RC)"; echo "$OUT" | sed 's/^/    /' | tail -12
}
common(){ # invariantes tras cada ejecución
  chk "ninguna base restore_check_098_* residual" '[ -z "$(dbs)" ]'
  chk "base ajena intacta (7 filas)" '[ "$(ajena)" = "7" ]'
  chk "sin temporales en el contenedor" '[ "$(ctr_leftovers)" = "0" ]'
  chk "sin .partial en el host" '[ -z "$(ls "$HOSTROOT/backups" | grep partial || true)" ]'
}
CE="PG_CONTAINER=ctr-db PG_USER=postgres SRC_DB=srcdb CONTAINER_TMP=/ctr/tmp PGDATA_DF=/ctr/pgdata"

echo; echo "### 1. ÉXITO modo contenedor (rutas separadas)"
B1="$HOSTROOT/backups/ok.dump"
run exito env $CE DUMP_FILE="$B1"
chk "exit 0" '[ "$RC" = "0" ]'
chk "backup definitivo en el host" '[ -s "$B1" ]'
chk "salida declara ENSAYO COMPLETO y checksums iguales" 'echo "$OUT" | grep -q "ENSAYO COMPLETO" && echo "$OUT" | grep -q "copia al host verificada"'
chk "backup del host legible con pg_restore -l" 'pg_restore -l "$B1" | grep -q "TABLE "'
chk "sha256 host == sha256 reportado" '[ "$(sha256sum "$B1" | cut -d" " -f1)" = "$(echo "$OUT" | sed -n "s/.*host verificada: sha256=//p")" ]'
common
SUM1="$(sha256sum "$B1" | cut -d' ' -f1)"

echo; echo "### 2. FALLO: base origen inexistente (dump no posible)"
run src_inexistente env $CE SRC_DB=no_existe DUMP_FILE="$HOSTROOT/backups/f2.dump"
chk "exit != 0" '[ "$RC" != "0" ]'; chk "no hay backup en el host" '[ ! -e "$HOSTROOT/backups/f2.dump" ]'; common

echo; echo "### 3. FALLO: dump truncado/corrupto"
run dump_truncado env $CE SHIM_TRUNC_DUMP=1 DUMP_FILE="$HOSTROOT/backups/f3.dump"
chk "exit != 0 y mensaje de dump sospechoso" '[ "$RC" != "0" ] && echo "$OUT" | grep -q "dump sospechoso"'
chk "no hay backup definitivo" '[ ! -e "$HOSTROOT/backups/f3.dump" ]'; common

echo; echo "### 4. FALLO: listado pg_restore -l"
run listado env $CE SHIM_FAIL_LIST=1 DUMP_FILE="$HOSTROOT/backups/f4.dump"
chk "exit != 0" '[ "$RC" != "0" ]'; chk "no hay backup definitivo" '[ ! -e "$HOSTROOT/backups/f4.dump" ]'; common

echo; echo "### 5. FALLO: restauración (la desechable ya existe → debe borrarse)"
run restauracion env $CE SHIM_FAIL_RESTORE=1 DUMP_FILE="$HOSTROOT/backups/f5.dump"
chk "exit != 0" '[ "$RC" != "0" ]'
chk "se creó y se borró la desechable (DROP en trap)" 'echo "$OUT" | grep -q "CREATE DATABASE" && echo "$OUT" | grep -q "DROP DATABASE"'
chk "backup NO promovido a definitivo" '[ ! -e "$HOSTROOT/backups/f5.dump" ]'; common

echo; echo "### 6. FALLO: docker cp"
run cp_falla env $CE SHIM_FAIL_CP=1 DUMP_FILE="$HOSTROOT/backups/f6.dump"
chk "exit != 0" '[ "$RC" != "0" ]'; chk "no hay backup definitivo" '[ ! -e "$HOSTROOT/backups/f6.dump" ]'; common

echo; echo "### 7. FALLO: copia corrupta (checksum host != contenedor)"
run cp_corrupta env $CE SHIM_CORRUPT_CP=1 DUMP_FILE="$HOSTROOT/backups/f7.dump"
chk "exit != 0 por checksum" '[ "$RC" != "0" ] && echo "$OUT" | grep -q "checksum host"'
chk "no hay backup definitivo" '[ ! -e "$HOSTROOT/backups/f7.dump" ]'; common

echo; echo "### 8. FALLO: espacio insuficiente en PGDATA del contenedor"
run espacio env $CE SHIM_DF_KB=10 DUMP_FILE="$HOSTROOT/backups/f8.dump"
chk "exit != 0 por espacio" '[ "$RC" != "0" ] && echo "$OUT" | grep -q "espacio insuficiente en PGDATA"'
chk "la desechable NO llegó a crearse" '! echo "$OUT" | grep -q "CREATE DATABASE"'
chk "no hay backup definitivo" '[ ! -e "$HOSTROOT/backups/f8.dump" ]'; common

echo; echo "### 9. FALLO: colisión de nombre (base preexistente ajena con el mismo nombre)"
psql -d postgres -q -c "CREATE DATABASE restore_check_098_fijo;" && psql -d restore_check_098_fijo -q -c "CREATE TABLE marca(x int); INSERT INTO marca VALUES (1),(2),(3);"
run colision env $CE RUN_ID_OVERRIDE=fijo DUMP_FILE="$HOSTROOT/backups/f9.dump"
chk "exit != 0 por colisión" '[ "$RC" != "0" ] && echo "$OUT" | grep -q "colisión"'
chk "la base colisionante sigue existiendo con sus 3 filas (NO borrada)" '[ "$(psql -d restore_check_098_fijo -tAc "SELECT count(*) FROM marca;" | tr -d "[:space:]")" = "3" ]'
chk "no hay backup definitivo" '[ ! -e "$HOSTROOT/backups/f9.dump" ]'
chk "sin temporales en el contenedor" '[ "$(ctr_leftovers)" = "0" ]'
psql -d postgres -q -c "DROP DATABASE restore_check_098_fijo;"

echo; echo "### 10. FALLO: DUMP_FILE ya existe (no se sobrescribe)"
printf 'backup previo' > "$HOSTROOT/backups/previo.dump"
run existente env $CE DUMP_FILE="$HOSTROOT/backups/previo.dump"
chk "exit != 0" '[ "$RC" != "0" ]'
chk "contenido previo conservado" '[ "$(cat "$HOSTROOT/backups/previo.dump")" = "backup previo" ]'; common

echo; echo "### 11. FALLO: tabla sentinela inexistente (tras CREATE → DROP)"
run sentinela env $CE SENTINEL_TABLE=no_existe_tabla DUMP_FILE="$HOSTROOT/backups/f11.dump"
chk "exit != 0" '[ "$RC" != "0" ]'
chk "desechable creada y luego borrada" 'echo "$OUT" | grep -q "DROP DATABASE"'
chk "no hay backup definitivo" '[ ! -e "$HOSTROOT/backups/f11.dump" ]'; common

echo; echo "### 12. ÉXITO modo local (sin PG_CONTAINER)"
B12="$HOSTROOT/backups/local.dump"
RC=0; OUT="$(env SRC_DB=srcdb PG_USER=postgres PGDATA_DF="$PGDATA" DUMP_FILE="$B12" TMPDIR="$WORK" bash "$SCRIPT" 2>&1)" || RC=$?
echo "--- local (exit=$RC)"; echo "$OUT" | tail -4 | sed 's/^/    /'
chk "exit 0 y backup en el host" '[ "$RC" = "0" ] && [ -s "$B12" ]'
chk "sin temporales locales propios" '[ -z "$(ls "$WORK" | grep orion_pgcheck_ || true)" ]'
chk "ninguna base restore_check_098_* residual" '[ -z "$(dbs)" ]'

echo; echo "### 13. CONTROL NEGATIVO: el script ANTERIOR (5da5120) en modo contenedor"
git -C "$HERE" show 5da5120:deploy/orion/pg-restore-check.sh > "$WORK/old.sh" 2>/dev/null || true
if [ -s "$WORK/old.sh" ]; then
  RC=0; OUT="$(env PATH="$WORK/shimbin:$PATH" PG_CONTAINER=ctr-db PG_USER=postgres SRC_DB=srcdb PGDATA_DF=/ctr/pgdata DUMP_FILE="$HOSTROOT/backups/old.dump" bash "$WORK/old.sh" 2>&1)" || RC=$?
  echo "--- script anterior (exit=$RC)"; echo "$OUT" | tail -5 | sed 's/^/    /'
  chk "el script anterior FALLA en modo contenedor (ruta host invisible en el contenedor)" '[ "$RC" != "0" ]'
  chk "el fallo es de ruta del host" 'echo "$OUT" | grep -qi "No such file"'
else
  ko "no se pudo obtener el script anterior de git"
fi
chk "backup verificado del ensayo 1 conservado y sin cambios" '[ "$(sha256sum "$B1" | cut -d" " -f1)" = "$SUM1" ]'
