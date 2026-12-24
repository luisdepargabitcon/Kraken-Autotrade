# FASE3 — Preparación de la transición: (a) acceso QA estable · (b) lecturas públicas · (c) simulación segura

Orden 8013600848 · **DISEÑO Y CRITERIOS — nada de esto se activa en VPS, ni se conecta a venue, ni inicia motores/schedulers/shadow.** Continúa el Plan Maestro (#comment-7836001461) y la transición #7950403053 §D sin reabrir P0–P6. No rediseña IDCA/SPOT/GRID.

Principio rector: cada capacidad se añade **por canal independiente**, con su propia identidad, flag y red; el candidato web QA **nunca** abre egress. Las fuentes no disponibles se muestran **degradadas con honestidad** (503 `market_data_isolated`, `reason`), jamás con datos inventados.

## 1. Tres niveles, tres canales

| Nivel | Qué hace | Proceso / canal | Red | Credenciales | Estado |
|---|---|---|---|---|---|
| **(a) Acceso web QA solo lectura estable** | UI sobre DB sintética/saneada | `candidate` (`NEXA_SAFE_PROFILE=qa_readonly`) | `--internal`, sin ruta | ninguna (rol DB RO no propietario) | **Preparado** (runbook FASE3) |
| **(b) Lecturas públicas de mercado** | Precios/velas públicas para mostrar contexto real | **adaptador separado** `market-public-adapter` (proceso/contenedor propio) que escribe a una DB/cola de solo mercado; el candidato solo **lee** esa DB | adaptador: egress allowlist exacta; candidato: sigue sin egress | **ninguna** (endpoints públicos sin firma) | **Diseño** (este documento) |
| **(c) Simulación** | IDCA/SPOT/GRID sobre venue simulado | `sim-engine` propio sobre **DB separada** (`nexa_sim`) y `SimulatedVenue` | sin conexiones privadas ni exchange | ninguna | **Diseño** (este documento) |

Un nivel superior **no** implica el inferior: (b) y (c) requieren autorización propia.

## 2. Matriz de flags / roles / controles

| Control | (a) QA lectura | (b) lecturas públicas | (c) simulación |
|---|---|---|---|
| `NEXA_SAFE_PROFILE` | `qa_readonly` | adaptador: `public_market_adapter` (nuevo valor propuesto; solo lectura de mercado, escritura limitada a su DB) | `sim` (nuevo; escribe SOLO en DB sim) |
| Escritura DB | ninguna (rol RO) | rol `market_writer`: INSERT/UPDATE solo en `market_*` de la DB de mercado | rol `sim_owner` solo en `nexa_sim`; sin acceso a otras DB |
| Métodos HTTP salientes | ninguno | `GET` únicamente | ninguno |
| Destinos de red | ninguno | allowlist exacta (host:puerto:ruta), p. ej. rutas `/public/` ya corregidas en P-2; cualquier otra ⇒ denegada y registrada | ninguno |
| Credenciales de trading | prohibidas (guard + ausencia) | prohibidas; el adaptador **no** carga `api_config` | prohibidas |
| Órdenes reales | imposibles (403 + sin venue) | imposibles (sin cliente de órdenes en el binario del adaptador) | `SimulatedVenue` en proceso; ningún cliente real instanciable (`ExchangeFactory` en modo sim) |
| Schedulers/motores | desactivados | solo el poller del adaptador | solo motores bajo `sim`, con reloj y fills simulados |
| Roles authV2 | `read` | `read` (UI) / identidad de servicio propia (adaptador) | `read` + rol `sim-control` limitado a endpoints `/api/sim/*` |
| Guard fail-closed | obligatorio | obligatorio (variante con allowlist ≠ vacía, probada) | obligatorio |
| Mutaciones UI | 403 | 403 | permitidas **solo** en `/api/sim/*` sobre `nexa_sim`; el resto 403 |

## 3. Contratos

**(b) Adaptador público → DB de mercado**
- Entrada: configuración `allowlist = [{host, port, method:"GET", pathPrefix}]` fija en imagen (sin env libre). Cada petición: validación exacta host/método/ruta antes de conectar; resolver DNS solo de hosts allowlisted; TLS verificado.
- Salida (tablas `market_*`): `symbol, ts, price, source, fetched_at, quality{OK|STALE|UNAVAILABLE}`. Sin secretos.
- Contrato de lectura del candidato: `GET /api/market/public/:symbol` → `200 {price, ts, source, quality}` o `503 {error:"market_data_unavailable", degraded:true, reason}`; la UI muestra la edad del dato y `STALE` si `now-ts` supera el umbral.
- Falla ⇒ degradado honesto; **nunca** fallback a venue privado.

**(c) Venue simulado**
- Interfaz = la de `IExchange` existente, implementada por `SimulatedVenue`: precios desde `market_*` (b) o series deterministas de fixtures; fills con modelo de comisión declarado; saldo ficticio en `nexa_sim`; identificador de origen `sim` en cada orden/evento (imposible de confundir con REAL).
- Invariante: `venue.kind === "sim"` ⇒ `ExchangeFactory` rechaza construir clientes reales; un test de arquitectura lo exige.

## 4. Flujo (de menos a más riesgo)

1. **(a) Estable** (runbook FASE3; esta orden lo prepara; ejecución con autorización).
2. **(b)** adaptador en contenedor/red propia con allowlist; candidato lee la DB de mercado; ensayo local con servidor público simulado antes de cualquier egress real; luego, con autorización específica por endpoint, lectura real.
3. **(c)** `sim-engine` + `nexa_sim`, ensayado local (PG desechable) con `SimulatedVenue` y datos de (b) o fixtures; luego en entorno aislado con autorización.
4. Cualquier lectura **privada** (saldos/órdenes) queda fuera: requeriría autorización específica por endpoint y credencial de alcance read-only, por canal independiente; **nunca** abriendo egress al candidato.

## 5. Criterios de aceptación y reversión

| Nivel | Aceptación | Reversión |
|---|---|---|
| (a) | A1–A10 del runbook; diff canónico solo `nexa_auth_sessions`; 0 egress; mutaciones 403; expiración natural observada | rollback §9 del runbook (preserva evidencia) |
| (b) | allowlist probada con casos negativos (host/ruta/método fuera ⇒ denegado y registrado); 0 conexiones a destinos no listados; `STALE`/`UNAVAILABLE` visibles; el candidato sigue sin egress (guard 14/14); ningún secreto en imagen/env | parar adaptador (la UI degrada a 503/`STALE`); barrera propia del adaptador retirada tras `exited` |
| (c) | 0 conexiones privadas; todas las órdenes `origin=sim`; ninguna fila en DB real; `ExchangeFactory` real imposible bajo `sim`; reproducibilidad con semilla | parar `sim-engine`; `DROP` solo de `nexa_sim` **con autorización**; preferible preservar |

## 6. Honestidad de datos

Con fuente aislada **no** se afirma que precios/indicadores reales podrán verse: hoy `market-context/preview` responde 503 `market_data_isolated` y la UI lo muestra degradado. Solo (b), una vez autorizada, puede sustituirlo, y siempre etiquetado con fuente y edad.

## 7. Fuera de alcance de esta preparación

No se activa ningún flag en VPS; no se conecta a venue; no se migran datos reales; no se inician motores/schedulers/shadow en producción; no se repiten los 288 replays; no se resuelven cuestiones económicas ajenas.
