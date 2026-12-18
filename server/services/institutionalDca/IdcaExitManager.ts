/**
 * IdcaExitManager — Servicio unificado de gestión de salidas
 * 
 * Consolida todas las estrategias de salida en un solo lugar:
 * - Fail-safe (protección contra pérdidas extremas)
 * - Break-even (proteger capital invertido)
 * - Trailing (seguir ganancias)
 * - OCO lógico (One-Cancels-Other)
 * - TP dinámico (take profit adaptativo)
 */
import { InstitutionalDcaCycle, InstitutionalDcaAssetConfigRow, InstitutionalDcaConfigRow } from "@shared/schema";
import { idcaMarketContextService, MarketContext } from "./IdcaMarketContextService";
import { evaluateIdcaCandidateExit, isIdcaCandidatePolicyActive } from "./IdcaSmartExitPolicy";
import type { TimestampedCandle } from "./IdcaSmartLayer";

export interface ExitConfig {
  // Fail-safe
  failSafeEnabled: boolean;
  failSafeMaxLossPct: number;     // Máxima pérdida tolerada (ej: 15%)
  failSafeTriggerPct: number;     // Trigger para activar (ej: 12%)
  
  // Break-even
  breakEvenEnabled: boolean;
  breakEvenActivationPct: number; // Activar BE con X% de ganancia
  breakEvenBufferPct: number;     // Buffer sobre precio de entrada (ej: 0.5%)
  
  // Trailing
  trailingEnabled: boolean;
  trailingActivationPct: number;  // Activar trailing con X% de ganancia
  trailingMarginPct: number;      // Margen de trailing (ej: 1.5%)
  
  // Take Profit
  takeProfitEnabled: boolean;
  takeProfitPct: number;          // TP base
  dynamicTpEnabled: boolean;      // TP dinámico según mercado
  
  // OCO lógico
  ocoEnabled: boolean;            // One-Cancels-Other lógico
  tpRefMode: "aggressive" | "conservative" | "disabled"; // TP reference mode
}

export interface ExitState {
  cycleId: number;
  pair: string;
  mode: string;
  
  // Estado actual
  currentPrice: number;
  avgEntryPrice: number;
  unrealizedPnlPct: number;
  totalQuantity: number;
  
  // Estados de protección
  failSafeArmed: boolean;
  failSafeTriggerPrice?: number;
  breakEvenArmed: boolean;
  breakEvenPrice?: number;
  trailingArmed: boolean;
  trailingLocalHigh?: number;
  trailingStopPrice?: number;
  tpArmed: boolean;
  tpTargetPrice?: number;
  
  // Timestamps
  failSafeArmedAt?: Date;
  breakEvenArmedAt?: Date;
  trailingArmedAt?: Date;
  tpArmedAt?: Date;
  
  // Última actualización
  lastUpdated: Date;
}

export interface ExitSignal {
  shouldExit: boolean;
  exitType: "fail_safe" | "break_even" | "trailing" | "take_profit" | "smart_exit" | "manual";
  exitPrice: number;
  exitReason: string;
  urgency: "low" | "medium" | "high" | "critical";
  metadata: {
    currentState: ExitState;
    triggeredBy: string;
    marketContext?: MarketContext;
  };
}

export class IdcaExitManager {
  private exitStates = new Map<number, ExitState>();
  // Policy the state was seeded for — toggling candidate↔legacy mid-cycle
  // must re-seed, never inherit the other policy's armed flags.
  private exitStatePolicy = new Map<number, boolean>();

  /**
   * Crea configuración de salida desde asset config
   */
  createExitConfig(assetConfig: InstitutionalDcaAssetConfigRow): ExitConfig {
    return {
      failSafeEnabled: true, // Siempre activado por seguridad
      failSafeMaxLossPct: 15.0,
      failSafeTriggerPct: 12.0,
      
      breakEvenEnabled: assetConfig.breakevenEnabled ?? true,
      breakEvenActivationPct: parseFloat(String(assetConfig.protectionActivationPct || "1.0")),
      breakEvenBufferPct: 0.5,
      
      trailingEnabled: true,
      trailingActivationPct: parseFloat(String(assetConfig.trailingActivationPct || "3.5")),
      trailingMarginPct: parseFloat(String(assetConfig.trailingMarginPct || "1.5")),
      
      takeProfitEnabled: true,
      takeProfitPct: parseFloat(String(assetConfig.takeProfitPct || "4.0")),
      dynamicTpEnabled: assetConfig.dynamicTakeProfit ?? true,
      
      ocoEnabled: true,
      tpRefMode: "conservative", // Por defecto conservador
    };
  }

  /**
   * Inicializa estado de salida para un ciclo
   */
  async initializeExitState(
    cycle: InstitutionalDcaCycle,
    assetConfig: InstitutionalDcaAssetConfigRow,
    candidateActive: boolean = false
  ): Promise<ExitState> {
    const config = this.createExitConfig(assetConfig);
    const context = await idcaMarketContextService.getMarketContext(cycle.pair);

    // Durable protection fields are seeded ONLY for the candidate policy —
    // legacy semantics (all flags cold) stay byte-equivalent to pre-P4.
    const state: ExitState = {
      cycleId: cycle.id,
      pair: cycle.pair,
      mode: cycle.mode,

      currentPrice: parseFloat(String(cycle.currentPrice)),
      avgEntryPrice: parseFloat(String(cycle.avgEntryPrice)),
      unrealizedPnlPct: parseFloat(String(cycle.unrealizedPnlPct || "0")),
      totalQuantity: parseFloat(String(cycle.totalQuantity)),

      failSafeArmed: false,
      breakEvenArmed: candidateActive && !!cycle.protectionArmedAt,
      breakEvenPrice: candidateActive && cycle.protectionStopPrice ? parseFloat(String(cycle.protectionStopPrice)) : undefined,
      trailingArmed: candidateActive && !!cycle.trailingActiveAt,
      trailingLocalHigh: candidateActive && cycle.highestPriceAfterTp ? parseFloat(String(cycle.highestPriceAfterTp)) : undefined,
      tpArmed: candidateActive && !!cycle.tpArmedAt,
      
      lastUpdated: new Date(),
    };
    
    // Calcular precios de trigger iniciales
    state.failSafeTriggerPrice = state.avgEntryPrice * (1 - config.failSafeTriggerPct / 100);
    state.breakEvenPrice = state.breakEvenPrice ?? state.avgEntryPrice * (1 + config.breakEvenBufferPct / 100);
    if (state.trailingArmed) {
      state.trailingLocalHigh = state.trailingLocalHigh ?? state.currentPrice;
      state.trailingStopPrice = state.trailingLocalHigh * (1 - config.trailingMarginPct / 100);
    }
    
    // TP dinámico según contexto
    if (config.dynamicTpEnabled && context.atrPct) {
      const atrpMultiplier = this.getDynamicTpMultiplier(context);
      state.tpTargetPrice = state.avgEntryPrice * (1 + (config.takeProfitPct * atrpMultiplier) / 100);
    } else {
      state.tpTargetPrice = state.avgEntryPrice * (1 + config.takeProfitPct / 100);
    }
    
    this.exitStates.set(cycle.id, state);
    this.exitStatePolicy.set(cycle.id, candidateActive);
    return state;
  }

  /**
   * Evalúa señales de salida para un ciclo
   */
  async evaluateExitSignals(
    cycle: InstitutionalDcaCycle,
    assetConfig: InstitutionalDcaAssetConfigRow,
    currentPrice: number,
    globalConfig?: InstitutionalDcaConfigRow,
    candles?: TimestampedCandle[]
  ): Promise<ExitSignal[]> {
    const config = this.createExitConfig(assetConfig);
    // `typeof` guard: the offline replay port compiles this class standalone
    // without the candidate policy module — unresolved identifiers must not throw.
    const candidateActive = globalConfig !== undefined
      && typeof isIdcaCandidatePolicyActive === "function"
      && isIdcaCandidatePolicyActive(globalConfig, cycle.mode);
    let state = this.exitStates.get(cycle.id);

    // Policy toggle isolation: a cached state seeded under the other policy
    // must be re-initialized — flags (breakEvenArmed/trailingArmed/tpArmed)
    // belong to the policy that armed them, never to the cache key.
    if (!state || this.exitStatePolicy.get(cycle.id) !== candidateActive) {
      state = await this.initializeExitState(cycle, assetConfig, candidateActive);
    }

    // Economic coherence at the SIM evaluation boundary (TANGO residual-2
    // follow-up): the durable cycle is the single source for avg cost and
    // quantity (safety buys/fees change them), and the decision must use
    // the economy of the row the SIM port authorizes — otherwise a stale
    // AVG in memory authorizes a sale the fresh row would never trigger.
    // Applies to every SIM cycle under ANY policy; legacy LIVE state stays
    // frozen at initialize-time values — byte-equivalent to P3. Only
    // economy-dependent fields and thresholds are recomputed; durable
    // protections, highs, floors and OCO state are preserved.
    const context = await idcaMarketContextService.getMarketContext(cycle.pair);
    if (candidateActive || cycle.mode === "simulation") {
      const freshAvg = parseFloat(String(cycle.avgEntryPrice));
      if (Number.isFinite(freshAvg) && freshAvg > 0 && freshAvg !== state.avgEntryPrice) {
        state.avgEntryPrice = freshAvg;
        state.failSafeTriggerPrice = freshAvg * (1 - config.failSafeTriggerPct / 100);
        // Durable protectionStopPrice remains authoritative while armed; only
        // the estimated (non-armed) floor is recomputed on the new cost basis.
        if (!(state.breakEvenArmed && cycle.protectionStopPrice)) {
          state.breakEvenPrice = freshAvg * (1 + config.breakEvenBufferPct / 100);
        }
        // The TP target is economy-dependent — it tracks the current cost
        // basis with the same (dynamic or static) formula used at seeding.
        state.tpTargetPrice = config.dynamicTpEnabled && context.atrPct
          ? freshAvg * (1 + (config.takeProfitPct * this.getDynamicTpMultiplier(context)) / 100)
          : freshAvg * (1 + config.takeProfitPct / 100);
      }
      const freshQty = parseFloat(String(cycle.totalQuantity));
      if (Number.isFinite(freshQty)) state.totalQuantity = freshQty;
    }

    // Candidate-only durable-state reconciliation (pre-P4 isolation): armed
    // flags, high-water and durable floors are adopted from the row ONLY
    // under the candidate policy — legacy never arms protections from
    // durable fields.
    const durableHigh = cycle.highestPriceAfterTp ? parseFloat(String(cycle.highestPriceAfterTp)) : 0;
    if (candidateActive) {
      // High-water is monotonic while trailing is armed; floors never ratchet down.
      if (state.trailingArmed && durableHigh > (state.trailingLocalHigh ?? 0)) {
        state.trailingLocalHigh = durableHigh;
        state.trailingStopPrice = Math.max(state.trailingStopPrice ?? 0, durableHigh * (1 - config.trailingMarginPct / 100));
      }
      if (!state.breakEvenArmed && cycle.protectionArmedAt) {
        state.breakEvenArmed = true;
        const durableStop = cycle.protectionStopPrice ? parseFloat(String(cycle.protectionStopPrice)) : 0;
        if (durableStop > 0) state.breakEvenPrice = durableStop;
      }
      if (!state.trailingArmed && cycle.trailingActiveAt) {
        state.trailingArmed = true;
        state.trailingLocalHigh = durableHigh > 0 ? durableHigh : state.currentPrice;
        state.trailingStopPrice = state.trailingLocalHigh * (1 - config.trailingMarginPct / 100);
      }
      if (!state.tpArmed && cycle.tpArmedAt) state.tpArmed = true;
    }

    // Actualizar estado
    state.currentPrice = currentPrice;
    state.unrealizedPnlPct = ((currentPrice - state.avgEntryPrice) / state.avgEntryPrice) * 100;
    state.lastUpdated = new Date();
    
    const signals: ExitSignal[] = [];

    // 1. Evaluar Fail-Safe (prioridad máxima)
    if (config.failSafeEnabled) {
      const failSafeSignal = this.evaluateFailSafe(state, config, context);
      if (failSafeSignal) signals.push(failSafeSignal);
    }
    
    // 2. Evaluar Take Profit (prioridad alta si está armado)
    if (config.takeProfitEnabled && state.tpArmed) {
      const tpSignal = this.evaluateTakeProfit(state, config, context);
      if (tpSignal) signals.push(tpSignal);
    }
    
    // 3. Evaluar Trailing (si está armado) — under the candidate policy the
    // consolidated floor is the single exit authority; no dual trailing/BE
    // evaluators compete inside the OCO arbitration (contract B).
    if (config.trailingEnabled && state.trailingArmed && !candidateActive) {
      const trailingSignal = this.evaluateTrailing(state, config, context);
      if (trailingSignal) signals.push(trailingSignal);
    }

    // 4. Evaluar Break-Even — same single-authority rule as above.
    if (config.breakEvenEnabled && !candidateActive) {
      const beSignal = this.evaluateBreakEven(state, config, context);
      if (beSignal) signals.push(beSignal);
    }
    
    // 5. Evaluar activación de TP
    if (!state.tpArmed && config.takeProfitEnabled) {
      this.checkTpActivation(state, config, context);
    }
    
    // 6. Evaluar activación de Trailing
    if (!state.trailingArmed && config.trailingEnabled) {
      this.checkTrailingActivation(state, config, context);
    }

    // 7. Política candidata P4: una señal adicional del mismo arbitraje OCO.
    // Fuera de simulation o sin solicitud explícita permanece en legacy.
    if (candidateActive && typeof evaluateIdcaCandidateExit === "function") {
      // Contract A: restore the durable protection-floor checkpoint BEFORE
      // evaluating (process restart → memory floor lost, durable floor wins),
      // and persist the updated floor after — checkpoint identity binds engine
      // + cycle + pair + mode + version + economic state + config fingerprint.
      // TANGO P4/P5: a durable read/write failure is UNCERTAINTY — new
      // discretionary decisions (smart_exit) fail closed, while already-armed
      // hard protection (floors) is never blocked by storage errors.
      let durableFloor;
      let durableUncertain = false;
      try {
        const repo = await import("./IdcaRepository");
        durableFloor = typeof repo.getLatestExitProtectionCheckpoint === "function"
          ? await repo.getLatestExitProtectionCheckpoint(cycle.id, cycle.pair, cycle.mode)
          : undefined;
      } catch { durableFloor = undefined; durableUncertain = true; }
      const candidate = evaluateIdcaCandidateExit({ cycle, assetConfig, globalConfig: globalConfig!, currentPrice, context, candles, durableFloor, durableUncertain });
      let writeUncertain = false;
      if (candidate) {
        const cp = candidate.diagnostics.floorCheckpoint as { floor: number; economicKey: string; configFingerprint: string } | undefined;
        if (cp && Number.isFinite(cp.floor) && cp.floor > 0
          && (!durableFloor || cp.floor !== durableFloor.floor || cp.economicKey !== durableFloor.economicKey || cp.configFingerprint !== durableFloor.configFingerprint)) {
          try {
            const repo = await import("./IdcaRepository");
            if (typeof repo.recordExitProtectionCheckpoint === "function") {
              const wr = await repo.recordExitProtectionCheckpoint({
                cycleId: cycle.id, pair: cycle.pair, mode: cycle.mode,
                floor: cp.floor, economicKey: cp.economicKey, configFingerprint: cp.configFingerprint,
                dominant: ((candidate.diagnostics.activeFloors as { name: string }[] | undefined)?.[0]?.name),
              });
              candidate.diagnostics.durableWrite = wr?.created ? "persisted" : `skipped:${wr?.reason ?? "unknown"}`;
            }
          } catch { writeUncertain = true; candidate.diagnostics.durableWrite = "failed"; }
        }
      }
      // Fail closed for discretionary exits when the durable floor is
      // uncertain; hard protection (break_even / trailing floors) still fires.
      const discretionary = candidate?.exitType === "smart_exit";
      if (candidate?.shouldExit && !(discretionary && (durableUncertain || writeUncertain))) {
        signals.push({
          shouldExit: true,
          exitType: candidate.exitType,
          exitPrice: candidate.exitPrice,
          exitReason: candidate.exitReason,
          urgency: candidate.urgency,
          metadata: { currentState: state, triggeredBy: candidate.triggeredBy, marketContext: context },
        });
      }
    }
    
    // Aplicar OCO lógico
    return this.applyOcoLogic(signals, state, config);
  }

  /**
   * Evalúa señal de fail-safe
   */
  private evaluateFailSafe(
    state: ExitState,
    config: ExitConfig,
    context: MarketContext
  ): ExitSignal | null {
    const maxLossPrice = state.avgEntryPrice * (1 - config.failSafeMaxLossPct / 100);
    
    if (state.currentPrice <= maxLossPrice) {
      return {
        shouldExit: true,
        exitType: "fail_safe",
        exitPrice: state.currentPrice,
        exitReason: `Fail-safe triggered: loss exceeded ${config.failSafeMaxLossPct}%`,
        urgency: "critical",
        metadata: {
          currentState: state,
          triggeredBy: "max_loss_threshold",
          marketContext: context,
        },
      };
    }
    
    // Armado de fail-safe
    if (!state.failSafeArmed && state.currentPrice <= state.failSafeTriggerPrice!) {
      state.failSafeArmed = true;
      state.failSafeArmedAt = new Date();
    }
    
    return null;
  }

  /**
   * Evalúa señal de take profit
   * GUARD: tpTargetPrice debe ser > avgEntryPrice * 1.03 (mínimo 3% ganancia)
   * Esto evita falso TP cuando takeProfitPct está mal configurado igual a protectionActivationPct
   */
  private evaluateTakeProfit(
    state: ExitState,
    config: ExitConfig,
    context: MarketContext
  ): ExitSignal | null {
    if (!state.tpTargetPrice || !state.avgEntryPrice) return null;

    // GUARD CRÍTICO: evitar TP si el precio objetivo está demasiado cerca del entrada
    // (indica configuración incorrecta: takeProfitPct ≈ protectionActivationPct)
    const minValidTpPrice = state.avgEntryPrice * 1.03; // mínimo 3% sobre entrada
    if (state.tpTargetPrice < minValidTpPrice) {
      console.warn(
        `[IDCA][EXIT_GUARD] cycleId=${state.cycleId} pair=${state.pair} ` +
        `TP_BLOCKED: tpTargetPrice (${state.tpTargetPrice.toFixed(2)}) < minValid (${minValidTpPrice.toFixed(2)}). ` +
        `Config takeProfitPct (${config.takeProfitPct}%) parece estar mal configurado igual a protectionActivationPct. ` +
        `Protección debe activarse primero, no TP.`
      );
      return null;
    }

    // GUARD: verificar que currentPrice realmente >= tpTargetPrice
    if (state.currentPrice < state.tpTargetPrice) {
      console.log(
        `[IDCA][EXIT_GUARD] cycleId=${state.cycleId} pair=${state.pair} ` +
        `TP_NOT_READY: currentPrice (${state.currentPrice.toFixed(2)}) < tpTargetPrice (${state.tpTargetPrice.toFixed(2)})`
      );
      return null;
    }

    if (state.currentPrice >= state.tpTargetPrice) {
      return {
        shouldExit: true,
        exitType: "take_profit",
        exitPrice: state.currentPrice,
        exitReason: `Take profit reached: ${state.unrealizedPnlPct.toFixed(2)}%`,
        urgency: "medium",
        metadata: {
          currentState: state,
          triggeredBy: "tp_target_reached",
          marketContext: context,
        },
      };
    }

    return null;
  }

  /**
   * Evalúa señal de trailing
   */
  private evaluateTrailing(
    state: ExitState,
    config: ExitConfig,
    context: MarketContext
  ): ExitSignal | null {
    if (!state.trailingLocalHigh || !state.trailingStopPrice) return null;
    
    // Actualizar local high si el precio sube
    if (state.currentPrice > state.trailingLocalHigh) {
      state.trailingLocalHigh = state.currentPrice;
      state.trailingStopPrice = state.currentPrice * (1 - config.trailingMarginPct / 100);
    }
    
    // Verificar si se disparó trailing stop
    if (state.currentPrice <= state.trailingStopPrice) {
      return {
        shouldExit: true,
        exitType: "trailing",
        exitPrice: state.currentPrice,
        exitReason: `Trailing stop triggered: ${state.unrealizedPnlPct.toFixed(2)}% peak`,
        urgency: "high",
        metadata: {
          currentState: state,
          triggeredBy: "trailing_stop_hit",
          marketContext: context,
        },
      };
    }
    
    return null;
  }

  /**
   * Evalúa señal de break-even
   */
  private evaluateBreakEven(
    state: ExitState,
    config: ExitConfig,
    context: MarketContext
  ): ExitSignal | null {
    if (!state.breakEvenArmed || !state.breakEvenPrice) return null;
    
    if (state.currentPrice <= state.breakEvenPrice) {
      return {
        shouldExit: true,
        exitType: "break_even",
        exitPrice: state.currentPrice,
        exitReason: `Break-even protection triggered`,
        urgency: "medium",
        metadata: {
          currentState: state,
          triggeredBy: "break_even_protection",
          marketContext: context,
        },
      };
    }
    
    return null;
  }

  /**
   * Verifica activación de TP
   * GUARD: TP solo se arma cuando se alcanza el % configurado (no con cualquier ganancia)
   */
  private checkTpActivation(state: ExitState, config: ExitConfig, context: MarketContext): void {
    // GUARD: tpArmed solo si se alcanza el umbral configurado
    if (state.unrealizedPnlPct >= config.takeProfitPct) {
      state.tpArmed = true;
      state.tpArmedAt = new Date();
      console.log(
        `[IDCA][TP_ARMED] cycleId=${state.cycleId} pair=${state.pair} ` +
        `TP armed at +${state.unrealizedPnlPct.toFixed(2)}% (target: ${config.takeProfitPct}%)`
      );
    }
  }

  /**
   * Verifica activación de trailing
   */
  private checkTrailingActivation(state: ExitState, config: ExitConfig, context: MarketContext): void {
    if (state.unrealizedPnlPct >= config.trailingActivationPct) {
      state.trailingArmed = true;
      state.trailingArmedAt = new Date();
      state.trailingLocalHigh = state.currentPrice;
      state.trailingStopPrice = state.currentPrice * (1 - config.trailingMarginPct / 100);
    }
  }

  /**
   * Aplica lógica OCO (One-Cancels-Other)
   */
  private applyOcoLogic(
    signals: ExitSignal[],
    state: ExitState,
    config: ExitConfig
  ): ExitSignal[] {
    if (!config.ocoEnabled || signals.length <= 1) {
      return signals;
    }
    
    // Priorizar señales por urgencia
    const priorityOrder = {
      critical: 1,
      high: 2,
      medium: 3,
      low: 4,
    };
    
    signals.sort((a, b) => priorityOrder[a.urgency] - priorityOrder[b.urgency]);
    
    // Retornar solo la señal de mayor prioridad
    return [signals[0]];
  }

  /**
   * Calcula multiplicador dinámico para TP basado en contexto
   */
  private getDynamicTpMultiplier(context: MarketContext): number {
    let multiplier = 1.0;
    
    // Ajustar por volatilidad (ATRP)
    if (context.atrPct) {
      if (context.atrPct > 3.0) {
        multiplier *= 1.2; // Más volátil → TP más grande
      } else if (context.atrPct < 1.5) {
        multiplier *= 0.8; // Menos volátil → TP más pequeño
      }
    }
    
    // Ajustar por zona VWAP
    if (context.vwapZone) {
      switch (context.vwapZone) {
        case "below_lower3":
        case "below_lower2":
          multiplier *= 1.3; // Compra en valor profundo → TP más ambicioso
          break;
        case "above_upper1":
        case "above_upper2":
          multiplier *= 0.7; // Compra sobreextendido → TP más conservador
          break;
      }
    }
    
    return Math.max(0.5, Math.min(2.0, multiplier));
  }

  /**
   * Obtiene estado actual de salida para un ciclo
   */
  getExitState(cycleId: number): ExitState | undefined {
    return this.exitStates.get(cycleId);
  }

  /**
   * Limpia estado de salida para un ciclo
   */
  clearExitState(cycleId: number): void {
    this.exitStates.delete(cycleId);
    this.exitStatePolicy.delete(cycleId);
  }

  /**
   * Obtiene todos los estados de salida activos
   */
  getAllExitStates(): ExitState[] {
    return Array.from(this.exitStates.values());
  }

  /**
   * Genera diagnóstico de sistema de salidas
   */
  async generateExitDiagnostics(
    cycle: InstitutionalDcaCycle,
    assetConfig: InstitutionalDcaAssetConfigRow
  ): Promise<{
    config: ExitConfig;
    state: ExitState;
    signals: ExitSignal[];
    recommendations: string[];
  }> {
    const config = this.createExitConfig(assetConfig);
    const state = await this.initializeExitState(cycle, assetConfig);
    const signals = await this.evaluateExitSignals(cycle, assetConfig, state.currentPrice);
    
    const recommendations: string[] = [];
    
    if (!config.breakEvenEnabled) {
      recommendations.push("Consider enabling break-even protection");
    }
    
    if (config.failSafeMaxLossPct > 20) {
      recommendations.push("Fail-safe threshold is very high - consider reducing risk");
    }
    
    if (config.trailingMarginPct < 1.0) {
      recommendations.push("Trailing margin is tight - may trigger prematurely");
    }
    
    return {
      config,
      state,
      signals,
      recommendations,
    };
  }
}

// Singleton export
export const idcaExitManager = new IdcaExitManager();
