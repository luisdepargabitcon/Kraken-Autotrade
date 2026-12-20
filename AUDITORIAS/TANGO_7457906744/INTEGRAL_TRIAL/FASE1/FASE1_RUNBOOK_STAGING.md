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
  Su `final_sell` (orden 878) quedó `pending` en DB **pero ejecutó en venue**
  (`6b26baeb…`, 0.36141509 ETH vendidos) — divergencia venue↔ledger conocida.
- **HOLD real revolutx** (getBalance autenticado 20-dic): USD 560.44,
  ETH 0.32087068, BTC 0.02090845, TON 0.65407, ZKJ 21.64307209,
  MEW 872.74688513, LMWR 40.4403004, VET 176.58970579, FLR 129.91076927.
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

1. Dump schema-only fresco de `krakenbot_staging` == sha256 `c649de16…` del
   dump ensayado, o repetir el ensayo v2 sobre el nuevo dump.
2. Conteos de corte pre-parada registrados: `institutional_dca_cycles` por
   status (hoy: 57 todas closed — 48 live + 9 simulation),
   `grid_isolated_cycles` por status (2 `buy_filled` abiertos + 104 históricos),
   `order_intents` por status (7 activos + 18836 failed),
   `fisco_operations` (593), `portfolio_reservations` activas,
   `strategy_capital_reservations`, `trade_fills`, `schema_migrations` (43).
3. Reconciliación exchange leída el mismo día: saldos RevolutX anotados
   (§Estado real). **Los 7 intents YA ESTÁN reconciliados** (ver §5.6):
   todos ejecutados en venue; en DB deben quedar como están hasta que el
   operador decida su clasificación — el candidato NO los ve (filtro
   owner+policy+mode) → no hay riesgo de reemisión estructural.
4. Ningún ciclo IDCA live activo/paused — hoy ninguno (`status<>'closed'` = 0).
   Si aparece alguno antes de la ventana → NO-GO.
5. Backup verificado (§2) antes de tocar nada.

## 1. Ventana sin escritores

1. `docker compose -f /opt/krakenbot-staging/docker-compose.staging.yml stop krakenbot-staging-app`
   (o `docker stop krakenbot-staging-app`). Detiene SpotEngine/GRID/IDCA.
2. Confirmar quiescencia: `pg_stat_activity` sin queries de la app;
   `pg_locks` sin locks de aplicación.
3. El BFF (`nexa-readonly.service`, :3101) es read-only HTTP — con el app
   parado devuelve errores pero no escribe en la DB. Puede quedar corriendo.
4. **Bloqueo de ejecución real durante arranque/recuperación**: no basta
   asumir SHADOW — las env del contenedor no exponen flags REAL y
   `is_active=f`, pero el arranque debe hacerse con `ORION_NOTIFICATIONS=0`
   y verificar en logs que ningún engine envía órdenes (§4.5). SHADOW no
   cubre escritores ajenos (reconciliadores, schedulers): verificar
   `pg_stat_activity` también durante el primer arranque.

## 2. Backup y restauración comprobable (ensayado nativamente)

1. `pg_dump -Fc` desde `krakenbot-staging-db`:
   `docker exec krakenbot-staging-db pg_dump -U krakenstaging -Fc -d krakenbot_staging > staging_pre_<fecha>.dump`
   (ensayado con binario nativo PG 16.11: `pg_dump -Fc` → `pg_restore` en
   instancia aislada, 145 tablas, secuencias preservadas, 0 diffs).
2. Verificación de restauración (obligatoria):
   - `pg_restore -l` del dump (lista objetos).
   - Restaurar en DB temporal del mismo cluster (`createdb staging_restore_check`)
     comparando conteos por tabla, secuencias (`pg_sequences.last_value`) y
     contenido de las tablas protegidas.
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

## 4. Despliegue y arranque

1. Actualizar imagen de `krakenbot-staging-app` al candidato
   (`integration/bot-integral-20261218` @ HEAD aprobado). Imagen previa a
   conservar para rollback: `sha256:a838d3881a00…` (VERSION `1560557`).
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
5. ORIÓN: `POST /api/v2/pair/redeem` con código ficticio debe responder 403
   (no 404/405) si la ruta alcanza el backend — ver §6.
6. **Estado de los 7 intents (ya reconciliado, evidencia 20-dic)**:

| intent | client_order_id[0:8] | DB | venue | veredicto |
|---|---|---|---|---|
| 2 | 0e6e489f (exOid 29ff1db5) | accepted | filled (1a5d95bb) | stale — ejecutado |
| 6855 | 257dd4d9 | pending | filled (58159994) | stale — ejecutado |
| 18852 | bc1c3187 | pending | sin match por client_id (sell ~idéntico 0.593055 con otro id) | ejecutado probable, id divergente |
| 18881 | fa16a933 | pending | filled (0ba56589) | stale — ejecutado |
| 18907 | bc20c456 | pending | filled (4bb1c882) | stale — ejecutado |
| 18913 | b81d2038 | pending | filled (05677c56) | stale — ejecutado |
| 18915 | 584817dc | pending | filled (1a531a5a) | stale — ejecutado |

   + orden IDCA 878 `final_sell` (ciclo 67): DB `pending` ↔ venue **filled**
   `6b26baeb` 0.36141509 ETH @ 2026-12-19T17:12:12Z.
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
- APK QA (`com.orion.autotrade.qa`, sha256 `e19a3c10…`, v18/`0.4.11-qa`)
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

## 8. GO/NO-GO

- **GO**: backup verificado restaurado; conteos/saldos de corte idénticos;
  11/11 aplicadas con registry escrito; smoke verde (health 200, módulos
  401 sin sesión, BFF proxy OK); intents/HOLD/GRID `buy_filled` intactos;
  cero líneas de órdenes reales en logs; sin errores de esquema.
- **NO-GO**: deriva de esquema vs dump ensayado; aparición de ciclo IDCA
  live/paused nuevo; discrepancia de saldos/conteos post; fallo en cualquier
  migración (reanudar, no improvisar); BFF sin ruta a `/api/v2/*` si el
  alcance incluye APK; evidencia de emisión de órdenes en arranque.
