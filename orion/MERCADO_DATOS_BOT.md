# Auditoría — datos de Mercado que el bot ya calcula (BTC/ETH)

Adenda 7362116937 + punto 1 de la orden maestra. Inventario verificado en el
código de `orion-dev` (misma base que PR #23/#25; los servicios citados
existen también en la base desplegada `3ae1831`). Propósito: no duplicar
cálculos incompatibles y no confundir semánticas distintas.

## Leyenda de semánticas (no equiparar)

- **Barra descriptiva ORIÓN** (`/api/orion/v1/market/context/:pair` →
  `zone`): 4 segmentos por momentum de ventana en cuartiles. Es
  **descriptiva**, no una decisión del motor.
- **`vwapZone` (IDCA)**: posición del precio frente a bandas de VWAP
  anclado — 6 zonas (`below_lower3`…`above_upper2`). Semántica del motor
  de entrada, **no** es la barra de 4 zonas.
- **`marketScore` / `sizeProfile` (IDCA)**: puntuación de ciclo/entrada —
  no es ni la barra ni un nivel de soporte/resistencia.
- **Soporte/resistencia ORIÓN**: pivotes fractales k=2 sobre velas — el
  bot **no tiene** un cálculo equivalente (solo usa `swing_high` como
  ancla de precio IDCA, con otro propósito).

## Inventario por dato

| Dato | Fuente / cálculo | Ventana y fórmula | Fecha/calidad disponibles | Ruta API | ¿La usa ORIÓN? |
|---|---|---|---|---|---|
| Velas OHLC | `MarketDataService.getCandles(pair, tf)` → Kraken `getOHLC` en vivo; fallback `ohlc_cache`/BD; caché en memoria por tf | intervalos 15m/1h/4h/1d; velas abiertas y cerradas | `time` por vela; sin flag de cierre en el DTO | `/api/orion/v1/market/candles/:pair?timeframe=` (BFF: permitido) | Sí — filtra solo cerradas en `orionMarketContext` |
| Precio / ticker | `MarketDataService.getFreshTickerSnapshot` | último snapshot | `ts` del ticker | `/api/orion/v1/market/ticker/:pair` (BFF: permitido) | Sí |
| VWAP anclado + bandas | `IdcaSmartLayer.computeVwapAnchored` + `getVwapBandPosition` (vía `IdcaMarketContextService.getMarketContext`) | `vwapLookbackHours=24h`; bandas inferior/superior 1-3 | `priceUpdatedAt`, `lastUpdated`, `dataQuality`, `qualityDetail` | `/api/institutional-dca/market-context/preview/:pair` (**no está en la allowlist BFF**) y ahora embebido como `idcaContext` en `/api/orion/v1/market/context/:pair` | Sí, como referencia IDCA explícita |
| ATR / ATR% | `IdcaSmartLayer.computeATR(candles,14)` / `computeATRPct` | 14 periodos sobre velas del contexto | `dataQuality`, `qualityDetail` | igual que VWAP (embebido en `idcaContext.atrPct`) | Sí, como referencia IDCA |
| Ancla y drawdown | `IdcaMarketContextService`: `anchorPrice`, `anchorSource` (`vwap`/`window_high`/`frozen`), `anchorAgeHours`, `drawdownPct`, `effectiveEntryReference`, `effectiveReferenceSource` | ancla según config del activo; drawdown desde ancla | `anchorPriceUpdatedAt`, `anchorTimestamp`, `anchorAgeHours`, `priceUpdatedAt` | `market-context/preview` + `idcaContext` | Sí, como referencia IDCA |
| Contexto de venta por ciclo | `IdcaEngine` → `sell_market_context` (PR #23): `qualityStatus`, `dataAsOf`, `vwap`, `vwapZone`, `vwapWeekly/Monthly`, `weeklyTrend`, `monthlyBias`, `drawdownPct`, `atrPct`, `anchorSource`, `anchorAgeHours`, `effectiveReferenceSource` | por operación de venta real | `capturedAt`, `dataAsOf`, `candlesUsed`, `qualityStatus` | dentro de `/api/orion/v1/idca/cycles` (`exitContext`) | Sí, en la ficha de ciclo |
| Snapshots / macro precio | `institutionalDca.routes` `price-context/:pair`: `repo.getLatestPriceContextSnapshots`, `getPriceContextStatic`, `engine.getMacroContext` | snapshots persistidos + contexto macro vivo | por snapshot | `/api/institutional-dca/price-context/:pair` (**sí está en la allowlist BFF**) | No directamente; documentado |
| Salud de datos de mercado | `IdcaMarketDataHealthService` | — | — | `/api/institutional-dca/market-data-health(/:pair)` (BFF: permitido) | No |
| Tendencia (regresión) | **No existe en el bot** → `orionMarketContext`: pendiente OLS de cierres | ventana `lookback` velas 1h cerradas | `dataAsOf`, `quality.*`, `window` | `/api/orion/v1/market/context/:pair` | Sí (cálculo propio documentado) |
| Soporte / resistencia | **No existe en el bot** → `orionMarketContext`: pivotes fractales k=2, clusters tol 0.5% | misma ventana | idem | idem | Sí (cálculo propio documentado) |
| Barra 4 zonas | **No existe en el bot** → `orionMarketContext`: momentum de ventana /8 en cuartiles | misma ventana | idem | idem | Sí (cálculo propio documentado) |

## Decisión de reutilización

- **Reutilizado**: VWAP/bandas, ATR, ancla, drawdown y calidad del motor
  llegan a ORIÓN dentro de la misma ruta autorizada como `idcaContext`
  (`semantics: "idca_engine_reference"`), sin duplicar el endpoint
  `market-context/preview` ni abrir otra ruta en el BFF. Si el servicio
  IDCA falla → `{available:false, reason:"idca_context_unavailable"}`,
  nunca datos inventados.
- **No reutilizable (sin equivalente)**: tendencia OLS, soporte/
  resistencia por pivotes y la barra de 4 zonas se calculan desde las
  mismas velas reales con método/ventana/fuente declarados en la propia
  respuesta (`method`, `window`, `dataAsOf`, `quality`).
- **No equiparado**: `vwapZone`, `marketScore` y los anchors `swing_high`
  del motor no se presentan como soporte/resistencia ni como la barra.
