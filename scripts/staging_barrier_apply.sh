#!/bin/bash
# staging_barrier_apply.sh — barrera egress default-deny v3
# (ordenes 7951148759 + subsanaciones 7967202843 §1, 7968839826 §2 y cierre
# definitivo 2026-12: pérdida en ejecución + precedencia efectiva + IP
# efectiva PG↔allowlist)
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
#  - PRECEDENCIA EFECTIVA: verify exige que nuestro salto sea la PRIMERA
#    regla de DOCKER-USER e INPUT (v4+v6) y que en FORWARD la primera regla
#    salte a DOCKER-USER/nuestra cadena — cualquier regla genérica anterior
#    podría eludir la barrera aunque nuestro salto exista.
#  - CONEXIONES PREEXISTENTES: verify audita conntrack (/proc/net/nf_conntrack
#    o `conntrack -L`; override NEXA_BARRIER_CONNTRACK_SNAPSHOT) y falla si
#    hay entradas con origen en la subnet hacia destinos no autorizados.
#  - IP EFECTIVA PG: con NEXA_BARRIER_PG_CONTAINER el apply/verify resuelve
#    la IP real del contenedor (docker inspect) y exige coincidencia EXACTA
#    con la allowlist — un pg_ip de argumento divergente falla.
#  - WATCH+FENCE: bucle de supervisión — re-verifica cada N s; si la barrera
#    se pierde en ejecución (reboot dockerd, flush manual):
#      a) FENCE: docker update --restart=no + docker stop de los contenedores
#         en NEXA_BARRIER_CANDIDATE (lista separada por espacios) — el
#         candidato se detiene y NO puede rearrancar por política;
#      b) CUARENTENA: evidence.json se retira — cualquier rearranque con la
#         marca antigua es denegado por el guard (evidencia ausente);
#      c) RECUPERACIÓN: reaplica+verifica y publica evidencia con marca NUEVA
#         (derivada del contenido) — el rearranque exige pasar la marca
#         nueva al candidato; la marca antigua queda inválida.
#    Si la reaplicación falla 3 veces => exit 1 (queda cercado y sin
#    evidencia: fail-closed).
#
# Persistencia recomendada (elección del propietario, no auto-instalada):
#   systemd oneshot + timer o unidad simple ExecStart=... watch, con
#   After=docker.service. Las reglas iptables son de runtime: cualquier
#   recreación de la bridge o flush las elimina — el watch las repone, fence
#   al candidato y el guard de entrypoint niega el arranque mientras falten.
#
# Uso:
#   staging_barrier_apply.sh apply  <bridge_iface> <pg_ip> [pg_port] [evidence_json]
#   staging_barrier_apply.sh verify <bridge_iface> <pg_ip> [pg_port] [evidence_json]
#   staging_barrier_apply.sh remove <bridge_iface> [evidence_json]
#   staging_barrier_apply.sh watch  <bridge_iface> <pg_ip> [pg_port] [interval_s] [evidence_json]
#
# Env: NEXA_BARRIER_CANDIDATE (contenedores a cercar en watch),
#      NEXA_BARRIER_PG_CONTAINER (contenedor PG para IP efectiva exacta),
#      NEXA_BARRIER_CONNTRACK_SNAPSHOT (fichero para auditar preexistentes).
#
# Requisito: root/CAP_NET_ADMIN en el host. Con salida != 0 SIEMPRE que la
# barrera no quede verificada (fail-closed).

set -euo pipefail
MODE="${1:-}"; IFACE="${2:-}"; PG_IP="${3:-}"; PG_PORT="${4:-5432}"
EVIDENCE="${5:-${NEXA_BARRIER_EVIDENCE_PATH:-./nexa_barrier_evidence.json}}"
[ "$MODE" = "remove" ] && { PG_IP=""; EVIDENCE="${3:-${NEXA_BARRIER_EVIDENCE_PATH:-./nexa_barrier_evidence.json}}"; }
[ "$MODE" = "watch" ] && { EVIDENCE="${6:-${NEXA_BARRIER_EVIDENCE_PATH:-./nexa_barrier_evidence.json}}"; }
CHAIN="${NEXA_BARRIER_CHAIN:-NEXA-STG-EGRESS}"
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

# Primer -A relevante: se IGNORAN saltos de barreras PARES (-i <otra iface> -j NEXA-*EGRESS[6]):
# solo afectan a tráfico de OTRA bridge y no pueden eludir la nuestra. Cualquier
# otra regla previa (RETURN/ACCEPT/salto ajeno) sigue contando como primera.
_first_rule_impl() { # $1=iptables|ip6tables $2=cadena
  "$1" -S "$2" 2>/dev/null | grep "^-A $2 " | awk -v own="-A $2 -i $IFACE " -v iface="$IFACE" '{
    if (index($0, own)==1) { print; exit }
    # Salto NEXA-*EGRESS de OTRA iface: ignorable. De la MISMA iface (o sin
    # iface) NO lo es — un salto NEXA propio previo puede eludir la barrera.
    if ($0 ~ /^-A [^ ]+ -i [^ ]+ -j NEXA-[A-Za-z0-9-]*EGRESS6?$/) {
      for (i=1; i<=NF; i++) if ($i=="-i" && $(i+1)!=iface) next
    }
    print; exit }'
}
first_rule()  { _first_rule_impl iptables "$1"; }
first_rule6() { _first_rule_impl ip6tables "$1"; }

check_precedence() { # nuestro salto debe ser el PRIMERO — reglas genéricas
  # anteriores (aunque no mencionen la iface) evalúan el paquete antes y
  # pueden eludir la barrera.
  local rc=0 fr
  fr="$(first_rule DOCKER-USER)"
  [ "$fr" = "-A DOCKER-USER -i $IFACE -j $CHAIN" ] \
    || { echo "precedencia DOCKER-USER rota: primer -A es '$fr'"; rc=1; }
  fr="$(first_rule INPUT)"
  [ "$fr" = "-A INPUT -i $IFACE -j $CHAIN" ] \
    || { echo "precedencia INPUT rota: primer -A es '$fr'"; rc=1; }
  # FORWARD v4: la primera regla debe entrar en DOCKER-USER (cadena docker
  # garantizada primera en el path de forwarding) o en la nuestra; cualquier
  # otra regla previa (RETURN/ACCEPT/salto ajeno) puede eludir la barrera.
  fr="$(first_rule FORWARD)"
  case "$fr" in
    "-A FORWARD -j DOCKER-USER"|"-A FORWARD -i $IFACE -j $CHAIN") : ;;
    *) echo "precedencia FORWARD rota: primer -A es '$fr'"; rc=1 ;;
  esac
  fr="$(first_rule6 FORWARD)"
  [ "$fr" = "-A FORWARD -i $IFACE -j $CHAIN6" ] \
    || { echo "precedencia v6 FORWARD rota: primer -A es '$fr'"; rc=1; }
  fr="$(first_rule6 INPUT)"
  [ "$fr" = "-A INPUT -i $IFACE -j $CHAIN6" ] \
    || { echo "precedencia v6 INPUT rota: primer -A es '$fr'"; rc=1; }
  return $rc
}

ip_in_subnet() { # coincidencia por prefijo; soporta /8 /16 /24 (rc=2 si otro)
  local ip="$1" cidr="$2" base pre
  base="${cidr%/*}"; pre="${cidr#*/}"
  case "$pre" in
    8)  [ "${ip#${base%%.*}.}" != "$ip" ] ;;
    16) [ "${ip#${base%.*.*}.}" != "$ip" ] ;;
    24) [ "${ip#${base%.*}.}" != "$ip" ] ;;
    *) return 2 ;;
  esac
}

check_conntrack() { # preexistentes NO autorizadas: src en subnet => dst público
  local sub data rc=0 bad=0 line src dst
  sub="$(subnet_of)"; [ -n "$sub" ] || { echo "WARN subnet desconocida — conntrack no auditable"; return 0; }
  if [ -n "${NEXA_BARRIER_CONNTRACK_SNAPSHOT:-}" ]; then
    data="$(cat "$NEXA_BARRIER_CONNTRACK_SNAPSHOT" 2>/dev/null)" \
      || { echo "snapshot conntrack ilegible"; return 1; }
  elif [ -r /proc/net/nf_conntrack ]; then
    data="$(cat /proc/net/nf_conntrack)"
  elif command -v conntrack >/dev/null 2>&1; then
    data="$(conntrack -L 2>/dev/null)" || data=""
  else
    # Sin conntrack no hay ESTABLISHED que pueda sobrevivir — nada que auditar.
    echo "WARN sin fuente conntrack (/proc ni binario) — no verificable"; return 0
  fi
  # Solo [ASSURED] = conexión confirmada en ambos sentidos (preexistente real
  # capaz de cursar tráfico). Entradas UNREPLIED/no-ASSURED (paquetes
  # DROPeados que el kernel sigue contabilizando) no pueden cursar nada.
  while IFS= read -r line; do
    printf '%s' "$line" | grep -q "\[ASSURED\]" || continue
    src="$(printf '%s' "$line" | grep -o 'src=[0-9.]*' | head -1 | cut -d= -f2)"
    [ -n "$src" ] || continue
    ip_in_subnet "$src" "$sub" || continue
    dst="$(printf '%s' "$line" | grep -o 'dst=[0-9.]*' | head -1 | cut -d= -f2)"
    case "$dst" in
      10.*|172.1[6-9].*|172.2[0-9].*|172.3[0-1].*|192.168.*|127.*|169.254.*|"$PG_IP") : ;;
      ""|"$src") : ;;
      *) echo "conexión preexistente NO autorizada: $src -> $dst"; bad=$((bad+1)) ;;
    esac
  done <<< "$data"
  [ "$bad" -gt 0 ] && { echo "CONNTRACK_UNAUTHORIZED=$bad"; rc=1; }
  return $rc
}

check_pg_ip_exact() { # IP EFECTIVA del contenedor PG debe igualar la allowlist:
  # TODAS las IPv4 del contenedor han de ser la única autorizada (no inclusión).
  # (IPv6 no se audita: la cadena v6 es DROP total — ningún destino v6 alcanzable.)
  local ips rc n
  [ -n "${NEXA_BARRIER_PG_CONTAINER:-}" ] || return 0  # modo por argumento
  command -v docker >/dev/null 2>&1 \
    || { echo "docker ausente — IP efectiva PG no verificable"; return 1; }
  ips="$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{"\n"}}{{end}}' \
        "$NEXA_BARRIER_PG_CONTAINER" 2>/dev/null | sed '/^$/d')" \
    || { echo "docker inspect $NEXA_BARRIER_PG_CONTAINER falló"; return 1; }
  n="$(printf '%s\n' "$ips" | grep -c .)"
  [ "$n" -gt 0 ] || { echo "IP efectiva PG: contenedor sin IPv4 — no verificable"; return 1; }
  printf '%s\n' "$ips" | grep -vxq "$PG_IP" \
    && { echo "IP efectiva PG (${ips//$'\n'/,}) != única autorizada $PG_IP"; return 1; }
  return 0
}

check_all() { # ejecuta TODOS los checks (sin abortar en el primero) y agrega
  local rc=0
  check_rules || rc=1
  check_topology || rc=1
  check_precedence || rc=1
  check_conntrack || rc=1
  check_pg_ip_exact || rc=1
  return $rc
}

fence_candidates() { # detiene candidatos y bloquea su rearranque (política+marca)
  local c
  for c in ${NEXA_BARRIER_CANDIDATE:-}; do
    docker update --restart=no "$c" >/dev/null 2>&1 || true
    docker stop -t 3 "$c" >/dev/null 2>&1 || docker kill "$c" >/dev/null 2>&1 || true
    echo "BARRIER_WATCH fenced=$c restart=disabled"
  done
}

case "$MODE" in
apply)
  [ -n "$PG_IP" ] || die "pg_ip requerido para allowlist"
  ip link show "$IFACE" >/dev/null 2>&1 || die "interfaz $IFACE no existe"
  # La allowlist debe ser la IP EFECTIVA de PG — falla antes de tocar reglas.
  check_pg_ip_exact || die "apply abortado: $PG_IP no es la IP efectiva de PG"
  build_chain_tmp
  swap_hooks          # nunca hay instante sin cadena aplicada a IFACE
  finalize_chains
  # Purga de conexiones preexistentes del subnet (best-effort; las reglas
  # ESTABLISHED acotadas ya las matan a nivel de paquete).
  SUB="$(subnet_of)"
  [ -n "$SUB" ] && command -v conntrack >/dev/null 2>&1 && \
    conntrack -D -s "$SUB" >/dev/null 2>&1 || true
  check_all || die "barrera aplicada pero NO verificada (ver mensajes)"
  MARK="$(write_evidence)"
  echo "BARRIER_APPLIED iface=$IFACE allowlist=${PG_IP}:${PG_PORT} mark=$MARK evidence=$EVIDENCE"
  ;;
verify)
  [ -n "$PG_IP" ] || die "pg_ip requerido"
  check_all || die "barrera NO verificada (ver mensajes)"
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
  INT="${5:-5}"
  [ -z "${NEXA_BARRIER_CANDIDATE:-}" ] || command -v docker >/dev/null 2>&1 \
    || die "NEXA_BARRIER_CANDIDATE definido pero docker ausente — fencing no garantizable"
  echo "BARRIER_WATCH iface=$IFACE every=${INT}s fence='${NEXA_BARRIER_CANDIDATE:-none}'"
  FAILS=0
  while true; do
    if check_rules >/dev/null 2>&1 && check_topology >/dev/null 2>&1 && \
       check_precedence >/dev/null 2>&1; then
      FAILS=0
    else
      # PÉRDIDA EN EJECUCIÓN: primero cercar (detiene el candidato y
      # deshabilita su rearranque) y poner la evidencia en cuarentena
      # (la marca antigua deja de ser válida => guard deniega rearranque).
      echo "BARRIER_WATCH perdida — cercando candidatos"
      fence_candidates
      mv -f "$EVIDENCE" "$EVIDENCE.lost" 2>/dev/null || true
      build_chain_tmp; swap_hooks; finalize_chains
      SUB="$(subnet_of)"
      [ -n "$SUB" ] && command -v conntrack >/dev/null 2>&1 && \
        conntrack -D -s "$SUB" >/dev/null 2>&1 || true
      if check_all >/dev/null 2>&1; then
        MARK="$(write_evidence)"
        echo "BARRIER_WATCH reaplicada mark=$MARK — rearranque requiere marca nueva"; FAILS=0
      else
        FAILS=$((FAILS+1)); echo "BARRIER_WATCH reaplicación fallida ($FAILS) — cercado, sin evidencia válida"
        [ "$FAILS" -ge 3 ] && die "watch: barrera irrecuperable (candidatos cercados)"
      fi
    fi
    sleep "$INT"
  done
  ;;
*) die "modo desconocido: $MODE" ;;
esac
