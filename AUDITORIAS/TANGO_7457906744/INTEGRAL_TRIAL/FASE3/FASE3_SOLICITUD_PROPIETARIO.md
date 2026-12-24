# FASE3 — SOLICITUD al propietario: acceso STAGING estable de solo lectura (revisable; NO ejecutada)

Esta solicitud **no es una autorización**. Hasta que el propietario la otorgue expresamente (comentario en #29) no se realiza ninguna actuación en el VPS. No reutiliza la autorización temporal ya caducada de la ventana 3020.

## Qué se solicita

Mantener, durante un periodo **acotado**, un candidato STAGING de **solo lectura sobre datos sintéticos**, accesible para Luis por el túnel SSH ya existente, sin reloj de 90 min, siguiendo `FASE3_RUNBOOK_STAGING_ESTABLE.md`.

| Aspecto | Propuesta |
|---|---|
| **Duración** | **7 días naturales** desde T0, **no indefinida**. Caducidad automática (cutoff independiente) a T0+7 d. Renovable solo con nueva autorización expresa. Opción más corta: 72 h |
| **Candidato** | SHA runtime certificado a la fecha (hoy `645442a2`; runtime idéntico a CI 51370588981). Digest y hashes de scripts publicados antes de arrancar |
| **Recursos nuevos propios** | red `nexa-stg-net` (`--internal`, 10.203.79.0/24), contenedores `nexa-stg-{db,candidate,super,renewer,cutoff}`, cadena iptables `NEXA-STG-QA-EGRESS`, directorio `$HOME/nexa-stg-run` (modo 700), imágenes `fase2-candidate:<SHA>`/`nexa-stg-super:<SHA>`. Espacio estimado < 2 GB |
| **Datos** | **copia sintética nueva** (sin dump real, sin staging-db original, sin legacy/REAL). Opcional separado (§8) |
| **Aislamiento** | red sin ruta + barrera por interfaz (v4/v6) + guard fail-closed en cada boot/restart + watchdog + supervisor que reaplica y verifica tras reboot; candidato sin host-network, sin docker.sock, sin NET_ADMIN, sin puertos publicados |
| **Credenciales/roles** | ninguna credencial de exchange/Telegram. Rol DB `nexa_qa_ro` (no propietario, SELECT). Sesión QA `["read"]`, TTL 4 h, renovada automáticamente por un renovador que solo conoce la copia sintética |
| **Acceso** | Opción A (recomendada): túnel SSH existente `deploy`, URL `http://127.0.0.1:3020` en el PC de Luis. Sin cambios en sshd/firewall/nginx |
| **Supervisión** | monitorización periódica (health, watch.log, diff canónico, intentos de egress) con alerta de aborto; acta inicial y final en #29 |
| **Cierre / rollback** | rollback ordenado (candidato `exited` → revocar → retirar solo reglas propias → preservar copia y evidencia); cutoff automático a la caducidad; ante cualquier fallo, corte inmediato |

## Cambios concretos que se autorizarían (y solo estos)

1. Crear y arrancar los recursos propios de la tabla anterior en el VPS (usuario `deploy`, grupo docker, sin sudo).
2. Construir imágenes desde `git archive` del SHA indicado.
3. Insertar/retirar **únicamente** la cadena y los saltos `NEXA-STG-QA-EGRESS` en `DOCKER-USER`/`INPUT`/`FORWARD(v6)` de la bridge propia, mediante el contenedor supervisor.
4. Subir el helper/launcher al PC de Luis **solo por indicación del propietario** (los scripts están en el repo).

## Qué NO autoriza

REAL, producción o `main`; conexión a venue/exchange/Telegram o DNS externo desde el candidato; credenciales de trading; acceso/restauración/modificación de `krakenbot-staging-db`, legacy `kraken-bot-*`, `nexa-win-*`, `971ac9aa`, `nexa-3020-*` (permanecen detenidos y preservados), tenants ajenos; apertura de `:3020` HTTP público; cambios en el proxy/nginx de producción, sshd o firewall; reglas iptables ajenas o la barrera permanente; reconciliación 18852/878; `devices.json`; reparación de datos; motores/schedulers/shadow; ampliar la duración sin nueva orden.

## Decisiones que se piden al propietario (marcar)

- [ ] Duración: 7 días / 72 h / otra: ____
- [ ] Acceso: **A (túnel existente)** / B (HTTPS dedicado — requeriría subdominio y cambios de proxy, **no** propuesto)
- [ ] Datos: **sintéticos (por defecto)**
- [ ] SHA/fecha de arranque: ____

## 8. Autorización mínima individual para datos saneados (OPCIONAL, no necesaria para lo anterior)

Solo si el propietario quiere ver datos con forma real: (i) designar **qué backup existente** puede usarse (ya autorizado: dump de la Fase 1, sin acceder a la BD original ni a REAL); (ii) autorizar el **procedimiento de sanitización** (vaciar `api_config`, `telegram_*`, `nexa_auth_*`, `devices`, claves y cualquier secreto; verificación automática con baseline) ejecutado **dentro de la red aislada sobre una copia desechable**; (iii) confirmar que si la sanitización no puede verificarse se usa la sintética. No se extraerán datos nuevos de producción.

## Qué queda fuera del acceso estable (no se pide ahora)

(b) lecturas públicas y (c) simulación (diseño en `FASE3_TRANSICION_LECTURA_SIMULACION.md`) requieren solicitudes propias. La promoción operativa/REAL no se propone mientras persistan los bloqueos del inventario de pendientes.
