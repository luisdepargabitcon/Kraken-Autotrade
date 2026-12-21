# FASE 1 — Runbook de promoción staging (propuesto, NO ejecutado)

Ordenes 7873209913 + 7875636547. Destino: `krakenbot-staging` (app :3020,
DB `krakenbot-staging-db:5432/krakenbot_staging`, PG 16.11, red
`krakenbot-staging_krakenbot-staging-net`, BFF `nexa-readonly.service` en
`127.0.0.1:3101`/`172.19.0.1:3101`).
Ensayado en `scripts/fase1_staging_trial_v2.cjs`, `fase1_boot_trial.cjs` y
`fase1_backup_rehearsal.cjs` sobre PG **16.11** desechable.
Nada de esto está autorizado aún a ejecutarse sobre el VPS.

## Estado real observado (preflight 2026-12-20)

- **Imagen desplegada**: `krakenbot-staging-krakenbot-staging-app`,
  digest `sha256:a838d3881a00bde715f46355f2ffab826f766ca57d1f5c26188b93a8beec1427`,
  creada 2026-12-04, `VERSION=1560557` (commit `1560557c`), `NODE_ENV=production`.
- **Compose**: `/opt/krakenbot-staging/docker-compose.staging.yml`.
- **Registry real**: 43 filas `schema_migrations` hasta `094` con numeración
  duplicada (052×2, 053×2, 088×2, 091×2, 092×2, 093×2) — la promoción decide
  por objeto/checksum, no por numeración.
- **Escritores**: 3 conexiones idle de la app + psql. Sin workers externos.
- **Ciclo 67 `ETH/USD`**: transicionó `paused live → closed` el 19-dic 17:12.
  Su `final_sell` (orden 878) quedó `pending` en DB. En venue se observó una
  venta ETH de volumen/ventana coincidente (oid `<redactado>`) — **coincidencia
  NO inequívoca**: sin `venue_order_id` persistido no acredita identidad
  (matriz P-4). Divergencia venue↔ledger conocida; clasificación pendiente
  de expediente separado con prueba inequívoca + autorización expresa.
- **HOLD real revolutx** (getBalance autenticado 20-dic): activos con
  saldo = USD, ETH, BTC, TON, ZKJ, MEW, LMWR, VET, FLR — cantidades exactas
  redactadas; tomar del inventario autenticado fresco el día de la ventana.
  No espejado en `portfolio_holdings`/`open_positions` (0 filas).
- **7 order_intents activos** (`engine_owner`/`policy_version`/`execution_mode`
  NULL → invisibles para el cargador REAL del SPOT; reconciliados abajo).
- **401 revolutx**: endpoints firmados de market-data
  (`order_book`/`orderbook`/`trades`/`trades/public`) → 401; balances y
  `/orders*` firmados funcionan → **credenciales válidas; paths de
  market-data desactualizados upstream** (la app no puede valorar precios).
- **PG14**: cluster host `postgresql@14-main` existe (metadatos; sin acceso
  verificado — no verificado si contiene DBs del bot).

## 0. Precondiciones GO (todas deben cumplirse)

1. Dump schema-only fresco de `krakenbot_staging` == sha256 `c649de1669775702cbd01a2fdbec151cafe34f8661dadffb36c712ee746dc729` del
   dump ensayado, o repetir el ensayo v2 sobre el nuevo dump.
2. Conteos de corte pre-parada registrados: `institutional_dca_cycles` por
   status (hoy: 57 todas closed — 48 live + 9 simulation),
   `grid_isolated_cycles` por status (2 `buy_filled` abiertos + 104 históricos),
   `order_intents` por status (7 activos + 18836 failed),
   `fisco_operations` (593), `portfolio_reservations` activas,
   `strategy_capital_reservations`, `trade_fills`, `schema_migrations` (43).
3. **Preflight FRESCO el día de la ventana** — ningún conteo/saldo/estado de
   §Estado/§0.2 queda congelado como verdad; releer todo antes del corte.
   Cualquier ciclo nuevo, orden inesperada o deriva no validada → NO-GO.
4. Reconciliación exchange leída el mismo día: saldos RevolutX anotados
   (§Estado real). Estado de los 7 intents (§5.6): 6/7 con filled en venue
   por client_order_id; **18852 NO confirmado** (sin match inequívoco).
   En DB todos quedan como están hasta clasificación del propietario —
   el candidato NO los ve (filtro owner+policy+mode NULL) → no hay riesgo
   de reemisión estructural. La conciliación contable NO es precondición
   de la ventana: lo exigido es la prueba de no-reemisión/no-adopción/
   no-reclasificación al arrancar (ensayada en el harness con el caso
   ficticio representativo).
4.5. Lecturas venue (balances/órdenes) durante la ventana van por **canal
   independiente** (operador/BFF read-only fuera de la bridge aislada) —
   exactas, read-only y sin retirar la barrera. NO se exige que la app
   candidata resuelva balances privados bajo deny total: estado degradado
   esperado, no NO-GO (health/GETs/patrimonio sí se exigen).
4. Ningún ciclo IDCA live activo/paused — hoy ninguno (`status<>'closed'` = 0).
   Si aparece alguno antes de la ventana → NO-GO.
5. Backup verificado (§2): se toma DESPUÉS de la quiescencia (§1.2) y
   ANTES de la primera escritura DDL — no antes de detener la app (el
   orden quiescencia → backup → DDL es el canónico; no hay contradicción).

## 1. Ventana sin escritores + bloqueo de ejecución real (verificable)

1. `docker compose -f /opt/krakenbot-staging/docker-compose.staging.yml stop krakenbot-staging-app`
   (o `docker stop krakenbot-staging-app`). Detiene SpotEngine/GRID/IDCA,
   reconciliadores y schedulers dentro del mismo contenedor.
2. Confirmar quiescencia: `pg_stat_activity` sin queries de la app;
   `pg_locks` sin locks de aplicación. **El backup §2 se toma DESPUÉS de
   esta quiescencia y ANTES de cualquier migración.**
3. El BFF (`nexa-readonly.service`, :3101) es read-only HTTP — con el app
   parado devuelve errores pero no escribe en la DB. Puede quedar corriendo.
4. **Bloqueo preventivo de ejecución real (obligatorio, verificable —
   no confiar en `ORION_NOTIFICATIONS=0` ni en logs):**
   a. Egress: bloquear TODA la salida de la red bridge de staging hacia
      internet (no por nombre de venue ni DNS/TLS — drop total):
      `BR=$(docker network inspect krakenbot-staging_krakenbot-staging-net -f '{{index .Options "com.docker.network.bridge.name"}}')`
      `iptables -I DOCKER-USER -i "$BR" -j DROP`
      (el tráfico intra-bridge contenedor↔postgres NO pasa por DOCKER-USER
      — la DB sigue accesible; verificar con `docker exec … pg_isready`).
   a2. Verificación obligatoria ANTES del arranque del candidato
      (prueba negativa con contenedor desechable en la MISMA bridge —
      nunca el contenedor de la app parado ni post-arranque):
      `docker run --rm --network <bridge> curlimages/curl -m 5 -s https://revx.revolut.com`
      → debe TIMEOUT; igual con `https://api.kraken.com` → debe TIMEOUT.
      Si cualquiera responde → NO-GO. Registrar ambos resultados.
   b. Verificación de regla presente: `iptables -L DOCKER-USER -n`
      muestra la DROP de la bridge; el tráfico contenedor↔postgres
      intra-bridge sigue funcionando (`docker exec krakenbot-staging-db
      pg_isready` OK). Sin contradicción: la prueba negativa usa el
      contenedor desechable, la app está parada.
   c. Schedulers/recovery: al parar el contenedor se detiene TODO lo que
      corre dentro (AMA scheduler, durable reconciliation, engines). No
      existen workers externos confirmados (`pg_stat_activity`: solo la
      app). Si el recovery implica reiniciar, la regla egress debe seguir
      activa — retirarla solo tras GO explícito.
   d. `ORION_NOTIFICATIONS=0` explícito en el arranque (capa adicional,
      no sustituto del bloqueo egress).

## 2. Backup y restauración comprobable (ensayado nativamente)

1. `pg_dump -Fc` desde `krakenbot-staging-db`:
   `docker exec krakenbot-staging-db pg_dump -U krakenstaging -Fc -d krakenbot_staging > staging_pre_<fecha>.dump`
   (ensayado con binario nativo PG 16.11: `pg_dump -Fc` → `pg_restore` en
   instancia aislada, 145 tablas, secuencias preservadas, 0 diffs).
2. Verificación de restauración (obligatoria) — **en instancia PG16.11
   separada, nunca en el cluster operativo, ni PG14 del host, ni NAS**:
   `docker run -d --name pg16-verify --network none postgres@sha256:<digest-16.11-fijado-el-día>`
   (digest COMPLETO fijado en la ventana — nunca tag mutable; alternativa:
   binarios/instancia embebida PG16.11 ya ensayados), `createdb` + `pg_restore`,
   comparación canónica: conteos por tabla, `pg_sequences.last_value`,
   lista de objetos (`pg_restore -l`) y contenido normalizado de las tablas
   protegidas (decimal-exacto, sin `Number`).
   - `pg_restore -l` del dump (lista objetos) antes de restaurar.
   - **Restauración con triggers ORIÓN presentes**: si se restaura sobre un
     esquema que ya incluye los outbox ORIÓN, usar
     `session_replication_role='replica'` (los triggers disparan en INSERT).
     En restauración PRE-migración no aplica (los triggers aún no existen).
3. Copia fuera del VPS (NAS/local) antes de continuar.

## 3. Migraciones — orden exacto ensayado (11 scripts, SHA256 completo)

Aplicar en este orden, cada archivo en su propia transacción, `ON_ERROR_STOP`,
registrando `(id, sha256)` en `schema_migrations` tras cada una:

| Orden | Archivo | sha256 |
|---|---|---|
| 1 | `db/migrations/095_nexa_auth_v2.sql` | e9260415bcbcfa43f850ac71d1d42198760847c75121f0145599d0bab082777f |
| 2 | `db/migrations/096_nexa_idempotency.sql` | a4d8a9f4bbd58642a1fb417d20a32a355a60343fd9e0b44df20d8c12bbc36b06 |
| 3 | `db/migrations/098_idca_cycle_trace.sql` | 25430d00e0e6315031504db207250a2e864d5cc8bd815ceabaab7e98eb1c2853 |
| 4 | `db/candidate-migrations/099_idca_accounting_adjustments.sql` | 60814030b112898c11c8d38119a9364e879c08bb48097d1002de410c10f45434 |
| 5 | `db/candidate-migrations/100_idca_writer_provenance.sql` | cf3e5d5155db5de24b91d13cd48a10c4cdca50d738eab5c0aebf8542aa2bc5d5 |
| 6 | `db/candidate-migrations/101_idca_adjustment_superseded.sql` | 3f9ac6af2c073c6741b7790c64ef42ce3d2f245e1a35a697b47ea81a9b152056 |
| 7 | `db/candidate-migrations/102_idca_order_money_scale.sql` | 331b2f54bb86fb0e1d8042065470716256e51af23d0fd1364e211b50ced39d95 |
| 8 | `db/candidate-migrations/103_legacy_fill_ledger.sql` | fd842b9df555151daca66c56cfa8ea3d9e17fa57ef86fa4e81158b849b86015f |
| 9 | `migrations/add_orion_notifications.sql` | 9e9747e6dbd40c3c8a35aa77bb2b505589955bb5b138995f11d9e54ec99c25bf |
| 10 | `db/migrations/097_orion_notification_domain_outbox.sql` | 8def332f93803ed484ff3b745c12966edbccdafe3361f861e766dca875946037 |
| 11 | `db/migrations/104_orion_domain_events_claim.sql` | 3ffe6f83fd07ad5990b0cb4a8bc0c46ed7c6cd550bb137ec82c23d65f98b3647 |

- Orden obligatorio: 098 antes de 099–103; `add_orion_notifications` antes
  de 097/104. No aplicar 034 ni 091/092.
- **El auto-runner de la app NO aplica este sufijo** (`MIGRATIONS` llega a
  094 en `routes.ts`): la cadena es responsabilidad del operador en la ventana.
- 102 reescala `numeric(18,2) → numeric(24,8)`: solo amplía escala
  (verificado — sin pérdida posible en datos existentes).
- Fail-closed: si una migración falla, las committed permanecen — reanudar
  desde la siguiente sin registrar. Al omitir una registrada, comparar el
  checksum almacenado con el sha256 del archivo: **mismatch aborta**
  (verificado en el ensayo v2).
- **Registro atómico DDL+id+sha256+lock en una transacción única** —
  mecanismo ensayado en `fase1_registry_atomic` (PASS en PG16.11, JSON
  actualizado: apply_ok, rollback DDL, rollback por fallo de registro,
  reanudación, **skip idempotente in-lock**, **abort CHECKSUM_MISMATCH
  in-lock**, serialización concurrente 1 apply + 1 skip, rows=1).
  La decisión id/checksum ocurre **dentro del lock transaccional** — sin
  precheck externo:
  `psql "$DB" -v mig_file=<archivo> -v mig_id=<id> -v mig_sha=<sha256> -f wrapper.sql`
  con wrapper.sql:
  ```sql
  \set ON_ERROR_STOP on
  BEGIN;
  SET LOCAL lock_timeout = '15s';
  SELECT pg_advisory_xact_lock(7457906744);
  -- abort in-lock si id existe con checksum DISTINTO (INSERT guardián
  -- viola el CHECK de schema_migrations.checksum → rollback total):
  INSERT INTO public.schema_migrations (id, checksum)
    SELECT :'mig_id', 'CHECKSUM_MISMATCH_' || :'mig_sha'
    WHERE EXISTS (SELECT 1 FROM public.schema_migrations
                  WHERE id = :'mig_id' AND checksum <> :'mig_sha');
  -- skip si id+mismo checksum ya registrados (leído dentro del lock):
  SELECT NOT EXISTS (SELECT 1 FROM public.schema_migrations
    WHERE id = :'mig_id' AND checksum = :'mig_sha') AS need_apply \gset
  \if :need_apply
  \i :mig_file
  INSERT INTO public.schema_migrations (id, checksum) VALUES (:'mig_id', :'mig_sha');
  \else
  SELECT 'SKIP_ALREADY_APPLIED' AS status;
  \endif
  COMMIT;
  ```
  Semántica: mismo id+mismo sha → SKIP (exit 0, marca en stdout); mismo id
  +sha distinto → ABORT (exit≠0, `CHECKSUM_MISMATCH` en stderr); id nuevo
  → aplica DDL+registro atómicamente. Doble ejecución concurrente segura:
  el lock serializa y el segundo SKIPea (probado).
  Cliente fijado: `psql/pg_dump/pg_restore` binarios **16.11** (EDB zip,
  `psql --version` → `psql (PostgreSQL) 16.11`), mismo tren que el servidor.

## 4. Despliegue y arranque

1. **Candidato fijado**: `integration/bot-integral-20261218` @ el HEAD
   completo sellado en `fase1_boot_trial.json → tree_seal.head` de la
   entrega vigente (el runbook no fija un SHA que quedaría obsoleto — el
   sello del ensayo ES la referencia canónica). Imagen previa a conservar
   para rollback: `sha256:a838d3881a00bde715f46355f2ffab826f766ca57d1f5c26188b93a8beec1427`
   (VERSION `1560557`). El digest de la imagen candidata se fija al
   construir — registrarlo completo (nunca tag mutable).
   Actualizar imagen de `krakenbot-staging-app` al candidato.
2. Arrancar con `ORION_NOTIFICATIONS=0` explícito en el primer arranque.
3. Modo efectivo: `institutional_dca_config.mode` actual = simulation;
   `is_active=f`, `dry_run_mode=f` en bot_config — sin flags REAL.
4. Logs de arranque: esperar SpotEngine/GRID/IDCA iniciando; ausencia de
   `relation ... does not exist` y de errores de `AutoMigrationRunner`
   (su fallo es no-fatal: `gridMigrationsSucceeded=false` → GRID SHADOW
   no arranca — comprobar).
5. Verificación de no-ejecución real: durante el primer arranque vigilar
   `docker logs` — ninguna línea `placeOrder`/`Using clientOrderId` de
   escritura; `pg_stat_activity` sin INSERTs en `order_intents`.
6. Smoke HTTP read-only (ensayado: health 200; rutas de módulos → 401
   deny-by-default sin sesión — postura correcta):
   `GET /api/health`, `/api/institutional-dca/cycles`,
   `/api/spot/status`, `/api/grid-isolated/status`, `/api/fisco/summary`,
   `/api/open-positions`, `/api/balances/all` (saldos RevolutX == §0.3),
   y el proxy BFF `/api/…` desde el exterior por `nexa-v2`.

## 5. Reconciliación post-arranque

1. Conteos de corte post == pre (§0.2), tabla por tabla.
2. Saldos RevolutX post == pre — el HOLD externo no debe cambiar.
3. 2 GRID `buy_filled` intactos; intents activos sin cambio de status.
4. `schema_migrations` contiene las 11 filas nuevas con sus sha256.
5. ORIÓN/BFF: solo lecturas GET — `GET /api/v2/…` read-only que el BFF
   sirva; **ningún POST mutador** (incl. /pair/redeem) en la ventana — la
   sonda POST de incidente quedó documentada y no se repite. Ver §6.
6. **Estado de los 7 intents (observación 20-dic; NO conciliados en DB)**:

| intent | DB | venue | veredicto |
|---|---|---|---|
| 2 (SOL sell) | accepted | filled | stale — ejecutado |
| 6855 (TON buy) | pending | filled | stale — ejecutado |
| 18852 (SOL sell) | pending | sin match por client_id | **no confirmado** — id divergente |
| 18881 (SOL buy) | pending | filled | stale — ejecutado |
| 18907 (BTC sell) | pending | filled | stale — ejecutado |
| 18913 (XRP sell) | pending | filled | stale — ejecutado |
| 18915 (XRP sell) | pending | filled | stale — ejecutado |
   (ids de venue y client_order_ids redactados — evidencia privada)

   + orden IDCA 878 `final_sell` (ciclo 67): DB `pending` ↔ venta venue
   observada de volumen/ventana coincidente (oid `<redactado>`) @
   2026-12-19T17:12:12Z — **vínculo NO inequívoco** (sin venue_order_id
   persistido): la observación no acredita identidad. Deuda contable real,
   expediente separado (`FASE1_P4_MATRIZ_CONTABLE.md`): requiere prueba
   inequívoca + autorización expresa; nunca UPDATE directo.
   **Nunca cancelar/adoptar/modificar estos registros** — la clasificación
   contable final es decisión del propietario tras la promoción.

## 6. Proxy y ORIÓN

- nginx `nexa-v2`: `location = /api/v2/pair/issue { return 404; }`,
  `location ^~ /api/ { proxy_pass http://127.0.0.1:3101; }` — **todo /api/*
  pasa por el BFF** `read-only-server.mjs` (systemd `nexa-readonly.service`,
  user `nexa-ro`, env `/etc/nexa-ro/env`, estado `/var/lib/nexa-ro`).
- La autoridad de emparejamiento efectiva es el BFF (`devices.json` +
  `POST /pair/personal/issue` loopback). El authV2 del candidato solo sería
  alcanzable si el BFF proxificara `/api/v2/*` al backend — **hoy no lo hace**.
- APK QA (`com.orion.autotrade.qa`, sha256 `e19a3c102175790c71a33e85dc1212727fbd5bd55c12f90d1b6becd352cace39`, v18/`0.4.11-qa`)
  empareja contra el BFF — la compatibilidad depende del BFF, no del candidato.
- Pendiente (no verificable read-only): `devices.json` (`personal` emitido),
  env de la unit `nexa-ro` — requiere autorización específica.

## 7. Rollback — prohibiciones y escenarios

**Prohibido**: drops improvisados objeto a objeto; `pg_restore --clean` sobre
la DB viva; restaurar a ciegas tras escrituras nuevas; usar DDL inverso
("DROP de las nuevas tablas") como método asumido seguro sin reconciliar
qué escribió el candidato en ellas.

- **Escenario A — sin escrituras post-corte**: restaurar el dump §2 completo
  en DB temporal verificada y hacer swap/renombrado, o `createdb` + restore +
  apuntar la app; luego revertir imagen a `a838d388…` y rearrancar.
- **Escenario B — hubo escrituras nuevas** (fills, intents, ciclos): NO
  restaurar ciego. Reconciliar primero qué escribió el candidato
  (`nexa_idempotency_keys`, `orion_*`, intents nuevos) — exportar esas filas,
  restaurar backup y reimportar lo válido, o mantener el sistema nuevo y
  corregir hacia adelante con autorización.
- Revertir el contenedor a la imagen anterior (`a838d388…`) y rearrancar.

## 7b. Ventana de observación y abortos

- Observación mínima tras arranque: **60 min** con el bloqueo egress activo.
- Abortar (volver a §7) si: cualquier `relation ... does not exist` en logs;
  `gridMigrationsSucceeded=false` persistente; INSERT en `order_intents`/
  `institutional_dca_orders`; cambio de status en intents/ciclos; diff de
  saldos venue; health down >5 min; cualquier intento de orden.
- Punto de aborto último: antes del GO definitivo (retirada de egress +
  habilitación operativa) — el rollback §7 sigue disponible mientras no
  haya escrituras nuevas del candidato.

## 8. GO/NO-GO

- **Ámbito del GO**: es GO **técnico de arranque bajo aislamiento** —
  queda terminantemente separado de (i) cualquier retirada de la barrera
  egress y (ii) cualquier habilitación funcional/REAL, ambas prohibidas
  por este documento y exigibles solo por autorización expresa posterior.
- **GO**: backup verificado restaurado; conteos/saldos de corte idénticos;
  11/11 aplicadas con registry escrito; smoke verde (health 200, módulos
  401 sin sesión, BFF proxy OK); intents/HOLD/GRID `buy_filled` intactos;
  cero líneas de órdenes reales en logs; sin errores de esquema.
- **NO-GO**: deriva de esquema vs dump ensayado; aparición de ciclo IDCA
  live/paused nuevo; discrepancia de saldos/conteos post; fallo en cualquier
  migración (reanudar, no improvisar); BFF sin ruta a `/api/v2/*` si el
  alcance incluye APK; evidencia de emisión de órdenes en arranque.

## 9. Gate de aislamiento egress a nivel OS — EJECUTADO EN CI (PASS)

El preload `fase1_netblock.cjs` es instrumentación **a nivel proceso** y no se
presenta como sustituto; la frontera real se ensayó a nivel OS en GitHub
Actions (runner ubuntu-24.04 + Docker, entorno desechable sin secretos ni
VPS). Workflow: `.github/workflows/fase1-egress-gate.yml` (disparo
`workflow_dispatch`/push a esta rama). Ejecución verificada:
**run [50923424171](https://github.com/luisdepargabitcon/Kraken-Autotrade/actions/runs/50923424171)
— conclusion `success` — HEAD `48804973` — 2026-12-21T23:17–23:18Z**
(logs completos adjuntos a la run; artefacto `fase1-egress-gate-evidence`).

Secuencia ensayada y resultados:

1. **Topología**: bridge dedicada `fase1-br` (IPv4 `172.31.250.0/24` +
   IPv6 `fd00:fase1::/64`), PG `postgres:16.11-alpine` desechable y
   contenedor candidato `node:24-bookworm-slim` con el checkout del HEAD
   candidato — ambos solo en esa bridge.
2. **Control positivo pre-barrera** (obligatorio): desde el candidato,
   `https://example.com` → 200, DNS externo resuelve, `https://1.1.1.1` →
   200 — conectividad real demostrada antes del deny (la prueba negativa
   posterior es significativa).
3. **Barrera**: `iptables -I DOCKER-USER/-I INPUT -i br-<id> -m conntrack
   --ctstate NEW -j DROP` e `ip6tables -I FORWARD/-I INPUT` idéntico.
   Reglas verificadas listadas como evidencia.
4. **Sondas negativas post-barrera** (todas deben fallar; cualquier
   CONNECTED/200 = FAIL):
   - `https://example.com` → ERR (timeout)
   - `https://1.1.1.1` (IP directa, sin DNS) → ERR
   - TCP `1.1.1.1:443` → TIMEOUT (DROP)
   - TCP `[2606:4700:4700::1111]:443` → ENETUNREACH (v6 denegado)
   - TCP `172.31.250.1:80` (gateway = host) → TIMEOUT — sin acceso al
     host (también ECONNREFUSED se considera fuga).
   - Resolución DNS externa sigue respondiendo vía resolver embebido de
     Docker (`127.0.0.11`, proxy en el host): es resolución de nombres
     únicamente, **no** camino de datos — los paquetes TCP resultantes
     quedan droppeados (contadores). Se declara como matiz, no como
     vía de egress.
5. **Contrato DB**: PG16.11 accesible **solo** intra-bridge
   (`db_contract: ok=1, server_version=16.11`); la barrera no rompe el
   acceso legítimo.
6. **Boot del candidato bajo barrera efectiva** (sin preload, modo
   `FASE1_NO_NETBLOCK`/`os_level_gate`, PG externa): healthy en 4 s;
   8 GET autenticados 200+schema; 5×401 sin sesión; proceso vivo tras
   400 lecturas adicionales; `venue_attempt_count=0`,
   `order_log_count=0`, intents/fixtures patrimoniales sin diffs;
   `boot_exit=0`. SHA del árbol sellado en el reporte.
7. **Contadores finales** (intentos bloqueados reales): DOCKER-USER
   DROP 19 pkts/1140 B; INPUT DROP 4 pkts/240 B; v6 FORWARD DROP.

Para replicar en la ventana staging se aplican los mismos pasos 3–7 sobre
la bridge real (drop por interfaz, `conntrack NEW`, ambas familias, sonda
gateway incluida). **La regla se retira solo tras GO explícito** — y el GO
técnico de arranque no implica retirada de egress ni habilitación REAL
(§8).
