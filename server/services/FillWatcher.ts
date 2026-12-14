/**
 * FillWatcher Service
 * 
 * Monitors order fills in real-time (or near real-time via polling)
 * Updates positions with fill data and calculates average entry price
 * 
 * Flow:
 * 1. placeOrder() -> creates PENDING_FILL position -> starts FillWatcher
 * 2. FillWatcher polls exchange API for fills every 3-5 seconds
 * 3. When fills arrive -> update position aggregates -> emit POSITION_UPDATED
 * 4. Timeout after 120s with no fills -> mark FAILED or CANCELLED
 */

import { storage } from '../storage';
import { botLogger } from './botLogger';
import { positionsWs } from './positionsWebSocket';
import { fifoMatcher } from './fifoMatcher';

async function tryRecalculatePnlForPairExchange(params: { pair: string; exchange: string; sinceMs?: number }): Promise<void> {
  const { pair, exchange, sinceMs = 30 * 24 * 60 * 60 * 1000 } = params;

  if (exchange !== 'kraken' && exchange !== 'revolutx') return;

  const feePctByExchange = (_ex: string) => Number.NaN;

  const since = new Date(Date.now() - sinceMs);
  const allTrades = await storage.getTrades(1000);
  const recentTrades = allTrades
    .filter((t: any) => {
      const ex = ((t?.exchange ?? 'kraken') as string).toLowerCase();
      if (ex !== exchange) return false;
      if (String(t?.pair ?? '') !== pair) return false;
      // I8 (B1-CIERRE): el recálculo FIFO del camino LEGACY solo considera trades
      // de propiedad legacy — jamás mezcla fills de IDCA/SPOT/GRID aunque compartan par.
      const tOwner = (t as any)?.engineOwner ?? null;
      if (tOwner !== null && tOwner !== 'LEGACY_NORMAL') return false;
      if (String(t?.status ?? 'filled').toLowerCase() !== 'filled') return false;
      const ts = new Date(t.executedAt ?? t.createdAt);
      return ts.getTime() >= since.getTime();
    })
    .sort((a: any, b: any) => {
      const ta = new Date(a.executedAt ?? a.createdAt).getTime();
      const tb = new Date(b.executedAt ?? b.createdAt).getTime();
      return ta - tb;
    });

  const byTimeAsc = recentTrades;

  const allBuys = byTimeAsc.filter((t: any) => String(t.type).toLowerCase() === 'buy');
  const sells  = byTimeAsc.filter((t: any) => String(t.type).toLowerCase() === 'sell');

  // Separate FIFO queues: bot trades never mix with sync/external trades
  const botBuys = allBuys.filter((t: any) => Boolean(t.executedByBot));
  const extBuys = allBuys.filter((t: any) => !Boolean(t.executedByBot));

  let botBuyIdx = 0;
  let botBuyRem = botBuys[0] ? parseFloat(String(botBuys[0].amount)) : 0;
  let extBuyIdx = 0;
  let extBuyRem = extBuys[0] ? parseFloat(String(extBuys[0].amount)) : 0;

  const consumeFifo = (
    buys: any[], buyIdx: number, buyRem: number, qty: number
  ): [number, number] => {
    let remaining = qty;
    while (remaining > 0.00000001 && buyIdx < buys.length) {
      const match = Math.min(buyRem, remaining);
      remaining -= match;
      buyRem -= match;
      if (buyRem <= 0.00000001) {
        buyIdx++;
        buyRem = buys[buyIdx] ? parseFloat(String(buys[buyIdx].amount)) : 0;
      }
    }
    return [buyIdx, buyRem];
  };

  for (const sell of sells) {
    const isBotSell = Boolean((sell as any).executedByBot);
    const activeBuys = isBotSell ? botBuys : extBuys;
    let activeBuyIdx = isBotSell ? botBuyIdx : extBuyIdx;
    let activeBuyRem = isBotSell ? botBuyRem : extBuyRem;

    const needsPnl = sell.realizedPnlUsd == null || String(sell.realizedPnlUsd).length === 0;
    if (!needsPnl) {
      // Consume the correct FIFO so later sells are priced correctly.
      [activeBuyIdx, activeBuyRem] = consumeFifo(activeBuys, activeBuyIdx, activeBuyRem, parseFloat(String(sell.amount)));
      if (isBotSell) { botBuyIdx = activeBuyIdx; botBuyRem = activeBuyRem; }
      else { extBuyIdx = activeBuyIdx; extBuyRem = activeBuyRem; }
      continue;
    }

    // Strategy 0: lot_matches-based P&L (if present)
    try {
      const extId = (sell as any)?.krakenOrderId ? String((sell as any).krakenOrderId) : null;
      if (extId) {
        const matches = await storage.getLotMatchesBySellFillTxid(extId);
        if (matches.length > 0) {
          const agg = matches.reduce(
            (acc, m) => {
              const qty = parseFloat(String(m.matchedQty));
              const buyPrice = parseFloat(String(m.buyPrice));
              const pnlNet = parseFloat(String(m.pnlNet));
              if (Number.isFinite(qty) && Number.isFinite(buyPrice)) {
                acc.cost += qty * buyPrice;
                acc.qty += qty;
              }
              if (Number.isFinite(pnlNet)) acc.pnl += pnlNet;
              return acc;
            },
            { cost: 0, qty: 0, pnl: 0 }
          );
          if (agg.qty > 0 && agg.cost > 0) {
            const avgEntryPrice = agg.cost / agg.qty;
            const pnlPct = (agg.pnl / agg.cost) * 100;
            await storage.updateTradePnl(sell.id, avgEntryPrice.toFixed(8), agg.pnl.toFixed(8), pnlPct.toFixed(4));
            [activeBuyIdx, activeBuyRem] = consumeFifo(activeBuys, activeBuyIdx, activeBuyRem, parseFloat(String(sell.amount)));
            if (isBotSell) { botBuyIdx = activeBuyIdx; botBuyRem = activeBuyRem; }
            else { extBuyIdx = activeBuyIdx; extBuyRem = activeBuyRem; }
            continue;
          }
        }
      }
    } catch {
      // best-effort
    }

    // Strategy 1: engine sells with stored entryPrice — use it directly (no FIFO)
    try {
      const origin = String((sell as any).origin ?? '').toLowerCase();
      const entryPriceRaw = (sell as any).entryPrice;
      const entryPriceNum = entryPriceRaw != null ? parseFloat(String(entryPriceRaw)) : NaN;
      if (origin === 'engine' && isBotSell && Number.isFinite(entryPriceNum) && entryPriceNum > 0) {
        const sellPrice = parseFloat(String(sell.price));
        const qty = parseFloat(String(sell.amount));
        const entryValue = entryPriceNum * qty;
        const exitValue = sellPrice * qty;
        const feePct = feePctByExchange(exchange);
        const pnlNet = (exitValue - entryValue) - (entryValue * feePct / 100) - (exitValue * feePct / 100);
        const pnlPct = entryValue > 0 ? (pnlNet / entryValue) * 100 : 0;
        await storage.updateTradePnl(sell.id, entryPriceNum.toFixed(8), pnlNet.toFixed(8), pnlPct.toFixed(4));
        [activeBuyIdx, activeBuyRem] = consumeFifo(activeBuys, activeBuyIdx, activeBuyRem, qty);
        if (isBotSell) { botBuyIdx = activeBuyIdx; botBuyRem = activeBuyRem; }
        else { extBuyIdx = activeBuyIdx; extBuyRem = activeBuyRem; }
        continue;
      }
    } catch {
      // best-effort
    }

    // Strategy 2: bot-isolated FIFO (for bot sells without stored entryPrice)
    // Uses ONLY bot buys — never mixes with sync'd external trades
    let sellRemaining = parseFloat(String(sell.amount));
    let totalCost = 0;
    let totalAmount = 0;

    while (sellRemaining > 0.00000001 && activeBuyIdx < activeBuys.length) {
      const buy = activeBuys[activeBuyIdx];
      const matchAmount = Math.min(activeBuyRem, sellRemaining);
      totalCost += matchAmount * parseFloat(String(buy.price));
      totalAmount += matchAmount;
      sellRemaining -= matchAmount;
      activeBuyRem -= matchAmount;
      if (activeBuyRem <= 0.00000001) {
        activeBuyIdx++;
        activeBuyRem = activeBuys[activeBuyIdx] ? parseFloat(String(activeBuys[activeBuyIdx].amount)) : 0;
      }
    }

    if (isBotSell) { botBuyIdx = activeBuyIdx; botBuyRem = activeBuyRem; }
    else { extBuyIdx = activeBuyIdx; extBuyRem = activeBuyRem; }

    if (totalAmount > 0.00000001) {
      const avgEntryPrice = totalCost / totalAmount;
      const sellPrice = parseFloat(String(sell.price));
      const revenue = totalAmount * sellPrice;
      const pnlGross = revenue - totalCost;
      const feePct = feePctByExchange(exchange);
      const entryFee = totalCost * (feePct / 100);
      const exitFee = revenue * (feePct / 100);
      const pnlNet = pnlGross - entryFee - exitFee;
      const pnlPct = totalCost > 0 ? (pnlNet / totalCost) * 100 : 0;
      if (!Number.isFinite(pnlNet) || !Number.isFinite(pnlPct)) continue;

      await storage.updateTradePnl(
        sell.id,
        avgEntryPrice.toFixed(8),
        pnlNet.toFixed(8),
        pnlPct.toFixed(4)
      );
    }
  }
}

interface WatcherConfig {
  clientOrderId: string;
  exchangeOrderId?: string;
  exchange: string;
  pair: string;
  expectedAmount: number;
  pollIntervalMs?: number;
  timeoutMs?: number;
  // Sell context: entry price and fee for accurate P&L calculation (prevents FIFO contamination)
  sellEntryPrice?: number;
  sellEntryFee?: number;
  onFillReceived?: (fill: Fill, position: any) => void | Promise<void>;
  onPositionOpen?: (position: any) => void | Promise<void>;
  onTimeout?: (clientOrderId: string) => void | Promise<void>;
  onError?: (error: Error) => void | Promise<void>;
  /** Called once when a SELL order is fully filled. Use this to send the final SELL Telegram snapshot. */
  onSellCompleted?: (summary: {
    exitPrice: number;
    totalAmount: number;
    totalCostUsd: number;
    pnlUsd: number | null;
    pnlPct: number | null;
    feeUsd: number;
    entryPrice: number | null;
    executedAt: Date;
  }) => void | Promise<void>;
}

interface Fill {
  fillId: string;
  orderId: string;
  pair: string;
  side: string;
  price: number;
  amount: number;
  cost: number;
  fee?: number;
  executedAt: Date;
  cumulative?: boolean;
  clientOrderId?: string;
}

// Active watchers registry
const activeWatchers = new Map<string, NodeJS.Timeout>();
const pendingWatcherStarts = new Map<string, Promise<void>>();
const pendingWatcherPolls = new Set<Promise<void>>();
let watcherEpoch = 0;


// Processed fills cache (to avoid duplicates)
const processedFills = new Set<string>();

/**
 * Start watching for fills on a specific order
 */
export function startFillWatcher(config: WatcherConfig): Promise<void> {
  const existing = pendingWatcherStarts.get(config.clientOrderId);
  if (existing) return existing;
  const task = startFillWatcherInner(config, watcherEpoch);
  pendingWatcherStarts.set(config.clientOrderId, task);
  void task.then(() => pendingWatcherStarts.delete(config.clientOrderId), () => pendingWatcherStarts.delete(config.clientOrderId));
  return task;
}

async function startFillWatcherInner(config: WatcherConfig, epoch: number): Promise<void> {
  const {
    clientOrderId,
    exchangeOrderId,
    exchange,
    pair,
    expectedAmount,
    pollIntervalMs = 3000, // Poll every 3 seconds
    timeoutMs = 120000, // Timeout after 2 minutes
    sellEntryPrice,
    sellEntryFee,
    onFillReceived,
    onPositionOpen,
    onTimeout,
    onError,
    onSellCompleted,
  } = config;

  // Helper: calculate PnL for a sell given fill price and amount
  const calcSellPnl = (fillPrice: number, fillAmount: number, actualExitFee: number | null = null): { entryPrice: string; pnlUsd: string; pnlPct: string } | null => {
    if (!sellEntryPrice || sellEntryPrice <= 0) return null;
    const entryValue = sellEntryPrice * fillAmount;
    const exitValue = fillPrice * fillAmount;
    if (sellEntryFee == null || actualExitFee == null) return null;
    const entryFeeUsd = sellEntryFee;
    const exitFeeUsd = actualExitFee;
    const pnlUsd = (exitValue - entryValue) - entryFeeUsd - exitFeeUsd;
    const pnlPct = entryValue > 0 ? (pnlUsd / entryValue) * 100 : 0;
    return {
      entryPrice: sellEntryPrice.toString(),
      pnlUsd: pnlUsd.toFixed(8),
      pnlPct: pnlPct.toFixed(4),
    };
  };

  // Use a stable, non-optional order-level id for SELL aggregation and lot-matching.
  // Prefer real exchange order id; fallback to clientOrderId if missing.
  const orderLevelId = exchangeOrderId || clientOrderId;

  // MANDATORY LOGGING: Track all IDs for debugging
  console.log(`[FillWatcher] Starting watcher for ${pair} (clientOrderId: ${clientOrderId}, exchangeOrderId: ${exchangeOrderId || 'NOT_PROVIDED'})`);

  // Check if watcher already exists
  if (activeWatchers.has(clientOrderId)) {
    console.log(`[FillWatcher] Watcher already exists for ${clientOrderId}`);
    return;
  }

  const startTimeInit = Date.now();
  // T2/T4 (B1-CIERRE): el timeout INCONCLUSO no detiene la vigilancia — se reinicia
  // la ventana (re-vigilancia) y la exposición/posición jamás se liberan en incertidumbre.
  let startTime = startTimeInit;
  // I7 (B1-CIERRE): los acumuladores se rehidratan desde el ledger durable en DB —
  // tras reinicio NO arrancan en cero. El ledger es la única fuente canónica.
  let totalFilledAmount = 0;
  try {
    const rehydrated = await storage.getLegacyOrderFillAggregate(clientOrderId);
    totalFilledAmount = rehydrated.totalAmount;
    if (totalFilledAmount > 0) {
      console.log(`[FillWatcher] Rehydrated ${totalFilledAmount} already applied for ${clientOrderId} from durable ledger`);
    }
  } catch (rehErr: any) {
    console.warn(`[FillWatcher] ledger rehydration note for ${clientOrderId}: ${rehErr?.message ?? rehErr}`);
  }
  // I5: mutex local de reentrada — un poll largo jamás solapa con el siguiente.
  // La garantía dura es el lock/unicidad en DB; esto evita el solape por construcción local.
  let pollInFlight = false;
  // R1b: acumulador CANÓNICO de fills propios realmente aplicados — toda
  // agregación de venta (precio/fees/PnL/callbacks) se calcula exclusivamente
  // sobre este conjunto, jamás sobre el batch crudo del venue.
  const ownFills: Fill[] = [];
  // R1b: tracking de representación acumulativa (getOrder reporta TOTALES) —
  // la cantidad aplicada es el delta respecto a lo ya visto, nunca el total repetido.
  const cumulativeSeen = new Map<string, number>();
  // Agregación canónica de venta: numerador y denominador sobre los MISMOS
  // fills propios aplicados (todos los polls), nunca sobre el batch crudo.
  // B1-CIERRE: la agregación de venta se calcula desde el LEDGER DURABLE — numerador
  // y denominador sobre el conjunto canónico persistido de fills propios aplicados,
  // correcto incluso tras reinicio (no depende de la memoria del watcher actual).
  const sellAggFromLedger = async () => {
    const a = await storage.getLegacyOrderFillAggregate(clientOrderId);
    return {
      amt: a.totalAmount,
      avg: a.totalAmount > 0 ? a.totalCost / a.totalAmount : 0,
      fees: a.totalFee ?? 0,
    };
  };
  let pollCount = 0;
  let pnlReconciled = false;

  // Get exchange service
  const exchangeService = await getExchangeService(exchange);
  if (!exchangeService) {
    console.error(`[FillWatcher] Exchange service not found for: ${exchange}`);
    onError?.(new Error(`Exchange service not found: ${exchange}`));
    return;
  }

  // ─── GUARD B — ownership fail-closed ANTES de iniciar polling o cualquier
  // escritura derivada (B1 TANGO). Distinción explícita de casos:
  //   1) intent existente legacy válido (owner NULL o 'LEGACY_NORMAL') → procede.
  //   2) intent existente de otro motor (IDCA/SPOT_CANONICAL/...) → BLOQUEADO.
  //   3) intent inexistente → contrato legacy legítimo acreditado: tradingEngine
  //      crea intents best-effort ("Continue anyway - order attribution is
  //      best-effort"), el watcher opera sobre posiciones sin intent → procede.
  //   4) propietario desconocido → BLOQUEADO (es ajeno por definición).
  //   5) error de resolución/lectura → BLOQUEADO fail-closed (no se confunde con
  //      inexistencia: la lectura ya no se traga el error).
  //   6) inconsistencia de identificadores (exchange del intent ≠ despachado)
  //      → BLOQUEADO. La comparación de pair se omite por ambigüedad de formatos
  //      de normalización de pares entre venue/legacy — documentado.
  let orderIntent: any;
  let ownerResolutionError: Error | undefined;
  try {
    orderIntent = await storage.getOrderIntentByClientOrderId(clientOrderId);
  } catch (ownerErr: any) {
    ownerResolutionError = ownerErr;
  }
  const intentOwner: string | null = orderIntent?.engineOwner ?? null;
  const isLegacyOwner = intentOwner === null || intentOwner === 'LEGACY_NORMAL';
  const guardBlock = (guardCase: string, detail: string): void => {
    console.warn(JSON.stringify({ event: 'OWNER_GUARD_SKIP', method: 'startFillWatcher', key: clientOrderId, owner: intentOwner, case: guardCase, detail, at: new Date().toISOString() }));
    // Rechazo total: sin polling, sin trades, sin posiciones, sin status,
    // sin matched_trade_id, sin callbacks indirectos de fill, sin órdenes.
    onError?.(new Error(`OWNER_GUARD: FillWatcher bloqueado (${guardCase}) para ${clientOrderId} owner=${intentOwner ?? 'ninguno'} — ${detail}`));
  };
  if (ownerResolutionError) {
    guardBlock('RESOLUTION_ERROR', ownerResolutionError.message);
    return;
  }
  if (orderIntent && !isLegacyOwner) {
    guardBlock('FOREIGN_INTENT', 'intent pertenece a otro motor');
    return;
  }
  if (orderIntent && isLegacyOwner && orderIntent.exchange && orderIntent.exchange !== exchange) {
    guardBlock('IDENTIFIER_INCONSISTENCY', `exchange intent=${orderIntent.exchange} despachado=${exchange}`);
    return;
  }
  // R2 (B1-R3): con intent legacy la coherencia se exige COMPLETA — la orden
  // venue del intent debe coincidir con la vigilada cuando ambas existen, y el
  // par del intent con el del watcher. Una identidad contradictoria bloquea.
  if (orderIntent && isLegacyOwner) {
    if (orderIntent.exchangeOrderId && exchangeOrderId && orderIntent.exchangeOrderId !== exchangeOrderId) {
      guardBlock('IDENTIFIER_INCONSISTENCY', `exchangeOrderId intent=${orderIntent.exchangeOrderId} vigilado=${exchangeOrderId}`);
      return;
    }
    if (orderIntent.pair && pair && normalizePairKey(orderIntent.pair) !== normalizePairKey(pair)) {
      guardBlock('IDENTIFIER_INCONSISTENCY', `par intent=${orderIntent.pair} vigilado=${pair}`);
      return;
    }
  }
  const orderIntentSide = typeof orderIntent?.side === 'string' ? orderIntent.side.toLowerCase() : undefined;
  // R2: la lectura de posición distingue error de ausencia — el error bloquea
  // fail-closed igual que la del intent.
  let initialPosition: any;
  let positionReadError: Error | undefined;
  try {
    initialPosition = await storage.getPositionByClientOrderId(clientOrderId);
  } catch (posErr: any) {
    positionReadError = posErr;
  }
  if (positionReadError) {
    guardBlock('RESOLUTION_ERROR', `position read: ${positionReadError.message}`);
    return;
  }
  const hasPosition = Boolean(initialPosition);
  // R2: sin intent se exige evidencia positiva verificable de operación legacy:
  // posición propia (owner NULL/LEGACY_NORMAL) con identidad coherente.
  // Posición ajena o de owner desconocido → bloqueado. Ausencia de ambas
  // evidencias (sin intent ni posición) → bloqueado: la ausencia de evidencia
  // no es autorización.
  // R2 (B1-R3): la posición —cuando existe— debe ser coherente SIEMPRE, haya
  // intent o no: propiedad legacy, venueOrderId y par coherentes con lo vigilado.
  if (initialPosition) {
    const posOwner: string | null = initialPosition.engineOwner ?? null;
    const posLegacy = posOwner === null || posOwner === 'LEGACY_NORMAL';
    if (!posLegacy) {
      guardBlock('FOREIGN_POSITION', `posición con owner=${posOwner}`);
      return;
    }
    if (initialPosition.venueOrderId && exchangeOrderId && initialPosition.venueOrderId !== exchangeOrderId) {
      guardBlock('IDENTIFIER_INCONSISTENCY', `venueOrderId posición=${initialPosition.venueOrderId} despachado=${exchangeOrderId}`);
      return;
    }
    if (initialPosition.pair && pair && normalizePairKey(initialPosition.pair) !== normalizePairKey(pair)) {
      guardBlock('IDENTIFIER_INCONSISTENCY', `par posición=${initialPosition.pair} vigilado=${pair}`);
      return;
    }
  }
  if (!orderIntent && !initialPosition) {
    guardBlock('NO_POSITIVE_EVIDENCE', 'sin intent ni posición: ausencia de evidencia no es autorización');
    return;
  }

  const finishBuy = async (): Promise<boolean> => {
    const result = await storage.getLegacyBuyCompletion(clientOrderId);
    if (!result.ready || epoch !== watcherEpoch || activeWatchers.get(clientOrderId) !== intervalId) return false;
    if (!result.callbackDelivered && onPositionOpen) {
      await onPositionOpen(result.position);
      await storage.acknowledgeLegacyBuyCallback(clientOrderId);
    }
    stopFillWatcher(clientOrderId);
    return true;
  };

  const finishSell = async (): Promise<boolean> => {
    const result = await storage.finalizeLegacySell(clientOrderId);
    if (!result.ready || epoch !== watcherEpoch || activeWatchers.get(clientOrderId) !== intervalId) return false;
    if (!result.callbackDelivered && onSellCompleted) {
      await onSellCompleted(result.summary);
      await storage.acknowledgeLegacySellCallback(clientOrderId);
    }
    stopFillWatcher(clientOrderId);
    return true;
  };

  // Polling function
  const pollForFills = (): Promise<void> => {
    if (pollInFlight || epoch !== watcherEpoch || activeWatchers.get(clientOrderId) !== intervalId) {
      return Promise.resolve(); // I5: poll solapado descartado — la aplicación es serial por construcción
    }
    pollInFlight = true;
    const task = pollForFillsInner().finally(() => {
      pollInFlight = false;
      pendingWatcherPolls.delete(task);
    });
    pendingWatcherPolls.add(task);
    return task;
  };

  const pollForFillsInner = async () => {
    if (orderIntentSide === 'sell' || orderIntentSide === 'buy') {
      try { if (await (orderIntentSide === 'sell' ? finishSell() : finishBuy())) return; } catch (e: any) { await onError?.(e); }
    }
    pollCount++;
    const elapsed = Date.now() - startTime;

    // Check timeout
    if (elapsed > timeoutMs) {
      console.log(`[FillWatcher] Timeout reached for ${pair} (${clientOrderId})`);
      // T4 (B1-CIERRE): stopFillWatcher solo tras la decisión terminal — nunca antes
      // de verificar. La incertidumbre conserva la vigilancia.
      // CRITICAL FIX: Before marking as FAILED, verify actual order status from exchange
      // The order may have been filled but fills not yet visible in API
      if (exchangeOrderId) {
        console.log(`[FillWatcher] Timeout with no fills detected - verifying order status from exchange`);
        let verificationInconclusive = false;
        let positiveNotFilledEvidence = false;
        try {
          // Try to get order status directly from exchange
          if (typeof exchangeService.getOrder === 'function') {
            const order = await exchangeService.getOrder(exchangeOrderId);
            // R1a: la verificación de timeout tampoco elude la identidad — un id o
            // clientOrderId contradictorio en la respuesta invalida la evidencia.
            if (order) {
              if (order.id && typeof order.id === 'string' && order.id !== exchangeOrderId) {
                console.warn(JSON.stringify({ event: 'FILL_IDENTITY_REJECTED', clientOrderId, fillOrderId: order.id, watchedOrderId: exchangeOrderId, reason: 'timeout verify: orden con id distinto', at: new Date().toISOString() }));
                // T2: evidencia contradictoria no es certeza positiva de no-ejecución — re-vigilancia.
                startTime = Date.now();
                return;
              }
              if (clientOrderId && order.clientOrderId && order.clientOrderId !== clientOrderId) {
                console.warn(JSON.stringify({ event: 'FILL_IDENTITY_REJECTED', clientOrderId, fillOrderId: order.id ?? null, watchedOrderId: exchangeOrderId, reason: 'timeout verify: clientOrderId conflictivo', at: new Date().toISOString() }));
                startTime = Date.now();
                return;
              }
            }
            if (order && (order.id !== exchangeOrderId || normalizePairKey(order.symbol) !== normalizePairKey(pair) ||
                order.side?.toLowerCase() !== orderIntentSide)) { startTime = Date.now(); return; }
            if (order && order.status) {
              const normalizedStatus = typeof order.status === 'string' ? order.status.toUpperCase() : String(order.status || 'UNKNOWN');
              console.log(`[FillWatcher] Order ${exchangeOrderId} status: ${normalizedStatus}, filledSize: ${order.filledSize || 0}`);
              // Certeza positiva de no-ejecución: la orden EXISTE, su estado es
              // conocido y no-ejecutado, sin nada ejecutado acumulado.
              if (['CANCELED', 'CANCELLED', 'REJECTED', 'EXPIRED'].includes(normalizedStatus) &&
                  order.id === exchangeOrderId && typeof order.filledSize === 'number' && order.filledSize === 0 &&
                  normalizePairKey(order.symbol ?? '') === normalizePairKey(pair) &&
                  order.side?.toLowerCase() === orderIntentSide) {
                await storage.confirmLegacyOrderTerminal({ clientOrderId,venueOrderId:exchangeOrderId,exchange,pair,side:orderIntentSide!,status:normalizedStatus,filledAmount:0 });
                positiveNotFilledEvidence = true;
              }
              
              if (['FILLED','CLOSED','COMPLETED','CANCELED','CANCELLED','EXPIRED'].includes(normalizedStatus) && typeof order.filledSize==='number' && order.filledSize>0) {
                const durable = await storage.getLegacyOrderFillAggregate(clientOrderId);
                const actualCost = order.executedValue ?? (order.averagePrice != null ? order.averagePrice*order.filledSize : null);
                if (Math.abs(durable.totalAmount-order.filledSize)<0.000000005 && actualCost!=null && Math.abs(durable.totalCost-actualCost)<0.000000005) {
                  await storage.confirmLegacyOrderTerminal({ clientOrderId,venueOrderId:exchangeOrderId,exchange,pair,side:orderIntentSide!,status:normalizedStatus,filledAmount:order.filledSize });
                  await (orderIntentSide==='sell' ? finishSell() : finishBuy());
                  startTime=Date.now();
                  return;
                }
              }

              // If order was FILLED, process it now (late fill detection)
              if (['FILLED','CLOSED','COMPLETED','CANCELED','CANCELLED','EXPIRED'].includes(normalizedStatus) && 
                  order.filledSize && order.filledSize > 0) {
                console.log(`[FillWatcher] LATE FILL DETECTED: Order was filled but fills not captured. Processing now.`);
                
                // Derive price if not available
                let price = order.averagePrice || 0;
                if (price <= 0 && order.executedValue && order.filledSize > 0) {
                  price = order.executedValue / order.filledSize;
                  console.log(`[FillWatcher] Derived price from executedValue: ${price}`);
                }
                
                if (price > 0) {
                  // Create synthetic fill from order data
                  const syntheticFill: Fill = {
                    fillId: `${exchangeOrderId}-fill`,
                    orderId: exchangeOrderId,
                    pair: exchangeService.normalizePairFromExchange?.(order.symbol) || order.symbol || pair,
                    side: order.side?.toLowerCase() || '', // R1a: sin fabricación de lado
                    price,
                    amount: order.filledSize,
                    cost: price * order.filledSize,
                    fee: undefined, // I10: fee desconocida en evidencia agregada — no fabricar
                    executedAt: order.createdAt || new Date(),
                  };
                  // R1a: el syntheticFill atraviesa la MISMA validación de identidad
                  // que cualquier fill real antes de producir efecto alguno.
                  const lateIdentity = validateFillIdentity(syntheticFill, { exchangeOrderId, clientOrderId, pair, side: orderIntentSide });
                  if (!lateIdentity.ok) {
                    console.warn(JSON.stringify({ event: 'FILL_IDENTITY_REJECTED', clientOrderId, fillId: syntheticFill.fillId, watchedOrderId: exchangeOrderId ?? null, reason: `syntheticFill: ${lateIdentity.reason}`, at: new Date().toISOString() }));
                    startTime = Date.now();
                    return;
                  }
                  
                  // B1-CIERRE: el late-fill atraviesa la MISMA aplicación atómica
                  // exactly-once que cualquier fill — ledger + posición + trade +
                  // vínculo en UNA transacción; el replay queda absorbido en DB.
                  const lateSide: 'buy' | 'sell' = (syntheticFill.side ?? '').toLowerCase() === 'sell' ? 'sell' : 'buy';
                  const latePnl = lateSide === 'sell' ? calcSellPnl(syntheticFill.price, syntheticFill.amount) : null;
                  const lateApply = await storage.applyFillToLegacyOrder({
                    clientOrderId,
                    venueOrderId: exchangeOrderId,
                    exchange,
                    pair,
                    side: lateSide,
                    fillKind: 'cumulative',
                    fillId: syntheticFill.fillId,
                    reportedAmount: syntheticFill.amount,
                    price: syntheticFill.price,
                    fee: null, // la evidencia agregada del venue no incluye fee — unknown, no fabricada
                    feeQuality: 'unknown',
                    executedAt: syntheticFill.executedAt,
                    expectedAmount,
                    trade: lateSide === 'buy' ? {
                      tradeId: syntheticFill.fillId,
                      type: lateSide,
                      price: syntheticFill.price.toString(),
                      amount: syntheticFill.amount.toString(),
                      executedAt: syntheticFill.executedAt,
                      orderIntentId: orderIntent?.id,
                      ...(latePnl ? { entryPrice: latePnl.entryPrice, realizedPnlUsd: latePnl.pnlUsd, realizedPnlPct: latePnl.pnlPct } : {}),
                    } : null,
                  });
                  totalFilledAmount = lateApply.canonicalTotal ?? (await storage.getLegacyOrderFillAggregate(clientOrderId)).totalAmount;
                  const terminal = await storage.confirmLegacyOrderTerminal({ clientOrderId,venueOrderId:exchangeOrderId,exchange,pair,side:lateSide,status:normalizedStatus,filledAmount:order.filledSize });
                  lateApply.complete = terminal.complete;
                  lateApply.position = terminal.position;
                  if (lateSide === 'sell') { await finishSell(); startTime=Date.now(); return; }
                  if (lateApply.outcome === 'already_applied' || lateApply.outcome === 'no_delta') {
                    console.log(`[FillWatcher] Late fill already applied (durable dedup) for ${pair} — no duplicate effect`);
                    await finishBuy();
                    startTime=Date.now();
                    return;
                  }
                  const updatedPosition = lateApply.position;
                  
                  if (updatedPosition) {
                    await botLogger.info('ORDER_FILLED_LATE',
                      `Late fill detected and processed: ${pair} +${syntheticFill.amount} @ $${syntheticFill.price.toFixed(2)}`,
                      { fillId: syntheticFill.fillId, source: 'timeout_verification' });

                    // Emit WebSocket events
                    positionsWs.emitFillReceived(clientOrderId, syntheticFill, parseFloat(updatedPosition.averageEntryPrice || '0'));
                    positionsWs.emitPositionUpdated(updatedPosition);

                    await onFillReceived?.(syntheticFill, updatedPosition);
                    const completed = await finishBuy();

                    console.log(`[FillWatcher] Successfully processed late fill for ${pair}`);
                    if (!completed) startTime=Date.now();
                    return; // Success - don't mark as failed
                  }

                  await botLogger.info('ORDER_FILLED',
                    `Fill received (no position): ${pair} ${syntheticFill.side} ${syntheticFill.amount} @ $${syntheticFill.price.toFixed(2)}`,
                    { fillId: syntheticFill.fillId, clientOrderId });
                  onFillReceived?.(syntheticFill, null);

                  // Late fill was real and trade persisted; treat as success even without a pending position.
                  console.log(`[FillWatcher] Successfully processed late fill for ${pair} (no position)`);

                  if (!pnlReconciled && syntheticFill.side === 'sell') {
                    pnlReconciled = true;
                    try {
                      await tryRecalculatePnlForPairExchange({ pair, exchange });
                    } catch (e: any) {
                      console.warn(`[FillWatcher] P&L reconcile note for ${pair}: ${e?.message ?? String(e)}`);
                    }
                  }
                  startTime=Date.now();
                  return; // Success - don't mark as failed
                }
              }
            }
          }
        } catch (verifyErr: any) {
          console.error(`[FillWatcher] Error verifying order status on timeout: ${verifyErr.message}`);
          verificationInconclusive = true;
        }

        // R1a: solo la certeza POSITIVA de no-ejecución permite el fallo definitivo.
        // Respuesta ausente/ambigua (null cubre 404 y error en el adaptador),
        // excepción de lectura o estado desconocido = INCONCLUSO: la exposición y
        // el seguimiento se preservan — la incertidumbre nunca se convierte en fallo.
        if (verificationInconclusive || !positiveNotFilledEvidence) {
          // T2/T3 (B1-CIERRE): la incertidumbre NO libera exposición NI abandona el
          // seguimiento NI notifica timeout terminal. Re-vigilancia: reinicia la
          // ventana y continúa el polling — la posición es capital vivo.
          console.warn(JSON.stringify({ event: 'TIMEOUT_VERIFICATION_INCONCLUSIVE', clientOrderId, exchangeOrderId: exchangeOrderId ?? null, pair, reason: 'verificación ausente o ambigua — vigilancia y exposición preservadas, re-verificación programada', at: new Date().toISOString() }));
          await botLogger.warn('FILL_WATCHER_TIMEOUT',
            `FillWatcher timeout (inconclusive verification, state preserved, re-watching): ${pair}`, { clientOrderId });
          startTime = Date.now();
          return;
        }

        // Only mark as FAILED if verification confirms no fills
        stopFillWatcher(clientOrderId); // T4: parada tras certeza POSITIVA terminal
        console.log(`[FillWatcher] No fills received and verification did not find filled order - marking as FAILED`);
        if (orderIntentSide === 'sell') {
          await storage.updateOrderIntentStatus(clientOrderId, 'failed', exchangeOrderId);
        } else {
          await storage.markPositionFailed(clientOrderId, 'Timeout: No fills received after verification');
        }
        await botLogger.warn('FILL_WATCHER_TIMEOUT',
          `FillWatcher timeout: No fills for ${pair}`, { clientOrderId });
      }
      
      // T2/T3 (B1-CIERRE): solo la verificación con certeza positiva llega aquí como
      // terminal. Fills parciales (ejecución en curso) o ausencia de exchangeOrderId
      // (verificación imposible) son INCONCLUSOS: re-vigilancia sin liberar exposición.
      if (totalFilledAmount > 0 || !exchangeOrderId) {
        console.warn(JSON.stringify({ event: 'TIMEOUT_VERIFICATION_INCONCLUSIVE', clientOrderId, exchangeOrderId: exchangeOrderId ?? null, pair, reason: totalFilledAmount > 0 ? 'fills parciales — ejecución en curso, capital vivo' : 'sin exchangeOrderId — verificación imposible', at: new Date().toISOString() }));
        startTime = Date.now();
        return;
      }
      await onTimeout?.(clientOrderId);
      return;
    }

    try {
      // Get recent fills from exchange
      const fills = await fetchFillsForOrder(exchangeService, exchange, exchangeOrderId, clientOrderId, pair);
      if (epoch !== watcherEpoch || activeWatchers.get(clientOrderId) !== intervalId) return;
      
      // Process new fills
      for (const rawFill of fills) {
        // I1 — identidad inequívoca antes de cualquier efecto (dedup/escritura/callbacks).
        const identity = validateFillIdentity(rawFill, { exchangeOrderId, clientOrderId, pair, side: orderIntentSide });
        if (!identity.ok) {
          console.warn(JSON.stringify({ event: 'FILL_IDENTITY_REJECTED', clientOrderId, fillId: rawFill.fillId, fillOrderId: rawFill.orderId ?? null, watchedOrderId: exchangeOrderId ?? null, reason: identity.reason, at: new Date().toISOString() }));
          continue;
        }

        // Guard: ignore invalid fills (prevents +0 @ $0 and corrupting aggregates)
        if (!Number.isFinite(rawFill.price) || rawFill.price <= 0 || !Number.isFinite(rawFill.amount) || rawFill.amount <= 0) {
          console.warn(`[FillWatcher] Ignoring invalid fill for ${pair}: amount=${rawFill.amount}, price=${rawFill.price}, fillId=${rawFill.fillId}`);
          continue;
        }

        // B1-CIERRE — aplicación atómica exactly-once en UNA transacción DB
        // (ledger + posición + trade + vínculo bilateral + acumulación de intent).
        // El delta de representaciones acumulativas se calcula contra el cursor
        // PERSISTIDO, jamás contra memoria; el replay queda absorbido por la
        // unicidad física aunque el proceso se reinicie entre medias (I2/I3/I4/I7).
        // I10: un fill sin lado determinable jamás se consume — no se fabrica dirección.
        const sideEvidence = (orderIntentSide ?? rawFill.side ?? '').toLowerCase();
        if (sideEvidence !== 'buy' && sideEvidence !== 'sell') {
          console.warn(JSON.stringify({ event: 'FILL_IDENTITY_REJECTED', clientOrderId, fillId: rawFill.fillId, watchedOrderId: exchangeOrderId ?? null, reason: 'lado indeterminable — prohibido fabricar dirección', at: new Date().toISOString() }));
          continue;
        }
        const fillKind: 'atomic' | 'cumulative' = (rawFill as any).cumulative ? 'cumulative' : 'atomic';
        const fillSide: 'buy' | 'sell' = sideEvidence === 'sell' ? 'sell' : 'buy';
        const feeExact = typeof rawFill.fee === 'number' && Number.isFinite(rawFill.fee);

        let applyResult: any;
        try {
          applyResult = await storage.applyFillToLegacyOrder({
            clientOrderId,
            venueOrderId: exchangeOrderId,
            exchange,
            pair,
            side: fillSide,
            fillKind,
            fillId: rawFill.fillId,
            reportedAmount: rawFill.amount,
            reportedCost: rawFill.cost,
            price: rawFill.price,
            fee: feeExact ? (rawFill.fee as number) : null,
            feeQuality: feeExact ? 'exact' : 'unknown',
            executedAt: rawFill.executedAt,
            expectedAmount,
            // BUY atómico: trade por fill (monitorización). SELL: sin trades por fill
            // (se persiste UN trade order-level al completar — evita contaminación FIFO).
            // Representaciones acumulativas: sin trade por observación — el ledger y la
            // posición llevan la contabilidad exacta; la granularidad real es desconocida.
            trade: fillSide === 'buy' ? {
              // atomic: trade por fill real del venue. cumulative: trade por DELTA
              // aplicado — el ordinal durable lo materializa applyFillToLegacyOrder
              // en la misma tx (exactamente-una-vez incluso tras reinicio/replay).
              tradeId: rawFill.fillId,
              type: 'buy',
              price: rawFill.price.toString(),
              amount: rawFill.amount.toString(),
              executedAt: rawFill.executedAt,
              orderIntentId: orderIntent?.id,
            } : null,
          });
        } catch (applyErr: any) {
          if (applyErr?.code === 'OWNER_GUARD_SKIP') {
            // Rechazo tipado en carrera: rollback total ya ejecutado por la tx —
            // se detiene el watcher sin efectos de éxito (R2/R3 preservado).
            console.warn(JSON.stringify({ event: 'OWNER_GUARD_SKIP', method: 'fillwatcher.applyFill', key: clientOrderId, owner: applyErr.owner ?? null, at: new Date().toISOString() }));
            stopFillWatcher(clientOrderId);
            onError?.(new Error(`OWNER_GUARD: aplicación de fill rechazada para ${clientOrderId} — owner=${applyErr.owner ?? 'desconocido'}`));
            return;
          }
          throw applyErr;
        }

        if (epoch !== watcherEpoch || activeWatchers.get(clientOrderId) !== intervalId) return;
        if (fillSide === 'sell') {
          if (applyResult.deltaAmount > 0) onFillReceived?.({ ...rawFill, amount: applyResult.deltaAmount, cost: applyResult.deltaCost }, null);
          if (await finishSell()) return;
          continue;
        }

        if (applyResult.outcome === 'already_applied' || applyResult.outcome === 'no_delta') {
          // Replay/reinicio/concurrencia absorbido por la dedup durable — cero efectos.
          continue;
        }

        if (applyResult.deltaAmount <= 0) { if (applyResult.complete) await finishBuy(); continue; }

        console.log(`[FillWatcher] New fill for ${pair}: +${applyResult.deltaAmount} @ ${rawFill.price} (canonical total=${applyResult.canonicalTotal})`);

        // Fill efectivamente aplicado (delta) — los callbacks reflejan SOLO lo aplicado.
        const fill = {
          ...rawFill,
          amount: applyResult.deltaAmount,
          cost: applyResult.deltaCost,
          price: applyResult.deltaCost / applyResult.deltaAmount,
        };
        ownFills.push(fill);
        totalFilledAmount = applyResult.canonicalTotal ?? (totalFilledAmount + applyResult.deltaAmount);
        const updatedPosition = applyResult.position;



        if (updatedPosition) {
          // Log event
          await botLogger.info('ORDER_FILLED',
            `Fill received: ${pair} +${fill.amount} @ $${fill.price.toFixed(2)}`,
            { fillId: fill.fillId, avgPrice: updatedPosition.averageEntryPrice });

          // Emit WebSocket events for real-time UI update
          try {
            positionsWs.emitFillReceived(clientOrderId, fill, parseFloat(updatedPosition.averageEntryPrice || '0'));
            positionsWs.emitPositionUpdated(updatedPosition);
          } catch (wsErr: any) {
            console.warn(`[FillWatcher] Error emitting WS event: ${wsErr.message}`);
          }

          // Callback
          await onFillReceived?.(fill, updatedPosition);

          // Check if position is fully filled
          if (applyResult.complete) {
            console.log(`[FillWatcher] Position fully filled for ${pair}`);

            if (!pnlReconciled && fill.side === 'sell') {
              pnlReconciled = true;
              // Prefer lot-based accounting: create an aggregated sell fill keyed by exchangeOrderId and run fifoMatcher.
              let orderPnl: ReturnType<typeof calcSellPnl> = null;
              try {
                const agg = await sellAggFromLedger();
                const avgPrice = agg.amt > 0 ? agg.avg : fill.price;
                const feeTotal = agg.fees;

                // Persist ORDER-LEVEL SELL trade (single row) so P&L can be updated via lot_matches.
                orderPnl = calcSellPnl(avgPrice, totalFilledAmount);
                try {
                  const { trade } = await storage.insertTradeIgnoreDuplicate({
                    tradeId: orderLevelId,
                    exchange,
                    pair,
                    type: 'sell',
                    price: avgPrice.toString(),
                    amount: (agg.amt > 0 ? agg.amt : totalFilledAmount).toFixed(8),
                    executedAt: fill.executedAt,
                    origin: 'engine',
                    executedByBot: true,
                    status: 'filled',
                    orderIntentId: orderIntent?.id,
                    krakenOrderId: orderLevelId,
                    ...(orderPnl ? { entryPrice: orderPnl.entryPrice, realizedPnlUsd: orderPnl.pnlUsd, realizedPnlPct: orderPnl.pnlPct } : {}),
                  } as any);
                  if (orderIntent && trade?.id) {
                    try {
                      const linkRes = await storage.linkTradeToLegacyIntent(orderIntent.clientOrderId, trade.id);
                      if (!linkRes.applied) {
                        console.log(JSON.stringify({ event: 'OWNER_GUARD_SKIP', method: 'fillwatcher.link', key: orderIntent.clientOrderId, reason: linkRes.reason ?? 'rejected', at: new Date().toISOString() })); 
                      }
                    } catch {
                      // best-effort
                    }
                  }
                } catch {
                  // best-effort
                }

                await storage.upsertTradeFill({
                  txid: orderLevelId,
                  orderId: orderLevelId,
                  exchange,
                  pair,
                  type: 'sell',
                  price: avgPrice.toString(),
                  amount: totalFilledAmount.toFixed(8),
                  cost: (avgPrice * totalFilledAmount).toFixed(8),
                  fee: feeTotal.toFixed(8),
                  executedAt: fill.executedAt,
                  matched: false,
                } as any);
                // Only run fifoMatcher if we DON'T have a direct entryPrice (prevents FIFO contamination)
                if (!orderPnl) {
                  const sellFill = await storage.getTradeFillByTxid(orderLevelId);
                  if (sellFill) {
                    await fifoMatcher.processSellFill(sellFill);
                  }
                }
              } catch (e: any) {
                console.warn(`[FillWatcher] FIFO lot-match failed for sell ${pair}: ${e?.message ?? String(e)}`);
              }

              // Fallback reconcile only when no direct entryPrice available
              if (!orderPnl) {
                try {
                  await tryRecalculatePnlForPairExchange({ pair, exchange });
                } catch (e: any) {
                  console.warn(`[FillWatcher] P&L reconcile note for ${pair}: ${e?.message ?? String(e)}`);
                }
              }
            }
            if (fill.side === 'sell' && onSellCompleted) {
              const aggCb = await sellAggFromLedger();
              const cbAmt = aggCb.amt > 0 ? aggCb.amt : totalFilledAmount;
              const avgPx = aggCb.amt > 0 ? aggCb.avg : fill.price;
              const feeTot = aggCb.fees;
              const completedPnl = calcSellPnl(avgPx, cbAmt);
              onSellCompleted({
                exitPrice: avgPx,
                totalAmount: cbAmt,
                totalCostUsd: avgPx * cbAmt,
                pnlUsd: completedPnl ? parseFloat(completedPnl.pnlUsd) : null,
                pnlPct: completedPnl ? parseFloat(completedPnl.pnlPct) : null,
                feeUsd: feeTot,
                entryPrice: sellEntryPrice ?? null,
                executedAt: fill.executedAt,
              });
            }
            await finishBuy();
            return;
          }
        } else {
          await botLogger.info('ORDER_FILLED',
            `Fill received (no position): ${pair} ${fill.side} ${fill.amount} @ $${fill.price.toFixed(2)}`,
            { fillId: fill.fillId, clientOrderId });
          onFillReceived?.(fill, null);

          // For SELL pendingFill we may have no position; still stop watcher once filled.
          if (applyResult.complete) {
            console.log(`[FillWatcher] Order fully filled for ${pair} (no position)`);

            if (!pnlReconciled && fill.side === 'sell') {
              pnlReconciled = true;
              try {
                const agg = await sellAggFromLedger();
                const avgPrice = agg.amt > 0 ? agg.avg : fill.price;
                const feeTotal = agg.fees;

                // Persist ORDER-LEVEL SELL trade (single row)
                const noPosPnl = calcSellPnl(avgPrice, totalFilledAmount);
                try {
                  const { trade } = await storage.insertTradeIgnoreDuplicate({
                    tradeId: orderLevelId,
                    exchange,
                    pair,
                    type: 'sell',
                    price: avgPrice.toString(),
                    amount: (agg.amt > 0 ? agg.amt : totalFilledAmount).toFixed(8),
                    executedAt: fill.executedAt,
                    origin: 'engine',
                    executedByBot: true,
                    status: 'filled',
                    orderIntentId: orderIntent?.id,
                    krakenOrderId: orderLevelId,
                    ...(noPosPnl ? { entryPrice: noPosPnl.entryPrice, realizedPnlUsd: noPosPnl.pnlUsd, realizedPnlPct: noPosPnl.pnlPct } : {}),
                  } as any);
                  if (orderIntent && trade?.id) {
                    try {
                      const linkRes = await storage.linkTradeToLegacyIntent(orderIntent.clientOrderId, trade.id);
                      if (!linkRes.applied) {
                        console.log(JSON.stringify({ event: 'OWNER_GUARD_SKIP', method: 'fillwatcher.link', key: orderIntent.clientOrderId, reason: linkRes.reason ?? 'rejected', at: new Date().toISOString() })); 
                      }
                    } catch {
                      // best-effort
                    }
                  }
                } catch {
                  // best-effort
                }

                await storage.upsertTradeFill({
                  txid: orderLevelId,
                  orderId: orderLevelId,
                  exchange,
                  pair,
                  type: 'sell',
                  price: avgPrice.toString(),
                  amount: totalFilledAmount.toFixed(8),
                  cost: (avgPrice * totalFilledAmount).toFixed(8),
                  fee: feeTotal.toFixed(8),
                  executedAt: fill.executedAt,
                  matched: false,
                } as any);
                const sellFill = await storage.getTradeFillByTxid(orderLevelId);
                if (sellFill) {
                  await fifoMatcher.processSellFill(sellFill);
                }
              } catch (e: any) {
                console.warn(`[FillWatcher] FIFO lot-match failed for sell ${pair} (no position): ${e?.message ?? String(e)}`);
              }
              try {
                await tryRecalculatePnlForPairExchange({ pair, exchange });
              } catch (e: any) {
                console.warn(`[FillWatcher] P&L reconcile note for ${pair}: ${e?.message ?? String(e)}`);
              }
            }
            if (onSellCompleted) {
              const aggCb2 = await sellAggFromLedger();
              const cbAmt2 = aggCb2.amt > 0 ? aggCb2.amt : totalFilledAmount;
              const avgPx2 = aggCb2.amt > 0 ? aggCb2.avg : fill.price;
              const feeTot2 = aggCb2.fees;
              const noPosCompletedPnl = calcSellPnl(avgPx2, cbAmt2);
              onSellCompleted({
                exitPrice: avgPx2,
                totalAmount: cbAmt2,
                totalCostUsd: avgPx2 * cbAmt2,
                pnlUsd: noPosCompletedPnl ? parseFloat(noPosCompletedPnl.pnlUsd) : null,
                pnlPct: noPosCompletedPnl ? parseFloat(noPosCompletedPnl.pnlPct) : null,
                feeUsd: feeTot2,
                entryPrice: sellEntryPrice ?? null,
                executedAt: fill.executedAt,
              });
            }
            stopFillWatcher(clientOrderId);
            return;
          }
        }
      }

      // Log progress periodically
      if (pollCount % 10 === 0) {
        console.log(`[FillWatcher] Polling ${pair}: ${pollCount} polls, ${totalFilledAmount}/${expectedAmount} filled, ${Math.round(elapsed/1000)}s elapsed`);
      }

    } catch (error: any) {
      console.error(`[FillWatcher] Error polling fills:`, error.message);
      onError?.(error);
    }
  };

  // Start polling
  if (epoch !== watcherEpoch) return;
  const intervalId = setInterval(() => {
    void pollForFills().catch(error => console.error('[FillWatcher] Poll failed:', error));
  }, pollIntervalMs);
  activeWatchers.set(clientOrderId, intervalId);

  // Run first poll immediately
  await pollForFills();
}

/**
 * Stop watching for fills on a specific order
 */
export function stopFillWatcher(clientOrderId: string): void {
  const intervalId = activeWatchers.get(clientOrderId);
  if (intervalId) {
    clearInterval(intervalId);
    activeWatchers.delete(clientOrderId);
    console.log(`[FillWatcher] Stopped watcher for ${clientOrderId}`);
  }
}

/**
 * Stop all active watchers (for shutdown)
 */
export function stopAllFillWatchers(): void {
  watcherEpoch++;
  for (const [clientOrderId, intervalId] of activeWatchers) {
    clearInterval(intervalId);
    console.log(`[FillWatcher] Stopped watcher for ${clientOrderId}`);
  }
  activeWatchers.clear();
}

/**
 * Get count of active watchers
 */
export async function drainFillWatchers(): Promise<void> {
  stopAllFillWatchers();
  const errors: unknown[] = [];
  while (pendingWatcherStarts.size || pendingWatcherPolls.size) {
    const results = await Promise.allSettled([...pendingWatcherStarts.values(), ...pendingWatcherPolls]);
    errors.push(...results.filter((r): r is PromiseRejectedResult => r.status === 'rejected').map(r => r.reason));
  }
  if (errors.length) throw new AggregateError(errors, 'FillWatcher shutdown failed');
}

export function getActiveWatcherCount(): number {
  return activeWatchers.size;
}

/**
 * Fetch fills for a specific order from exchange
 * IMPROVED: Uses getOrder for direct order status check + getFills with symbol filtering
 */
/**
 * R1 — validación de identidad inequívoca de un fill contra la orden vigilada.
 *  - Con exchangeOrderId: el fill DEBE declarar exactamente ese order_id;
 *    sin order_id no hay prueba (no se fabrica identidad).
 *  - Sin exchangeOrderId: solo evidencia positiva de clientOrderId coincidente.
 *  - Par normalizado y lado coherentes cuando son determinables.
 * Ante conflicto o identificadores ausentes: no consumir ni marcar procesado.
 */
function normalizePairKey(p?: string): string {
  return (p ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function validateFillIdentity(fill: Fill & { clientOrderId?: string }, ctx: { exchangeOrderId?: string; clientOrderId: string; pair?: string; side?: string }): { ok: boolean; reason?: string } {
  if (ctx.exchangeOrderId) {
    if (!fill.orderId) {
      return { ok: false, reason: 'fill sin order_id — identidad no demostrable' };
    }
    if (fill.orderId !== ctx.exchangeOrderId) {
      return { ok: false, reason: `order_id ${fill.orderId} != vigilada ${ctx.exchangeOrderId}` };
    }
    // I1 (B1-CIERRE): un clientOrderId contradictorio invalida la evidencia aunque
    // el order_id coincida — la identidad debe ser coherente en TODOS los ejes.
    if (fill.clientOrderId && ctx.clientOrderId && fill.clientOrderId !== ctx.clientOrderId) {
      return { ok: false, reason: `clientOrderId fill=${fill.clientOrderId} contradictorio con vigilado ${ctx.clientOrderId}` };
    }
  } else {
    if (!fill.clientOrderId || fill.clientOrderId !== ctx.clientOrderId) {
      return { ok: false, reason: 'watcher sin exchangeOrderId y fill sin clientOrderId coincidente' };
    }
  }
  if (fill.pair && ctx.pair && normalizePairKey(fill.pair) !== normalizePairKey(ctx.pair)) {
    return { ok: false, reason: `par incompatible ${fill.pair} vs ${ctx.pair}` };
  }
  if (ctx.side && fill.side && fill.side.toLowerCase() !== ctx.side.toLowerCase()) {
    return { ok: false, reason: `lado incompatible ${fill.side} vs ${ctx.side}` };
  }
  return { ok: true };
}

async function fetchFillsForOrder(
  exchangeService: any,
  exchange: string,
  exchangeOrderId?: string,
  clientOrderId?: string,
  pair?: string
): Promise<Fill[]> {
  try {
    if (exchange === 'revolutx') {
      // STRATEGY 1: If we have exchangeOrderId, check order status directly
      if (exchangeOrderId && typeof exchangeService.getOrder === 'function') {
        const order = await exchangeService.getOrder(exchangeOrderId);
        // R1a: verificar TODOS los identificadores disponibles en la respuesta.
        // Un id de orden contradictorio o un clientOrderId contradictorio invalidan
        // la evidencia — la consulta path-scoped solo autentica si no hay conflicto.
        if (order) {
          if (order.id && typeof order.id === 'string' && order.id !== exchangeOrderId) {
            console.warn(JSON.stringify({ event: 'FILL_IDENTITY_REJECTED', clientOrderId, fillOrderId: order.id, watchedOrderId: exchangeOrderId, reason: 'getOrder devolvió orden con id distinto al solicitado', at: new Date().toISOString() }));
            return [];
          }
          if (clientOrderId && order.clientOrderId && order.clientOrderId !== clientOrderId) {
            console.warn(JSON.stringify({ event: 'FILL_IDENTITY_REJECTED', clientOrderId, fillOrderId: order.id ?? null, watchedOrderId: exchangeOrderId, reason: `clientOrderId respuesta=${order.clientOrderId} conflictivo`, at: new Date().toISOString() }));
            return [];
          }
        }
        if (order && order.filledSize && order.filledSize > 0) {
          // CRITICAL FIX: Derive price if averagePrice not available but executedValue is
          let price = order.averagePrice || 0;
          if (price <= 0 && order.executedValue && order.filledSize > 0) {
            price = order.executedValue / order.filledSize;
            console.log(`[FillWatcher] Derived price from executedValue: ${price}`);
          }
          
          if (price > 0) {
            console.log(`[FillWatcher] Found fill via getOrder: ${order.filledSize} @ ${price}`);
            return [{
              fillId: `${exchangeOrderId}-fill`,
              orderId: exchangeOrderId,
              pair: exchangeService.normalizePairFromExchange?.(order.symbol) || order.symbol || pair || '',
              side: order.side?.toLowerCase() || '', // R1a: sin fabricación de lado
              price,
              amount: order.filledSize,
              cumulative: true, // R1b: filledSize es TOTAL acumulado — el watcher aplica delta
              clientOrderId: order.clientOrderId,
              cost: price * order.filledSize,
              fee: undefined, // I10: el venue no reporta fee aquí — desconocida, jamás cero fabricado
              executedAt: order.createdAt || new Date(),
            }];
          } else {
            console.warn(`[FillWatcher] Order ${exchangeOrderId} has filledSize=${order.filledSize} but price could not be determined`);
          }
        }
      }

      // STRATEGY 2: Get fills by symbol and filter by time
      if (pair && typeof exchangeService.getFills === 'function') {
        const recentCutoff = Date.now() - 5 * 60 * 1000; // Last 5 minutes
        const fills = await exchangeService.getFills({ 
          symbol: pair,
          startMs: recentCutoff,
          limit: 50 
        });
        
        if (fills && fills.length > 0) {
          console.log(`[FillWatcher] Found ${fills.length} fills for ${pair} via getFills`);
          return fills
            .filter((f: any) => {
              const fillTime = new Date(f.created_at).getTime();
              const side = (f.side ?? '').toString().toLowerCase();
              return fillTime > recentCutoff && (side === 'buy' || side === 'sell');
            })
            .map((f: any) => ({
              fillId: f.fill_id || '', // R1a: fill_id ausente = sin identidad dedup-able — no fabricar
              orderId: f.order_id || '', // R1: sin fabricación de identidad
              pair: exchangeService.normalizePairFromExchange?.(f.symbol) || f.symbol || pair || '',
              side: (f.side ?? '').toString().toLowerCase(), // R1a: sin fabricación de lado
              price: parseFloat(f.price || '0'),
              amount: parseFloat(f.quantity || '0'),
              cost: parseFloat(f.price || '0') * parseFloat(f.quantity || '0'),
              fee: f.fee != null ? parseFloat(String(f.fee)) : undefined, // I10: fee real o ausente
              clientOrderId: f.client_order_id || f.clientOrderId || undefined,
              executedAt: new Date(f.created_at),
            })).filter((f: any) => {
              if (!f.fillId) {
                console.warn(JSON.stringify({ event: 'FILL_IDENTITY_REJECTED', clientOrderId, fillOrderId: f.orderId || null, watchedOrderId: exchangeOrderId ?? null, reason: 'fill sin fill_id — dedup falsa inaceptable', at: new Date().toISOString() }));
                return false;
              }
              return true;
            });
        }
      }

      // STRATEGY 3: Legacy fallback - generic getFills without params
      const fills = await exchangeService.getFills?.({ limit: 50 });
      if (!fills || fills.length === 0) return [];

      const recentCutoff = Date.now() - 5 * 60 * 1000;
      const normalizedPair = pair?.replace('/', '-').toUpperCase();
      const altPair = pair?.replace('-', '/').toUpperCase();
      
      return fills
        .filter((f: any) => {
          const fillTime = new Date(f.created_at).getTime();
          const fillSymbol = f.symbol?.toUpperCase();
          const matchesPair = !pair || fillSymbol === normalizedPair || fillSymbol === altPair;
          const side = (f.side ?? '').toString().toLowerCase();
          return fillTime > recentCutoff && matchesPair && (side === 'buy' || side === 'sell');
        })
        .map((f: any) => ({
          fillId: f.fill_id || '', // R1a: fill_id ausente = sin identidad dedup-able — no fabricar
          orderId: f.order_id || '', // R1: sin fabricación de identidad
          pair: exchangeService.normalizePairFromExchange?.(f.symbol) || f.symbol || pair || '',
          side: (f.side ?? '').toString().toLowerCase(), // R1a: sin fabricación de lado
          price: parseFloat(f.price || '0'),
          amount: parseFloat(f.quantity || '0'),
          cost: parseFloat(f.price || '0') * parseFloat(f.quantity || '0'),
          fee: f.fee != null ? Number(f.fee) : undefined,
          clientOrderId: f.client_order_id || f.clientOrderId || undefined,
          executedAt: new Date(f.created_at),
        })).filter((f: any) => {
          if (!f.fillId) {
            console.warn(JSON.stringify({ event: 'FILL_IDENTITY_REJECTED', clientOrderId, fillOrderId: f.orderId || null, watchedOrderId: exchangeOrderId ?? null, reason: 'fill sin fill_id — dedup falsa inaceptable', at: new Date().toISOString() }));
            return false;
          }
          return true;
        });
    }

    if (exchange === 'kraken') {
      // Kraken: Use tradesHistory or queryTrades
      const trades = await exchangeService.getTradesHistory?.({ limit: 50 });
      if (!trades) return [];

      return Object.entries(trades).map(([txid, t]: [string, any]) => ({
        fillId: txid,
        orderId: t.ordertxid || '', // R1: jamás fabricar identidad — ordertxid ausente invalida el fill
        pair: t.pair || pair || '',
        side: t.type || '',
        price: parseFloat(t.price),
        amount: parseFloat(t.vol),
        cost: parseFloat(t.cost),
        fee: t.fee != null ? Number(t.fee) : undefined,
        executedAt: new Date(t.time * 1000),
      }));
    }

    return [];
  } catch (error) {
    console.error(`[FillWatcher] Error fetching fills from ${exchange}:`, error);
    return [];
  }
}

/**
 * Get exchange service dynamically
 */
async function getExchangeService(exchange: string): Promise<any> {
  try {
    if (exchange === 'revolutx') {
      const { RevolutXService } = await import('./exchanges/RevolutXService');
      return RevolutXService.getInstance();
    }
    if (exchange === 'kraken') {
      // Kraken not supported for FillWatcher yet
      console.warn('[FillWatcher] Kraken FillWatcher not implemented yet');
      return null;
    }
    return null;
  } catch (error) {
    console.error(`[FillWatcher] Error getting exchange service:`, error);
    return null;
  }
}

/**
 * Clean up old processed fills (memory management)
 * Call periodically or on startup
 */
export function cleanupProcessedFills(maxAgeMs: number = 3600000): void {
  // For simplicity, clear all if set is too large
  if (processedFills.size > 10000) {
    processedFills.clear();
    console.log(`[FillWatcher] Cleared processed fills cache (was too large)`);
  }
}

export default {
  startFillWatcher,
  stopFillWatcher,
  stopAllFillWatchers,
  getActiveWatcherCount,
  cleanupProcessedFills,
};
