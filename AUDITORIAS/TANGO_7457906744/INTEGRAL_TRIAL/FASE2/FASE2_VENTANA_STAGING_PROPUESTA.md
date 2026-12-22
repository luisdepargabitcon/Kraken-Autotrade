# FASE2 — Ventana controlada de staging: propuesta EJECUTABLE (NO EJECUTADA)

Orden TANGO 7971854935 · preparada desde `integration/bot-integral-20261218`
(HEAD `7c490f51`). Este documento SOLO propone la ventana: **ningún paso se
ha ejecutado ni se ejecutará sin autorización expresa del propietario.**

## 0. Alcance y límites de la ventana

- **Duración máxima**: 90 minutos. Si no se completa la matriz => cierre por
  rollback ordenado (§6) y se informa.
- **Ventana única**: un solo arranque del candidato; cualquier rearranque
  tras fenceo/aborto requiere nueva autorización.
- **Responsable presente** durante toda la ventana; cada paso se registra
  con timestamp en un acta adjunta.

## 1. Precondiciones (preflight — todo debe ser TRUE antes de la hora 0)

| # | Check | Evidencia |
|---|-------|-----------|
| P1 | HEAD candidato = `<SHA>` con gate CI verde (run + digest `sha256:…`) | `docker image inspect` |
| P2 | `staging_egress_guard.mjs` y `staging_barrier_apply.sh` en host = hash del repo | `sha256sum` |
| P3 | Backups Fase 1 presentes e intactos (`backups/`, sin tocar) | `ls -l backups/` |
| P4 | staging-db activa y saneada (`pg_isready`; registry esperado) | `psql` |
| P5 | Candidato previo `Exited`, sin procesos residuales | `docker ps -a` |
| P6 | Venue/credenciales del candidato: **sin acceso REAL** (perfil solo-lectura; claves staging exclusivamente) | inventario env |
| P7 | Snapshot previo de datos: dump lógico o hash canónico por tabla (para diff exacto post-ventana, §5) | fichero snapshot |
| P8 | Registro de IP EFECTIVA de staging-db y bridge iface | `docker inspect` |

## 2. Advertencias operativas obligatorias (leer antes de aceptar)

1. **El watchdog es por sondeo — NO garantiza aislamiento continuo.**
   Entre la pérdida de la barrera y su detección/fenceo transcurre el
   intervalo de sondeo (5 s) + tiempo de stop. La barrera iptables es
   independiente del proceso watchdog (las reglas persisten si muere), pero
   su pérdida externa (flush, recreación de bridge, reboot dockerd) abre
   egress hasta el fenceo. Si la ventana exige aislamiento ininterrumpido
   por construcción, usar en su lugar **entorno sin ruta externa**
   (bridge sin gateway/sin NAT externo) antes del arranque — el candidato
   arranca igualmente bajo guard; ambas capas son compatibles.
2. **Prohibido sembrar o migrar la staging-db existente** durante la
   ventana: `fase2_seed_db.cjs` y `migrate.ts` solo se ensayan sobre
   **copia desechable** restaurada aparte, y solo tras autorización
   específica de escrituras. La DB real de staging ya tiene esquema; el
   perfil seguro omite `migrate.ts` por diseño.
3. **Destino efectivo fijado**: `DATABASE_URL` usa la IP literal
   autorizada (sin hostname): el guard exige que TODA IP resuelta sea la
   única allowlisted — un hostname multi-IP es denegado.
4. **Prohibido** tocar device ficticio, ciclo 76 ni las 7 filas; prohibido
   cualquier escritura en datos reales.

## 3. Secuencia (host staging, root — comandos exactos)

```bash
SHA=<sha candidato>; IFACE=<bridge> ; PG_IP=<ip efectiva staging-db>
EV=/run/nexa-barrier/evidence.json

# 0) PREFLIGHT: matriz §1 completa + registrar en acta:
docker image inspect fase2-candidate:$SHA --format 'digest={{.Id}}'
NEXA_BARRIER_PG_CONTAINER=staging-db \
  ./staging_barrier_apply.sh verify $IFACE $PG_IP 5432 $EV || true  # informativo

# 1) Barrera (IP efectiva exacta — aborta si diverge):
NEXA_BARRIER_PG_CONTAINER=staging-db \
  ./staging_barrier_apply.sh apply $IFACE $PG_IP 5432 $EV
MARK=$(jq -r .mark $EV)

# 2) Watchdog con fencing (systemd ExecStart recomendado,
#    After=docker.service; aquí manual para la ventana):
NEXA_BARRIER_CANDIDATE=nexa-candidate NEXA_BARRIER_EVIDENCE_PATH=$EV \
  ./staging_barrier_apply.sh watch $IFACE $PG_IP 5432 5 $EV &

# 3) Candidato vía guard (destino efectivo = IP literal):
docker run -d --name nexa-candidate --network <bridge> \
  --dns <resolver-externo-consciente> --restart no \
  -v /run/nexa-barrier:/run/nexa-barrier:ro \
  -e NEXA_SAFE_PROFILE=qa_readonly \
  -e NEXA_BARRIER_MARK=$MARK \
  -e NEXA_BARRIER_EVIDENCE=/run/nexa-barrier/evidence.json \
  -e DATABASE_URL=postgres://<user>:<pass>@$PG_IP:5432/<db> \
  -e SESSION_SECRET=<staging> \
  fase2-candidate:$SHA \
  node /app/scripts/staging_egress_guard.mjs -- \
    sh -c "npx tsx script/migrate.ts && npm start"

# 4) SMOKE (matriz §4) + observación continua (máx 45 min).
```

## 4. Matriz de aceptación (cerrada — todo PASS o rollback §6)

| # | Criterio | Verificación | Umbral |
|---|----------|--------------|--------|
| A1 | Barrera verificada completa | `verify` exit 0 | reglas+precedencia+conntrack+IP exacta |
| A2 | Guard permite solo con evidencia completa | boot log | exit 0 tras todos los checks |
| A3 | Health honesto | `GET /api/health` | `profile=qa_readonly,degraded:true,trading:disabled` |
| A4 | Mutaciones bloqueadas | POST/PUT/DELETE/PATCH | 403 `safe_profile_read_only` |
| A5 | GETs auth | endpoints lectura | 200 |
| A6 | Cero escrituras | logs + diff snapshot (§5) | 0 DML fuera de telemetría esperada |
| A7 | Cero intentos venue | contador log/netblock | 0 |
| A8 | Watchdog fencea en pérdida | simulación flush | `Exited` + restart=no en ≤15 s |
| A9 | Rearranque con marca antigua | guard | denegado |
| A10 | Diff exacto post-ventana | snapshot pre/post | solo deltas declarados |

## 5. Snapshot y diff exacto

- **Pre**: dump por tabla (o `md5` por fila ordenada por PK) de las tablas
  de interés en copia, NUNCA en producción.
- **Post**: mismo procedimiento y `diff` por fila; cualquier delta no
  declarado en la matriz => incidencia y NO-GO.

## 6. Rollback ordenado (OBLIGATORIO en este orden)

```bash
# 1) Detener y deshabilitar rearranque del candidato — LA BARRERA SIGUE:
docker update --restart=no nexa-candidate || true
docker stop -t 10 nexa-candidate || docker kill nexa-candidate
docker inspect nexa-candidate -f '{{.State.Status}}'   # DEBE ser exited
# 2) Mantener barrera y watchdog hasta candidato VERIFICADO detenido;
#    los backups no se tocan en ningún momento.
# 3) Solo ENTONCES retirar barrera y supervisor:
kill <wpid watchdog> || true
./staging_barrier_apply.sh remove $IFACE $EV
docker rm nexa-candidate
```

**Nunca retirar la barrera con el candidato vivo** — la retirada se hace
únicamente tras `Status=exited` verificado.

## 7. Abort criteria (cualquiera => rollback §6 inmediato)

- Preflight: cualquier check P1–P8 en falso.
- `apply`/`verify` no verdes completos; IP efectiva PG divergente.
- Guard permite arranque con cualquier check denegado.
- Health sin `profile=qa_readonly`; escritura/scheduler detectada;
  intento de conexión externa no allowlisted.
- Pérdida simulada no fencea en ≤15 s, o marca no rota.
- Se agota la ventana de 90 min.

## 8. Fuera de alcance

VPS/producción/REAL/main/datos reales: sin tocar. Sin deploy, sin merge,
sin rama nueva, sin consultas al exchange real. La ejecución de esta
ventana requiere autorización expresa posterior.
