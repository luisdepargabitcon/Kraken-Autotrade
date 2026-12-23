# FASE2 — Acta de cierre de la ventana STAGING 3020 (orden 7995319023 / cierre 8007593893)

T0 15:52:59Z · cutoff 17:17:59Z · deadline 17:22:59Z. Candidato `645442a2` (`sha256:840f4c77…`). Ventana NO reabierta ni prorrogada.

## Verificaciones de cierre (VPS, solo cierre autorizado)
| Punto | Resultado | Evidencia |
|---|---|---|
| Detención | `exited` (137) a las 17:18:14Z, `restart=no` | `ventana3020/cutoff_evidence.json`, `docker inspect` |
| Cutoff independiente | `CUTOFF_OK` (disparado 17:17:59Z, +15 s para parar) | log cutoff |
| Revocación de sesión QA | 1 sesión, 0 activas, 1 revocada | consulta en la copia |
| Diff final 158 tablas + secuencias | solo `nexa_auth_sessions` (revocación declarada); secuencias sin cambios; diff a mitad de ventana VACÍO | `diff_final.json`, `diff_mid.json` |
| Watchdog | 0 eventos de pérdida durante la ventana (tras corregir precedencia) | `watch.final.log` |
| Recursos propios | retirados con candidato `exited`: reglas `NEXA-3020-EGRESS` (v4/v6, hooks), supervisor; copia `nexa-3020-db` DETENIDA y preservada; candidato y cutoff parados y preservados | `BARRIER_REMOVED` |
| Barrera original | cadena `NEXA-STG-EGRESS` con hash idéntico antes/después (`8a8bfb6e…`); reglas permanentes DOCKER-USER (ens6 5435/3020/3000, br-d94f…) intactas | iptables |
| Legacy/producción | `kraken-bot-app/db`, `krakenbot-staging-db`, `nexa-win-*`, tenants y `krakenbot-staging-app` sin cambios (mismo uptime); sin listener :3020 en host | `docker ps` |
| Acceso local | proxy/túnel de Luis cerrado; 0 listeners 3020/13020 | netstat |

## Verificado por Cascade durante la ventana
Guard 14/14; health `VPS/STG qa_readonly`; 13 rutas con banner (Chrome limpio, 2 recargas conservan sesión, 0 pageerrors); mutaciones 403; IP pública sin respuesta; 0 intentos de egress medidos. 4xx/5xx solo previstos (admin 403, `market-context/preview` 503).

## NO acreditado
- **Validación del usuario (Luis): PENDIENTE** — no comunicada. Tampoco hay validación de ChatGPT (ERR_CONNECTION_REFUSED al proxy loopback, esperado).
- A7 (expiración real en VPS): la sesión se revocó por cutoff, pero el gate de caducidad en VPS no se observó; sí en laboratorio local.
- A8 del watchdog sobre candidato vivo: no se forzó (cubierto por CI).
- ORIÓN: solo API, sin UI.

NO-GO operativo mantenido; sin REAL; sin cambios en producción/main.
