# FASE 0 — CIERRE ACOTADO DEL INVENTARIO (acta complementaria)

Orden TANGO 7867536694 · Solo lectura, permisos ya concedidos · Fecha: 2026-12-19 ~13:15 UTC.
Complementa `FASE0_ACTA_20261219.md`; no repite comprobaciones acreditadas.

## 1. Destino operativo real — determinado

| Instancia | Rol | Evidencia |
|---|---|---|
| `krakenbot-staging-app` (:3020) + `krakenbot-staging-db` (:5435) | **ENTORNO OPERATIVO REAL** | Corre activamente: logs vivos `[SpotEngine] Scan completed: 5 pairs`, `[GRID_*]`, `[revolutx] Balances fetched`; `NXV2_GATEWAY_AUTHORITY_ORIGIN=http://172.19.0.1:3101` (conoce al BFF); `VPS_PANEL_URL=http://5.250.184.18:3020`; `NODE_ENV=production`, `VPS_DEPLOY=true`; `/api/health` → schema healthy, uptime ~28 h |
| BFF `nexa-readonly` (:3101) | Gateway NEXA → **upstream = staging** | BFF escucha en `172.19.0.1:3101` (gateway del bridge `krakenbot-staging-net`, donde la app staging es .3) además de `127.0.0.1`; el env de staging apunta a esa IP. nginx `/api/*` ⇒ BFF ⇒ staging [inferido fuerte, env upstream no legible] |
| `kraken-bot-app` (:3000) + `kraken-bot-db` | **Legacy nominal "prod"** | `main@931bdfde` (ene-2026), `is_active=f`, sin conexión exchange (`/api/balances/all`: `connected:false` ambos), 11 tablas vacías, errores `telegram_chats`; **no es el entorno operativo vivo** |
| `postgresql@14-main` (127.0.0.1:5432) | Cluster del sistema | online (`pg_lsclusters`), exige contraseña; `pg_hba.conf` no legible (root:postgres) | **no verificable** |

**Conclusión destino:** el entorno que ejecuta operativa real (SHADOW/simulation con activos exchange reales) es **staging**, que además es el upstream del BFF NEXA consumido por la APK. La "producción nominal" (:3000) es una instancia legacy inactiva sin conexión — **no debe asumirse como destino de la actualización sin decisión del propietario**; su destino (retirada o promoción separada) es decisión aparte.

## 2. Datos a proteger (reconciliación parcial, lectura existente)

**Staging `krakenbot_staging`:**
- IDCA: `mode=simulation, enabled=t` (upd. 2026-12-07); ciclos: 56 closed + **1 paused — ciclo 67 ETH/USD `mode=live`** (preservar explícitamente).
- GRID: config `mode=SHADOW, is_active=t`; ciclos: **2 `buy_filled` BTC/USD abiertos** (ids `3faf1f9a…`, `53468289…`, range_versions distintos) + 11 completed + 8 trailing_closed.
- `order_intents` activos: **1 `accepted` (SOL/USD sell, 2026-01-23) + 6 `pending`** (TON/BTC/SOL/XRP, mar-2026) — intentos antiguos a decisionar (¿cancelar contablemente o preservar?).
- SPOT shadow: `spot_shadow_capital_usd=10000`, reserved=0.
- `bot_config`: `is_active=t, dry_run_mode=t` (SHADOW), momentum/SMART_GUARD.

**Exchange (staging, lectura `/api/balances/all`):**
- **revolutx (activo) HOLD real:** ETH 0.68228577, BTC 0.02090845, TON 0.65407, ZKJ 21.64307209, MEW 872.74688513, LMWR 40.4403004, VET 176.58970579, FLR 129.91076927, USDC dust.
- kraken conectado con solo dust (XETH 1e-8, XXBT 8e-10, ZUSD 0.0036).
- **Discrepancia clave:** `open_positions=0` y `portfolio/summary` `physicalCashUsd=0, inventoryValueUsd=0` → los activos exchange **no están espejados en el ledger del bot**; la fuente de verdad para HOLD es el exchange. Obligatoria reconciliación explícita antes de cualquier ventana (órdenes abiertas en exchange no comprobables por API pública — endpoints `trades`/orders requieren auth interna [no verificable desde lectura anónima]).

**Prod nominal:** sin conexiones exchange (`connected:false`) → no hay exposición vía prod [comprobado]. La vacuidad de la DB no demuestra ausencia de HOLD históricos externos, pero prod no tiene credenciales activas para consultarlos.

## 3. Matriz de migraciones por destino (verificación por objeto, no sufijo)

Símbolos: ✔ aplicada/objeto presente · ✘ ausente · ? parcial/por verificar.

| Migración | Prod :3000 | Staging :3020 | Objeto/criterio |
|---|---|---|---|
| 002 api_config | ? (tabla legacy existe, columnas distintas) | ✔ | tabla `api_config` |
| 007 master_backups/order_intents | ✘ | ✔ (`order_intents`) | |
| 015 fisco_tables | ✘ | ✔ (27 tablas fisco_*) | |
| 019 institutional_dca | ✘ | ✔ (`institutional_dca_*` 8 tablas) | |
| 020/021 idca msgs/dynamic_tp | ✘ | ? (idca_* parcial; `idca_cycle_observations`, trailing state) | por columna |
| 033 exit_instructions | ✘ | ✔ (`idca_cycle_exit_instructions`) | |
| 038 execution_traceability | ✘ | ? | |
| 042 order_fee_tracking | ✘ | ? | por columna |
| 063 grid_isolated | ✘ | ✔ (`grid_isolated_*` 5 tablas) | |
| 086/087/088 spot canonical/intents/twin | ✘ | ✔ (registro 086,087,088 ambos) | |
| 090–094 spot_ai + grid v31/fallback | ✘ | ✔ (registro 090–094, numeración paralela) | |
| telegram_* (chats, tokens, rules…) | ✘ **(deuda viva: heartbeat error)** | ✔ (`telegram_*` 8 tablas) | |
| 095 nexa_auth_v2 | ✘ | ✘ | `nexa_auth_*` ausente |
| 096 nexa_idempotency | ✘ | ✘ | |
| 098 idca_cycle_trace | ✘ | ✘ | |
| 099–103 contables | ✘ | ✘ | `idca_accounting_*`, `legacy_fill_ledger` ausentes |
| add_orion_notifications | ✘ | ✘ | `orion_notifications`/`orion_push_subscriptions` |
| 097 orion outbox | ✘ | ✘ | `orion_domain_events` + 3 triggers |
| 104 claim/ack | ✘ | ✘ | columnas `claimed_*`/`consumed_at` |
| Registro `schema_migrations` | ✘ (no existe tabla) | ✔ (051–094) | |

**Bootstrap/auth deps:** prod carece de `telegram_chats` que su propio build exige (deuda viva, independiente del candidato). Staging carece de toda la capa authV2/NEXA/ORIÓN (095/096/`add_orion`/097/104 + tablas `orion_*`).

## 4. ORIÓN — diagnóstico afinado

- Autoridad desplegada: BFF `read-only-server.mjs` (confirmado). `devices.json` en `/var/lib/nexa-ro` (0700, usuario `nexa-ro`): **el directorio existe y fue escrito 2026-12-18 22:14** → `persist()` ejecutado recientemente → el archivo de estado existe y hubo actividad (alta dispositivo o emisión/rotación). Contenido no legible sin privilegios → `personal` presente/ausente **no confirmable** con este acceso.
- Causa del rechazo acotada a: (a) `personal` no emitido o rotado y código antiguo, (b) `device_key_conflict`, (c) código incorrecto/expirado single-use, (d) rate-limit. **No confirmable** cuál sin leer el JSON o logs.
- El JSON persistente NO es volátil (corregido: persiste devices+personal; solo `pairCodes`/`sessions`/`challenges`/`attempts` son de memoria → **las sesiones se pierden en reinicio**, los vínculos no).
- Evidencia mínima para cerrar la causa: una lectura de la **presencia** de la clave `personal` en `devices.json` (`test -f`/`jq 'has("personal")'`) y líneas de log del servicio — **acceso mínimo requerido**: usuario `nexa-ro` o miembro de `systemd-journal`/adm, o un comando sudo acotado.

## 5. Propuesta comparativa de destino + ensayo aislado (preparado, no ejecutado)

**Opción A — staging como destino:** contiene la operativa real (IDCA sim, GRID SHADOW, HOLD revolutx) y es upstream del BFF. Requiere: preservar ciclo IDCA 67 paused-live + 2 GRID buy_filled + 7 intents activos + HOLD exchange; aplicar capa 095–104 + orion; verificar drift de numeración (rama spot-ai paralela). Riesgo: sobre sistema vivo → ventana sin escritores + backup verificado + reconciliación exchange previa.
**Opción B — prod nominal como destino:** sistema vacío/inactivo → promoción sin riesgo de datos, pero deja la operativa real (staging) sin actualizar y el BFF apuntando al destino equivocado; NO resuelve el problema real. **Descartada como único destino.**
**Opción C — promover staging y retirar/reasignar prod:** la propuesta recomendada sujeta a decisión; prod quedaría para retirada posterior o reuse.

**Ensayo de migración representativo (sin datos reales):** volcar `--schema-only` de `krakenbot_staging` a un PG desechable (contenedor o embebido local), aplicar el sufijo pendiente 095→104 + add_orion + telegram ya verificado, verificar objetos/triggers/columnas contra `trial_migrations_v2.json` (SHA256 por archivo). No copiar datos reales; solo esquema. **Pendiente de autorización separada.**

## 6. Deuda por destino y modos efectivos (no por inactividad)

- **Staging (destino):** `is_active=t` + `dry_run_mode=t` (SHADOW) + IDCA `simulation` + GRID `SHADOW` → la deuda de los grupos SPOT/GRID (42F) **es relevante sobre staging** (módulos activos en modo simulación): no bloquea SHADOW pero condiciona futura activación real; el historial de 18 836 intents `failed` + 7 activos antiguos es deuda operativa a clasificar en la reconciliación.
- **Prod nominal:** bot inactivo sin módulos → deuda aplicable solo si se promueve/rehabilita.
- `spotHistoryContract` a verificar en staging tras despliegue.

## 7. Evidencias faltantes + acceso mínimo requerido

| Evidencia | Bloqueo | Acceso mínimo |
|---|---|---|
| `devices.json`: presencia de `personal` | dir 0700 usuario `nexa-ro` | `sudo -u nexa-ro test/jq` o grupo |
| Logs `nexa-readonly.service` | deploy ∉ systemd-journal/adm | grupo `systemd-journal` o `journalctl -u` sudo acotado |
| Env de la unit (`NXV2_UPSTREAM` literal) | unit file root | lectura root acotada |
| nginx access.log (intentos redeem) | adm:www-data 640 | grupo `adm` |
| PG14 inventario | exige credencial | rol read-only dedicado |
| Órdenes abiertas/fills en exchange | API exchange con credenciales | endpoint interno autenticado o lectura exchange autorizada |
| SHA exacto del binario prod (dist 13-ago vs checkout ene) | sin build info embebido verificable | comparación por hash de dist vs build reproducible o consentimiento de rebuild |
