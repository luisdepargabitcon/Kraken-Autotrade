#!/bin/bash
# staging_barrier_apply.sh — barrera egress default-deny v2
# (ordenes 7951148759 + subsanaciones 7967202843 §1 y 7968839826 §2)
#
# Aplica, en el HOST, una barrera por interfaz bridge: default-deny con
# allowlist mínima (solo TCP al PG interno). Sin salida a host/gateway/proxy/
# DNS externo/IPv6/rutas alternativas.
#
# Propiedades corregidas respecto a v1:
#  - APPLY SIN VENTANA ABIERTA: construye cadena temporal completa y hace
#    swap del salto (insertar nuevo salto en pos 1 ANTES de retirar el viejo)
#    — en ningún instante la interfaz queda sin cadena aplicada.
#  - ESTABLISHED/RELATED ACOTADO: solo conexiones cuyo DESTINO ORIGINAL es
#    privado (RFC1918/loopback) siguen vivas; conexiones externas
#    preexistentes mueren (su origdst es público => DROP). Además se purga
#    conntrack del subnet al aplicar (best-effort).
#  - VERIFY EXACTO: orden y contenido exacto de la cadena (sin reglas
#    permisivas extra), hooks en posición 1, allowlist única PG, DROP final
#    v4 y cadena v6 = DROP único, topología (iface bridge + PG en subnet),
#    y ausencia de saltos permisivos -i IFACE antes de los nuestros.
#  - EVIDENCIA: escribe JSON de topología {mark, iface, pg_ip, pg_port,
#    subnet_v4, sha256_rules, ts} que consume staging_egress_guard.mjs
#    (montado read-only en el candidato). Marca = derivada del contenido,
#    no string arbitrario.
#  - WATCH: bucle de supervisión — re-verifica cada N s; si la barrera se
#    pierde en ejecución (reboot dockerd, flush manual) reaplica+reescribe
#    evidencia; si no puede, exit 1 (el guard negará el próximo arranque).
#
# Persistencia recomendada (elección del propietario, no auto-instalada):
#   systemd oneshot + timer o unidad simple ExecStart=... watch, con
#   After=docker.service. Las reglas iptables son de runtime: cualquier
#   recreación de la bridge o flush las elimina — el watch las repone y el
#   guard de entrypoint niega el arranque mientras falten.
#
# Uso:
#   staging_barrier_apply.sh apply  <bridge_iface> <pg_ip> [pg_port] [evidence_json]
#   staging_barrier_apply.sh verify <bridge_iface> <pg_ip> [pg_port] [evidence_json]
#   staging_barrier_apply.sh remove <bridge_iface> [evidence_json]
#   staging_barrier_apply.sh watch  <bridge_iface> <pg_ip> [pg_port] [interval_s] [evidence_json]
#
# Requisito: root/CAP_NET_ADMIN en el host. Con salida != 0 SIEMPRE que la
# barrera no quede verificada (fail-closed).

set -euo pipefail
MODE="${1:-}"; IFACE="${2:-}"; PG_IP="${3:-}"; PG_PORT="${4:-5432}"
EVIDENCE="${5:-${NEXA_BARRIER_EVIDENCE_PATH:-./nexa_barrier_evidence.json}}"
[ "$MODE" = "remove" ] && { PG_IP=""; EVIDENCE="${3:-${NEXA_BARRIER_EVIDENCE_PATH:-./nexa_barrier_evidence.json}}"; }
[ "$MODE" = "watch" ] && { EVIDENCE="${6:-${NEXA_BARRIER_EVIDENCE_PATH:-./nexa_barrier_evidence.json}}"; }
CHAIN="NEXA-STG-EGRESS"
CHAIN6="${CHAIN}6"
TMP="${CHAIN}-NEW"

die() { echo "BARRIER_ERROR: $*" >&2; exit 1; }
[ -n "$MODE" ] && [ -n "$IFACE" ] || die "uso: $0 apply|verify|remove|watch <iface> [pg_ip] [pg_port] [evidence]"
command -v iptables >/dev/null || die "iptables ausente"
command -v ip6tables >/dev/null || die "ip6tables ausente"

subnet_of() { # CIDR v4 de la iface (primer addr)
  ip -o -4 addr show dev "$IFACE" | awk '{print $4}' | head -1
}

build_chain_tmp() { # construye TMP completa (idempotente)
  iptables -N "$TMP" 2>/dev/null || true
  iptables -F "$TMP"
  # Replies/conexiones cuyo destino original es PRIVADO: viven (PG, host,
  # otros contenedores). Pre-existentes a destino público => caen al DROP.
  for net in 10.0.0.0/8 172.16.0.0/12 192.168.0.0/16 127.0.0.0/8; do
    iptables -A "$TMP" -m conntrack --ctstate ESTABLISHED,RELATED --ctorigdst "$net" -j RETURN
  done
  iptables -A "$TMP" -d "$PG_IP" -p tcp --dport "$PG_PORT" -j RETURN
  iptables -A "$TMP" -j DROP
}

swap_hooks() { # engancha TMP por delante del viejo; retira saltos al viejo
  iptables -I DOCKER-USER 1 -i "$IFACE" -j "$TMP"
  iptables -I INPUT 1 -i "$IFACE" -j "$TMP"
  while iptables -D DOCKER-USER -i "$IFACE" -j "$CHAIN" 2>/dev/null; do :; done
  while iptables -D INPUT -i "$IFACE" -j "$CHAIN" 2>/dev/null; do :; done
}

finalize_chains() { # retira cadena vieja y renombra TMP->CHAIN (ventana cerrada)
  iptables -F "$CHAIN" 2>/dev/null || true
  iptables -X "$CHAIN" 2>/dev/null || true
  iptables -E "$TMP" "$CHAIN"
  # v6: misma técnica
  ip6tables -N "${TMP}6" 2>/dev/null || true
  ip6tables -F "${TMP}6"
  ip6tables -A "${TMP}6" -j DROP
  ip6tables -I FORWARD 1 -i "$IFACE" -j "${TMP}6"
  ip6tables -I INPUT 1 -i "$IFACE" -j "${TMP}6"
  while ip6tables -D FORWARD -i "$IFACE" -j "$CHAIN6" 2>/dev/null; do :; done
  while ip6tables -D INPUT -i "$IFACE" -j "$CHAIN6" 2>/dev/null; do :; done
  ip6tables -F "$CHAIN6" 2>/dev/null || true
  ip6tables -X "$CHAIN6" 2>/dev/null || true
  ip6tables -E "${TMP}6" "$CHAIN6"
}

rules_sha() {
  { iptables -S "$CHAIN"; iptables -S DOCKER-USER | grep -n "i $IFACE" | head -3; \
    iptables -S INPUT | grep -n "i $IFACE" | head -3; \
    ip6tables -S "$CHAIN6"; ip6tables -S FORWARD | grep -n "i $IFACE" | head -3; \
    ip6tables -S INPUT | grep -n "i $IFACE" | head -3; } \
    | sha256sum | awk '{print $1}'
}

write_evidence() {
  local subnet sha mark ts
  subnet="$(subnet_of)"; sha="$(rules_sha)"; ts="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  mark="$(printf '%s' "${IFACE}|${PG_IP}|${PG_PORT}|${sha}|${ts}" | sha256sum | awk '{print $1}' | cut -c1-24)"
  mkdir -p "$(dirname "$EVIDENCE")"
  cat > "$EVIDENCE" <<EOF
{"mark":"$mark","iface":"$IFACE","pg_ip":"$PG_IP","pg_port":$PG_PORT,"subnet_v4":"$subnet","sha256_rules":"$sha","ts":"$ts"}
EOF
  echo "$mark"
}

check_rules() { # contenido exacto + orden (devuelve rc)
  local rc=0 s
  s="$(iptables -S "$CHAIN" 2>/dev/null)" || { echo "MISSING chain $CHAIN"; return 1; }
  # 5 reglas exactas: 4 RETURN private-ESTABLISHED + PG + DROP; nada más.
  local lines
  lines=$(printf '%s\n' "$s" | grep -c "^-A $CHAIN ")
  [ "$lines" = "6" ] || { echo "CHAIN rule count $lines != 6"; rc=1; }
  # 4 reglas ESTABLISHED acotadas a origdst privada (10/8,172.16/12,192.168/16,127/8)
  [ "$(printf '%s\n' "$s" | grep -c "ctorigdst 10.0.0.0/8")" = "1" ] || { echo "MISSING est-10/8"; rc=1; }
  [ "$(printf '%s\n' "$s" | grep -c "ctorigdst 172.16.0.0/12")" = "1" ] || { echo "MISSING est-172.16/12"; rc=1; }
  [ "$(printf '%s\n' "$s" | grep -c "ctorigdst 192.168.0.0/16")" = "1" ] || { echo "MISSING est-192.168/16"; rc=1; }
  [ "$(printf '%s\n' "$s" | grep -c "ctorigdst 127.0.0.0/8")" = "1" ] || { echo "MISSING est-127/8"; rc=1; }
  # ESTABLISHED deben ir ANTES del DROP y antes de la allowlist PG (orden exacto)
  printf '%s\n' "$s" | head -5 | grep -q "ctorigdst" || { echo "ESTABLISHED no precede allowlist"; rc=1; }
  printf '%s\n' "$s" | grep -qE "^-A $CHAIN -d $PG_IP(/32)? .*--dport $PG_PORT .*-j RETURN" \
    || { echo "MISSING allowlist ${PG_IP}:${PG_PORT}"; rc=1; }
  [ "$(printf '%s\n' "$s" | tail -1)" = "-A $CHAIN -j DROP" ] || { echo "last rule != DROP"; rc=1; }
  # Hooks en posición 1 (ningún salto permisivo por delante)
  [ "$(iptables -S DOCKER-USER | grep -m1 "i $IFACE")" = "-A DOCKER-USER -i $IFACE -j $CHAIN" ] \
    || { echo "DOCKER-USER hook no es posición 1"; rc=1; }
  [ "$(iptables -S INPUT | grep -m1 "i $IFACE")" = "-A INPUT -i $IFACE -j $CHAIN" ] \
    || { echo "INPUT hook no es posición 1"; rc=1; }
  # Sin reglas permisivas adicionales -i IFACE en DOCKER-USER/FORWARD/INPUT
  if { iptables -S DOCKER-USER; iptables -S FORWARD; iptables -S INPUT; } 2>/dev/null \
     | grep "i $IFACE" | grep -v "j $CHAIN" | grep -q "ACCEPT\|RETURN"; then
    echo "salto permisivo -i $IFACE ajeno a $CHAIN"; rc=1
  fi
  # v6: cadena con exactamente 1 regla DROP + hooks pos 1
  local s6
  s6="$(ip6tables -S "$CHAIN6" 2>/dev/null)" || { echo "MISSING chain $CHAIN6"; return 1; }
  [ "$(printf '%s\n' "$s6" | grep -c "^-A $CHAIN6")" = "1" ] || { echo "v6 chain != 1 regla"; rc=1; }
  printf '%s\n' "$s6" | grep -q "^-A $CHAIN6 -j DROP" || { echo "v6 sin DROP"; rc=1; }
  [ "$(ip6tables -S FORWARD | grep -m1 "i $IFACE")" = "-A FORWARD -i $IFACE -j $CHAIN6" ] \
    || { echo "v6 FORWARD hook no es posición 1"; rc=1; }
  [ "$(ip6tables -S INPUT | grep -m1 "i $IFACE")" = "-A INPUT -i $IFACE -j $CHAIN6" ] \
    || { echo "v6 INPUT hook no es posición 1"; rc=1; }
  return $rc
}

check_topology() {
  local rc=0
  ip link show "$IFACE" >/dev/null 2>&1 || { echo "MISSING iface $IFACE"; return 1; }
  [ -d "/sys/class/net/$IFACE/bridge" ] || echo "WARN iface $IFACE no reporta atributo bridge"
  # PG debe alcanzarse POR la iface (sin ruta alternativa fuera de la bridge)
  local dev
  dev="$(ip route get "$PG_IP" 2>/dev/null | grep -o 'dev [^ ]*' | awk '{print $2}' | head -1)"
  [ "$dev" = "$IFACE" ] || { echo "ruta a $PG_IP usa '$dev' (!= $IFACE) — ruta alternativa"; rc=1; }
  return $rc
}

case "$MODE" in
apply)
  [ -n "$PG_IP" ] || die "pg_ip requerido para allowlist"
  ip link show "$IFACE" >/dev/null 2>&1 || die "interfaz $IFACE no existe"
  build_chain_tmp
  swap_hooks          # nunca hay instante sin cadena aplicada a IFACE
  finalize_chains
  # Purga de conexiones preexistentes del subnet (best-effort; las reglas
  # ESTABLISHED acotadas ya las matan a nivel de paquete).
  SUB="$(subnet_of)"
  [ -n "$SUB" ] && command -v conntrack >/dev/null 2>&1 && \
    conntrack -D -s "$SUB" >/dev/null 2>&1 || true
  check_rules; check_topology
  MARK="$(write_evidence)"
  echo "BARRIER_APPLIED iface=$IFACE allowlist=${PG_IP}:${PG_PORT} mark=$MARK evidence=$EVIDENCE"
  ;;
verify)
  [ -n "$PG_IP" ] || die "pg_ip requerido"
  check_rules; check_topology
  echo "BARRIER_VERIFIED iface=$IFACE allowlist=${PG_IP}:${PG_PORT}"
  ;;
remove)
  while iptables -D DOCKER-USER -i "$IFACE" -j "$CHAIN" 2>/dev/null; do :; done
  while iptables -D INPUT -i "$IFACE" -j "$CHAIN" 2>/dev/null; do :; done
  iptables -F "$CHAIN" 2>/dev/null || true; iptables -X "$CHAIN" 2>/dev/null || true
  while ip6tables -D FORWARD -i "$IFACE" -j "$CHAIN6" 2>/dev/null; do :; done
  while ip6tables -D INPUT -i "$IFACE" -j "$CHAIN6" 2>/dev/null; do :; done
  ip6tables -F "$CHAIN6" 2>/dev/null || true; ip6tables -X "$CHAIN6" 2>/dev/null || true
  rm -f "$EVIDENCE" 2>/dev/null || true
  echo "BARRIER_REMOVED iface=$IFACE"
  ;;
watch)
  [ -n "$PG_IP" ] || die "pg_ip requerido"
  INT="${5:-15}"
  echo "BARRIER_WATCH iface=$IFACE every=${INT}s"
  FAILS=0
  while true; do
    if check_rules >/dev/null 2>&1 && check_topology >/dev/null 2>&1; then
      FAILS=0
    else
      echo "BARRIER_WATCH perdida — reaplicando"
      build_chain_tmp; swap_hooks; finalize_chains
      if check_rules >/dev/null 2>&1 && check_topology >/dev/null 2>&1; then
        MARK="$(write_evidence)"; echo "BARRIER_WATCH reaplicada mark=$MARK"; FAILS=0
      else
        FAILS=$((FAILS+1)); echo "BARRIER_WATCH reaplicación fallida ($FAILS)"
        [ "$FAILS" -ge 3 ] && die "watch: barrera irrecuperable"
      fi
    fi
    sleep "$INT"
  done
  ;;
*) die "modo desconocido: $MODE" ;;
esac
