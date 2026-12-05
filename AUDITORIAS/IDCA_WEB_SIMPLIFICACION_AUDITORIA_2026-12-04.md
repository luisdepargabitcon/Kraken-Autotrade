# Auditoría IDCA web original — simplificación y adaptación inteligente

**Versión 0.1 — PARCIAL EN PROGRESO** (2026-12-04). Orden: #22 comentario 7424500679.
Estado honesto: esta versión contiene la evidencia verificada hasta el momento y declara
explícitamente las secciones aún pendientes. No se ha modificado ningún parámetro ni
operativa durante la auditoría. Sin despliegues, sin SQL de escritura, sin reinicios.

## 1. Estados con evidencia (sección 1 de la orden)

| estado | commit/versión | evidencia |
|---|---|---|
| Candidato PR #23 | `4b983cb5153e3d0a24ae5663416359feb5f1b296` | `git log` local y remoto coinciden; en borrador, sin merge |
| PR #25 | `e2008ee` | push confirmado; documentación y artefactos ORIÓN |
| Runtime staging — motor | motor antiguo 3ae1831 (sha256 `dd135b0d992c…605e` byte-idéntico a la base) | sha256 leído por SSH de solo lectura 2026-12-04 |
| Runtime staging — delta desplegado | lector ORIÓN selectivo + BFF + migración 098 (intervención autorizada, evidencia en `deploy/orion/evidencia-staging/`) | comentarios 7423628622/7423629298 |
| Escritores IDCA (observaciones, entry_source, contexto de venta) | port construido y verificado en simulación, **NO desplegado** — plan publicado pendiente de autorización | `deploy/orion/escritores-idca/PLAN_ESCRITORES_IDCA.md` |
| UI web original | servida por la app de staging (motor antiguo); el panel React vive en `client/src/pages/InstitutionalDca.tsx` (6163 líneas) del mismo árbol | inventario §2 |

**No se atribuye al runtime nada que solo esté publicado en PR #23**: el motor del
candidato (intents, reconciliación P0, sistema unificado de ventas) NO corre en staging.
Las etiquetas realizado/probado/publicado/desplegado/pendiente se mantienen separadas.

## 2. Inventario de parámetros — evidencia extraída

### 2.1 Persistencia (schema.ts, verificado en el árbol)

- `institutional_dca_config` (global, ~50 columnas): capital (`allocated_capital_usd`,
  `protect_principal`, `reinvest_mode`), exposición (`max_module_exposure_pct`,
  `max_asset_exposure_pct`, `max_combined_btc/eth_exposure_pct`,
  `max_module_drawdown_pct`), bloqueos (`block_on_breakdown/high_spread/sell_pressure`),
  scheduler (4 intervalos: idle/active/protected + base), motores adaptativos
  (`smart_mode_enabled`, `volatility_trailing_enabled`, `adaptive_tp_enabled`,
  `adaptive_position_sizing_enabled`, `btc_market_gate_for_eth_enabled`),
  aprendizaje (`learning_window_cycles`, `learning_auto_apply`), rangos min/max de
  trailing y TP por activo (8 columnas), `market_score_weights_json`, partial TP,
  simulación (balance/fee/slippage), retención y Telegram.
- `institutional_dca_asset_configs` (por par, ~30 columnas): entrada (`min_dip_pct`,
  `dip_reference`, `require_rebound_confirmation`, `rebound_min_pct`,
  `trailing_buy_enabled`, `entry_mode`), VWAP (`vwap_enabled`,
  `vwap_dynamic_safety_enabled`), compras adicionales (`safety_orders_json`,
  `max_safety_orders`, `ladder_atrp_enabled` + `ladder_atrp_config_json`),
  adaptativos por par (`trailing_buy_level_1_config_json`,
  `dynamic_distance_config_json`, `dynamic_rebound_config_json`), salidas
  (`take_profit_pct`/`dynamic_take_profit`, `trailing_pct`,
  `partial_take_profit_pct`, `breakeven_enabled`, `protection_activation_pct`,
  `be_net_buffer_pct`, `trailing_activation_pct`, `trailing_margin_pct`),
  operativa (`cooldown_minutes_between_buys`, `max_cycle_duration_hours`).
- Capa UI adicional: `entryUiJson` con 4 sliders 0–100 (`entryPatienceLevel`,
  `reboundConfirmationLevel`, `entryQualityLevel`, `entrySizeAggressiveness`)
  por perfil; `dynamicTpConfigJson` y `plusConfigJson` editados desde la UI
  (líneas 1779–1780 de InstitutionalDca.tsx).

### 2.2 Capas de cálculo que coexisten (servicios presentes en el motor)

`IdcaSliderConfig.ts` (289 líneas, mapea patience→`effectiveMinDipPct` por
interpolación y toma el máximo con el slider de calidad), `IdcaDistanceResolver.ts`,
`IdcaDynamicDistanceService.ts` (178), `IdcaConfluenceEngine.ts` (732),
`IdcaDynamicReboundResolver.ts`, `IdcaDynamicAnchorService.ts`. **Seis servicios de
adaptación/entrada conviven** — es la multi-capa que la orden pide simplificar.

## 3. Metrics V2 / Smart Score / autoafinación — verificado textualmente

Verificado en `server/routes/institutionalDca.routes.ts` (candidato PR #23; la misma
lógica existe en el runtime salvo delta del lector):

1. **Fórmula del score** (líneas ~1267–1284): base 50; winRate ≥70 +15 / ≥55 +8 /
   <40 −12; profitFactor ≥2 +15 / ≥1.5 +10 / ≥1 +4 / <1 −15; expectancy >$2 +10 /
   >0 +5 / <0 −10; totalCycles <5 −10 / ≥20 +5. Acotado 0–100.
2. **Defectos sustentados**:
   - **Expectancy en USD depende del tamaño de inversión**: el mismo rendimiento
     relativo puntúa distinto según el capital asignado. Umbral fijo de $2/ciclo
     sin normalizar por capital.
   - **Sesgo de cerrados**: `unrealizedPnlUsd` se calcula y se muestra pero NO
     entra en el score. Una estrategia que retiene perdedores abiertos y cierra
     ganadores pequeños infla win rate y score — exactamente el incentivo que la
     orden prohíbe maximizar.
   - **`totalCycles = wins + losses`**: los ciclos con PnL exactamente cero no
     cuentan en la muestra ni en el win rate; el denominador se reduce.
   - **Importados/manuales**: entran si el PnL es calculable
     (`cost_basis_missing`/`insufficient` se excluyen) — mezcla ciclos que no
     nacieron de la configuración actual con los que sí.
   - **«Mejorable — optimizar parámetros» es una banda fija** (41–60) y
     `strategyRiskLevel` se deriva del mismo score: no es una medida de riesgo
     independiente.
   - **Muestra ≥20 ciclos suma +5 y se anuncia como «muestra estadística
     suficiente»** en strategyPros — afirmación no sustentada estadísticamente.
   - El score **no determina causalmente qué parámetro mejorar**: es una nota
     agregada sin descomposición por parámetro.
3. **Autotuning** (`server/routes/autotuning.routes.ts`): existen
   perfiles/propuestas/aprobación/rollback, pero `GET /autoapply` devuelve
   **constantes** `enabled: false`, `minSamples: 300` (líneas 233–237). No hay
   autooptimizador operativo; el 300 es una constante sin justificación empírica
   para IDCA.
4. **Cobertura de observaciones**: `idca_cycle_observations` existe en staging
   (098) pero está vacía porque el escritor no está desplegado — no hay MFE/MAE
   históricos y no se inventarán. Cualquier adaptación futura solo podrá usar
   observaciones acumuladas desde el despliegue del escritor.

## 4. Propuesta preliminar (a completar en v0.2)

Dirección coherente con la orden, pendiente de completar el mapa de decisiones:

- **Panel simple**: 1) capital máximo; 2) límites de exposición/reserva con
  semántica única; 3) perfil prudente/equilibrado/dinámico explicado con valores
  efectivos; 4) horizonte y tratamiento de ciclos prolongados.
- **Un único resolvedor efectivo por par y ciclo**: las seis capas actuales deben
  fusionarse o jerarquizarse en una sola cadena con prioridad explícita. Destino
  por parámetro: tabla completa pendiente (v0.2).
- **Metrics V2 como señal de evaluación, nunca como disparador** de cambios.
- **Autoajuste propuesto**: observación → recomendación explicada → aplicación
  acotada tras validación fuera de muestra y autorización; cooldown, histéresis,
  reversión; cambios solo a ciclos nuevos salvo contrato explícito.

## 5. Pendiente declarado para v0.2 (no inventado en esta versión)

1. Inventario completo parámetro a parámetro con nombre visible, unidad, default,
   rango y quién consume cada uno (la UI tiene 6163 líneas; extraídas las claves,
   falta la tabla completa de prioridad efectiva).
2. Traza de compra inicial/adicional/plus/recovery/salida mostrando qué cálculo
   manda en cada paso en el motor antiguo (el que corre en staging).
3. Duplicados/sin-efecto/solapados con evidencia por caso; caso del «doble
   porcentaje» como coherencia de unidades.
4. Verificación de qué significan los «45 ciclos» y «45/100» del runtime real
   (requiere lectura de la base de staging — autorizada para auditoría pero aún
   no ejecutada en esta pasada).
5. Ejemplos sintéticos BTC/ETH de configuración efectiva resuelta.
6. Tabla final eliminar/fusionar/calcular/conservar y plan único de implementación
   con criterios de aceptación.

**Siguiente acción exacta**: extraer la tabla de parámetros visibles de
InstitutionalDca.tsx por secciones (ColorSlider/Switch/Input con sus valores por
defecto del seed) y cruzarla con los puntos de consumo en el motor 3ae1831.
