# nexa-3020-super — imagen SUPERVISOR de la ventana :3020 (orden 7995319023).
#
# El usuario `deploy` (grupo docker, SIN sudo) no puede ejecutar
# scripts/staging_barrier_apply.sh en el host (iptables/conntrack requieren
# root+CAP_NET_ADMIN), y la imagen candidata (node:20-bookworm-slim +
# docker.io) no trae iptables/conntrack/jq/iproute2. Este Dockerfile extiende
# la imagen CANDIDATA con los binarios que necesita la barrera — así el
# supervisor corre EXACTAMENTE los mismos scripts/sha256 del candidato.
#
# Binarios cubiertos (staging_barrier_apply.sh):
#   iptables/ip6tables/conntrack -> paquetes iptables + conntrack
#   ip (ip -o addr/route get)    -> iproute2
#   docker (inspect/fencing)     -> docker.io ya presente en BASE
#   bash                         -> presente en bookworm-slim
#   sha256sum/awk/sed/grep/date  -> coreutils+base (ya presentes)
#   jq                           -> extracción de mark de evidence.json
#   procps (ps/pkill)            -> diagnóstico/gestión del watchdog
#
# El supervisor se ejecuta SIEMPRE con:
#   --cap-add NET_ADMIN --net host -v /var/run/docker.sock:/var/run/docker.sock
# (solo él; el candidato NUNCA lleva host network, docker.sock ni NET_ADMIN).
#
# Build (en el host, en ventana):
#   docker build -f scripts/fase2_supervisor.Dockerfile \
#     --build-arg BASE=fase2-candidate:$SHA -t nexa-3020-super:$SHA .

ARG BASE
FROM ${BASE}

RUN apt-get update && apt-get install -y --no-install-recommends \
    iptables conntrack jq iproute2 procps \
 && rm -rf /var/lib/apt/lists/*

# Verificación de binarios en build (fail-fast si la base cambia):
RUN command -v bash iptables ip6tables conntrack jq ip docker sha256sum \
      awk sed grep date sleep ps >/dev/null
