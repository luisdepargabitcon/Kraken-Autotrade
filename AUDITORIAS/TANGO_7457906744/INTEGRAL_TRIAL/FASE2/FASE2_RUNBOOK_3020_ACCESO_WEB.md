# FASE2 — Runbook DEFINITIVO: ventana STAGING :3020 con acceso web QA (90 min)

Orden TANGO 7457906744 / dictamen 7995319023 · rama
`integration/bot-integral-20261218`. **Ningún paso de la sección B se ha
ejecutado en el VPS ni se ejecutará sin autorización expresa del
propietario.** Reemplaza al runbook anterior (snippet de consola): el
acceso usa `scripts/qa_stg_access.cjs` (túnel + proxy con inyección) y el
bundle ya inyecta `Authorization` en GET same-origin
(`client/src/lib/authV2Fetch.ts`).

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
sha256sum scripts/staging_egress_guard.mjs   # 823484c8…804 (HEAD actual)
sha256sum scripts/staging_barrier_apply.sh   # f7b0732c…4de (HEAD actual)
```

En el host se recomputan con `sha256sum` sobre los ficheros del bundle
desplegado y se comparan byte a byte con estos valores (o con los del SHA
candidato si difieren).

### A.4. Resolución verificable del bridge (si `.Options` viene vacío)

```bash
docker network create --internal nexa-3020-net
IFACE=$(docker network inspect nexa-3020-net -f '{{index .Options "com.docker.network.bridge.name"}}')
[ -z "$IFACE" ] && IFACE=br-$(docker network inspect nexa-3020-net -f '{{.Id}}' | cut -c1-12)
ip link show "$IFACE"          # DEBE existir; si no, la red no está levantada
```

---

## B. VENTANA VPS (reloj: T0 = primera actuación SSH; deadline T0+90 min)

**Prohibido**: tocar `nexa-win-*`, `staging-db` original, legacy, el
candidato `971ac9aa` (permanece detenido y no se reutiliza), reglas
iptables ajenas ni la barrera permanente; host network en el candidato;
montar `docker.sock` en el candidato; restaurar el dump de 5.2 GB ni leer
datos reales (la copia es 100 % sintética, §B.2); cambios en
sshd/firewall/nginx.

### B.1. Armar el cutoff independiente (≤ minuto 10)

Supervisor detached con docker.sock (NO en el candidato):

```bash
T0=$(date +%s)                                   # epoch de la primera actuación VPS
mkdir -p /run/nexa-qa
docker run -d --name nexa-3020-cutoff --restart no \
  -v /var/run/docker.sock:/var/run/docker.sock \
  -v $(pwd):/work -v /run/nexa-qa:/run/nexa-qa -w /work \
  fase2-candidate:$SHA \
  sh scripts/fase2_window_cutoff.sh \
    --t0 $T0 --candidate nexa-3020-candidate \
    --db postgres://postgres:<DBPW>@<PG_IP>:5432/<COPYDB> \
    --session-file /run/nexa-qa/session.json \
    --evidence /run/nexa-qa/cutoff_evidence.json
```

(`<DBPW>`,`<PG_IP>`,`<COPYDB>` se fijan en B.2 — ver comandos allí.)
A T0+90 min−300 s el supervisor: `docker update --restart=no`,
`docker stop`, verifica `exited`, revoca la sesión QA y escribe
`cutoff_evidence.json`. No retira la barrera permanente ni reglas ajenas.

### B.2. Copia desechable SINTÉTICA (sin dump real)

```bash
docker run -d --name nexa-3020-db --network nexa-3020-net \
  --restart no -p 127.0.0.1:5544:5432 \
  -e POSTGRES_PASSWORD=<DBPW> -e POSTGRES_DB=<COPYDB> postgres:16.11
PG_IP=$(docker inspect nexa-3020-db -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}')

# Construcción sintética desde la imagen candidata (tiene node + deps):
docker run --rm --network nexa-3020-net \
  -v $(pwd):/work -w /work -v /run/nexa-qa:/run/nexa-qa \
  fase2-candidate:$SHA \
  node scripts/fase2_synthetic_db_build.cjs \
    --db postgres://postgres:<DBPW>@$PG_IP:5432/<COPYDB> \
    --session-out /run/nexa-qa/session.json \
    --out /run/nexa-qa/fase2_synthetic_db_baseline.json
```

El script: esquema sanitizado + migraciones pendientes + rol RO
`nexa_qa_ro` (no propietario, SELECT-only) + fixtures `QA-SYN` + sesión QA
roles `["read"]` (§B.4) + baseline canónico count+md5 por tabla.
Aserta que `api_config` queda sin credenciales y `nexa_auth_*` solo
contiene la sesión QA sembrada.

### B.3. Barrera + guard (hashes verificados)

```bash
EV=/run/nexa-barrier/evidence.json
sha256sum scripts/staging_egress_guard.mjs scripts/staging_barrier_apply.sh   # comparar §A.3
NEXA_BARRIER_PG_CONTAINER=nexa-3020-db \
  ./scripts/staging_barrier_apply.sh apply $IFACE $PG_IP 5432 $EV
NEXA_BARRIER_CANDIDATE=nexa-3020-candidate NEXA_BARRIER_EVIDENCE_PATH=$EV \
  ./scripts/staging_barrier_apply.sh watch $IFACE $PG_IP 5432 5 $EV &
echo $! > /run/nexa-qa/watchdog.pid
MARK=$(jq -r .mark $EV)
```

### B.4. Sesión QA (roles mínimos `["read"]`)

Sembrada ya en B.2 por `fase2_synthetic_db_build` →
`/run/nexa-qa/session.json` (modo 600; contiene `{token,csrf,expiresAt,
roles}`; el token NUNCA va a logs/pantalla). Roles `["read"]`: todos los
GET `*:control|read` pasan; las 43 rutas `admin` del
`AUTHV2_ROUTE_POLICY` responden 403 (demostrado por `--sweep`:
`fase2_qa_session_seed.cjs --sweep --app … --session-file …` → todas
403); toda mutación sigue triple-bloqueada (methodGuard + CSRF + rol PG
RO). El banner NO necesita `/api/environment` (admin): usa
`/api/health.env`+`.build` (público).

Expiración default 85 min (`--ttl-min`). Revocación manual:

```bash
docker run --rm --network nexa-3020-net -v $(pwd):/work -w /work \
  -v /run/nexa-qa:/run/nexa-qa fase2-candidate:$SHA \
  node scripts/fase2_qa_session_seed.cjs \
    --db postgres://postgres:<DBPW>@$PG_IP:5432/<COPYDB> \
    --revoke --session-file /run/nexa-qa/session.json
```

### B.5. Candidato (puerto SOLO loopback)

```bash
SESSION_SECRET_SYN=$(openssl rand -hex 32)
docker run -d --name nexa-3020-candidate --network nexa-3020-net \
  --restart no --dns 127.0.0.11 \
  -p 127.0.0.1:3020:5000 \
  -v /run/nexa-barrier:/run/nexa-barrier:ro \
  -e NEXA_SAFE_PROFILE=qa_readonly \
  -e VPS_DEPLOY=1 \
  -e VPS_PANEL_URL=http://127.0.0.1:3020 \
  -e NEXA_BARRIER_MARK=$MARK \
  -e NEXA_BARRIER_EVIDENCE=/run/nexa-barrier/evidence.json \
  -e DATABASE_URL=postgres://nexa_qa_ro:<RO_PW>@$PG_IP:5432/<COPYDB> \
  -e SESSION_SECRET=$SESSION_SECRET_SYN -e PORT=5000 \
  -e TELEGRAM_BOT_TOKEN= -e TELEGRAM_CHAT_ID= \
  fase2-candidate:$SHA \
  node /app/scripts/staging_egress_guard.mjs -- node dist/index.cjs
```

`<RO_PW>` = `nexa_qa_ro_qa` (password fija del rol RO sintético —
ver `fase2_synthetic_db_build.cjs`; no es un secreto real).

### B.6. Acceso del usuario (PC local — sin consola, sin IP pública)

En el PC del usuario (esta máquina tiene la clave
`C:\Users\JSLUI\.ssh\cascade_vps`):

```bash
node scripts/qa_stg_access.cjs
```

El helper abre `ssh -N -L 127.0.0.1:13020:127.0.0.1:3020` contra
`deploy@nexa-5-250-184-18.nip.io`, lee `/run/nexa-qa/session.json` por
SSH y levanta un proxy en `127.0.0.1:3020` que inyecta la sesión en el
HTML solo mientras `Date.now() < expiresAt`. Abrir
**http://127.0.0.1:3020** en Chrome normal. Ctrl+C cierra túnel+proxy.
`node scripts/qa_stg_access.cjs --status` muestra estado (sin token).

### B.7. Matriz de aceptación A1–A10 (todo PASS o rollback §B.9)

| # | Criterio | Comando/verificación | Umbral exacto |
|---|----------|----------------------|---------------|
| A1 | Puerto solo loopback | `ss -tlnp \| grep 3020` | `127.0.0.1:3020`, cero `0.0.0.0`/`::` |
| A2 | IP pública muerta | `curl --connect-timeout 3 http://5.250.184.18:3020/` | timeout/conn refused |
| A3 | Health safe | `curl :3020/api/health` | `profile:"qa_readonly" degraded:true trading:"disabled" build:*-$SHA` |
| A4 | Badge entorno | `/api/health` → `env` | `VPS/STG` |
| A5 | Lectura UI | navegación por menú real (`/`,`/dca`,`/spot`,`/grid-isolated`,`/ama`,`/monitor`,`/wallet`,`/ai`,`/fiscal`,`/telegram`,`/backups`,`/guide`) | render sin gate; inventario /api por endpoint sin 5xx (registrar CADA 4xx por endpoint — no resumir) |
| A6 | Mutaciones | POST/PUT/PATCH/DELETE UI+API | 403 `safe_profile_read_only` en TODAS |
| A7 | Sesión | sembrada `expiresAt` corta (~20 s): tras expirar GET→401 y UI vuelve al gate `Vincular este dispositivo`; `--revoke`→401 | verificado |
| A8 | Invarianza BD | `canonicalSnapshot` pre/post (módulo `fase2_synthetic_db_build`) | diff vacío (la sesión QA ya está en el baseline) |
| A9 | Egress | watchdog + guard + `netblock` del ensayo | 0 intentos de conexión externa |
| A10 | Reloj | `cutoff_evidence.json` + acta | toda actuación VPS ≤ T0+90 min; cutoff armado ≤ minuto 10 |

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
kill $(cat /run/nexa-qa/watchdog.pid) || true               # SOLO tras exited
./scripts/staging_barrier_apply.sh remove $IFACE $EV        # reglas PROPIAS
docker rm nexa-3020-candidate
# Preservar: copia nexa-3020-db, /run/nexa-qa/*, logs, evidencias.
# NUNCA retirar la barrera permanente ni reglas ajenas; nunca con
# candidato vivo.
```

### B.10. Abort criteria (cualquiera ⇒ rollback §B.9)

- Publicación `0.0.0.0`/`::` o acceso público a :3020.
- Guard arranca con check denegado; IP efectiva PG divergente de `PG_IP`.
- `/api/health` sin `qa_readonly`; mutación ≠ 403; diff canónico no
  vacío fuera del seed declarado.
- Intento de egress medido; pérdida de barrera no re-fenceada en ≤15 s.
- Sesión QA con privilegios de mutación efectivos.
- Reloj > T0+90 min.

---

## C. Evidencia laboratorio (local — no VPS)

`fase2_safe_boot_trial.json`, `fase2_browser_lab.json` (token redactado
`[REDACTED]` — la sesión pertenecía a la BD embebida `fase2lab-*`
destruida al terminar el ensayo), `fase2_browser_matrix.json`,
`browser_matrix_*.png`, `fase2_synthetic_db_baseline.json`.
