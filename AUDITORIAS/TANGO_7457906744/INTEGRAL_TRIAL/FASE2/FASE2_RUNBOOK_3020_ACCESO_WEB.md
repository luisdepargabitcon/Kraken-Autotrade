# FASE2 — Runbook DEFINITIVO: ventana STAGING :3020 con acceso web QA (90 min)

Orden TANGO 7457906744 / dictamen 7995319023 · rama
`integration/bot-integral-20261218`. **Ningún paso de la sección B se ha
ejecutado en el VPS ni se ejecutará sin autorización expresa del
propietario.** Reemplaza al runbook anterior (snippet de consola): el
acceso usa `scripts/qa_stg_access.cjs` (túnel + proxy con inyección) y el
bundle ya inyecta `Authorization` en GET same-origin
(`client/src/lib/authV2Fetch.ts`).

**Modelo de ejecución (corrección estructural)**: el usuario `deploy`
(grupo docker, **sin sudo**) NO puede ejecutar
`staging_barrier_apply.sh` en el host (iptables/conntrack exigen
CAP_NET_ADMIN) y la imagen candidata no trae esos binarios. La barrera se
gestiona SIEMPRE desde el contenedor **supervisor** `nexa-3020-super`
(imagen `nexa-3020-super:$SHA` = candidata + iptables/conntrack/jq/
iproute2/procps, `scripts/fase2_supervisor.Dockerfile`), único con
`--cap-add NET_ADMIN --net host` + docker.sock rw. El **cutoff** es un
contenedor independiente `nexa-3020-cutoff` (imagen candidata — ya trae
`docker.io`, `Dockerfile:14` — SIN NET_ADMIN ni net host). El candidato
nunca lleva host network, docker.sock ni NET_ADMIN.

**Estado en `$HOME`** (deploy sin sudo: `/run` es root-755, no escribible):
`$HOME/nexa-3020-run/{barrier,qa}` (700/600). Las rutas `/run/nexa-qa` y
`/run/nexa-barrier` de los comandos son **internas de contenedor**
(mounts) — nunca rutas del host.

---

## A. PREFLIGHT OFFLINE (antes del reloj — todo ejecutado/ensayable en local)

Todo lo de esta sección se hace **antes** de la primera actuación VPS.
No consume ventana.

### A.1. Artefactos y verificaciones locales (ya ejecutadas en laboratorio)

- `npm run build` → `dist/index.cjs` + `dist/public` (entrypoint igual que
  la imagen: `npm start` → `cross-env NODE_ENV=production node dist/index.cjs`).
- `node scripts/fase2_safe_boot_trial.cjs` → PASS
  (`fase2_safe_boot_trial.json`): boots SAFE sin escrituras, grid config
  efímera sin INSERT, market-context 503 `market_data_isolated`, FISCO
  transient→503 sanitizado→200, `netblock_safe_boots.venue_attempts=0`.
- `node scripts/fase2_browser_matrix.cjs` → PASS
  (`fase2_browser_matrix.json`): Chrome real vía proxy `qa_stg_access`
  (sin inyección por consola/CDP), menú real navegado, mutaciones 403,
  expiración real → gate, revocación → 401, banner STAGING visible.
- `node scripts/fase2_synthetic_db_build.cjs --local` → PASS
  (`fase2_synthetic_db_baseline.json`): copia sintética completa
  reproducible sin dump real.
- `sh scripts/fase2_window_cutoff.sh --t0 … --dry-run --fake-pid …` →
  CUTOFF_OK (flujo ensayado con proceso falso).

### A.2. Fijar el SHA candidato y construir la imagen

```bash
SHA=$(git rev-parse --short HEAD)          # SHA final del gate (lo fija el lead)
git archive $SHA | docker build --build-arg GIT_COMMIT=$SHA -t fase2-candidate:$SHA -
docker image inspect fase2-candidate:$SHA -f '{{.Id}}' > image_digest_$SHA.txt
```

El Dockerfile escribe `VERSION=$GIT_COMMIT` (`ARG GIT_COMMIT`,
`Dockerfile:6,30`) → `environment.version = <pkg.version>-<GIT_COMMIT>` →
`/api/health.build` y el banner de la UI muestran el SHA exacto del
candidato. Verificar tras el boot: `curl .../api/health | jq .build`
debe terminar en `-$SHA`.

### A.3. Hashes de los scripts de contención (se recomputan en runtime)

```bash
sha256sum scripts/staging_egress_guard.mjs       # 823484c8…804 (HEAD actual)
sha256sum scripts/staging_barrier_apply.sh       # f7b0732c…4de (HEAD actual)
sha256sum scripts/fase2_supervisor.Dockerfile    # recomputar en el SHA final
```

En el host se recomputan con `sha256sum` sobre los ficheros del bundle
desplegado y se comparan byte a byte con estos valores (o con los del SHA
candidato si difieren). La comprobación en ventana se hace DENTRO del
supervisor (§B.3): los mismos ficheros del repo montado en `/work`.

### A.4. Regla de derivación del bridge (referencia — se aplica en B.0)

La red `--internal` se crea **dentro** del reloj (§B.0); el nombre real de
la interfaz bridge se deriva así:

```bash
IFACE=$(docker network inspect nexa-3020-net -f '{{index .Options "com.docker.network.bridge.name"}}')
[ -z "$IFACE" ] && IFACE=br-$(docker network inspect nexa-3020-net -f '{{.Id}}' | cut -c1-12)
ip link show "$IFACE"          # DEBE existir tras crear la red
```

(Si `.Options` no declara `bridge.name`, docker nombra la bridge
`br-<12 primeros chars del Id>` — mismo patrón del acta anterior,
`br-1f7856af728d`.)

---

## B. VENTANA VPS (reloj: T0 = primera actuación SSH; deadline T0+90 min)

**Prohibido**: tocar `nexa-win-*`, `staging-db` original, legacy, el
candidato `971ac9aa` (permanece detenido y no se reutiliza), reglas
iptables ajenas ni la barrera permanente; host network en el candidato;
montar `docker.sock` o dar `NET_ADMIN` al candidato o al cutoff;
ejecutar `staging_barrier_apply.sh` en el host (siempre vía
`nexa-3020-super`); restaurar el dump de 5.2 GB ni leer datos reales (la
copia es 100 % sintética, §B.2); cambios en sshd/firewall/nginx.

### B.0. T0: reloj, directorio de estado y secretos de runtime (minuto 0)

```bash
T0=$(date +%s); echo "T0=$T0" | tee -a ventana.log
# Trabajar DESDE el directorio del repo desplegado en el VPS (donde A.2
# construyó la imagen) — los mounts $(pwd):/work exponen esos scripts.
RUN_DIR=$HOME/nexa-3020-run
install -d -m 700 "$RUN_DIR/barrier" "$RUN_DIR/qa"

# Secretos SOLO en variables de shell de esta sesión — nunca a disco/log:
DBPW=$(openssl rand -hex 16)        # POSTGRES_PASSWORD de la copia
RO_PW=$(openssl rand -hex 16)       # password del rol RO nexa_qa_ro

# Red interna (sin salida) + IP PG FIJADA por subnet pinned:
docker network create --internal --subnet 10.203.77.0/24 nexa-3020-net
IFACE=$(docker network inspect nexa-3020-net -f '{{index .Options "com.docker.network.bridge.name"}}')
[ -z "$IFACE" ] && IFACE=br-$(docker network inspect nexa-3020-net -f '{{.Id}}' | cut -c1-12)
ip link show "$IFACE"                                # DEBE existir
PG_IP=10.203.77.2                                     # IP fija de la copia
```

### B.1. Armar el cutoff independiente (≤ T0+5 min)

Contenedor **separado** del supervisor de barrera: imagen candidata (trae
`docker.io` + node + los scripts), **sin** `--cap-add NET_ADMIN` ni
`--net host` — solo docker.sock + la red interna (la revocación alcanza la
copia por IP fija). Se arma **antes** de crear la copia y el candidato:
`PG_IP` ya es conocida (pinned §B.0) y `session.json` se lee en el
disparo (lo produce §B.2).

```bash
docker run -d --name nexa-3020-cutoff --restart no \
  --network nexa-3020-net \
  -v /var/run/docker.sock:/var/run/docker.sock \
  -v "$RUN_DIR/qa:/run/nexa-qa" \
  -v "$(pwd):/work" -w /work \
  -e NODE_PATH=/app/node_modules \
  fase2-candidate:$SHA \
  sh scripts/fase2_window_cutoff.sh \
    --t0 $T0 --candidate nexa-3020-candidate \
    --db postgres://postgres:$DBPW@$PG_IP:5432/copydb \
    --session-file /run/nexa-qa/session.json \
    --evidence /run/nexa-qa/cutoff_evidence.json
docker logs nexa-3020-cutoff     # "[cutoff …] armed: … deadline_epoch=T0+5100"
```

A T0+90−5 min: `docker update --restart=no nexa-3020-candidate` →
`docker stop -t 15` → `docker inspect` DEBE ser `exited` → revoca la sesión
QA (rol OWNER de la copia) → escribe `/run/nexa-qa/cutoff_evidence.json`
(host: `$RUN_DIR/qa/cutoff_evidence.json`). NUNCA retira la barrera, ni
reglas ajenas, ni detiene el supervisor — solo cerca el candidato y revoca.

### B.2. Copia desechable SINTÉTICA (sin dump real) (≤ T0+15)

```bash
docker run -d --name nexa-3020-db --network nexa-3020-net \
  --ip $PG_IP --restart no \
  -e POSTGRES_PASSWORD=$DBPW -e POSTGRES_DB=copydb postgres:16.11
until docker exec nexa-3020-db pg_isready -q; do sleep 1; done

# Construcción sintética desde la imagen candidata (tiene node + deps):
docker run --rm --network nexa-3020-net \
  -v "$(pwd):/work" -w /work -v "$RUN_DIR/qa:/run/nexa-qa" \
  -e NODE_PATH=/app/node_modules \
  fase2-candidate:$SHA \
  node scripts/fase2_synthetic_db_build.cjs \
    --db postgres://postgres:$DBPW@$PG_IP:5432/copydb \
    --ro-password "$RO_PW" \
    --session-out /run/nexa-qa/session.json \
    --out /run/nexa-qa/fase2_synthetic_db_baseline.json
```

El script: esquema sanitizado + migraciones pendientes + rol RO
`nexa_qa_ro` (password `$RO_PW`, no propietario, SELECT-only) + fixtures
`QA-SYN` + sesión QA roles `["read"]` (§B.4) + baseline canónico
count+md5 por tabla en `$RUN_DIR/qa/fase2_synthetic_db_baseline.json`.
Aserta que `api_config` queda sin credenciales y `nexa_auth_*` solo
contiene la sesión QA sembrada. Ningún secreto se imprime (la URL RO sale
enmascarada `nexa_qa_ro:***@`).

**Sin publicación host**: la copia NO lleva `-p` — solo alcanzable desde la
red interna (candidato, cutoff, contenedores de semilla).

### B.3. Barrera + guard — TODO vía contenedor supervisor (≤ T0+25)

```bash
# 1) Imagen supervisor = candidata + iptables/conntrack/jq/iproute2/procps:
docker build -f scripts/fase2_supervisor.Dockerfile \
  --build-arg BASE=fase2-candidate:$SHA -t nexa-3020-super:$SHA .

# 2) Supervisor detached (ÚNICO con NET_ADMIN + net host + docker.sock rw):
docker run -d --name nexa-3020-super --restart no \
  --cap-add NET_ADMIN --net host \
  -v /var/run/docker.sock:/var/run/docker.sock \
  -v "$RUN_DIR/barrier:/run/nexa-barrier" \
  -v "$RUN_DIR/qa:/run/nexa-qa" \
  -v "$(pwd):/work" -w /work \
  nexa-3020-super:$SHA sleep infinity

EV=/run/nexa-barrier/evidence.json          # host: $RUN_DIR/barrier/evidence.json

# 3) Hashes de scripts de contención (ficheros del mount /work = repo):
docker exec nexa-3020-super sha256sum \
  scripts/staging_egress_guard.mjs scripts/staging_barrier_apply.sh   # = §A.3

# 4) Apply + verify (IP efectiva PG exigida por NEXA_BARRIER_PG_CONTAINER):
docker exec -e NEXA_BARRIER_PG_CONTAINER=nexa-3020-db nexa-3020-super \
  ./scripts/staging_barrier_apply.sh apply $IFACE $PG_IP 5432 $EV
docker exec -e NEXA_BARRIER_PG_CONTAINER=nexa-3020-db nexa-3020-super \
  ./scripts/staging_barrier_apply.sh verify $IFACE $PG_IP 5432 $EV

# 5) Watchdog: proceso exec detached DENTRO del supervisor; su salida va a
#    /run/nexa-barrier/watch.log (host: $RUN_DIR/barrier/watch.log):
docker exec -d -e NEXA_BARRIER_CANDIDATE=nexa-3020-candidate \
  -e NEXA_BARRIER_EVIDENCE_PATH=$EV nexa-3020-super \
  sh -c './scripts/staging_barrier_apply.sh watch "$0" "$1" 5432 5 "$2" >> /run/nexa-barrier/watch.log 2>&1' \
  "$IFACE" "$PG_IP" "$EV"

# 6) Marca de evidencia (jq vive en la imagen supervisor):
MARK=$(docker exec nexa-3020-super jq -r .mark "$EV"); echo "MARK=$MARK"
```

Notas: `--net host` hace que `iptables`/`ip route`/`/proc/net/nf_conntrack`
actúen/lean el netns del HOST (la barrera se aplica de verdad); el
docker.sock rw habilita `docker inspect` (IP efectiva PG) y el fencing del
watch (`docker update --restart=no` + `stop` sobre el candidato). El
supervisor monta el repo desplegado en `/work` — aplica EXACTAMENTE los
scripts hasheados en §A.3.

### B.4. Sesión QA (roles mínimos `["read"]`)

Sembrada ya en B.2 por `fase2_synthetic_db_build` →
`$RUN_DIR/qa/session.json` (modo 600; contiene `{token,csrf,expiresAt,
roles}`; el token NUNCA va a logs/pantalla). Roles `["read"]`: todos los
GET `*:control|read` pasan; las 43 rutas `admin` del
`AUTHV2_ROUTE_POLICY` responden 403 (demostrado por `--sweep`:
`fase2_qa_session_seed.cjs --sweep --app … --session-file …` → todas
403); toda mutación sigue triple-bloqueada (methodGuard + CSRF + rol PG
RO). El banner NO necesita `/api/environment` (admin): usa
`/api/health.env`+`.build` (público).

Expiración default 85 min (`--ttl-min`). Revocación manual:

```bash
docker run --rm --network nexa-3020-net \
  -v "$(pwd):/work" -w /work -v "$RUN_DIR/qa:/run/nexa-qa" \
  -e NODE_PATH=/app/node_modules \
  fase2-candidate:$SHA \
  node scripts/fase2_qa_session_seed.cjs \
    --db postgres://postgres:$DBPW@$PG_IP:5432/copydb \
    --revoke --session-file /run/nexa-qa/session.json
```

### B.5. Candidato (puerto SOLO loopback) (≤ T0+30)

```bash
SESSION_SECRET_SYN=$(openssl rand -hex 32)
docker run -d --name nexa-3020-candidate --network nexa-3020-net \
  --restart no --dns 127.0.0.11 \
  --ip 10.203.77.3 \
  -v "$RUN_DIR/barrier:/run/nexa-barrier:ro" \
  -e NEXA_SAFE_PROFILE=qa_readonly \
  -e VPS_DEPLOY=1 \
  -e VPS_PANEL_URL=http://127.0.0.1:3020 \
  -e NEXA_BARRIER_MARK=$MARK \
  -e NEXA_BARRIER_EVIDENCE=/run/nexa-barrier/evidence.json \
  -e DATABASE_URL=postgres://nexa_qa_ro:$RO_PW@$PG_IP:5432/copydb \
  -e SESSION_SECRET=$SESSION_SECRET_SYN -e PORT=5000 \
  -e TELEGRAM_BOT_TOKEN= -e TELEGRAM_CHAT_ID= \
  fase2-candidate:$SHA \
  node /app/scripts/staging_egress_guard.mjs -- node dist/index.cjs
```

`NEXA_BARRIER_MARK` = marca de la evidencia viva (§B.3 paso 6); si el
watchdog reaplica la barrera la marca ROTA — el rearranque del candidato
exige re-leyer `mark` de la evidencia nueva.

### B.6. Acceso del usuario (PC local — sin consola, sin IP pública)

En el PC del usuario (esta máquina tiene la clave
`C:\Users\JSLUI\.ssh\cascade_vps`):

```bash
node scripts/qa_stg_access.cjs
```

El helper abre `ssh -N -L 127.0.0.1:13020:10.203.77.3:5000` contra
`deploy@nexa-5-250-184-18.nip.io`, lee por SSH
`$HOME/nexa-3020-run/qa/session.json` (default `--remote-session`; el
shell remoto expande `$HOME`) y levanta un proxy en `127.0.0.1:3020` que
inyecta la sesión en el HTML solo mientras `Date.now() < expiresAt`.
Abrir **http://127.0.0.1:3020** en Chrome normal. Ctrl+C cierra
túnel+proxy. `node scripts/qa_stg_access.cjs --status` muestra estado
(sin token).

### B.7. Matriz de aceptación A1–A10 (todo PASS o rollback §B.9)

| # | Criterio | Comando/verificación | Umbral exacto |
|---|----------|----------------------|---------------|
| A1 | Nada publicado en el host (red --internal no admite -p) | `docker port nexa-3020-candidate` vacío; `ss -tln` sin :3020 | sin listener :3020 en host; acceso solo por túnel SSH a 10.203.77.3:5000 |
| A2 | IP pública muerta | `curl --connect-timeout 3 http://5.250.184.18:3020/` | timeout/conn refused |
| A3 | Health safe | `curl :3020/api/health` | `profile:"qa_readonly" degraded:true trading:"disabled" build:*-$SHA` |
| A4 | Badge entorno | `/api/health` → `env` | `VPS/STG` |
| A5 | Lectura UI | navegación por menú real (`/`,`/dca`,`/spot`,`/grid-isolated`,`/ama`,`/monitor`,`/wallet`,`/ai`,`/fiscal`,`/telegram`,`/backups`,`/guide`) | render sin gate; inventario /api por endpoint sin 5xx (registrar CADA 4xx por endpoint — no resumir) |
| A6 | Mutaciones | POST/PUT/PATCH/DELETE UI+API | 403 `safe_profile_read_only` en TODAS |
| A7 | Sesión | sembrada `expiresAt` corta (~20 s): tras expirar GET→401 y UI vuelve al gate `Vincular este dispositivo`; `--revoke`→401 | verificado |
| A8 | Invarianza BD | `canonicalSnapshot` pre/post (módulo `fase2_synthetic_db_build`) sobre el baseline en `$RUN_DIR/qa/fase2_synthetic_db_baseline.json` | diff vacío (la sesión QA ya está en el baseline) |
| A9 | Egress | watchdog (`watch.log`) + guard + `netblock` del ensayo | 0 intentos de conexión externa |
| A10 | Reloj | `$RUN_DIR/qa/cutoff_evidence.json` + acta | toda actuación VPS ≤ T0+90 min; cutoff armado ≤ minuto 10 |

Caso NULL de fees: en la ventana, con rol OWNER de la copia
`UPDATE institutional_dca_config SET execution_fees_json=NULL` →
GET `/api/institutional-dca/config` → 200 con defaults inyectados en
memoria y **cero UPDATE** (ya probado en `fase2_safe_boot_trial` boot2c) →
restaurar el valor.

### B.8. Limitaciones declaradas (endpoint/causa concretos)

- `/api/environment` y las 43 rutas `admin` del policy → 403 con
  `["read"]` (by design; el banner usa `/api/health.build`).
- `GET /api/institutional-dca/market-context/preview` → **503
  `market_data_isolated`** (fuente de precios aislada en perfil seguro —
  nunca crea exchange).
- `GET /api/backups` llama `df -h /opt` (GNU): en la imagen del
  candidato responde rápido; la página hace `refetchInterval` →
  `networkidle0` nunca se alcanza (causa del timeout de 45 s del ensayo
  previo — verificado: `client/src/pages/*.tsx` usan polling; la matriz
  usa `domcontentloaded`+settle).
- `/orion`, `/dashboard`, `/sistema`, `/apis` → **404 del router** SPA
  (solo existe API; NO hay UI ORIÓN — labels de menú que apunten ahí
  muestran 404, documentado en `fase2_browser_matrix.json.menu_summary`).
- Pairing normal (`POST /api/v2/auth/pair/redeem`) → 403 by design → se
  usa sesión pre-sembrada offline.

### B.9. Rollback ordenado (OBLIGATORIO en este orden)

```bash
docker update --restart=no nexa-3020-candidate || true
docker stop -t 15 nexa-3020-candidate || docker kill nexa-3020-candidate
docker inspect nexa-3020-candidate -f '{{.State.Status}}'   # DEBE ser exited
# revocar sesión QA (§B.4) si el cutoff aún no lo hizo
EV=/run/nexa-barrier/evidence.json
docker exec nexa-3020-super ./scripts/staging_barrier_apply.sh remove $IFACE $EV  # reglas PROPIAS
docker rm -f nexa-3020-super      # detiene el watchdog (vive como exec dentro)
docker rm -f nexa-3020-cutoff     # si seguía armado (no toca barrera/super)
docker rm nexa-3020-candidate
# Preservar: copia nexa-3020-db, $RUN_DIR/* (barrier+qa), logs, evidencias.
# NUNCA retirar la barrera permanente ni reglas ajenas; nunca con
# candidato vivo; el `remove` va ANTES de borrar el supervisor.
```

### B.10. Abort criteria (cualquiera ⇒ rollback §B.9)

- Publicación `0.0.0.0`/`::` o acceso público a :3020.
- Guard arranca con check denegado; IP efectiva PG divergente de `$PG_IP`.
- `/api/health` sin `qa_readonly`; mutación ≠ 403; diff canónico no
  vacío fuera del seed declarado.
- Intento de egress medido; pérdida de barrera no re-fenceada en ≤15 s
  (mirar `watch.log`); caída del supervisor = pérdida del watchdog.
- Sesión QA con privilegios de mutación efectivos.
- Reloj > T0+90 min.

---

## C. Evidencia laboratorio (local — no VPS)

`fase2_safe_boot_trial.json`, `fase2_browser_lab.json` (token redactado
`[REDACTED]` — la sesión pertenecía a la BD embebida `fase2lab-*`
destruida al terminar el ensayo), `fase2_browser_matrix.json`,
`browser_matrix_*.png`, `fase2_synthetic_db_baseline.json`.


> Corrección en ejecución (decisión del lead, antes del reloj efectivo): una red `--internal` no admite publicación de puertos, por lo que el candidato usa IP fija `10.203.77.3` y el túnel SSH existente apunta directamente a `10.203.77.3:5000` (`qa_stg_access.cjs --remote-target`). Sin listener alguno en el host.

> Corrección (lead, antes de actuación VPS): una red `--internal` no admite publicación de puertos; el candidato usa IP fija `10.203.77.3` y el túnel SSH existente apunta a `10.203.77.3:5000` (`qa_stg_access.cjs --remote-target`). Sin listener en el host.

## D. Correcciones descubiertas en la ejecución real (ventana 15:52:59Z)

| # | Hallazgo | Corrección aplicada |
|---|----------|--------------------|
| D1 | Red `--internal` no admite `-p` | Candidato con IP fija; túnel SSH a `IP:5000` (`qa_stg_access.cjs --remote-target`) |
| D2 | Subred 10.203.77.0/24 ocupada por `nexa-win-net` | Usar `10.203.78.0/24` (PG .2, candidato .3, cutoff `--ip` .4: asignar IP fija a TODOS para evitar colisión con IP automática) |
| D3 | Cadena `NEXA-STG-EGRESS` ya usada por la barrera viva de otro candidato | `NEXA_BARRIER_CHAIN=NEXA-3020-EGRESS` (parametrizado; default intacto) |
| D4 | Dos watchdogs en bridges distintos se peleaban por «primer -A» | `first_rule` ignora saltos de barreras PARES `-i <otra iface> -j NEXA-*EGRESS`; el resto de reglas previas siguen contando |
| D5 | `docker.io` (cliente API 1.41) rechazado por el daemon (mín. 1.44) | `-e DOCKER_API_VERSION=1.44` en supervisor, watchdog y cutoff |
| D6 | `git archive` en Windows pierde el bit de ejecución | Invocar `bash scripts/staging_barrier_apply.sh …` |
| D7 | Guard `neg.gateway` exige gateway por defecto (inexistente en `--internal`) | `-e NEXA_GUARD_GATEWAY_IP=<gateway del bridge>` (sonda real de INPUT a 10.203.78.1:80 → timeout) |
| D8 | Ficheros creados por contenedores quedan root | `chown` vía contenedor para que `deploy` lea `session.json` |
