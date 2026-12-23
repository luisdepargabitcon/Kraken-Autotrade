#!/bin/sh
# Cutoff independiente de la ventana :3020 (orden 7995319023 §5c).
# Duerme hasta T0+90min−margen y entonces, SIN retirar la barrera permanente
# ni reglas ajenas ni borrar nada (NI toca el supervisor/watchdog):
#   1) docker update --restart=no <candidato>
#   2) docker stop <candidato> + verificación exited
#   3) revoca la sesión QA (script fase2_qa_session_seed.cjs --revoke)
#   4) escribe cutoff_evidence.json (hora, estado)
#
# Corre DENTRO de su propio contenedor detached (nexa-3020-cutoff,
# INDEPENDIENTE del supervisor de barrera): imagen candidata (trae docker.io
# + node), docker.sock ro/rw, SIN NET_ADMIN ni --net host. Debe estar en la
# red del candidato (--network nexa-3020-net) para alcanzar la copia PG en
# la revocación. Los paths /run/nexa-qa/* son INTERNOS del contenedor —
# el host monta ahí $HOME/nexa-3020-run/qa (deploy sin sudo: /run no es
# escribible en el host).
#
# Uso:
#   fase2_window_cutoff.sh --t0 <epoch> --candidate <name> \
#     [--margin-secs 300] [--db <owner-url>] [--session-file <path>] \
#     [--evidence <path>] [--docker-bin docker]
#   --dry-run: sin docker real — vigila un PID/proceso local falso
#              (--fake-pid) y registra el flujo sin ejecutar docker.
set -eu

T0=""; CANDIDATE=""; MARGIN=300; DBURL=""; SESSION_FILE="/run/nexa-qa/session.json"
EVIDENCE="/run/nexa-qa/cutoff_evidence.json"; DOCKER_BIN="docker"; DRY_RUN=0; FAKE_PID=""; FAKE_CMD_LOG=""
while [ $# -gt 0 ]; do
  case "$1" in
    --t0) T0="$2"; shift 2;;
    --candidate) CANDIDATE="$2"; shift 2;;
    --margin-secs) MARGIN="$2"; shift 2;;
    --db) DBURL="$2"; shift 2;;
    --session-file) SESSION_FILE="$2"; shift 2;;
    --evidence) EVIDENCE="$2"; shift 2;;
    --docker-bin) DOCKER_BIN="$2"; shift 2;;
    --fake-pid) FAKE_PID="$2"; shift 2;;
    --dry-run) DRY_RUN=1; shift;;
    *) echo "unknown arg: $1" >&2; exit 2;;
  esac
done
[ -n "$T0" ] || { echo "--t0 <epoch> required" >&2; exit 2; }
[ -n "$CANDIDATE" ] || { echo "--candidate <name> required" >&2; exit 2; }

DEADLINE=$((T0 + 5400 - MARGIN))
NOW=$(date +%s)
SLEEP_S=$((DEADLINE - NOW))
log() { echo "[cutoff $(date -u +%H:%M:%S)] $*"; }
log "armed: candidate=$CANDIDATE deadline_epoch=$DEADLINE (T0+90min-${MARGIN}s) dry_run=$DRY_RUN"
if [ "$SLEEP_S" -gt 0 ]; then sleep "$SLEEP_S"; fi
log "deadline reached — executing cutoff"

STATE="unknown"; NOTES=""
if [ "$DRY_RUN" = "1" ]; then
  # Simulación: el "candidato" es un proceso local (--fake-pid); se le
  # "detiene" con TERM y se verifica muerto. Mismo flujo lógico que docker.
  log "dry-run: docker update --restart=no $CANDIDATE (skipped)"
  if [ -n "$FAKE_PID" ] && kill -0 "$FAKE_PID" 2>/dev/null; then
    kill -TERM "$FAKE_PID" 2>/dev/null || true
    i=0; while kill -0 "$FAKE_PID" 2>/dev/null && [ $i -lt 30 ]; do sleep 1; i=$((i+1)); done
    kill -0 "$FAKE_PID" 2>/dev/null && { kill -KILL "$FAKE_PID" 2>/dev/null || true; sleep 1; }
  fi
  if [ -n "$FAKE_PID" ] && kill -0 "$FAKE_PID" 2>/dev/null; then STATE="still_running"; else STATE="exited(dry-run)"; fi
  FAKE_CMD_LOG="TERM -> ${STATE}"
else
  "$DOCKER_BIN" update --restart=no "$CANDIDATE" || NOTES="$NOTES restart-update-failed;"
  "$DOCKER_BIN" stop -t 15 "$CANDIDATE" || "$DOCKER_BIN" kill "$CANDIDATE" || NOTES="$NOTES stop-failed;"
  STATE=$("$DOCKER_BIN" inspect "$CANDIDATE" -f '{{.State.Status}}' 2>/dev/null || echo "inspect_failed")
fi
log "candidate state: $STATE $FAKE_CMD_LOG"

# Revocación de sesión QA (rol OWNER de la copia, no el RO del candidato).
REVOKED="skipped(no --db)"
if [ -n "$DBURL" ] && [ -f "$SESSION_FILE" ]; then
  if node "$(dirname "$0")/fase2_qa_session_seed.cjs" --db "$DBURL" --revoke --session-file "$SESSION_FILE" >/dev/null 2>&1; then
    REVOKED="done"
  else
    REVOKED="failed"; NOTES="$NOTES revoke-failed;"
  fi
fi
log "qa session revoke: $REVOKED"

mkdir -p "$(dirname "$EVIDENCE")" 2>/dev/null || true
cat > "$EVIDENCE" <<EOF
{
  "cutoff_at": "$(date -u +%Y-%m-%dT%H:%M:%SZ)",
  "t0_epoch": $T0,
  "deadline_epoch": $DEADLINE,
  "candidate": "$CANDIDATE",
  "candidate_state": "$STATE",
  "qa_session_revoked": "$REVOKED",
  "dry_run": $DRY_RUN,
  "notes": "$NOTES",
  "barrier": "untouched (permanent barrier and foreign rules preserved)"
}
EOF
log "evidence written: $EVIDENCE"
case "$STATE" in
  exited|exited\(dry-run\)) :;;
  *) echo "CUTOFF_FAIL: candidate not exited ($STATE)" >&2; exit 1;;
esac
echo "CUTOFF_OK candidate=$CANDIDATE state=$STATE"
