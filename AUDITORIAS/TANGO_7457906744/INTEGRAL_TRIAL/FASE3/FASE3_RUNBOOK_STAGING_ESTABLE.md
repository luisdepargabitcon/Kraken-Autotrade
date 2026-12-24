# FASE3 — Runbook definitivo: acceso STAGING estable de solo lectura (PREPARADO — NO EJECUTADO)

Orden 8013600848 · rama `integration/bot-integral-20261218`. **Ningún paso de este documento se ha ejecutado ni se ejecutará en el VPS sin autorización expresa del propietario** (ver `FASE3_SOLICITUD_PROPIETARIO.md`). La autorización temporal de la ventana 3020 (7995319023) está **caducada y cerrada**; no se reutiliza. Consolida el runbook `FASE2_RUNBOOK_3020_ACCESO_WEB.md` y sus correcciones D1–D8.

Diferencia clave: **acceso estable QA ≠ promoción operativa.** Aquí solo se ve un candidato de solo lectura sobre datos sintéticos. No hay REAL, ni venue, ni credenciales.

## 0. Alcance técnico (qué es y qué no es)

| Es | No es |
|---|---|
| Mismo runtime certificado (`server/client/Dockerfile` idénticos a CI 51370588981; ver acta) en perfil `qa_readonly` | Motores IDCA/SPOT/GRID/AMA en marcha, schedulers, shadow |
| Copia **nueva sintética** (esquema sanitizado + migraciones + fixtures `QA-SYN`) con rol DB no propietario | Copia/dump de `krakenbot-staging-db`, legacy `kraken-bot-*` ni datos de producción |
| Red `--internal` sin ruta + barrera por interfaz + guard fail-closed + watchdog | Conectividad a exchange, Telegram, DNS externo |
| Acceso por túnel SSH existente (loopback del PC) | Puerto :3020 HTTP público; cambios en proxy/nginx de producción |

## 1. Precondiciones: acreditadas vs pendientes

| Precondición | Estado | Evidencia |
|---|---|---|
| Runtime certificado en CI | **Acreditada** | run 51370588981 (17/17) y 51374413481/51376553289 (verificados por el dictamen 8013600848) |
| Guard 14 sondas, `barrier_link` exacto | **Acreditada** | ventana 3020: 14/14 PASS |
| Cutoff independiente + revocación de sesión | **Acreditada** | `ventana3020/cutoff_evidence.json` |
| Diff canónico 158 tablas (0 escrituras del candidato) | **Acreditada** | `diff_mid.json` vacío; `diff_final.json` solo `nexa_auth_sessions` (revocación) |
| Barreras pares por interfaz (v4+v6, no ignorables si misma iface/genérico/destino no-NEXA) | **Acreditada en CI tras este cambio** | paso `staging_barrier_peer_test.sh` (ver acta FASE3) |
| Vista local reproducible (`qa_local_view`) | **Acreditada en entorno Cascade** | `FASE3/fase3_local_view_evidence.json` |
| Expiración natural de sesión en VPS | **Pendiente** (observada solo en laboratorio) | se evidenciará en el primer arranque autorizado |
| Watchdog fencing sobre candidato vivo en VPS | **Pendiente** (cubierto en CI) | prueba controlada al inicio de la ventana autorizada |
| Validación visual del usuario | **Pendiente, separada; no bloquea esta preparación** | — |
| Autorización del propietario | **Pendiente** | `FASE3_SOLICITUD_PROPIETARIO.md` |

## 2. Inventario de recursos propios (sin colisiones)

Se verificó contra el estado real del VPS tras el cierre (docker ps/iptables, acta de cierre). Recursos **ajenos que no se tocan**: `nexa-win-super`, `nexa-win-db`, `nexa-win-net` (10.203.77.0/24, bridge `br-1f7856af728d`, cadena `NEXA-STG-EGRESS`), `krakenbot-staging-*`, `kraken-bot-*` (legacy REAL), `cuadraturno-*`, `locusmia-*`, `xunto-*`, `971ac9aa`, reglas DOCKER-USER permanentes (`br-d94fdf6f264c`, `ens6` 5435/3020/3000).

Recursos **propios** (nombres nuevos, todos con prefijo `nexa-stg-`; la ventana usó `nexa-3020-*`, que permanecen detenidos y preservados — no se reutilizan):

| Recurso | Valor | Notas |
|---|---|---|
| Red | `nexa-stg-net` `--internal` subred **10.203.79.0/24** (78 = ventana 3020, 77 = nexa-win) | verificar libre: `docker network ls -q \| xargs docker network inspect -f '{{range .IPAM.Config}}{{.Subnet}}{{end}}'` |
| IPs fijas | PG `.2`, candidato `.3`, renovador `.4`, cutoff `.5` | **todas** con `--ip` (D2) |
| Cadena iptables | `NEXA_BARRIER_CHAIN=NEXA-STG-QA-EGRESS` (v6: `…6`) | nombre único (D3), ≤28 car. incl. sufijo `-NEW` |
| Contenedores | `nexa-stg-db`, `nexa-stg-candidate`, `nexa-stg-super`, `nexa-stg-renewer`, `nexa-stg-cutoff` | |
| Estado host | `$HOME/nexa-stg-run/{barrier,qa}` modo 700/600 | `chown` vía contenedor para lectura por `deploy` (D8) |
| Imagen | `fase2-candidate:<SHA>` + `nexa-stg-super:<SHA>` | digest registrado en el acta antes de arrancar |

## 3. Candidato, digest y hashes

```bash
SHA=<SHA runtime certificado a fecha de autorización>     # git rev-parse --short=8 HEAD en el repo
git archive --format=tar.gz -o cand_$SHA.tgz $SHA          # procedencia reproducible
md5sum cand_$SHA.tgz                                       # comparar tras scp
# VPS: tar -xzf; docker build --build-arg GIT_COMMIT=$SHA -t fase2-candidate:$SHA .
docker image inspect fase2-candidate:$SHA -f '{{.Id}}'     # digest → acta
sha256sum scripts/staging_egress_guard.mjs scripts/staging_barrier_apply.sh   # host == git show $SHA:<path> | sha256sum
```

El bit de ejecución se pierde con `git archive` en Windows: invocar siempre `bash scripts/staging_barrier_apply.sh …` (D6).

## 4. Aislamiento fail-closed (antes de cada boot/restart y tras reboot)

1. **Barrera**: `bash scripts/staging_barrier_apply.sh apply|verify` con `NEXA_BARRIER_PG_CONTAINER` (IP efectiva exacta) y `NEXA_BARRIER_CHAIN` propio, **solo desde `nexa-stg-super`** (`--cap-add NET_ADMIN --net host`; `deploy` no tiene sudo). Verificación: contenido exacto (6 reglas v4, 1 DROP v6), precedencia, conntrack, IP efectiva PG.
2. **Barreras pares (D4)**: se ignoran únicamente saltos `-i <OTRA iface> -j NEXA-*EGRESS[6]` delante del propio. **No** se ignoran: misma interfaz con otra cadena, saltos genéricos sin `-i`, saltos de la otra iface a cadenas no-NEXA. Probado en CI en IPv4 e IPv6, y sin alterar la cadena de la otra barrera (hash idéntico).
3. **Guard** (entrypoint): 14 sondas reales (config, anti-evasión sin docker.sock/NET_ADMIN, DB alcanzable, ip/ipv6/canario/DNS/gateway/host bloqueados, `barrier_link`). En `--internal` no hay gateway por defecto: `NEXA_GUARD_GATEWAY_IP=<gw del bridge>` (D7). Sin evidencia fresca (≤`NEXA_BARRIER_MAX_AGE_S`) o con marca antigua ⇒ el guard **deniega el arranque**.
4. **Reboot**: las reglas iptables son de runtime. El candidato usa `--restart no`. El supervisor (`--restart unless-stopped`, único con `NET_ADMIN`) ejecuta al arrancar `apply → verify → rotación de marca → docker start nexa-stg-candidate`; si `verify` falla, el candidato permanece detenido. Si dockerd reinicia con la barrera perdida, el guard rechaza la marca antigua. **Cambio concreto pendiente de implementar tras autorización**: script `staging_supervisor_boot.sh` (bucle apply/verify/start) y su prueba en el gate (extiende `reboot-sim`).
5. **Watchdog** (sondeo 5 s, fencing `docker update --restart=no` + `stop`, evidencia en cuarentena). Aviso permanente: es por sondeo; entre pérdida y cercado transcurren ≤5 s + stop. La contención principal es la red `--internal` sin ruta (aislamiento estructural), no el watchdog.
6. **Corte de seguridad ante fallo**: cualquier `perdida`/`FAILS≥3`, guard denegado, diff canónico no vacío o intento de egress ⇒ rollback §9.
7. `DOCKER_API_VERSION=1.44` en supervisor, watchdog, renovador y cutoff (D5).

## 5. DB y datos

Por defecto: **copia nueva sintética**, construida **dentro de la red aislada** con `scripts/fase2_synthetic_db_build.cjs` (esquema `staging_schema_sanitized.sql` + migraciones + fixtures `QA-SYN` + rol RO no propietario `nexa_qa_ro` + baseline canónico 158 tablas). Sin secretos/credenciales/dispositivos/sesiones reales: el script aserta `api_config` y tokens vacíos. **No** se conecta a `krakenbot-staging-db`, legacy ni REAL, ni se restaura el dump de 5.2 GB.

Alternativa **opcional y separada** (requiere autorización individual, §8 de la solicitud): copia saneada del backup ya existente; solo tras sanitización demostrable (`api_config`, `telegram_*`, `nexa_auth_*`, `devices`, claves) y sin acceder al original ni a REAL. Si no puede verificarse la sanitización, se usa la sintética. No se supone que datos reales puedan extraerse.

## 6. Autenticación y expiración

- Rol de sesión QA mínimo `["read"]` (barrido: 43 rutas `admin` → 403; `/api/environment` no es necesario, el banner usa `/api/health`).
- TTL de sesión **4 h**, renovada por `nexa-stg-renewer` (contenedor propio, red interna, credenciales **solo** de la copia sintética; revoca la sesión anterior y reescribe `session.json` 600). Revocación inmediata: `fase2_qa_session_seed.cjs --revoke`. Al cierre/cutoff el renovador se detiene antes de revocar.
- Token solo en memoria del helper local; nunca en URL, repo, log ni acta. El pairing normal (POST) sigue bloqueado por `safeProfileMethodGuard`.

## 7. Acceso persistente — opciones y URL real

| Opción | URL real | Cambios necesarios | Estado |
|---|---|---|---|
| **A (recomendada): túnel privado existente** | `http://127.0.0.1:3020` en el PC del usuario (proxy local → `ssh -L` por la clave `deploy` existente → `10.203.79.3:5000` en red interna) | **Ninguno en el VPS** (sin sshd/firewall/nginx; sin `-p`; sin listener en el host). Helper `scripts/qa_stg_access.cjs --remote-target 10.203.79.3:5000` | Probada en la ventana 3020 |
| B: entrada HTTPS dedicada/restringida | **No consta ninguna entrada dedicada existente.** Requeriría un subdominio que designe el propietario | vhost en el proxy existente + certificado + allowlist de IP/mTLS; el candidato seguiría sin publicar puertos | **No propuesta por defecto**; no se tocaría el proxy de producción sin autorización específica |

Prohibido en ambas: `:3020` HTTP público, `0.0.0.0`/`::`, host-network en el candidato.

## 8. Secuencia (T0 = primera actuación SSH tras autorización; todo dentro de la duración autorizada)

1. B.0 `T0`, `RUN_DIR`, secretos en fichero `600` fuera del repo (solo en el VPS), red `--internal` con subred pinned libre.
2. Cutoff/expiración autorizada: `nexa-stg-cutoff` (imagen candidata + `DOCKER_API_VERSION`) con `--t0` y `--ip` fija, armado ≤T0+5 min. Para un acceso de varios días el cutoff es la **fecha de caducidad autorizada** (ver solicitud) y el mismo mecanismo la ejecuta.
3. Copia sintética + baseline (§5). `chown` del estado al usuario `deploy`.
4. Supervisor (`nexa-stg-super`), barrera propia `apply`/`verify`, watchdog; hashes comparados con el SHA.
5. Candidato (`--ip`, `--restart no`, `-e NEXA_GUARD_GATEWAY_IP`, `NEXA_SAFE_PROFILE=qa_readonly`, `VPS_DEPLOY=1`, `NEXA_ENV_LABEL=VPS/STG`, DB por rol RO a IP literal, sin credenciales).
6. Renovador de sesión. Acceso del usuario (§7-A).
7. Aceptación **A1–A10** (umbrales exactos de FASE2_RUNBOOK §B.7) + inventario por endpoint de cualquier 4xx/5xx. Incluye, por primera vez en VPS, la **expiración natural** y la prueba controlada de fencing del watchdog (antes de entregar acceso).
8. Monitorización periódica: salud, watch.log, diff canónico (debe seguir vacío salvo `nexa_auth_sessions` del renovador y declarado), intentos de egress = 0.

## 9. Backup / rollback / corte

- Backup antes de entregar: `pg_dump` de la copia sintética + baseline canónico + evidencia de barrera → `$RUN_DIR/backup/` (regenerable; no hay datos reales).
- Rollback ordenado (obligatorio): `docker update --restart=no` → `docker stop` → comprobar `exited` → revocar sesión → detener renovador → **solo entonces** `remove` de la barrera **propia** → eliminar supervisor. Nunca retirar la barrera con candidato vivo; nunca tocar `NEXA-STG-EGRESS` ni reglas permanentes. Copia, candidato, logs y evidencia se **preservan** (no se borran).
- Corte de seguridad: cutoff independiente (contenedor separado, sin `NET_ADMIN`) a la caducidad autorizada o ante fallo.

## 10. Criterios de aborto

Guard denegado; `verify` rojo o IP efectiva PG divergente; watch `perdida` sin recuperación en ≤15 s; listener público; mutación ≠ 403; diff canónico con cambios no declarados; intento de egress; sesión con privilegios de mutación; colisión con recursos ajenos; vencimiento de la autorización.

## 11. Qué NO se hace

REAL, producción, main/merge, conexión a venue/exchange/Telegram, credenciales de trading, staging-db original/legacy, reinicio de `971ac9aa` o `nexa-3020-candidate`, reconciliación 18852/878, `devices.json`, nuevas ventanas de 90 min sin autorización, modificación de reglas ajenas.
