# ACTA — Ventana controlada de staging (orden 7972317995)

Fecha: 2026-12-22/23 UTC · Ejecutor: Cascade (Devin) · Rama: `integration/bot-integral-20261218` · Commit documental en HEAD.
Ventana autorizada: 90 min (~23:53 → 01:25 UTC). **Duración real del candidato: 00:33:41Z → 00:42Z (~9 min).** Alcance: ensayo de staging únicamente — NO es validación de producción.

## 1. Topología y aislamiento (estructural)

| Elemento | Valor |
|---|---|
| VPS | nexa-5-250-184-18.nip.io (5.250.184.18), usuario `deploy` (grupo docker, sin sudo) |
| Imagen candidata | `nexa-win-candidate:881641b1` = `sha256:e36bcd130f8d…` , `VERSION=881641b1` (build reproducible desde `git archive` del SHA exacto, md5 del tar `994d7ba2…`) |
| Red | `nexa-win-net` `--internal`, subnet 10.203.77.0/24, bridge `br-1f7856af728d`, **sin ruta por defecto** (verificado con sonda real) |
| Copia desechable | `nexa-win-db` @ 10.203.77.2, db `copydb` — `pg_restore -j4` del dump autorizado `premig_20261222T091431Z.dump` (5.2GB→~8GB, 5828 items, restore completo) |
| Candidato | `nexa-win-cand` @ 10.203.77.3, `--restart no`, `--dns` blackhole |
| Supervisor | `nexa-win-super` (`--cap-add NET_ADMIN --net host`, docker.sock rw) |

**No tocados**: `krakenbot-staging-app/db`, `kraken-bot-app/db` (legacy REAL), otros tenants, `/home/deploy/fase2-backups/*`, reglas DOCKER-USER genéricas.

## 2. Barrera + guard (defensa en profundidad)

- Barrera aplicada: `iface=br-1f7856af728d allowlist=10.203.77.2:5432 mark=023760bc7cca3f6e9febad59` → `BARRIER_VERIFIED`.
- Watchdog en ejecución durante toda la ventana (PID 510, sondeo 5s, fencing sobre `NEXA_BARRIER_CANDIDATE=nexa-win-cand`).
- Guard en entrypoint: **14/14 sondas reales PASS** — config (perfil/marca/DATABASE_URL IP literal/evidencia 2129s), anti-evasión (sin docker.sock, sin CAP_NET_ADMIN), positiva DB alcanzable, negativas (ip_ext ENETUNREACH, ipv6_ext ENETUNREACH, canary revx.revolut.com:443 timeout, gateway timeout, host_internal timeout, dns_external timeout), `barrier_link` destino único exacto.
- Denegación por marca falsa verificada antes del boot.

## 3. Migraciones aplicadas a la COPIA (autorizadas, documentadas)

- Aplicadas: **095, 096, 098, 105** (idempotentes; 105 subida aparte — el tar de build la excluía).
- **097 y 104 NO aplicables**: requieren `orion_notifications`/`orion_notification_deliveries`, tablas gestionadas por runtime (OrionNotificationService) y ausentes del esquema real de staging. Registrado sin forzar.
- `migrate.ts` en boot quedó omitido por perfil seguro (comportamiento por diseño); la migración explícita previa fue operación separada.

## 4. Resultados de aceptación

| Prueba | Resultado |
|---|---|
| Boot único candidato | OK — `status:ok` en `/api/health` (200), `migrationRan:true` |
| Escrituras no autenticadas | POST/PUT/DELETE/PATCH /api/* → **403 `safe_profile_read_only`** |
| Escrituras autenticadas | POST /api/v2/devices/x/revoke → **403 `safe_profile_read_only`** |
| GETs sin auth | → 401 `auth_required` (capa auth intacta) |
| GETs autenticados (fixture sesión operator-insertada en la copia) | `/api/v2/auth/session` 200, `/api/v2/devices` 200, `/api/institutional-dca/config` 200, `/api/orion/v1/fiscal/summary` 200, `/api/orion/health` 200, `/api/grid-isolated/config` 200 |
| Schedulers/escritores de arranque | Todos omitidos con marcadores (`[startup] NEXA_SAFE_PROFILE … DESACTIVADOS`, Market Metrics, TradeMetricsTracker, candle retention, AMA+durable recon) |
| Intentos de venue | **0** — clientes Kraken construidos pero sin llamada; los únicos fallos DNS son `api.telegram.org` (EAI_AGAIN, polling telegram no gateado — hallazgo) |
| Diff exacto de tablas (269 líneas canónicas: count + bit_xor(hashtextextended) + sequences) | **0 mutaciones financieras.** Cambios: `server_logs` +72 y `bot_events` +1 (sink de observabilidad stdout→DB, no patrimonial — hallazgo); `nexa_auth_devices/sessions` +1 (fixture del operador, autorizado) |
| Filas señaladas | Ciclo 24: `closed/closed_with_exchange_dust_adjustment` (preservado); ciclo 76: `active` (preservado); ciclo 18852: **ausente en staging**; 114 órdenes no-`filled` registradas sin tocar (7 `legacy_pre_hotfix`, 1 `legacy_unverified`, resto `pending`/`simulated`) |
| Device ficticio | **No presente** en la copia (esquema auth-v2 recién creado, 0 dispositivos) — no aplicable |
| A8/A9 (pérdida de barrera/fencing) | **No ejecutado sobre candidato vivo** (orden). Evidencia CI diferenciada: run 51188757210 y 51199317082 — fence verificado (victim exited, restart=no, marca rotada, rearranque denegado) |
| Cierre ordenado | `docker stop` → `state=exited exit=137 restart=no` verificado. Barrera, watchdog, copia y evidencia preservados bajo aislamiento |

## 5. Hallazgos registrados (sin corregir, conforme a la orden)

1. **Sink de observabilidad escribe en boot** bajo `qa_readonly`: `server_logs` (+72) y `bot_events` (+1, `TELEGRAM_POLLING_STARTED`). No patrimonial, pero el perfil seguro no lo suprime.
2. **`ensureFiscoTables()` (fiscoAlerts.routes.ts:72) ejecuta DDL en el registro de rutas sin gatear** (`CREATE TABLE IF NOT EXISTS` + `DROP … CASCADE` condicional). En esta copia fue no-op (sonda de esquema pasó), pero es un camino de escritura no cubierto por los gates.
3. **Telegram polling reintenta DNS en bucle** bajo aislamiento (ruido EAI_AGAIN en logs/server_logs).
4. Migraciones 097/104 dependen de tablas runtime-managed inexistentes en el esquema real de staging.

## 6. Veredicto

**GO para el ensayo de staging** (alcance exclusivo de esta orden): la imagen `881641b1` bootea bajo aislamiento estructural + barrera + guard + watchdog con **cero mutaciones patrimoniales**, escrituras HTTP denegadas, lecturas autenticadas funcionales y diff exacto explicado al 100%. **NO-GO de producción se mantiene** — nada de esta ventana valida operación real.

Estado final: candidato detenido e incapaz de rearrancar (`restart=no`); barrera y watchdog activos; copia y evidencia preservadas; VPS/producción/REAL/main/datos reales intactos.
