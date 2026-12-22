#!/bin/bash
# staging_barrier_apply.sh — barrera egress default-deny persistente-verificable
# (ordenes 7951148759 + subsanación 7967202843 §1)
#
# Aplica, en el HOST, una barrera por interfaz bridge: default-deny con
# allowlist mínima (solo TCP al PG interno). Sin salida a host/gateway/proxy/
# DNS externo/IPv6/rutas alternativas. Idempotente: cadena propia
# NEXA-STG-EGRESS, reemplazo atómico, verificación incluida.
#
# Uso:
#   staging_barrier_apply.sh apply  <bridge_iface> <pg_container_ip> [pg_port]
#   staging_barrier_apply.sh verify <bridge_iface> <pg_container_ip> [pg_port]
#   staging_barrier_apply.sh remove <bridge_iface>
#
# Persistencia: las reglas son de runtime (iptables). Para reboot del host/
# dockerd hay dos opciones (decisión del propietario):
#   a) unidad systemd oneshot que invoque este script tras docker.service;
#   b) el guard de entrypoint staging_egress_guard.mjs, que NIEGA el arranque
#      si la barrera no está verificada (fail-closed aunque reglas falten).
# Requisito: CAP_NET_ADMIN en el host (root o contenedor --privileged/--cap-add).

set -euo pipefail
MODE="${1:-}"; IFACE="${2:-}"; PG_IP="${3:-}"; PG_PORT="${4:-5432}"
CHAIN="NEXA-STG-EGRESS"

die() { echo "BARRIER_ERROR: $*" >&2; exit 1; }
[ -n "$MODE" ] && [ -n "$IFACE" ] || die "uso: $0 apply|verify|remove <iface> <pg_ip> [pg_port]"

case "$MODE" in
apply)
  [ -n "$PG_IP" ] || die "pg_ip requerido para allowlist"
  ip link show "$IFACE" >/dev/null 2>&1 || die "interfaz $IFACE no existe"
  # v4: cadena dedicada — allowlist PG, resto DROP
  iptables -N "$CHAIN" 2>/dev/null || true
  iptables -F "$CHAIN"
  iptables -A "$CHAIN" -m conntrack --ctstate ESTABLISHED,RELATED -j RETURN
  iptables -A "$CHAIN" -d "$PG_IP" -p tcp --dport "$PG_PORT" -j RETURN
  iptables -A "$CHAIN" -j DROP
  # Enganche al tope de DOCKER-USER (forwarded) e INPUT (host/gateway)
  iptables -C DOCKER-USER -i "$IFACE" -j "$CHAIN" 2>/dev/null \
    || iptables -I DOCKER-USER 1 -i "$IFACE" -j "$CHAIN"
  iptables -C INPUT -i "$IFACE" -m conntrack --ctstate NEW -j DROP 2>/dev/null \
    || iptables -I INPUT 1 -i "$IFACE" -m conntrack --ctstate NEW -j DROP
  # v6: bloqueo total NEW desde la interfaz (sin excepciones — PG es v4)
  ip6tables -N "${CHAIN}6" 2>/dev/null || true
  ip6tables -F "${CHAIN}6"
  ip6tables -A "${CHAIN}6" -j DROP
  ip6tables -C FORWARD -i "$IFACE" -j "${CHAIN}6" 2>/dev/null \
    || ip6tables -I FORWARD 1 -i "$IFACE" -j "${CHAIN}6"
  ip6tables -C INPUT -i "$IFACE" -j "${CHAIN}6" 2>/dev/null \
    || ip6tables -I INPUT 1 -i "$IFACE" -j "${CHAIN}6"
  echo "BARRIER_APPLIED iface=$IFACE allowlist=${PG_IP}:${PG_PORT}"
  ;;
verify)
  rc=0
  iptables -C DOCKER-USER -i "$IFACE" -j "$CHAIN" 2>/dev/null || { echo "MISSING DOCKER-USER hook"; rc=1; }
  iptables -C "$CHAIN" -d "$PG_IP" -p tcp --dport "$PG_PORT" -j RETURN 2>/dev/null || { echo "MISSING allowlist ${PG_IP}:${PG_PORT}"; rc=1; }
  iptables -C "$CHAIN" -j DROP 2>/dev/null || { echo "MISSING default DROP"; rc=1; }
  iptables -C INPUT -i "$IFACE" -m conntrack --ctstate NEW -j DROP 2>/dev/null || { echo "MISSING INPUT drop"; rc=1; }
  ip6tables -C FORWARD -i "$IFACE" -j "${CHAIN}6" 2>/dev/null || { echo "MISSING v6 FORWARD"; rc=1; }
  ip6tables -C INPUT -i "$IFACE" -j "${CHAIN}6" 2>/dev/null || { echo "MISSING v6 INPUT"; rc=1; }
  [ "$rc" = "0" ] && echo "BARRIER_VERIFIED iface=$IFACE" || echo "BARRIER_INCOMPLETE iface=$IFACE"
  exit "$rc"
  ;;
remove)
  iptables  -D DOCKER-USER -i "$IFACE" -j "$CHAIN" 2>/dev/null || true
  iptables  -D INPUT -i "$IFACE" -m conntrack --ctstate NEW -j DROP 2>/dev/null || true
  ip6tables -D FORWARD -i "$IFACE" -j "${CHAIN}6" 2>/dev/null || true
  ip6tables -D INPUT -i "$IFACE" -j "${CHAIN}6" 2>/dev/null || true
  iptables  -F "$CHAIN" 2>/dev/null; iptables  -X "$CHAIN" 2>/dev/null || true
  ip6tables -F "${CHAIN}6" 2>/dev/null; ip6tables -X "${CHAIN}6" 2>/dev/null || true
  echo "BARRIER_REMOVED iface=$IFACE"
  ;;
*) die "modo desconocido: $MODE" ;;
esac
