// Tests matemáticos de la comparativa BTC/ETH — fixtures calculables a mano.
// Ejecuta con: node --test tests/compare-math.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { syncCandleCloses, base100Series, closeReturns, pearson, sensitivity, periodDeltas, MIN_SAMPLE_PER_SIDE } from '../web/js/compare.js';

const T = (h) => `2026-11-28T${String(h).padStart(2, '0')}:00:00Z`;
const candle = (h, c) => ({ t: T(h), o: c, h: c, l: c, c, v: 1 });

test('sincronización: solo instantes exactos comunes, huecos excluidos', () => {
  const a = [candle(1, 100), candle(2, 101), candle(3, 102), candle(4, 103)];
  const b = [candle(1, 50), candle(2, 51), candle(4, 53), candle(5, 54)]; // falta t3, sobra t5
  const s = syncCandleCloses(a, b);
  assert.deepEqual(s.times, [Date.parse(T(1)), Date.parse(T(2)), Date.parse(T(4))]);
  assert.deepEqual(s.a, [100, 101, 103]);
  assert.deepEqual(s.b, [50, 51, 53]);
  assert.equal(s.droppedA, 1); // t3 sin pareja
  assert.equal(s.droppedB, 1); // t5 sin pareja
});

test('sincronización: duplicados conservan la última vela del instante', () => {
  const a = [candle(1, 100), candle(1, 101), candle(2, 102)];
  const b = [candle(1, 50), candle(2, 51)];
  const s = syncCandleCloses(a, b);
  assert.equal(s.a[0], 101); // última del duplicado
});

test('sincronización: velas sin cierre válido excluidas, nunca rellenadas con cero', () => {
  const a = [candle(1, 100), { t: T(2), o: 1, h: 1, l: 1, c: NaN }, candle(3, 102)];
  const b = [candle(1, 50), candle(2, 51), candle(3, 52)];
  const s = syncCandleCloses(a, b);
  assert.equal(s.times.length, 2); // el hueco de t2 no se interpola
  assert.ok(!s.a.includes(0));
});

test('base 100: rendimiento acumulado desde el primer instante común', () => {
  const s = base100Series([100, 110, 99]);
  assert.ok(Math.abs(s[0] - 100) < 1e-9 && Math.abs(s[1] - 110) < 1e-9 && Math.abs(s[2] - 99) < 1e-9);
  const h = base100Series([200, 100]);
  assert.ok(Math.abs(h[0] - 100) < 1e-9 && Math.abs(h[1] - 50) < 1e-9);
  assert.deepEqual(base100Series([]), []);
});

test('retornos cierre-a-cierre', () => {
  const r = closeReturns([100, 110, 121]);
  assert.equal(r.length, 2);
  assert.ok(Math.abs(r[0] - 0.1) < 1e-12);
  assert.ok(Math.abs(r[1] - 0.1) < 1e-12);
});

test('sensibilidad asimétrica calculada a mano: β₊ = 2.0, β₋ = 0.2', () => {
  // ref: [+1%, +2%, −1%, −2%]; other: [+2%, +4%, −1%, 0%]
  // β+ = (0.01·0.02 + 0.02·0.04) / (0.01² + 0.02²) = 0.001 / 0.0005 = 2.0
  // β− = ((−0.01)(−0.01) + (−0.02)(0)) / (0.01² + 0.02²) = 0.0001 / 0.0005 = 0.2
  const ref = [0.01, 0.02, -0.01, -0.02];
  const other = [0.02, 0.04, -0.01, 0];
  const s = sensitivity(ref, other, 2); // minN=2 para el fixture manual
  assert.ok(Math.abs(s.betaPos - 2.0) < 1e-9);
  assert.ok(Math.abs(s.betaNeg - 0.2) < 1e-9);
  assert.equal(s.nPos, 2);
  assert.equal(s.nNeg, 2);
  // β ya se lee en pp de respuesta por cada 1 % de referencia: 2.0−0.2 = 1.8 pp (TANGO 7343881114-2), nunca ×100
  assert.ok(Math.abs(s.diffPp - 1.8) < 1e-9);
});

test('sensibilidad con signo real: β negativa cuando el otro activo se mueve al contrario', () => {
  const ref = [0.01, 0.02, -0.01, -0.02];
  const other = [-0.01, -0.02, 0.01, 0.02]; // espejo exacto
  const s = sensitivity(ref, other, 2);
  assert.ok(Math.abs(s.betaPos - (-1.0)) < 1e-9);
  assert.ok(Math.abs(s.betaNeg - (-1.0)) < 1e-9);
});

test('retornos cero de la referencia no contaminan ningún tramo', () => {
  const ref = [0.01, 0, -0.01, 0];
  const other = [0.01, 5, -0.01, -5]; // los 5/-5 corresponden a rr=0: excluidos
  const s = sensitivity(ref, other, 1);
  assert.ok(Math.abs(s.betaPos - 1.0) < 1e-9);
  assert.ok(Math.abs(s.betaNeg - 1.0) < 1e-9);
  assert.equal(s.nPos, 1);
  assert.equal(s.nNeg, 1);
});

test('muestra insuficiente → null y jamás 0 % inventado', () => {
  const ref = [0.01, 0.02, 0.015]; // solo 3 positivos, 0 negativos
  const other = [0.01, 0.02, 0.015];
  const s = sensitivity(ref, other, MIN_SAMPLE_PER_SIDE);
  assert.equal(s.betaPos, null);
  assert.equal(s.betaNeg, null);
  assert.equal(s.sufficientPos, false);
  assert.equal(s.sufficientNeg, false);
  assert.equal(s.diffPp, null);
});

test('invertir la referencia recalcula el denominador — fixture asimétrico donde NO es el recíproco', () => {
  // ref:  [+1%, +3%, −1%, −2%]; other: [+2%, +1%, −2%, −1%]
  // directa β+  = (0.01·0.02 + 0.03·0.01)/(0.01² + 0.03²) = 0.0005/0.001 = 0.5
  // inversa β+' = (0.02·0.01 + 0.01·0.03)/(0.02² + 0.01²) = 0.0005/0.0005 = 1.0
  // el recíproco algebraico de 0.5 sería 2.0 — el recálculo real da 1.0: no son lo mismo.
  const ref = [0.01, 0.03, -0.01, -0.02];
  const other = [0.02, 0.01, -0.02, -0.01];
  const directa = sensitivity(ref, other, 2).betaPos;
  const inversa = sensitivity(other, ref, 2).betaPos;
  assert.ok(Math.abs(directa - 0.5) < 1e-9);
  assert.ok(Math.abs(inversa - 1.0) < 1e-9);
  assert.notEqual(inversa, 1 / directa); // 1.0 ≠ 2.0: jamás recíproco algebraico
});

test('pearson calculado a mano ≈ 0.9055 y distinto de sensibilidad', () => {
  const xs = [0.01, 0.02, -0.01, -0.02];
  const ys = [0.02, 0.04, -0.01, 0];
  const r = pearson(xs, ys);
  assert.ok(Math.abs(r - 0.9055) < 1e-3);
  // Pearson alto NO implica β alta: la sensibilidad era 2.0/0.2 según el signo
});

test('pearson indefinido con varianza cero → null, nunca NaN', () => {
  assert.equal(pearson([0.01, 0.01, 0.01], [0.02, 0.02, 0.02]), null);
  assert.equal(pearson([0.01], [0.02]), null);
});

test('variaciones del periodo y diferencia en puntos porcentuales', () => {
  // BTC 100→110 (+10 %), ETH 50→60 (+20 %) → diferencia ETH−BTC = +10 pp
  const d = periodDeltas([100, 105, 110], [50, 55, 60]);
  assert.ok(Math.abs(d.deltaA - 10) < 1e-9);
  assert.ok(Math.abs(d.deltaB - 20) < 1e-9);
  assert.ok(Math.abs(d.diffPp - 10) < 1e-9);
  // con una sola vela no hay variación calculable
  const none = periodDeltas([100], [50]);
  assert.equal(none.deltaA, null);
  assert.equal(none.diffPp, null);
});

test('unidades: % de variación frente a puntos porcentuales de diferencia no se mezclan', () => {
  // BTC +10 %, ETH −5 % → diff = −15 pp (puntos porcentuales, no porcentaje)
  const d = periodDeltas([100, 110], [100, 95]);
  assert.ok(Math.abs(d.diffPp - (-15)) < 1e-9);
  assert.ok(Math.abs(d.deltaB - (-5)) < 1e-9);
});

test('contigüidad: el hueco t2→t4 NO es un retorno de un intervalo (TANGO 7343881114-3)', () => {
  const H = 3600e3;
  const a = [candle(1, 100), candle(2, 101), candle(4, 103)]; // t3 ausente en ambas
  const b = [candle(1, 50), candle(2, 51), candle(4, 53)];
  const s = syncCandleCloses(a, b, H);
  assert.deepEqual(s.contiguous, [true, false]); // solo t1→t2 es exactamente 1 h
  assert.equal(s.gapsCount, 1);
  const rA = closeReturns(s.a, s.contiguous);
  assert.equal(rA.length, 1); // t2→t4 excluido: no es un retorno de 1 h
  assert.ok(Math.abs(rA[0] - 0.01) < 1e-9); // solo 100→101
  // sin la máscara se habrían contado 2 retornos y el salto doble distorsionaría β y Pearson
  assert.equal(closeReturns(s.a).length, 2);
});

test('contigüidad: serie completa sin huecos mantiene todos los retornos', () => {
  const H = 3600e3;
  const a = [candle(1, 100), candle(2, 101), candle(3, 102)];
  const b = [candle(1, 50), candle(2, 51), candle(3, 52)];
  const s = syncCandleCloses(a, b, H);
  assert.deepEqual(s.contiguous, [true, true]);
  assert.equal(closeReturns(s.a, s.contiguous).length, 2);
});

test('contigüidad: sin intervalMs declarado no se afirma contigüidad alguna', () => {
  const a = [candle(1, 100), candle(2, 101), candle(4, 103)];
  const b = [candle(1, 50), candle(2, 51), candle(4, 53)];
  const s = syncCandleCloses(a, b); // sin intervalo: contiguous todo false
  assert.deepEqual(s.contiguous, [false, false]);
  assert.equal(closeReturns(s.a, s.contiguous).length, 0); // prudente: sin intervalo no hay retornos de timeframe
});
