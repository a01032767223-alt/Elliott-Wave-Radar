import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  enumerateCorrections, classifyCorrection, scoreCorrection,
  enumerateTriangles, detectPivotsMultiDegree, isNestedWithin,
  selectCounts, invalidationLevel, analyzeWaves
} from '../engine.mjs';

function pv(seq) {
  return seq.map((s, i) => ({ index: i * 5, price: s.p, type: s.type, tentative: !!s.tent }));
}
function candlesFrom(closes, wick = 0.4) {
  return closes.map((c, i) => ({
    t: i * 3600_000, o: i === 0 ? c : closes[i - 1],
    h: c + wick, l: c - wick, c, v: 100
  }));
}
function ramp(legs, steps = 12) {
  const out = [];
  for (const [a, b] of legs) {
    const s = (b - a) / steps;
    for (let k = 1; k <= steps; k++) out.push(+(a + s * k).toFixed(2));
  }
  return out;
}

/* ---------- 조정파 열거 ---------- */

test('enumerateCorrections: 하락 조정 ABC 후보 생성', () => {
  // 200(시작 고점) → 160(A) → 180(B) → 140(C)
  const p = pv([
    { p: 200, type: 'H' }, { p: 160, type: 'L' },
    { p: 180, type: 'H' }, { p: 140, type: 'L' }
  ]);
  const c = enumerateCorrections(p, 'down');
  assert.equal(c.length, 1);
  assert.equal(c[0].waves.wA, 40);
  assert.equal(c[0].waves.wB, 20);
  assert.equal(c[0].waves.wC, 40);
  assert.equal(c[0].ratios.bRetr, 0.5);
  assert.equal(c[0].ratios.cRatio, 1.0);
});

test('enumerateCorrections: 상승 조정 ABC 후보 생성', () => {
  // 100(시작 저점) → 140(A) → 120(B) → 160(C)
  const p = pv([
    { p: 100, type: 'L' }, { p: 140, type: 'H' },
    { p: 120, type: 'L' }, { p: 160, type: 'H' }
  ]);
  const c = enumerateCorrections(p, 'up');
  assert.equal(c.length, 1);
  assert.equal(c[0].waves.wA, 40);
  assert.equal(c[0].waves.wB, 20);
  assert.equal(c[0].waves.wC, 40);
});

/* ---------- 조정파 분류 ---------- */

test('classifyCorrection: 지그재그 (B 얕은 되돌림)', () => {
  // B가 A의 50% 되돌림 → 지그재그
  const p = pv([
    { p: 200, type: 'H' }, { p: 160, type: 'L' },
    { p: 180, type: 'H' }, { p: 140, type: 'L' }
  ]);
  const [c] = enumerateCorrections(p, 'down');
  const r = classifyCorrection(c);
  assert.equal(r.type, 'zigzag');
  assert.equal(r.valid, true);
});

test('classifyCorrection: 플랫 (B 깊은 되돌림 ~95%)', () => {
  // A=40 (200→160), B=38 (160→198) → bRetr 0.95, C=40 (198→158)
  const p = pv([
    { p: 200, type: 'H' }, { p: 160, type: 'L' },
    { p: 198, type: 'H' }, { p: 158, type: 'L' }
  ]);
  const [c] = enumerateCorrections(p, 'down');
  const r = classifyCorrection(c);
  assert.equal(r.type, 'flat');
  assert.equal(r.valid, true);
});

test('classifyCorrection: 확장 플랫 (B가 시작점 초과 + C가 A 종점 크게 초과)', () => {
  // A=40 (200→160), B=50 (160→210) → bRetr 1.25, C=60 (210→150) → cRatio 1.5
  const p = pv([
    { p: 200, type: 'H' }, { p: 160, type: 'L' },
    { p: 210, type: 'H' }, { p: 150, type: 'L' }
  ]);
  const [c] = enumerateCorrections(p, 'down');
  const r = classifyCorrection(c);
  assert.equal(r.type, 'expanded_flat');
  assert.equal(r.valid, true);
});

test('classifyCorrection: 러닝 플랫 (B가 시작점 초과했으나 C가 A에 못 미침)', () => {
  // A=40 (200→160), B=50 (160→210) → 1.25, C=30 (210→180) → 0.75
  const p = pv([
    { p: 200, type: 'H' }, { p: 160, type: 'L' },
    { p: 210, type: 'H' }, { p: 180, type: 'L' }
  ]);
  const [c] = enumerateCorrections(p, 'down');
  assert.equal(classifyCorrection(c).type, 'running_flat');
});

test('classifyCorrection: B가 A의 138.2% 초과하면 무효', () => {
  // A=40, B=60 → bRetr 1.5 > 1.382
  const p = pv([
    { p: 200, type: 'H' }, { p: 160, type: 'L' },
    { p: 220, type: 'H' }, { p: 150, type: 'L' }
  ]);
  const [c] = enumerateCorrections(p, 'down');
  const r = classifyCorrection(c);
  assert.equal(r.valid, false);
  assert.ok(r.violations.includes('corr_B_excessive'));
});

test('classifyCorrection: C가 지나치게 짧으면 무효', () => {
  // A=40, C=5 → cRatio 0.125 < 0.236
  const p = pv([
    { p: 200, type: 'H' }, { p: 160, type: 'L' },
    { p: 180, type: 'H' }, { p: 175, type: 'L' }
  ]);
  const [c] = enumerateCorrections(p, 'down');
  const r = classifyCorrection(c);
  assert.equal(r.valid, false);
  assert.ok(r.violations.includes('corr_C_too_short'));
});

test('scoreCorrection: 전형적 지그재그(C≈A)는 고득점', () => {
  const p = pv([
    { p: 200, type: 'H' }, { p: 160, type: 'L' },
    { p: 180, type: 'H' }, { p: 140, type: 'L' }
  ]);
  const [c] = enumerateCorrections(p, 'down');
  assert.ok(scoreCorrection(c) >= 85, `점수: ${scoreCorrection(c)}`);
});

/* ---------- 삼각형 ---------- */

test('enumerateTriangles: 수렴 삼각형 검출', () => {
  // 레그가 점점 짧아지는 수렴 구조
  const p = pv([
    { p: 200, type: 'H' }, { p: 140, type: 'L' }, // lA=60
    { p: 185, type: 'H' }, { p: 150, type: 'L' }, // lB=45, lC=35
    { p: 175, type: 'H' }, { p: 158, type: 'L' }  // lD=25, lE=17
  ]);
  const t = enumerateTriangles(p);
  assert.equal(t.length, 1);
  assert.equal(t[0].type, 'triangle');
  assert.ok(t[0].convergence > 0 && t[0].convergence < 1);
});

test('enumerateTriangles: 확산(비수렴) 구조는 검출 안 됨', () => {
  const p = pv([
    { p: 180, type: 'H' }, { p: 170, type: 'L' },
    { p: 190, type: 'H' }, { p: 160, type: 'L' },
    { p: 205, type: 'H' }, { p: 145, type: 'L' }
  ]);
  assert.equal(enumerateTriangles(p).length, 0);
});

/* ---------- 다중 급 ---------- */

test('detectPivotsMultiDegree: 급이 작아질수록 피벗이 더 많이 검출', () => {
  const closes = ramp([[100, 150], [150, 120], [120, 190], [190, 155], [155, 220]], 14);
  const degs = detectPivotsMultiDegree(candlesFrom(closes), [6, 3, 1.5]);
  assert.equal(degs.length, 3);
  assert.equal(degs[0].name, 'Primary');
  assert.equal(degs[2].name, 'Minor');
  // 작은 급(낮은 mult)이 같거나 더 많은 피벗을 가짐
  assert.ok(degs[2].pivots.length >= degs[0].pivots.length,
    `Minor ${degs[2].pivots.length} < Primary ${degs[0].pivots.length}`);
});

test('isNestedWithin: 하위 파동이 상위 구간에 포함되는지 판정', () => {
  const child = [{ index: 12 }, { index: 20 }, { index: 28 }];
  assert.equal(isNestedWithin(child, 10, 30), true);
  assert.equal(isNestedWithin(child, 15, 30), false); // 시작이 벗어남
  assert.equal(isNestedWithin(child, 10, 25), false); // 끝이 벗어남
  assert.equal(isNestedWithin([], 0, 10), false);
});

/* ---------- 주/대안 카운트 ---------- */

test('selectCounts: 점수 순으로 주/대안 선정', () => {
  const r = selectCounts([{ score: 70 }, { score: 95 }, { score: 40 }]);
  assert.equal(r.primary.score, 95);
  assert.equal(r.alternate.score, 70);
  assert.equal(r.total, 3);
});

test('selectCounts: 점수 차가 작으면 uncertain=true (억지 판단 방지)', () => {
  const close = selectCounts([{ score: 80 }, { score: 75 }]);
  assert.equal(close.uncertain, true);
  const clear = selectCounts([{ score: 90 }, { score: 60 }]);
  assert.equal(clear.uncertain, false);
});

test('selectCounts: 후보 없으면 null 반환', () => {
  const r = selectCounts([]);
  assert.equal(r.primary, null);
  assert.equal(r.alternate, null);
  assert.equal(r.uncertain, false);
});

/* ---------- 무효화 가격 ---------- */

test('invalidationLevel: 상승 충격파의 방어선과 절대 무효선', () => {
  const count = { dir: 'up', points: [100, 130, 112, 175, 150, 200] };
  const inv = invalidationLevel(count, 'impulse');
  assert.equal(inv.primary, 130); // 1파 종점 (규칙3 방어선)
  assert.equal(inv.hard, 100);    // 1파 시작점 (규칙1 절대선)
  assert.match(inv.note, /아래로/);
});

test('invalidationLevel: 하락 충격파는 반대 방향 문구', () => {
  const count = { dir: 'down', points: [200, 170, 188, 125, 150, 100] };
  assert.match(invalidationLevel(count, 'impulse').note, /위로/);
});

test('invalidationLevel: 조정파는 시작점이 무효선', () => {
  const count = { points: [200, 160, 180, 140] };
  const inv = invalidationLevel(count, 'correction');
  assert.equal(inv.primary, 200);
  assert.equal(inv.hard, 200);
});

/* ---------- 통합 ---------- */

test('analyzeWaves: 충격파 데이터에서 주 카운트와 무효화선 산출', () => {
  const closes = ramp([[100, 132], [132, 113], [113, 178], [178, 151], [151, 205]], 14);
  const r = analyzeWaves(candlesFrom(closes), { mult: 2 });
  assert.ok(r.primary, '주 카운트 없음');
  assert.ok(r.invalidation, '무효화선 없음');
  assert.ok(r.pivots.length >= 4);
  assert.ok(['impulse', 'correction', 'triangle'].includes(r.primary.kind));
});

test('analyzeWaves: 모든 반환 카운트는 0~100 점수 범위', () => {
  const closes = ramp([[100, 132], [132, 113], [113, 178], [178, 151], [151, 205]], 14);
  const r = analyzeWaves(candlesFrom(closes), { mult: 2 });
  for (const c of [...r.impulses, ...r.corrections, ...r.triangles]) {
    assert.ok(c.score >= 0 && c.score <= 100, `범위 벗어남: ${c.score}`);
  }
});

test('analyzeWaves: 데이터 부족 시 안전하게 빈 결과', () => {
  const r = analyzeWaves(candlesFrom([100, 101, 102]));
  assert.equal(r.primary, null);
  assert.equal(r.invalidation, null);
  assert.deepEqual(r.impulses, []);
});

test('analyzeWaves: 무효 조정파는 결과에 포함되지 않음', () => {
  const closes = ramp([[200, 160], [160, 220], [220, 150]], 12); // B 과도 초과
  const r = analyzeWaves(candlesFrom(closes), { mult: 2 });
  for (const c of r.corrections) {
    assert.equal(classifyCorrection({ ratios: c.ratios }).valid, true);
  }
});
