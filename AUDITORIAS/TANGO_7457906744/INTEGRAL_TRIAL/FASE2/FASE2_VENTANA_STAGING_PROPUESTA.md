# FASE2 — Propuesta de ventana controlada de staging (NO EJECUTADA)

Orden TANGO cierre definitivo 2026-12 · preparada desde `integration/bot-integral-20261218`.
Este documento SOLO propone la ventana; ningún paso se ha ejecutado en el VPS.

## Precondiciones (verificar antes de la ventana)

- HEAD candidato publicado con gate verde y digest de imagen registrado.
- `staging_egress_guard.mjs`, `staging_barrier_apply.sh` y la imagen
  `fase2-candidate:<SHA>` disponibles en el host staging.
- Backups Fase 1 preservados; candidato previo detenido; staging-db activa.
- Ventana acordada con responsable presente (rollback inmediato).

## Secuencia propuesta (host staging, root)

```bash
IFACE=<bridge del candidato>          # p.ej. br-XXXXXXXXXXXX
PG_IP=<IP efectiva de staging-db>     # docker inspect staging-db
EV=/run/nexa-barrier/evidence.json    # dir montado ro en el candidato

# 0) Sembrar/verificar esquema en staging-db (la real ya lo tiene; solo
#    si la instancia es fresca): node scripts/fase2_seed_db.cjs

# 1) Barrera con IP EFECTIVA exacta de PG:
NEXA_BARRIER_PG_CONTAINER=staging-db \
  ./staging_barrier_apply.sh apply $IFACE $PG_IP 5432 $EV
MARK=$(jq -r .mark $EV)               # marca derivada del contenido

# 2) Watchdog con fencing (supervisor; recomendado como unidad systemd
#    con After=docker.service):
NEXA_BARRIER_CANDIDATE=nexa-candidate NEXA_BARRIER_EVIDENCE_PATH=$EV \
  ./staging_barrier_apply.sh watch $IFACE $PG_IP 5432 5 $EV &
#    ante pérdida: fencea nexa-candidate (stop+restart=no), cuarentena la
#    evidencia, reaplica, verifica y publica marca NUEVA.

# 3) Arranque del candidato SOLO vía guard (entrypoint real):
docker run -d --name nexa-candidate --network <bridge> --dns <resolver externo> \
  --restart no \
  -v /run/nexa-barrier:/run/nexa-barrier:ro \
  -e NEXA_SAFE_PROFILE=qa_readonly \
  -e NEXA_BARRIER_MARK=$MARK \
  -e NEXA_BARRIER_EVIDENCE=/run/nexa-barrier/evidence.json \
  -e DATABASE_URL=postgres://<user>:<pass>@staging-db:5432/<db> \
  -e SESSION_SECRET=<staging> \
  fase2-candidate:<SHA> \
  node /app/scripts/staging_egress_guard.mjs -- \
    sh -c "npx tsx script/migrate.ts && npm start"

# 4) Smoke: /api/health => status ok, profile=qa_readonly, degraded=true,
#    trading=disabled; POST => 403 safe_profile_read_only; 0 escrituras.

# 5) Contención automática ya cubierta: pérdida de barrera => watchdog
#    detiene el candidato y el guard deniega cualquier rearranque con la
#    marca antigua. Rearranque manual exige leer la marca NUEVA de $EV.

# 6) Fin de ventana / rollback:
./staging_barrier_apply.sh remove $IFACE $EV
docker stop nexa-candidate && docker rm nexa-candidate
# staging-db y backups intactos; ningún dato real modificado.
```

## Abort criteria (NO-GO si cualquiera se cumple)

- `apply`/`verify` no quedan verificados en verde completo.
- El guard permite el arranque con egress abierto (sonda real).
- El watchdog no fencea en < intervalo+5s ante pérdida simulada.
- `/api/health` no reporta `profile=qa_readonly` o aparece cualquier
  escritura/scheduler en logs.
- IP efectiva de PG diverge de la allowlist (apply aborta antes de reglas).

## Fuera de alcance (prohibido por la orden)

VPS/producción/REAL/main/datos reales: sin tocar. Esta ventana requiere
autorización expresa previa a su ejecución.
