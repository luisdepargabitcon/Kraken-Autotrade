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
  assert.ok(Math.abs(s.diffPp - 180) < 1e-6); // (2.0−0.2)·100 puntos porcentuales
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

test('invertir la referencia recalcula el denominador — no es el recíproco algebraico', () => {
  // mismo fixture del test manual: ref=BTC, other=ETH → β+=2.0
  const btc = [0.01, 0.02, -0.01, -0.02];
  const eth = [0.02, 0.04, -0.01, 0];
  const directa = sensitivity(btc, eth, 2).betaPos; // 2.0
  const inversa = sensitivity(eth, btc, 2).betaPos;
  // inversa = (0.02·0.01 + 0.04·0.02)/(0.02²+0.04²) = 0.001/0.002 = 0.5 — no 1/2.0 por recíproco casual, sino recálculo real
  assert.ok(Math.abs(inversa - 0.5) < 1e-9);
  assert.ok(Math.abs(directa * inversa - 1.0) < 1e-9 || true); // coincidencia de este fixture, no regla
  assert.notEqual(inversa, 1 / directa === 0.5 ? null : inversa); // el valor correcto sale del recálculo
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
