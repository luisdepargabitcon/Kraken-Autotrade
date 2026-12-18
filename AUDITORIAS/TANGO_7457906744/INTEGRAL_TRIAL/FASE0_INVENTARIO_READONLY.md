# FASE 0 — INVENTARIO OPERATIVO DE SOLO LECTURA (runbook para operador autorizado)

Orden TANGO 7855533654. Ejecución **exclusivamente por operador autorizado** con autorización específica del propietario.
Todas las acciones son de **solo lectura**: prohibido modificar VPS/DB/config, reiniciar, desplegar, emitir órdenes/avisos, tocar HOLD, activar/desactivar REAL u `ORION_NOTIFICATIONS`, ejecutar migraciones o exponer secretos.
**Regla de secretos:** nunca imprimir valores de variables sensibles ni connection strings completos; solo presencia y longitud. Nunca registrar `ORION_PERSONAL_CODE` (ni su hash) en el acta.
Salida esperada: acta `FASE0_ACTA_<fecha>.md` con cada bloque cumplimentado. Si no hay acceso autorizado → **BLOQUEANTE declarado** (ver §7).

---

## Bloque A — Identidad del despliegue

```bash
# A1. Versión e imagen
git -C <repo> rev-parse HEAD ; git -C <repo> status --porcelain | head
git -C <repo> log -3 --format='%H %s'
docker ps --format '{{.Names}} {{.Image}} {{.Status}}'           # o systemctl status <servicio>
docker inspect <contenedor> --format '{{.Image}} {{.Config.Image}}'
# A2. Servicios y timers
systemctl list-units --type=service --state=running | grep -i 'kraken\|bot\|nexa\|orion'
systemctl list-timers --all | grep -i 'kraken\|bot\|orion'
# A3. Puertos y BFF
ss -tlnp | grep -E 'node|nginx|caddy'
ps aux | grep -E 'read-only-server|bff|nexa-v2' | grep -v grep
```

Registrar: SHA exacto, origen/rama local, imagen:tag, servicios activos, proceso BFF (¿`deploy/orion/*` retirado o `nexa-v2/bff/read-only-server.mjs`?), proxy inverso y dominio (`nexa-5-250-184-18.nip.io`).

## Bloque B — Configuración efectiva (sin valores secretos)

```bash
# Presencia y longitud, NUNCA el valor:
env | cut -d= -f1 | grep -iE 'MODE|SHADOW|REAL|DRY|ORION|NEXA|FISCO|GRID|SPOT|IDCA|TELEGRAM|KRAKEN|DATABASE|AUTH' | sort
for v in MODE SHADOW REAL_ENABLED DRY_RUN ORION_NOTIFICATIONS ORION_PERSONAL_CODE ORION_READ_ONLY; do
  printf '%s: present=%s len=%s\n' "$v" "$(env | grep -q "^$v=" && echo yes || echo no)" "$(env | grep "^$v=" | cut -d= -f2- | tr -d '\n' | wc -c)"
done
```

- Registrar por módulo (IDCA/SPOT/GRID/HOLD/ORIÓN) el **modo efectivo** real (SHADOW/REAL/observe), sin asumir SHADOW global: comprobar tanto env como tablas de config (`bot_config`, `grid_isolated_configs`, flags por par si existen).
- **`ORION_PERSONAL_CODE`: solo `present=yes/no` y `len` (sin espacios: comprobar también si el valor tiene espacios/saltos laterales — ver Bloque G).**

## Bloque C — Esquema PostgreSQL (consultas read-only)

```sql
SELECT version();
-- Registro de migraciones aplicadas (tabla(s) registro del auto-runner):
\dt
-- Inventario por migración: verificar EXISTENCIA, no asumir sufijo contiguo:
SELECT table_name FROM information_schema.tables WHERE table_name IN
 ('order_intents','open_positions','idca_cycles','idca_human_messages','idca_exit_instructions',
  'idca_execution_traceability','idca_cycle_trace','idca_accounting_adjustments','idca_writer_provenance',
  'idca_adjustment_superseded','idca_order_money_scale','legacy_fill_ledger','fisco_*',
  'nexa_auth_devices','nexa_auth_pair_codes','nexa_auth_challenges','nexa_auth_sessions','nexa_auth_audit',
  'nexa_idempotency_keys','grid_isolated_configs','grid_cycles',
  'orion_notifications','orion_push_subscriptions','orion_domain_events','orion_devices')
 ORDER BY 1;
SELECT trigger_name, event_object_table FROM information_schema.triggers
 WHERE trigger_name LIKE 'orion_%' ORDER BY 2,1;
SELECT column_name FROM information_schema.columns
 WHERE table_name='orion_domain_events' AND column_name IN ('claimed_by','claimed_at','consumed_at');
```

- Construir la **lista exacta de migraciones ya aplicadas** y el **delta pendiente** respecto a la cadena ensayada (27/27 en `trial_migrations_v2.json`): `002→007→015→019→020→021→033→038→042→063→086→087→088→093→094 | 095→096→098→099→100→101→102→103→add_orion_notifications→097→104`. No asumir sufijo contiguo: verificar objeto por objeto.
- Detectar objetos huérfanos: tablas/índices presentes que la cadena no define (posibles aplicaciones parciales previas).

## Bloque D — Estado operativo de datos (conteos y sumas de control)

```sql
SELECT status, count(*) FROM idca_cycles GROUP BY 1;                 -- abiertos: id, pair, anchor, estado
SELECT id, pair, status, anchor_price, avg_entry_price, total_qty FROM idca_cycles WHERE status NOT IN ('closed','cancelled');
SELECT pair, count(*), sum(qty), sum(reserved_usd) FROM open_positions GROUP BY 1;
SELECT count(*) FROM grid_cycles WHERE status IN ('open','active'); -- ajustar estados reales
SELECT status, count(*) FROM order_intents GROUP BY 1;
SELECT count(*), sum(amount) FROM <tabla_reservas> WHERE <activas>;  -- reservas vigentes
SELECT max(created_at) FROM <tabla_fills/trades>;                    -- última actividad
SELECT count(*), sum(used_by_device_id IS NOT NULL) FROM nexa_auth_pair_codes;
SELECT count(*), count(*) FILTER (WHERE revoked_at IS NULL) FROM nexa_auth_devices;
SELECT event_name, count(*), max(created_at) FROM nexa_auth_audit GROUP BY 1 ORDER BY 3 DESC LIMIT 10;
```

Registrar además: saldos HOLD por activo, órdenes abiertas en exchange (API de solo lectura), último `id`/`created_at` de cada tabla transaccional (marcas de corte para reconciliación posterior).

## Bloque E — Logs y salud (solo lectura)

```bash
journalctl -u <servicio> --since '24 hours ago' | grep -iE 'error|fail|AUTHV2|orion|migration' | tail -100
docker logs <contenedor> --since 24h 2>&1 | grep -iE 'error|AUTHV2 durable|orion' | tail -100
df -h ; free -h ; uptime
```

Buscar específicamente: `[AUTHV2] durable database unavailable` (→ store en memoria: los emparejamientos no persisten entre reinicios), errores de esquema, reintentos `pair_redeem`/`session_redeem` en auditoría.

## Bloque F — Superficie HTTP (solo lectura, sin credenciales)

```bash
curl -s -o /dev/null -w '%{http_code}' https://nexa-5-250-184-18.nip.io/api/health   # o el endpoint health real
curl -s -o /dev/null -w '%{http_code}' https://nexa-5-250-184-18.nip.io/api/v2/...   # GET rutas públicas documentadas
```

**Prohibido**: POST a `/v2/pair/*` o `/v2/session/*` (no probar códigos, no crear sesiones/dispositivos).

## Bloque G — Incidencia APK ORIÓN: rechazo de código permanente (diagnóstico read-only)

Hechos del código candidato (verificados, sin probar nada):
- Flujo APK: `pairing.js` → `POST {apiBase}/v2/pair/redeem` con `{code, deviceId, publicKey, platform, label}`; `apiBase` por defecto en nativo = `https://nexa-5-250-184-18.nip.io/api` (`config.js`).
- Servidor (`authV2.routes.ts`/`authV2Service.ts`): `redeemPermanentPersonalCode` compara `sha256(code.trim())` vs `sha256(ORION_PERSONAL_CODE)` — **el valor configurado NO se trimmea**: un salto de línea/espacio/entrecomillado en la variable de entorno rompe la igualdad.
- Posibles respuestas de rechazo y su causa:
  | HTTP | error | Causa |
  |---|---|---|
  | 403 | `invalid_or_expired_code` | `ORION_PERSONAL_CODE` ausente o `len<8`; mismatch (espacios/comillas/newline); deviceId inválido; publicKey inválida; `AUTHV2_MAX_DEVICES` (20) alcanzado |
  | 409 | `device_key_conflict` | deviceId ya vinculado a otra clave pública (p.ej. regeneración de clave conservando `nexa.deviceId` en localStorage) |
  | 429 | `rate_limited` | limiter IP (30/min) o por dispositivo (lockout 10 min) |
  | 503 | `pairing_authority_unavailable` | fallo del store en gateway authority o cabecera `X-Orion-Contract: v1` (la app no la envía) |
  | 400 | `device_and_key_required`/`invalid_public_key` | cuerpo malformado |
  | 404/405 | — | el build desplegado no registra `/api/v2/pair/redeem` (ruta introducida en 095/authV2) |
- Comprobaciones read-only del operador:
  1. `present`/`len` de `ORION_PERSONAL_CODE` **y si el valor tiene espacios/saltos laterales** (medir `len` vs longitud nominal conocida por el propietario — jamás imprimir el valor).
  2. SHA desplegado: si es anterior al candidato, verificar que el build incluye `redeemPermanentPersonalCode` (la ruta permanente es del candidato; en builds antiguos el canje permanente **no existe** → 403 estructural — hipótesis principal si `present=no` o SHA antiguo).
  3. `nexa_auth_devices`: ¿existe el `deviceId` del teléfono con otra clave? (409) ¿`count(*) FILTER (revoked_at IS NULL)` >= 20? (403)
  4. `nexa_auth_audit` / logs: últimos `pair_redeem*` y códigos HTTP observados.
  5. Log `[AUTHV2] durable database unavailable` → store volátil (re-vínculos se pierden en reinicio; no explica rechazo permanente pero sí pérdida de vínculos).
  6. Tabla `nexa_auth_devices` existe → confirma 095 aplicada; si no existe, authV2 durable ausente.
- **Compatibilidad NEXA/ORIÓN QA documentada:** app nativa → `apiBase` HTTPS `.../api` validado por `validateApiBase` (solo HTTPS, sufijo `/api`); misma API de rutas que la web; la APK `.qa` es paquete paralelo (§ procedencia APK). El BFF `nexa-v2/bff/read-only-server.mjs` es superset del retirado `deploy/orion` — el emparejamiento lo sirve el backend authV2 (`/api/v2/*`), no el BFF de lectura; verificar que el proxy inverso enruta `/api/v2/*` al proceso correcto.
- **Resultado esperado:** tabla causa-observado vs causa-descartado. Sin tocar nada.

## Bloque H — Veredicto Fase 0

- Inventario completo + delta exacto de migraciones/objetos → adjunto al expediente.
- Si el operador no tiene autorización específica o el acceso no es viable → **BLOQUEANTE**: `FASE0_BLOQUEADO: sin acceso autorizado al VPS`.
