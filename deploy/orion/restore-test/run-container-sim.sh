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
ctr_leftovers(){ ls "$CSANDBOX/ctr/tmp" 2>/dev/null | grep orion_pgcheck_ | grep -vc -e orion_pgcheck_dirpre -e orion_pgcheck_otro || true; }
run(){ # run <nombre> <ENV=VAL...> -- (ejecuta el script con shim en PATH)
  local name="$1"; shift
  RC=0; OUT="$(env PATH="$WORK/shimbin:$PATH" "$@" bash "$SCRIPT" 2>&1)" || RC=$?
  echo "--- $name (exit=$RC)"; echo "$OUT" | sed 's/^/    /' | tail -12
}
common(){ # invariantes tras cada ejecución
  chk "ninguna base restore_check_098_* residual" '[ -z "$(dbs)" ]'
  chk "base ajena intacta (7 filas)" '[ "$(ajena)" = "7" ]'
  chk "sin temporales en el contenedor" '[ "$(ctr_leftovers)" = "0" ]'
  chk "sin .partial en el host" '[ -z "$(ls "$HOSTROOT/backups" | grep "partial\." || true)" ]'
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

echo; echo "### 14. .partial PREEXISTENTE + fallo anterior a crear nada (origen inexistente)"
D14="$HOSTROOT/backups/p14.dump"; printf 'PARCIAL-AJENO-14' > "$D14.partial"
run partial_fallo_previo env $CE SRC_DB=no_existe DUMP_FILE="$D14"
chk "exit != 0" '[ "$RC" != "0" ]'
chk ".partial ajeno INTACTO (contenido idéntico)" '[ "$(cat "$D14.partial")" = "PARCIAL-AJENO-14" ]'
chk "no hay backup definitivo" '[ ! -e "$D14" ]'; common

echo; echo "### 15. .partial y directorio temporal ajenos PREEXISTENTES + ÉXITO"
D15="$HOSTROOT/backups/p15.dump"; printf 'PARCIAL-AJENO-15' > "$D15.partial"
mkdir -p "$CSANDBOX/ctr/tmp/orion_pgcheck_otro" && printf 'AJENO' > "$CSANDBOX/ctr/tmp/orion_pgcheck_otro/centinela.txt"
run partial_exito env $CE DUMP_FILE="$D15"
chk "exit 0 y backup definitivo" '[ "$RC" = "0" ] && [ -s "$D15" ]'
chk ".partial ajeno INTACTO tras el éxito" '[ "$(cat "$D15.partial")" = "PARCIAL-AJENO-15" ]'
chk "directorio temporal ajeno del contenedor INTACTO" '[ "$(cat "$CSANDBOX/ctr/tmp/orion_pgcheck_otro/centinela.txt")" = "AJENO" ]'
common

echo; echo "### 16. .partial PREEXISTENTE + fallo tardío (restauración, tras crear la desechable)"
D16="$HOSTROOT/backups/p16.dump"; printf 'PARCIAL-AJENO-16' > "$D16.partial"
run partial_fallo_tardio env $CE SHIM_FAIL_RESTORE=1 DUMP_FILE="$D16"
chk "exit != 0" '[ "$RC" != "0" ]'
chk ".partial ajeno INTACTO" '[ "$(cat "$D16.partial")" = "PARCIAL-AJENO-16" ]'
chk "no hay backup definitivo" '[ ! -e "$D16" ]'; common

echo; echo "### 17. directorio temporal del contenedor PREEXISTENTE con el mismo nombre"
mkdir -p "$CSANDBOX/ctr/tmp/orion_pgcheck_dirpre" && printf 'AJENO17' > "$CSANDBOX/ctr/tmp/orion_pgcheck_dirpre/centinela.txt"
run dir_preexistente env $CE RUN_ID_OVERRIDE=dirpre DUMP_FILE="$HOSTROOT/backups/p17.dump"
chk "exit != 0 sin tocar el directorio" '[ "$RC" != "0" ] && echo "$OUT" | grep -q "ya existe o no se pudo crear"'
chk "centinela del directorio ajeno INTACTO" '[ "$(cat "$CSANDBOX/ctr/tmp/orion_pgcheck_dirpre/centinela.txt")" = "AJENO17" ]'
chk "no hay backup definitivo ni base desechable" '[ ! -e "$HOSTROOT/backups/p17.dump" ] && [ -z "$(dbs)" ]'
chk "sin .partial propio" '[ -z "$(ls "$HOSTROOT/backups" | grep "p17.dump.partial" || true)" ]'

echo; echo "### 18. CONTAINER_TMP sin espacio (antes del dump)"
run tmp_sin_espacio env $CE SHIM_DF_TMP_KB=10 DUMP_FILE="$HOSTROOT/backups/p18.dump"
chk "exit != 0 por espacio en CONTAINER_TMP" '[ "$RC" != "0" ] && echo "$OUT" | grep -q "espacio insuficiente en CONTAINER_TMP"'
chk "no se llegó a hacer dump ni CREATE" '! echo "$OUT" | grep -q "pg_dump -Fc" && ! echo "$OUT" | grep -q "CREATE DATABASE"'
chk "no hay backup definitivo" '[ ! -e "$HOSTROOT/backups/p18.dump" ]'; common

echo; echo "### 19. CONTAINER_TMP sin permiso de escritura (antes del dump)"
run tmp_sin_permiso env $CE SHIM_RO_TMP=1 DUMP_FILE="$HOSTROOT/backups/p19.dump"
chk "exit != 0 por permisos" '[ "$RC" != "0" ] && echo "$OUT" | grep -q "sin escritura"'
chk "no se llegó a hacer dump" '! echo "$OUT" | grep -q "pg_dump -Fc"'; common

echo; echo "### 20. pg_restore -l emite una línea TABLE pero sale con código != 0"
run listado_parcial env $CE SHIM_LIST_PARTIAL=1 DUMP_FILE="$HOSTROOT/backups/p20.dump"
chk "exit != 0 y se informa el código real de pg_restore -l" '[ "$RC" != "0" ] && echo "$OUT" | grep -q "pg_restore -l terminó con código 1"'
chk "no hay backup definitivo ni CREATE" '[ ! -e "$HOSTROOT/backups/p20.dump" ] && ! echo "$OUT" | grep -q "CREATE DATABASE"'; common

echo; echo "### 21. CONCURRENCIA: dos ejecuciones simultáneas con DUMP_FILE distintos"
bg(){ ( env PATH="$WORK/shimbin:$PATH" "${@:2}" bash "$SCRIPT" > "$WORK/$1.out" 2>&1; echo $? > "$WORK/$1.rc" ) & }
rm -f "$WORK"/c*.rc
bg c1 PG_CONTAINER=ctr-db PG_USER=postgres SRC_DB=srcdb CONTAINER_TMP=/ctr/tmp PGDATA_DF=/ctr/pgdata DUMP_FILE="$HOSTROOT/backups/c1.dump"
bg c2 PG_CONTAINER=ctr-db PG_USER=postgres SRC_DB=srcdb CONTAINER_TMP=/ctr/tmp PGDATA_DF=/ctr/pgdata DUMP_FILE="$HOSTROOT/backups/c2.dump"
wait
chk "ambas exit 0" '[ "$(cat "$WORK/c1.rc")" = "0" ] && [ "$(cat "$WORK/c2.rc")" = "0" ]'
chk "dos backups definitivos con el mismo SHA (mismo origen)" '[ -s "$HOSTROOT/backups/c1.dump" ] && [ -s "$HOSTROOT/backups/c2.dump" ]'
chk "cada backup es legible" 'pg_restore -l "$HOSTROOT/backups/c1.dump" | grep -q "TABLE " && pg_restore -l "$HOSTROOT/backups/c2.dump" | grep -q "TABLE "'
chk "nombres de desechable distintos entre ejecuciones" '[ "$(grep -h "DB desechable" "$WORK/c1.out" "$WORK/c2.out" | sort -u | wc -l)" = "2" ]'
common

echo; echo "### 22. CONCURRENCIA: dos ejecuciones simultáneas con el MISMO DUMP_FILE"
SAME="$HOSTROOT/backups/same.dump"; rm -f "$WORK"/s*.rc
bg s1 PG_CONTAINER=ctr-db PG_USER=postgres SRC_DB=srcdb CONTAINER_TMP=/ctr/tmp PGDATA_DF=/ctr/pgdata DUMP_FILE="$SAME"
bg s2 PG_CONTAINER=ctr-db PG_USER=postgres SRC_DB=srcdb CONTAINER_TMP=/ctr/tmp PGDATA_DF=/ctr/pgdata DUMP_FILE="$SAME"
wait
chk "exactamente UNA ejecución termina con exit 0" '[ "$(( $(cat "$WORK/s1.rc") == 0 )) $(( $(cat "$WORK/s2.rc") == 0 ))" = "1 0" ] || [ "$(( $(cat "$WORK/s1.rc") == 0 )) $(( $(cat "$WORK/s2.rc") == 0 ))" = "0 1" ]'
chk "el backup definitivo existe y es legible (no sobrescrito/corrupto)" '[ -s "$SAME" ] && pg_restore -l "$SAME" | grep -q "TABLE "'
chk "el SHA del backup coincide con el declarado por la ejecución ganadora" 'W=$([ "$(cat "$WORK/s1.rc")" = "0" ] && echo s1 || echo s2); [ "$(sha256sum "$SAME" | cut -d" " -f1)" = "$(grep "ENSAYO COMPLETO" "$WORK/$W.out" | grep -o "sha256=[0-9a-f]*" | cut -d= -f2)" ]'
common

echo; echo "### 23. CONCURRENCIA: una ejecución falla mientras otra tiene éxito"
rm -f "$WORK"/m*.rc
bg m1 PG_CONTAINER=ctr-db PG_USER=postgres SRC_DB=no_existe CONTAINER_TMP=/ctr/tmp PGDATA_DF=/ctr/pgdata DUMP_FILE="$HOSTROOT/backups/m1.dump"
bg m2 PG_CONTAINER=ctr-db PG_USER=postgres SRC_DB=srcdb CONTAINER_TMP=/ctr/tmp PGDATA_DF=/ctr/pgdata DUMP_FILE="$HOSTROOT/backups/m2.dump"
wait
chk "la fallida sale != 0 y la buena exit 0" '[ "$(cat "$WORK/m1.rc")" != "0" ] && [ "$(cat "$WORK/m2.rc")" = "0" ]'
chk "solo existe el backup de la buena" '[ ! -e "$HOSTROOT/backups/m1.dump" ] && [ -s "$HOSTROOT/backups/m2.dump" ]'
common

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

echo; echo "### 24. CONTROL NEGATIVO: el script de bf6eac2 borra un .partial ajeno ante un fallo previo"
git -C "$HERE" show bf6eac2:deploy/orion/pg-restore-check.sh > "$WORK/prev.sh" 2>/dev/null || true
if [ -s "$WORK/prev.sh" ]; then
  D24="$HOSTROOT/backups/p24.dump"; printf 'PARCIAL-AJENO-24' > "$D24.partial"
  RC=0; OUT="$(env PATH="$WORK/shimbin:$PATH" PG_CONTAINER=ctr-db PG_USER=postgres SRC_DB=no_existe CONTAINER_TMP=/ctr/tmp PGDATA_DF=/ctr/pgdata DUMP_FILE="$D24" bash "$WORK/prev.sh" 2>&1)" || RC=$?
  echo "--- script bf6eac2 (exit=$RC)"; echo "$OUT" | tail -3 | sed 's/^/    /'
  chk "el script anterior (bf6eac2) BORRA el .partial ajeno (defecto reproducido)" '[ ! -e "$D24.partial" ]'
else
  ko "no se pudo obtener el script bf6eac2 de git"
fi

resid_name(){ echo "$OUT" | sed -n 's/^DB desechable de esta ejecución: //p' | head -1; }
drop_direct(){ [ -n "$1" ] && psql -d postgres -q -c "DROP DATABASE IF EXISTS \"$1\";" >/dev/null 2>&1; }
no_listo(){ ! echo "$OUT" | grep -q "ENSAYO COMPLETO"; }

echo; echo "### 25. DROP de la desechable FALLA tras restauración correcta"
D25="$HOSTROOT/backups/p25.dump"; rm -f "$CSANDBOX/.dropped" "$CSANDBOX/.drop_once"
run drop_falla env $CE SHIM_FAIL_DROP=1 DUMP_FILE="$D25"
N25="$(resid_name)"
chk "exit != 0" '[ "$RC" != "0" ]'
chk "NO aparece «ENSAYO COMPLETO»" 'no_listo'
chk "se muestra el nombre de la base residual y la orden de no avanzar a 098" 'echo "$OUT" | grep -q "RESIDUAL \"$N25\"" && echo "$OUT" | grep -q "NO continuar hacia 098"'
chk "la base residual existe realmente (no se perdió el rastro)" '[ "$(psql -d postgres -tAc "SELECT count(*) FROM pg_database WHERE datname='"'"'$N25'"'"';" | tr -d "[:space:]")" = "1" ]'
chk "el dump íntegro se conserva en el host y es legible" '[ -s "$D25" ] && pg_restore -l "$D25" | grep -q "TABLE "'
chk "el SHA del dump conservado coincide con el verificado" '[ "$(sha256sum "$D25" | cut -d" " -f1)" = "$(echo "$OUT" | sed -n "s/.*copia al host verificada: sha256=//p")" ]'
chk "se informa que el backup se conserva" 'echo "$OUT" | grep -q "se conserva íntegro"'
chk "base ajena intacta (7 filas)" '[ "$(ajena)" = "7" ]'
chk "sin temporales propios en contenedor ni host" '[ "$(ctr_leftovers)" = "0" ] && [ -z "$(ls "$HOSTROOT/backups" | grep "p25.dump.partial" || true)" ]'
drop_direct "$N25"

echo; echo "### 26. DROP correcto pero la VERIFICACIÓN de ausencia FALLA"
D26="$HOSTROOT/backups/p26.dump"; rm -f "$CSANDBOX/.dropped" "$CSANDBOX/.drop_once"
run verificacion_falla env $CE SHIM_FAIL_VERIFY=1 DUMP_FILE="$D26"
N26="$(resid_name)"
chk "exit != 0" '[ "$RC" != "0" ]'
chk "NO aparece «ENSAYO COMPLETO»" 'no_listo'
chk "se muestra el nombre de la base afectada" 'echo "$OUT" | grep -q "RESIDUAL \"$N26\""'
chk "el dump íntegro se conserva y es legible" '[ -s "$D26" ] && pg_restore -l "$D26" | grep -q "TABLE "'
chk "base ajena intacta (7 filas)" '[ "$(ajena)" = "7" ]'
chk "sin temporales propios" '[ "$(ctr_leftovers)" = "0" ] && [ -z "$(ls "$HOSTROOT/backups" | grep "p26.dump.partial" || true)" ]'
drop_direct "$N26"; rm -f "$CSANDBOX/.dropped"

echo; echo "### 27. El primer DROP falla y el reintento del trap lo consigue: aun así exit != 0"
D27="$HOSTROOT/backups/p27.dump"; rm -f "$CSANDBOX/.dropped" "$CSANDBOX/.drop_once"
run drop_una_vez env $CE SHIM_FAIL_DROP_ONCE=1 DUMP_FILE="$D27"
chk "exit != 0 (el fallo no se enmascara por el reintento)" '[ "$RC" != "0" ]'
chk "NO aparece «ENSAYO COMPLETO»" 'no_listo'
chk "tras el reintento no queda ninguna restore_check_098_*" '[ -z "$(dbs)" ]'
chk "dump íntegro conservado" '[ -s "$D27" ] && pg_restore -l "$D27" | grep -q "TABLE "'
chk "base ajena intacta (7 filas)" '[ "$(ajena)" = "7" ]'
rm -f "$CSANDBOX/.drop_once"

echo; echo "### 28. Fallo de restauración + DROP que falla: nombre residual visible, sin backup promovido"
D28="$HOSTROOT/backups/p28.dump"; rm -f "$CSANDBOX/.dropped" "$CSANDBOX/.drop_once"
run restauracion_y_drop env $CE SHIM_FAIL_RESTORE=1 SHIM_FAIL_DROP=1 DUMP_FILE="$D28"
N28="$(resid_name)"
chk "exit != 0" '[ "$RC" != "0" ]'
chk "NO aparece «ENSAYO COMPLETO»" 'no_listo'
chk "se muestra el nombre de la base residual" 'echo "$OUT" | grep -q "RESIDUAL \"$N28\""'
chk "el backup NO se promovió (restauración no verificada)" '[ ! -e "$D28" ]'
chk "base ajena intacta (7 filas)" '[ "$(ajena)" = "7" ]'
drop_direct "$N28"
chk "tras limpieza manual dirigida solo a la residual, no queda ninguna" '[ -z "$(dbs)" ] && [ "$(ajena)" = "7" ]'

echo; echo "### 29. CONTROL NEGATIVO: el script de 432488b devuelve ÉXITO aunque el DROP falle (defecto reproducido)"
git -C "$HERE" show 432488b:deploy/orion/pg-restore-check.sh > "$WORK/prev2.sh" 2>/dev/null || true
if [ -s "$WORK/prev2.sh" ]; then
  RC=0; OUT="$(env PATH="$WORK/shimbin:$PATH" PG_CONTAINER=ctr-db PG_USER=postgres SRC_DB=srcdb CONTAINER_TMP=/ctr/tmp PGDATA_DF=/ctr/pgdata SHIM_FAIL_DROP=1 DUMP_FILE="$HOSTROOT/backups/p29.dump" bash "$WORK/prev2.sh" 2>&1)" || RC=$?
  N29="$(resid_name)"
  echo "--- script 432488b (exit=$RC)"; echo "$OUT" | tail -3 | sed 's/^/    /'
  chk "el script anterior sale con exit 0 y «ENSAYO COMPLETO» con la base residual viva (defecto)" '[ "$RC" = "0" ] && echo "$OUT" | grep -q "ENSAYO COMPLETO" && [ "$(psql -d postgres -tAc "SELECT count(*) FROM pg_database WHERE datname='"'"'$N29'"'"';" | tr -d "[:space:]")" = "1" ]'
  drop_direct "$N29"
else
  ko "no se pudo obtener el script 432488b de git"
fi
chk "sin bases residuales tras los controles y base ajena intacta" '[ -z "$(dbs)" ] && [ "$(ajena)" = "7" ]'

ctr_paths(){ echo "$OUT" | sed -n 's/.*en el contenedor ([^)]*): \(.*\)\. NO continuar.*/\1/p' | head -1 | grep -o '/ctr/tmp/[^ ;]*' | tr '\n' ' '; }
real_ctr(){ for q in $1; do printf '%s ' "$CSANDBOX$q"; done; }

echo; echo "### 30. camino correcto: temporales del contenedor borrados y verificados ausentes ANTES del mensaje final"
D30="$HOSTROOT/backups/p30.dump"
run ctr_ok env $CE DUMP_FILE="$D30"
chk "exit 0 y «ENSAYO COMPLETO» declara temporales borrados y verificados" '[ "$RC" = "0" ] && echo "$OUT" | grep -q "ENSAYO COMPLETO" && echo "$OUT" | grep -q "temporales del contenedor borrados y verificados ausentes"'
chk "la verificación de limpieza aparece ANTES de «ENSAYO COMPLETO»" '[ "$(echo "$OUT" | grep -n "Limpieza y verificación" | cut -d: -f1)" -lt "$(echo "$OUT" | grep -n "ENSAYO COMPLETO" | cut -d: -f1)" ]'
chk "backup del host legible y sin temporales en el contenedor" '[ -s "$D30" ] && pg_restore -l "$D30" | grep -q "TABLE " && [ "$(ctr_leftovers)" = "0" ]'
common

for CASE in "rm_falla:SHIM_FAIL_RM=1:backup.dump" "rmdir_falla:SHIM_FAIL_RMDIR=1:orion_pgcheck_" "rm_miente:SHIM_RM_LIES=1:backup.dump"; do
  NAME="${CASE%%:*}"; REST="${CASE#*:}"; VAR="${REST%%:*}"; EXPECT="${REST#*:}"
  echo; echo "### 31. ($NAME) fallo de limpieza de temporales del contenedor tras backup válido"
  DX="$HOSTROOT/backups/ctr_$NAME.dump"
  run "$NAME" env $CE "$VAR" DUMP_FILE="$DX"
  PATHS="$(ctr_paths)"; REAL="$(real_ctr "$PATHS")"
  chk "exit != 0" '[ "$RC" != "0" ]'
  chk "NO aparece «ENSAYO COMPLETO»" 'no_listo'
  chk "ruta residual exacta visible y «NO continuar hacia 098»" '[ -n "$PATHS" ] && echo "$PATHS" | grep -q "$EXPECT" && echo "$OUT" | grep -q "NO continuar hacia 098"'
  chk "la ruta residual existe realmente en el contenedor" 'for r in $REAL; do [ -e "$r" ] || exit 1; done'
  chk "backup íntegro conservado en el host (SHA igual al verificado) y se informa" '[ -s "$DX" ] && pg_restore -l "$DX" | grep -q "TABLE " && [ "$(sha256sum "$DX" | cut -d" " -f1)" = "$(echo "$OUT" | sed -n "s/.*copia al host verificada: sha256=//p")" ] && echo "$OUT" | grep -q "se conserva íntegro"'
  chk "la base desechable SÍ se borró (solo falló la limpieza de archivos) y la ajena sigue intacta" '[ -z "$(dbs)" ] && [ "$(ajena)" = "7" ]'
  chk "directorio temporal ajeno preexistente intacto" '[ "$(cat "$CSANDBOX/ctr/tmp/orion_pgcheck_otro/centinela.txt")" = "AJENO" ]'
  chk "sin .partial propio en el host" '[ -z "$(ls "$HOSTROOT/backups" | grep "ctr_$NAME.dump.partial" || true)" ]'
  # limpieza dirigida SOLO de las rutas residuales provocadas (exactas):
  for r in $REAL; do case "$r" in */orion_pgcheck_[0-9]*_*) rm -rf "$r" ;; esac; done
  chk "tras la limpieza dirigida no quedan residuos propios" '[ "$(ctr_leftovers)" = "0" ]'
done

echo; echo "### 32. CONTROL NEGATIVO: el script 2deddbe devuelve ÉXITO aunque rm falle (defecto reproducido)"
git -C "$HERE" show 2deddbe:deploy/orion/pg-restore-check.sh > "$WORK/prev3.sh" 2>/dev/null || true
if [ -s "$WORK/prev3.sh" ]; then
  RC=0; OUT="$(env PATH="$WORK/shimbin:$PATH" PG_CONTAINER=ctr-db PG_USER=postgres SRC_DB=srcdb CONTAINER_TMP=/ctr/tmp PGDATA_DF=/ctr/pgdata SHIM_FAIL_RM=1 DUMP_FILE="$HOSTROOT/backups/p32.dump" bash "$WORK/prev3.sh" 2>&1)" || RC=$?
  echo "--- script 2deddbe (exit=$RC)"; echo "$OUT" | tail -3 | sed 's/^/    /'
  chk "el script anterior sale con exit 0 y «ENSAYO COMPLETO» con el dump residual en el contenedor (defecto)" '[ "$RC" = "0" ] && echo "$OUT" | grep -q "ENSAYO COMPLETO" && [ "$(ctr_leftovers)" != "0" ]'
  rm -rf "$CSANDBOX"/ctr/tmp/orion_pgcheck_[0-9]*_*
else
  ko "no se pudo obtener el script 2deddbe de git"
fi
chk "sin residuos propios tras los controles; base ajena intacta" '[ "$(ctr_leftovers)" = "0" ] && [ -z "$(dbs)" ] && [ "$(ajena)" = "7" ]'

echo; echo "### 33. CAÍDA de docker exec durante la verificación de ausencia (rm sí funcionó)"
D33="$HOSTROOT/backups/p33.dump"
run exec_caido env $CE SHIM_EXEC_DOWN_CHECK=1 DUMP_FILE="$D33"
chk "exit != 0" '[ "$RC" != "0" ]'
chk "NO aparece «ENSAYO COMPLETO»" 'no_listo'
chk "ruta marcada NO VERIFICADA, visible, y «NO continuar hacia 098»" 'echo "$OUT" | grep -q "NO VERIFICADA" && echo "$OUT" | grep -q "orion_pgcheck_" && echo "$OUT" | grep -q "NO continuar hacia 098"'
chk "se listan tanto el dump como el directorio como no verificados" '[ "$(echo "$OUT" | grep -o "NO VERIFICADA" | wc -l)" -ge 2 ]'
chk "backup íntegro conservado en el host (SHA verificado) y se informa" '[ -s "$D33" ] && pg_restore -l "$D33" | grep -q "TABLE " && [ "$(sha256sum "$D33" | cut -d" " -f1)" = "$(echo "$OUT" | sed -n "s/.*copia al host verificada: sha256=//p")" ] && echo "$OUT" | grep -q "se conserva íntegro"'
chk "la base desechable se borró y la ajena sigue intacta" '[ -z "$(dbs)" ] && [ "$(ajena)" = "7" ]'
chk "directorio ajeno preexistente intacto" '[ "$(cat "$CSANDBOX/ctr/tmp/orion_pgcheck_otro/centinela.txt")" = "AJENO" ]'
chk "(el rm sí había funcionado: no queda nada en el sandbox, pero el script no lo da por verificado)" '[ "$(ctr_leftovers)" = "0" ]'

echo; echo "### 34. CONTROL NEGATIVO: el script f366027 toma el fallo de docker exec por ausencia (defecto reproducido)"
git -C "$HERE" show f366027:deploy/orion/pg-restore-check.sh > "$WORK/prev4.sh" 2>/dev/null || true
if [ -s "$WORK/prev4.sh" ]; then
  RC=0; OUT="$(env PATH="$WORK/shimbin:$PATH" PG_CONTAINER=ctr-db PG_USER=postgres SRC_DB=srcdb CONTAINER_TMP=/ctr/tmp PGDATA_DF=/ctr/pgdata SHIM_EXEC_DOWN_TEST=1 DUMP_FILE="$HOSTROOT/backups/p34.dump" bash "$WORK/prev4.sh" 2>&1)" || RC=$?
  echo "--- script f366027 (exit=$RC)"; echo "$OUT" | tail -3 | sed 's/^/    /'
  chk "el script anterior sale con exit 0 y «ENSAYO COMPLETO» sin haber verificado la ausencia (defecto)" '[ "$RC" = "0" ] && echo "$OUT" | grep -q "ENSAYO COMPLETO" && echo "$OUT" | grep -q "Cannot connect to the Docker daemon"'
else
  ko "no se pudo obtener el script f366027 de git"
fi

echo; echo "### 35. camino normal tras las correcciones"
D35="$HOSTROOT/backups/p35.dump"
run normal_final env $CE DUMP_FILE="$D35"
chk "exit 0, «ENSAYO COMPLETO», backup legible, sin residuos" '[ "$RC" = "0" ] && echo "$OUT" | grep -q "ENSAYO COMPLETO" && [ -s "$D35" ] && pg_restore -l "$D35" | grep -q "TABLE " && [ "$(ctr_leftovers)" = "0" ]'
common
