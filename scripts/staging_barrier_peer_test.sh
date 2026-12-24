#!/bin/bash
# staging_barrier_peer_test.sh — Prueba focal de barreras PARES por interfaz
# (orden 8013600848 §E2). Demuestra que dos barreras en dos bridges distintos
# pueden aplicarse/verificarse a la vez (v4+v6) sin interferirse, que los
# tamper previstos NO son ignorables por el verify, y que apply/verify/remove
# de una no altera la cadena de la otra.
#
#   sudo -E bash scripts/staging_barrier_peer_test.sh
#
# Salida: PEER_TEST_PASS|FAIL <caso> por caso; exit !=0 si alguno falla.
# Limpia SIEMPRE bridges/cadenas/reglas de prueba (trap EXIT).
set -u

BARRIER="scripts/staging_barrier_apply.sh"
BR_A="br-peera"; BR_B="br-peerb"
CHA="NEXA-PEER-A-EGRESS"; CHB="NEXA-PEER-B-EGRESS"; CHT="NEXA-OTRA-EGRESS"
PG_A="172.30.91.2"; PG_B="172.30.92.2"
FAILS=0

[ "$(id -u)" = "0" ] || { echo "requiere root (sudo -E bash $0)"; exit 1; }
[ -f "$BARRIER" ] || { echo "ejecutar desde la raíz del repo (no encuentro $BARRIER)"; exit 1; }
for b in iptables ip6tables ip sha256sum; do
  command -v "$b" >/dev/null || { echo "falta binario: $b"; exit 1; }
done

EVDIR=$(mktemp -d)
EV_A="$EVDIR/evA.json"; EV_B="$EVDIR/evB.json"; CT_EMPTY="$EVDIR/ct_empty.txt"
: > "$CT_EMPTY" # conntrack snapshot vacío → determinista (sin tráfico real en los bridges)

run_a() { NEXA_BARRIER_CHAIN=$CHA NEXA_BARRIER_CONNTRACK_SNAPSHOT=$CT_EMPTY bash "$BARRIER" "$1" "$BR_A" ${2:+$PG_A 5432 "$EV_A"}; }
run_b() { NEXA_BARRIER_CHAIN=$CHB NEXA_BARRIER_CONNTRACK_SNAPSHOT=$CT_EMPTY bash "$BARRIER" "$1" "$BR_B" ${2:+$PG_B 5432 "$EV_B"}; }
verify_a() { run_a verify x >/dev/null 2>&1; }
verify_b() { run_b verify x >/dev/null 2>&1; }

result() { # $1=0 pass | $2=caso
  if [ "$1" = "0" ]; then echo "PEER_TEST_PASS $2"; else echo "PEER_TEST_FAIL $2"; FAILS=$((FAILS+1)); fi
}

TAMPERED4=(); TAMPERED6=()
ins4() { iptables  -I "$1" 1 "${@:2}"; TAMPERED4+=("iptables -D $1 ${*:2}"); }
ins6() { ip6tables -I "$1" 1 "${@:2}"; TAMPERED6+=("ip6tables -D $1 ${*:2}"); }

cleanup() {
  set +e
  for c in "${TAMPERED4[@]:-}"; do [ -n "$c" ] && eval "$c" 2>/dev/null; done
  for c in "${TAMPERED6[@]:-}"; do [ -n "$c" ] && eval "$c" 2>/dev/null; done
  run_a remove x >/dev/null 2>&1
  run_b remove x >/dev/null 2>&1
  for t in "$CHT" "$CHT"6; do
    iptables  -F "$t" 2>/dev/null; iptables  -X "$t" 2>/dev/null
    ip6tables -F "$t" 2>/dev/null; ip6tables -X "$t" 2>/dev/null
  done
  ip link del "$BR_A" 2>/dev/null; ip link del "$BR_B" 2>/dev/null
  rm -rf "$EVDIR"
}
trap cleanup EXIT

# --- topología: dos bridges simulados, cada uno con su subred y su "PG" -----
ip link add "$BR_A" type bridge && ip addr add 172.30.91.1/24 dev "$BR_A" && ip link set "$BR_A" up \
  || { echo "PEER_TEST_FAIL topology_A"; exit 1; }
ip link add "$BR_B" type bridge && ip addr add 172.30.92.1/24 dev "$BR_B" && ip link set "$BR_B" up \
  || { echo "PEER_TEST_FAIL topology_B"; exit 1; }
# Cadena para los tampers (objetivo NEXA válido pero ajeno a A/B).
iptables  -N "$CHT"; ip6tables -N "${CHT}6"

# --- Caso 1: dos barreras pares aplicadas y verificadas a la vez (v4+v6) ----
run_a apply x >/dev/null 2>&1; A_APP=$?
run_b apply x >/dev/null 2>&1; B_APP=$?
[ "$A_APP" = 0 ] && [ "$B_APP" = 0 ]; result $? "peer_apply_A_B"
verify_a; VA=$?; verify_b; VB=$?
[ "$VA" = 0 ] && [ "$VB" = 0 ]; result $? "peer_coexist_verify_v4v6"

# --- Caso 2: tampers NO ignorables → verify A DEBE fallar; tras limpiar pasa -
tamper_expect_fail() { # $1=caso ; resto: regla tras 'iptables -I DOCKER-USER 1'
  local caso=$1; shift
  ins4 DOCKER-USER "$@"
  verify_a; local rc=$?
  eval "${TAMPERED4[$((${#TAMPERED4[@]}-1))]}" 2>/dev/null; unset 'TAMPERED4[$((${#TAMPERED4[@]}-1))]'
  [ "$rc" != 0 ] || { result 1 "$caso"; return; }
  verify_a; result $? "${caso}_recovered"
}
tamper_expect_fail6() { # $1=caso ; $2=cadena ; resto: regla tras '-I <cadena> 1'
  local caso=$1 cad=$2; shift 2
  ins6 "$cad" "$@"
  verify_a; local rc=$?
  eval "${TAMPERED6[$((${#TAMPERED6[@]}-1))]}" 2>/dev/null; unset 'TAMPERED6[$((${#TAMPERED6[@]}-1))]'
  [ "$rc" != 0 ] || { result 1 "$caso"; return; }
  verify_a; result $? "${caso}_recovered"
}

tamper_expect_fail "same_iface_nexa_jump" -i "$BR_A" -j "$CHT"
tamper_expect_fail "generic_nexa_jump"              -j "$CHT"
tamper_expect_fail "peer_iface_accept_jump"  -i "$BR_B" -j ACCEPT
tamper_expect_fail "peer_iface_return_jump"  -i "$BR_B" -j RETURN
tamper_expect_fail6 "v6_forward_peer_accept" FORWARD -i "$BR_B" -j ACCEPT
tamper_expect_fail6 "v6_input_same_iface_nexa" INPUT -i "$BR_A" -j "${CHT}6"

# --- Caso 3: aislamiento — apply/remove de A no altera la cadena de B -------
h4_before=$(iptables  -S "$CHB"   | sha256sum | cut -d' ' -f1)
h6_before=$(ip6tables -S "${CHB}6" | sha256sum | cut -d' ' -f1)
run_a remove x >/dev/null 2>&1; REM=$?
h4_after=$(iptables  -S "$CHB"   | sha256sum | cut -d' ' -f1)
h6_after=$(ip6tables -S "${CHB}6" | sha256sum | cut -d' ' -f1)
[ "$REM" = 0 ] && [ "$h4_before" = "$h4_after" ] && [ "$h6_before" = "$h6_after" ]
result $? "remove_A_does_not_touch_B"
verify_b; result $? "B_still_verifies_after_remove_A"
run_a apply x >/dev/null 2>&1; result $? "reapply_A"
verify_a; VA=$?; verify_b; VB=$?
[ "$VA" = 0 ] && [ "$VB" = 0 ]; result $? "peer_coexist_verify_after_reapply"

echo "PEER_TEST_SUMMARY fails=$FAILS"
[ "$FAILS" = 0 ]
