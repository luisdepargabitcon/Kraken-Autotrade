# FASE 1 — Runbook de promoción staging (propuesto, NO ejecutado)

Orden 7873209913. Destino: `krakenbot-staging` (app :3020, DB `krakenbot-staging-db:5432`, PG 16.11,
red `krakenbot-staging_krakenbot-staging-net`, BFF `172.19.0.1:3101`).
Ensayado en `scripts/fase1_staging_trial_v2.cjs` sobre PG **16.11** desechable.
Nada de esto está autorizado aún a ejecutarse sobre el VPS.

## 0. Precondiciones GO (todas deben cumplirse)

1. Dump schema-only fresco de `krakenbot_staging` == sha256 `c649de16…` del dump ensayado,
   o repetir el ensayo v2 sobre el nuevo dump (el esquema puede haber derivado).
2. Conteos de corte pre-parada registrados: `institutional_dca_cycles` por status,
   `grid_isolated_cycles` por status, `order_intents` por status,
   `fisco_operations`, `portfolio_holdings`, `portfolio_reservations` activas,
   `strategy_capital_reservations`, `trade_fills`, `schema_migrations`.
3. Reconciliación exchange leída: saldos RevolutX (HOLD externo) anotados — hoy:
   ETH 0.68228577, BTC 0.02090845, TON 0.65407, ZKJ 21.64307209, MEW 872.74688513,
   LMWR 40.4403004, VET 176.58970579, FLR 129.91076927. **No están en el ledger**
   (`open_positions` vacío): son estado externo a preservar, no a migrar.
4. Ciclo IDCA 67 (`ETH/USD`, `paused`, `mode=live`) sigue `paused` — si pasó a
   `active`, detener: un ciclo live ejecutándose durante la ventana es NO-GO.
5. Los 7 intents activos (1 accepted + 6 pending) clasificados por el operador:
   cancelar/dejar-expirar antes de la ventana, o confirmar que el candidato los
   adopta sin re-emitir (ver §6).
6. Backup verificado (§2) antes de tocar nada.

## 1. Ventana sin escritores

1. Escalar `krakenbot-staging-app` a 0 (o detener el contenedor). Esto detiene
   SpotEngine/GRID/IDCA workers — no hay otro escritor conocido en esa DB.
2. Confirmar quiescencia: `pg_stat_activity` sin queries de la app;
   `pg_locks` sin locks de aplicación.
3. El BFF (`nexa-ro`, :3101) es read-only sobre la API HTTP del app — con el app
   parado devuelve errores pero no escribe en la DB. Puede dejarse corriendo.

## 2. Backup y restauración comprobable

1. `pg_dump -Fc krakenbot_staging > staging_pre_<fecha>.dump` (formato custom;
   el ensayo usó lógico JSON porque el paquete embebido no trae pg_dump — en el
   VPS sí existe pg_dump 16.11 en el contenedor `krakenbot-staging-db`).
2. Verificación de restauración (obligatoria, no opcional):
   - `pg_restore -l` del dump (lista objetos).
   - Restaurar en una DB temporal (`createdb staging_restore_check`) en el mismo
     cluster o en el PG14 del host, comparar conteos por tabla y checksums
     (md5 de filas ordenadas por PK en las 10 tablas protegidas).
3. Copia fuera del VPS (NAS/local) antes de continuar.

## 3. Migraciones — orden exacto ensayado

Aplicar en este orden, cada archivo en su propia transacción, `ON_ERROR_STOP`,
registrando `(id, sha256)` en `schema_migrations` tras cada una:

| Orden | Archivo | sha256[0:16] |
|---|---|---|
| 1 | `db/migrations/095_nexa_auth_v2.sql` | e9260415bcbcfa43 |
| 2 | `db/migrations/096_nexa_idempotency.sql` | a4d8a9f4bbd58642 |
| 3 | `db/migrations/098_idca_cycle_trace.sql` | 25430d00e0e63150 |
| 4 | `db/candidate-migrations/099_idca_accounting_adjustments.sql` | 60814030b112898c |
| 5 | `db/candidate-migrations/100_idca_writer_provenance.sql` | cf3e5d5155db5de2 |
| 6 | `db/candidate-migrations/101_idca_adjustment_superseded.sql` | 3f9ac6af2c073c67 |
| 7 | `db/candidate-migrations/102_idca_order_money_scale.sql` | 331b2f54bb86fb0e |
| 8 | `db/candidate-migrations/103_legacy_fill_ledger.sql` | fd842b9df555151d |
| 9 | `migrations/add_orion_notifications.sql` | 9e9747e6dbd40c3c |
| 10 | `db/migrations/097_orion_notification_domain_outbox.sql` | 8def332f93803ed4 |
| 11 | `db/migrations/104_orion_domain_events_claim.sql` | 3ffe6f83fd07ad59 |

- Orden obligatorio: 098 antes de 099–103 (`entry_source` precedente);
  `add_orion_notifications` antes de 097/104 (crea las tablas que referencian).
- Precondiciones ya verificadas presentes en staging: 002/007/015/019/020/021/
  033/038/042/063/086/087/088 + pila Telegram. No aplicar 034 ni 091/092.
- `schema_migrations` de staging tiene numeración histórica no contigua y
  duplicados: decidir por objeto/checksum, nunca por sufijo numérico.
- Fail-closed: si una migración falla, las anteriores ya están committed —
  reanudar desde la siguiente sin registrar (comprobado en el ensayo: pase 2
  omite las registradas). Nunca re-editar un archivo ya aplicado.

## 4. Despliegue y arranque

1. Actualizar imagen/compose de `krakenbot-staging-app` al candidato
   (`integration/bot-integral-20261218` @ HEAD aprobado).
2. Arrancar con `ORION_NOTIFICATIONS` OFF (ausente o 0) y sin flags REAL.
   Modo efectivo objetivo inicial: SHADOW/simulation — igual que el config
   actual (`institutional_dca_config.mode=simulation`).
3. Logs de arranque: esperar líneas de SpotEngine/GRID/IDCA iniciando y
   ausencia de `relation ... does not exist` ni de `applyMigrations` errando.
4. Smoke HTTP read-only: `GET /api/health`, `GET /api/balances/all`
   (debe seguir devolviendo los saldos RevolutX anotados en §0.3),
   `GET /api/open-positions`, status IDCA/GRID.

## 5. Reconciliación post-arranque

1. Conteos de corte post == pre (§0.2), tabla por tabla.
2. Saldos RevolutX post == pre (§0.3) — el HOLD externo no debe cambiar.
3. Ciclo 67 sigue `paused`; 2 GRID `buy_filled` intactos;
   intents activos sin cambio de status.
4. `schema_migrations` contiene las 11 filas nuevas con sus checksums.
5. ORIÓN: `/api/v2/pair/redeem` con código ficticio debe responder 403
   (no 404/405) → confirma que la autoridad authV2 está registrada. La
   autoridad BFF actual (`/pair/personal/*`) sigue siendo la efectiva para la
   APK — ver §6 proxy.

## 6. Proxy y ORIÓN (bloqueante abierto)

- nginx enruta `/api/*` → BFF `127.0.0.1:3101`; `/api/v2/pair/issue` está
  bloqueado en el BFF. Confirmar qué rutas `/api/v2/*` pasan al backend antes
  de afirmar compatibilidad APK.
- APK QA (`com.orion.autotrade.qa`, sha256 `e19a3c10…`) llama
  `POST /api/v2/pair/issue` + `redeem` contra `https://nexa-5-250-184-18.nip.io/api`.
  El pairing por código permanente requiere `personal` emitido en
  `devices.json` del BFF — ver acta Fase 0 cierre.
- Pendiente (no se pudo verificar read-only): contenido de
  `/var/lib/nexa-ro/devices.json` y env de la unit `nexa-ro`.

## 7. Rollback

- Solo si NO se escribió nada nuevo post-corte (sin fills, sin intents nuevos,
  sin ciclos nuevos): restaurar el dump §2 completo (drop+create o
  `pg_restore --clean`).
- Si hubo escrituras nuevas: NO restaurar ciego — reconciliar primero o
  aplicar solo el drop de objetos nuevos (095–104 son aditivos: drop de las
  14 tablas/columnas nuevas revierte el esquema sin tocar datos).
- Revertir el contenedor a la imagen anterior y rearrancar.

## 8. GO/NO-GO

- **GO**: backup verificado restaurado; conteos/saldos de corte idénticos;
  11/11 aplicadas con registry escrito; smoke verde; intents/HOLD/ciclo 67
  intactos; sin errores de esquema en logs.
- **NO-GO**: deriva de esquema vs dump ensayado; ciclo 67 activo; intents
  activos sin clasificar; fallo en cualquier migración (reanudar, no
  improvisar); discrepancia de saldos/conteos post; BFF sin ruta a `/api/v2/*`.
