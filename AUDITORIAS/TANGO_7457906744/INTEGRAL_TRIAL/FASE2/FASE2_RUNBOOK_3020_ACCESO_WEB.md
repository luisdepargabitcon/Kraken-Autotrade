# FASE2 — Runbook: recuperación del acceso web a STAGING por :3020 (PROPUESTA — NO EJECUTADA)

Orden TANGO 7992700121 · preparada desde `integration/bot-integral-20261218`
(HEAD pendiente del gate final). **Ningún paso de este documento se ha
ejecutado en el VPS ni se ejecutará sin autorización expresa del
propietario.** Complementa `FASE2_VENTANA_STAGING_PROPUESTA.md` (ventana
de 90 min ya ensayada): añade el acceso web de Luis y el mecanismo de
sesión QA probado en laboratorio local con navegador real.

## 0. Objetivo y resultado esperado

Restaurar para Luis el acceso de solo-lectura a la UI del candidato de
staging en `http://127.0.0.1:3020` a través de un túnel SSH, con:

- Copia desechable nueva de staging-db (el candidato `971ac9aa`
  permanece **detenido**; no se reutiliza).
- Perfil `qa_readonly` + rol PG RO + guard `staging_egress_guard.mjs` +
  barrera iptables §9 (marca rotada nueva).
- UI inequívocamente STAGING (badge `VPS/STG` vía `VPS_DEPLOY=1`) y
  solo-lectura (toda mutación → `403 safe_profile_read_only`).
- URL pública `http://5.250.184.18:3020` **permanece muerta**: el puerto
  se publica solo en loopback del host.

## 1. Arquitectura de acceso

```
Luis (PC)                      VPS 5.250.184.18
─────────                      ───────────────
ssh -L 3020:127.0.0.1:3020  →  sshd (deploy)
http://127.0.0.1:3020          loopback:3020 ── docker-proxy ── candidato:5000
                               (publicación docker: -p 127.0.0.1:3020:5000)
                               red interna --internal: sin ruta externa
                               barrera NEXA-*: solo PG efectiva autorizada
```

- El túnel de Luis se autentica con la clave existente (`deploy@nexa-5-250-184-18.nip.io`),
  sin cambios de sshd ni apertura de firewall.
- docker-proxy en `127.0.0.1` evita exposición pública aunque la barrera
  cayera; la red `--internal` evita egress aunque docker-proxy esté vivo.

## 2. Preflight (todo TRUE antes de hora 0)

| # | Check | Evidencia |
|---|-------|-----------|
| P1 | Candidato `971ac9aa` `Exited` (permanece detenido) | `docker inspect` |
| P2 | Imagen `fase2-candidate:<SHA-final>` construida desde `git archive` del SHA (digest registrado) | `docker image inspect` |
| P3 | Copia desechable `nexa-3020-db` restaurada en `nexa-3020-net --internal` | `pg_isready` |
| P4 | Rol PG RO (`nexa_qa_ro`) creado en la copia y GRANT SELECT | `psql` |
| P5 | Sesión QA pre-sembrada offline (§4) + snippet emitido | acta |
| P6 | Barrera §9 + watchdog (scripts = hash del repo) | `sha256sum` |
| P7 | Puerto 3020 del host libre y sin publicación externa | `ss -tlnp` |
| P8 | Backups/staging-db real/legacy REAL: inventariados, sin tocar | `docker ps -a` |

## 3. Secuencia (host staging — comandos exactos)

```bash
SHA=<sha-final-gate-verde>
EV=/run/nexa-barrier/evidence.json

# 1) Copia desechable (restaurar dump autorizado — ya ensayado):
docker network create --internal nexa-3020-net
docker run -d --name nexa-3020-db --network nexa-3020-net \
  -e POSTGRES_PASSWORD=<copia> postgres:16.11
# ... pg_restore del dump autorizado + rol RO + GRANT SELECT ...
PG_IP=$(docker inspect nexa-3020-db -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}')

# 2) Barrera §9 con IP efectiva exacta + watchdog con fencing:
IFACE=$(docker network inspect nexa-3020-net -f '{{index .Options "com.docker.network.bridge.name"}}')
NEXA_BARRIER_PG_CONTAINER=nexa-3020-db \
  ./staging_barrier_apply.sh apply $IFACE $PG_IP 5432 $EV
NEXA_BARRIER_CANDIDATE=nexa-3020-candidate NEXA_BARRIER_EVIDENCE_PATH=$EV \
  ./staging_barrier_apply.sh watch $IFACE $PG_IP 5432 5 $EV &
MARK=$(jq -r .mark $EV)

# 3) Sesión QA pre-sembrada OFFLINE sobre la copia (§4).
# 4) Candidato: puerto solo en loopback del host:
docker run -d --name nexa-3020-candidate --network nexa-3020-net \
  --restart no --dns 127.0.0.11 \
  -p 127.0.0.1:3020:5000 \
  -v /run/nexa-barrier:/run/nexa-barrier:ro \
  -e NEXA_SAFE_PROFILE=qa_readonly \
  -e VPS_DEPLOY=1 \
  -e VPS_PANEL_URL=http://127.0.0.1:3020 \
  -e NEXA_BARRIER_MARK=$MARK \
  -e NEXA_BARRIER_EVIDENCE=/run/nexa-barrier/evidence.json \
  -e DATABASE_URL=postgres://nexa_qa_ro:<ro>@$PG_IP:5432/<copydb> \
  -e SESSION_SECRET=<staging> -e PORT=5000 \
  fase2-candidate:$SHA \
  node /app/scripts/staging_egress_guard.mjs -- node dist/index.cjs

# 5) Verificar SOLO loopback:
ss -tlnp | grep 3020        # DEBE ser 127.0.0.1:3020
curl -s http://127.0.0.1:3020/api/health   # status:ok profile:qa_readonly
curl -s http://5.250.184.18:3020/ --connect-timeout 3 || echo "public dead OK"
```

## 4. Sesión QA pre-sembrada (mecanismo ensayado en laboratorio)

El pairing normal (`POST /api/v2/auth/pair/redeem`) está bloqueado por
`safeProfileMethodGuard` (403). Por tanto la sesión se siembra offline
sobre la copia — probado con navegador real (evidencia
`fase2_browser_review.json`):

```bash
TOKEN=$(openssl rand -hex 32); CSRF=$(openssl rand -hex 16)
docker exec nexa-3020-db psql -U postgres -d <copydb> -c "
INSERT INTO nexa_auth_devices (name, secret_hash, roles_json, created_at, last_seen_at, is_active)
 VALUES ('qa-web-readonly-device', '<sha256-hex de secret ficticio>', '[\"read\",\"admin\"]', now(), now(), true);
INSERT INTO nexa_auth_sessions (token_hash, device_name, roles_json, csrf_hash, expires_at, created_at)
 VALUES ('$(echo -n $TOKEN | openssl sha256 -r | cut -d' ' -f1)', 'qa-web-readonly-device',
         '[\"read\",\"admin\"]', '$(echo -n $CSRF | openssl sha256 -r | cut -d' ' -f1)',
         now()+interval '90 minutes', now());"
```

> Nota: ajustar al esquema exacto verificado en la copia (el laboratorio
> usó `scripts/fase2_browser_lab.cjs`, que genera esta seed y emite el
> `SESSION_SNIPPET`). Roles `["read","admin"]`: `admin` solo desbloquea
> GETs con política admin (p.ej. `/api/environment` para el badge);
> **toda mutación sigue triple-bloqueada** (methodGuard 403 + CSRF +
> rol PG RO).

### Instrucción para Luis (un solo paso)

1. `ssh -L 3020:127.0.0.1:3020 deploy@nexa-5-250-184-18.nip.io`
2. Abrir `http://127.0.0.1:3020` → aparece el gate de vinculación.
3. F12 → Consola → pegar el **SESSION_SNIPPET** entregado en el acta:

```js
sessionStorage.setItem('nexa.authv2.session', '{"token":"<TOKEN>","expiresAt":<ts>,"roles":["read","admin"],"csrf":"<CSRF>"}');
(() => { const o = window.fetch.bind(window); window.fetch = (i, n) => {
  try { const u = typeof i === "string" ? i : (i && i.url) || "";
    if (u.startsWith("/api") || u.includes(location.origin + "/api")) {
      const s = JSON.parse(sessionStorage.getItem("nexa.authv2.session") || "null");
      if (s && s.token) { const h = new Headers((n && n.headers) || (i && i.headers) || {});
        if (!h.has("authorization")) h.set("authorization", "Bearer " + s.token);
        n = { ...(n || {}), headers: h }; } } } catch {}
  return o(i, n); }; })();
location.reload();
```

El wrapper `fetch` es **necesario y local al navegador**: el bundle
compilado realiza varias lecturas con `fetch` crudo sin `Authorization`
(limitación pre-existente del build — documentada). No es bypass: el
token es la autenticación y el servidor la valida en cada request; sin
él, todo sigue 401.

## 5. Matriz de aceptación (todo PASS o rollback §7)

| # | Criterio | Verificación | Umbral |
|---|----------|--------------|--------|
| A1 | Puerto solo loopback | `ss -tlnp` | `127.0.0.1:3020`, sin `0.0.0.0` |
| A2 | URL pública muerta | curl a `5.250.184.18:3020` | timeout/denegada |
| A3 | Health | GET /api/health | `profile=qa_readonly,degraded:true,trading:disabled` |
| A4 | Badge STAGING | `/api/environment` + UI | `env:"VPS/STG"` |
| A5 | Lectura UI | Luis navega Home/DCA/SPOT/GRID/Fiscal/Wallet/Monitor/Telegram/Backups | render + datos de la copia |
| A6 | Mutaciones | cualquier POST/PUT/PATCH/DELETE desde la UI y por API | 403 `safe_profile_read_only` |
| A7 | Sesión | caducar/expulsar → gate de vinculación | verificado |
| A8 | Invarianza | diff canónico de la copia pre/post ventana | solo seed de sesión + 0 mutaciones |
| A9 | Egress | watchdog + netblock instrumentado | 0 intentos externos |
| A10 | Duración | reloj | ≤90 min; cierre por rollback |

## 6. Limitaciones declaradas (con endpoint/causa)

- `GET /api/environment` exige rol `admin` (policy `AUTHV2_ROUTE_POLICY`)
  → la sesión QA lleva `["read","admin"]`; sin él, el badge no renderiza.
- El bundle usa `fetch` crudo sin `Authorization` en páginas
  (`client/src/pages/Spot.tsx`, etc.) → se resuelve con el wrapper del
  snippet; sin él esas lecturas dan 401 (pre-existente del build).
- Rutas no enrutadas en la SPA: `/dashboard`, `/orion`, `/sistema`,
  `/apis` → 404 del router (pre-existente; rutas reales: `/`, `/dca`,
  `/spot`, `/grid-isolated`, `/fiscal`, `/wallet`, `/monitor`,
  `/telegram`, `/backups`).
- Auth normal por pairing = POST bloqueado por diseño del perfil → se
  usa sesión pre-sembrada (§4).

## 7. Rollback ordenado (OBLIGATORIO en este orden)

```bash
docker update --restart=no nexa-3020-candidate || true
docker stop -t 10 nexa-3020-candidate || docker kill nexa-3020-candidate
docker inspect nexa-3020-candidate -f '{{.State.Status}}'   # exited
# Barrera y watchdog permanecen hasta exited verificado; luego:
kill <wpid> || true
./staging_barrier_apply.sh remove $IFACE $EV
docker rm nexa-3020-candidate
# La copia desechable + evidencia quedan preservadas bajo aislamiento.
```

Nunca retirar la barrera con el candidato vivo.

## 8. Abort criteria (cualquiera ⇒ rollback §7)

- Publicación en `0.0.0.0`/`::` o acceso público a :3020.
- Guard arranca con algún check denegado; IP efectiva PG divergente.
- Health sin `qa_readonly`; mutación que no sea 403; escritura residual
  en diff canónico (fuera del seed autorizado).
- Intento de egress medido; pérdida de barrera no fenciada en ≤15 s.
- Sesión QA con privilegios de mutación efectivos.
- Expira la ventana de 90 min.

## 9. Evidencia laboratorio (ya obtenida, local — no VPS)

`fase2_browser_lab.json` + `fase2_browser_review.json` + screenshots
`browser_*.png`: Chrome real + CDP, sesión pre-sembrada → 34 GETs 200 /
0×401, `/dca` renderiza fixture `QA-SYN/USD`, mutaciones 403 (incl.
`pair/redeem` y `fisco/sync/manual`), sesión expirada → gate. Build =
`dist/index.cjs` + `dist/public` del HEAD bajo orden.
