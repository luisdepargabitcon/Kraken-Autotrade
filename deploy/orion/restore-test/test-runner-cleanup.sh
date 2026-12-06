#!/usr/bin/env bash
# Prueba de la limpieza verificada del runner con un «docker» simulado y con estado.
# No ejecuta Docker real. Uso: bash test-runner-cleanup.sh   (exit 0 = todo OK)
HERE="$(cd "$(dirname "$0")" && pwd)"
. "$HERE/runner-cleanup.lib.sh"
PASS=0; FAIL=0
chk(){ if eval "$2"; then PASS=$((PASS+1)); echo "  PASS: $1"; else FAIL=$((FAIL+1)); echo "  FAIL: $1"; fi; }
S="$(mktemp -d)"; trap 'rm -rf "$S"' EXIT
seed(){ rm -f "$S"/*; echo "c1 c2" | tr ' ' '\n' > "$S/c"; echo v1 > "$S/v"; echo n1 > "$S/n"; printf 'i1\ni2\n' > "$S/i"; : > "$S/lists"; }
kind_of(){ case "$1" in ps) echo c;; volume) echo v;; network) echo n;; image) echo i;; esac; }
# FAKE_MODE: ok | all125 | down125 | rmfail | rm0_noop | listfail_after
rt_docker(){
  [ "$FAKE_MODE" = "all125" ] && return 125
  local k
  case "$1" in
    ps) k=c;; volume) k=v; [ "$2" = ls ] || { rmop "$k" "${@:3}"; return $?; };; network) k=n; [ "$2" = ls ] || { rmop "$k" "${@:3}"; return $?; };;
    image) k=i; [ "$2" = ls ] || { rmop "$k" "${@:3}"; return $?; };; rm) rmop c "${@:2}"; return $?;;
  esac
  echo x >> "$S/lists"
  if [ "$FAKE_MODE" = "listfail_after" ] && [ -f "$S/removed" ]; then return 125; fi
  cat "$S/$k" 2>/dev/null; return 0
}
rmop(){ # $1=kind; resto: args con el ID al final
  local k="$1"; shift; local id="${!#}"
  [ "$FAKE_MODE" = "rmfail" ] && return 1
  [ "$FAKE_MODE" = "rm0_noop" ] && return 0
  grep -vx "$id" "$S/$k" > "$S/$k.t"; mv "$S/$k.t" "$S/$k"; touch "$S/removed"; return 0
}
rt_down(){ [ "$FAKE_MODE" = "down125" ] && { echo "daemon caído"; return 125; }; return 0; }
run(){ seed; FAKE_MODE="$1"; OUTC="$(rt_cleanup orionrtTEST 2>&1)"; RCC=$?; }

echo "== camino correcto"; run ok
chk "exit 0 y 'limpieza verificada'" '[ "$RCC" = 0 ] && echo "$OUTC" | grep -q "^limpieza verificada"'
chk "no quedan recursos del proyecto" '[ ! -s "$S/c" ] && [ ! -s "$S/v" ] && [ ! -s "$S/n" ] && [ ! -s "$S/i" ]'
echo "== Docker caído en todas las operaciones (el defecto reproducido: antes daba exit 0)"; run all125
chk "exit != 0" '[ "$RCC" != 0 ]'
chk "NO imprime 'limpieza verificada'" '! echo "$OUTC" | grep -q "^limpieza verificada"'
chk "el código de error registrado es el real (125, no 0)" 'echo "$OUTC" | grep -q "ERROR(125)" && ! echo "$OUTC" | grep -q "ERROR(0)"'
chk "informa NO VERIFICADO y la etiqueta para recuperar" 'echo "$OUTC" | grep -q "NO_VERIFICADO" && echo "$OUTC" | grep -q "com.orion.rt=orionrtTEST"'
chk "no inventa ceros (no 'contenedores=0')" '! echo "$OUTC" | grep -q "contenedores=0"'
echo "== compose down falla pero borrado por ID funciona"; run down125
chk "exit != 0 aunque no queden residuos" '[ "$RCC" != 0 ] && ! echo "$OUTC" | grep -q "^limpieza verificada" && [ ! -s "$S/c" ]'
echo "== borrado falla (exit 1)"; run rmfail
chk "exit != 0, residuales con sus IDs, recursos siguen" '[ "$RCC" != 0 ] && echo "$OUTC" | grep -q "contenedores:c1,c2" && [ -s "$S/c" ]'
echo "== rm sale 0 pero el recurso sigue (engañoso)"; run rm0_noop
chk "exit != 0 y residuales visibles" '[ "$RCC" != 0 ] && echo "$OUTC" | grep -q "contenedores:c1,c2" && ! echo "$OUTC" | grep -q "^limpieza verificada"'
echo "== la consulta final de verificación falla tras borrar bien"; run listfail_after
chk "exit != 0: ausencia no verificada" '[ "$RCC" != 0 ] && echo "$OUTC" | grep -q "NO_VERIFICADO" && ! echo "$OUTC" | grep -q "^limpieza verificada"'
echo; echo "RESULTADO test-runner-cleanup: pass=$PASS fail=$FAIL skip=0"; [ "$FAIL" = 0 ]
