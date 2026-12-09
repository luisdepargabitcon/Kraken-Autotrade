# FASE 1 — Limpieza de disco autorizada (comment-7564462840)

Inicio: **C: 68 MB libres (100% usado)**. Pico alcanzado antes de FASE 2: **4,7 GB libres**.

## Eliminado (inventario completo)

### Instaladores regenerables en home — ~4,7 GB
| Elemento | Tamaño | Naturaleza |
|---|---|---|
| postgresql_13.exe … postgresql_18.exe (6 instaladores EDB) | 2,08 GB | Instaladores descargables de postgresql.org/enterprisedb.com |
| edb_pem_server.exe + edb_pem_server_8.exe | 1,25 GB | Instaladores PEM server |
| edb_pem_server.exe-20260103135246 (copia de respaldo de descarga) | 667 MB | Duplicado de instalador |
| GitHubDesktopSetup-x64.exe (Desktop) | 256 MB | Instalador re-descargable |
| postgis_3_6_pg18.exe | 100 MB | Instalador PostGIS |
| edb_xdb_62.exe + edb_xdb_7.exe | 135 MB | Instaladores xDB |
| edb_pem_agent(8)/pgbouncer/psqlodbc/mtk/pgjdbc/pgagent/npgsql/pemhttpd | ~170 MB | Instaladores/componentes EDB |

### Cachés de aplicaciones — ~1,4 GB
| Elemento | Tamaño |
|---|---|
| Cachés de actualizadores de aplicaciones (reolink-updater 317MB, iptvsmarterspro-updater 123MB, smowlcm-updater 53MB, dixmax-updater 49MB) | 542 MB — instaladores descargados en caché; se re-descargan solos |
| Brave cache + code cache | 284 MB |
| Chrome cache/code cache/GPUCache/ShaderCache/ServiceWorker CacheStorage | varios cientos de MB |
| Edge/Opera caches | ~100 MB |
| npm-cache (cacache) | 205 MB |
| Papelera de reciclaje | 114 MB |
| Temporales de usuario (archivos no bloqueados) | variable |

### Dependencias obsoletas independientes — 535 MB
| Elemento | Detalle |
|---|---|
| `nexa-wp1/node_modules` | Proyecto independiente (no junction — verificado con PowerShell LinkType), último commit 27 nov (inactivo 12 días). Regenerable íntegramente con `npm ci` en ese directorio. |

## Protegido explícitamente (no tocado)
- `nexa-integral/node_modules` y `nexa-accounting-test/node_modules` (junction compartida activa — verificada), `nexa-base` (junction al mismo).
- `orion-dev` (activo 2-6 dic), `Qsync/` (sincronización NAS — proyectos activos), `.codex` (herramienta activa en uso durante la sesión).
- `.android/` completo: AVD orion-mini usado el 1 dic (activo), adbkey/debug.keystore (credenciales).
- LOCUSMIA, CUADRATURNO, CT-QA-INTQA-R20, CuadraturnoExec (proyectos del propietario en raíz de C:).
- Evidencias (`locusmia*-evidence`, AUDITORIAS), datos personales, credenciales, `revx-keys`.
- pagefile.sys, WinSxS, Windows\Installer, SDK de Android.

## Bloqueado por falta de privilegios de administrador (no eliminable sin elevación)
| Elemento | Tamaño | Acción requerida del propietario |
|---|---|---|
| hiberfil.sys | 6,3 GB | `powercfg /h off` como administrador (reversible con `powercfg /h on`) — solo si no usa hibernación |
| C:\SWSetup (restos de instalación de drivers HP) | 589 MB | Eliminar como administrador |
| C:\$WINDOWS.~BT (restos de actualización Windows) | 434 MB | Liberador de espacio en disco como administrador (cleanmgr "Archivos de instalación de Windows anteriores/actualizaciones") |
| Windows\SoftwareDistribution\Download | 209 MB | cleanmgr/admin |
| Limpieza de componentes WinSxS | potencialmente varios GB | `DISM /Online /Cleanup-Image /StartComponentCleanup` como administrador |
| .android/avd/qa34.avd | parte de 5,15 GB | Solo si el propietario confirma que el emulador qa34 está en desuso (orion-mini está activo — no tocar) |

## Resultado neto medido
- **0,001 GB → 4,7 GB libres** antes de FASE 2 (limpieza propia).
- Objetivo 20-30 GB **no alcanzable sin elevación de administrador ni violar datos protegidos** — honestamente documentado. Con las acciones administrativas recomendadas arriba (hiberfil + SWSetup + $WINDOWS.~BT + DISM + SoftwareDistribution) se liberarían ~8-15 GB adicionales; sumando qa34.avd si está en desuso, el rango objetivo sería alcanzable.
- `cleanmgr /verylowdisk` fue lanzado además (limpieza automática oficial de Microsoft en segundo plano).
