// ORIÓN — comparativa de rendimiento entre activos (BTC frente a ETH).
// Matemática descriptiva sobre velas cerradas sincronizadas: base 100, retornos
// cierre-a-cierre, sensibilidad condicional por signo y correlación de Pearson.
// Nada aquí es predicción, causalidad ni consejo de compra.

// Une dos series de velas por timestamp EXACTO. Excluye huecos (instantes que no
// existen en ambas), duplicados (conserva la última vela del instante) y cualquier
// vela sin cierre válido. Las velas abiertas no llegan aquí: el contrato solo
// devuelve velas cerradas; si una serie marca la última como abierta debe excluirse antes.
export function syncCandleCloses(rowsA, rowsB, intervalMs = null) {
  const mapA = new Map(), mapB = new Map();
  for (const r of rowsA) if (Number.isFinite(r.c) && r.t) mapA.set(Date.parse(r.t), r.c);
  for (const r of rowsB) if (Number.isFinite(r.c) && r.t) mapB.set(Date.parse(r.t), r.c);
  const common = [...mapA.keys()].filter(ts => mapB.has(ts)).sort((a, b) => a - b);
  // Tramos contiguos: un retorno cierre-a-cierre solo existe entre velas
  // separadas por exactamente un intervalo. Si falta la vela t3, el salto
  // t2→t4 NO es un retorno del timeframe: es dos intervalos y distorsionaría
  // sensibilidad y correlación (TANGO 7343881114-3). La base 100 de la gráfica
  // sí usa todos los instantes sincronizados (es acumulada y lo aclara la meta).
  const contiguous = [];
  for (let i = 0; i < common.length - 1; i++) {
    contiguous.push(intervalMs != null && (common[i + 1] - common[i]) === intervalMs);
  }
  return {
    times: common,
    a: common.map(ts => mapA.get(ts)),
    b: common.map(ts => mapB.get(ts)),
    droppedA: mapA.size - common.length,
    droppedB: mapB.size - common.length,
    contiguous, // contiguous[i] indica si el par i→i+1 es exactamente un intervalo
    gapsCount: contiguous.filter(c => !c).length,
  };
}

// Rendimiento acumulado desde base común 100 en el primer instante sincronizado.
export function base100Series(closes) {
  if (!closes.length) return [];
  const base = closes[0];
  return closes.map(c => (c / base) * 100);
}

// Retornos cierre-a-cierre: r[i] = c[i+1]/c[i] − 1. Si se pasa la máscara de
// contigüidad de syncCandleCloses, solo se computan pares exactamente contiguos
// — un hueco nunca se cuenta como un único intervalo.
export function closeReturns(closes, contiguous = null) {
  const out = [];
  for (let i = 0; i < closes.length - 1; i++) {
    if (contiguous && !contiguous[i]) continue;
    if (closes[i] > 0 && Number.isFinite(closes[i]) && Number.isFinite(closes[i + 1])) {
      out.push(closes[i + 1] / closes[i] - 1);
    }
  }
  return out;
}

// Correlación de Pearson entre dos series de retornos alineadas.
export function pearson(xs, ys) {
  const n = Math.min(xs.length, ys.length);
  if (n < 2) return null;
  const mx = xs.slice(0, n).reduce((s, v) => s + v, 0) / n;
  const my = ys.slice(0, n).reduce((s, v) => s + v, 0) / n;
  let sxy = 0, sxx = 0, syy = 0;
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - mx, dy = ys[i] - my;
    sxy += dx * dy; sxx += dx * dx; syy += dy * dy;
  }
  if (sxx === 0 || syy === 0) return null; // varianza cero: correlación indefinida
  return sxy / Math.sqrt(sxx * syy);
}

// Sensibilidad condicional: β = Σ(rRef·rOther)/Σ(rRef²) calculada por separado
// para retornos del activo de referencia positivos y negativos. NO es el recíproco
// algebraico: invertir la lectura exige recalcular con el otro activo como referencia.
// Muestra insuficiente → null en ese tramo (jamás 0 % inventado).
export const MIN_SAMPLE_PER_SIDE = 10;
export function sensitivity(returnsRef, returnsOther, minN = MIN_SAMPLE_PER_SIDE) {
  const n = Math.min(returnsRef.length, returnsOther.length);
  const acc = { pos: { num: 0, den: 0, n: 0 }, neg: { num: 0, den: 0, n: 0 } };
  for (let i = 0; i < n; i++) {
    const rr = returnsRef[i], ro = returnsOther[i];
    if (!Number.isFinite(rr) || !Number.isFinite(ro) || rr === 0) continue;
    const bucket = rr > 0 ? acc.pos : acc.neg;
    bucket.num += rr * ro;
    bucket.den += rr * rr;
    bucket.n++;
  }
  const beta = b => (b.n >= minN && b.den > 0 ? b.num / b.den : null);
  const betaPos = beta(acc.pos), betaNeg = beta(acc.neg);
  return {
    betaPos, betaNeg, nPos: acc.pos.n, nNeg: acc.neg.n,
    sufficientPos: betaPos != null, sufficientNeg: betaNeg != null,
    // β ya se lee en puntos porcentuales de respuesta del otro activo por cada
    // 1 % de la referencia: β₊=2 y β₋=0,2 difieren 1,8 pp por 1 %, no 180
    // (TANGO 7343881114-2). Nunca multiplicar por 100.
    diffPp: betaPos != null && betaNeg != null ? (betaPos - betaNeg) : null,
    pearson: pearson(returnsRef.slice(0, n), returnsOther.slice(0, n)),
    nPairs: n,
  };
}

// Resumen del periodo: variación porcentual de cada activo y diferencia en pp.
export function periodDeltas(closesA, closesB) {
  const delta = closes => closes.length >= 2 ? (closes[closes.length - 1] / closes[0] - 1) * 100 : null;
  const dA = delta(closesA), dB = delta(closesB);
  return { deltaA: dA, deltaB: dB, diffPp: dA != null && dB != null ? dB - dA : null };
}
