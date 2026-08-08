import test from 'node:test';
import assert from 'node:assert/strict';
import { fibRetracements, nearestFib, developingConfluence } from '../engine.mjs';

/* 화면에서 실제로 나온 4시간봉 좌표.
   2파가 1파를 98.4% 되돌렸는데 합류 판정은 "78.6% 안착"으로 통과시켰다. */
const P0 = 62274.99, P1 = 63796.35, P2 = 62299.96;

test('허용오차는 가격이 아니라 파동 폭 기준이어야 한다', () => {
  const levels = fibRetracements(P0, P1);
  const span = P1 - P0;

  const byPrice = nearestFib(P2, levels, 0.015);          // 예전 방식
  const bySpan = nearestFib(P2, levels, 0.015, span);     // 교정 방식

  assert.equal(byPrice.hit, true, '가격 기준이면 통과해 버린다 — 이것이 문제였다');
  assert.equal(bySpan.hit, false, '파동 폭 기준이면 통과해서는 안 된다');
  assert.equal(bySpan.basis, 'span');
  assert.ok(bySpan.distPct > 0.15, `파동 폭의 ${(bySpan.distPct * 100).toFixed(1)}%나 떨어져 있다`);
});

test('고가 자산에서 좁은 파동일수록 예전 기준이 무력했다', () => {
  // 파동 폭이 가격의 2.4%뿐 → 가격 대비 1.5% 허용오차는 파동 폭의 62%
  const span = P1 - P0;
  const spanRatio = span / P1;
  assert.ok(spanRatio < 0.03);
  assert.ok(0.015 / spanRatio > 0.5,
    '가격 기준 허용오차가 파동 폭의 절반을 넘으면 어떤 수준이든 통과한다');
});

test('98.4% 되돌림은 안착이 아니라 취약 신호로 보고된다', () => {
  const dev = { dir: 'up', currentWave: 3, points: [P0, P1, P2], pivots: [] };
  const c = Array.from({ length: 60 }, (_, i) =>
    ({ t: i * 3600e3, o: 63000, h: 63200, l: 62800, c: 63000 + i, v: 100 }));
  const conf = developingConfluence(c, dev);
  const fib = conf.items.find(i => i.key === 'fib');
  assert.equal(fib.ok, false, '전형 구간 밖인데 점수를 주면 안 된다');
  assert.equal(conf.deepRetracement, true);
  assert.ok(conf.retracement > 95);
  assert.match(fib.detail, /취약/);
});

test('정상 되돌림은 그대로 통과한다', () => {
  const p0 = 100, p1 = 200, p2 = 152.4;   // 47.6% — 50% 수준 근처
  const levels = fibRetracements(p0, p1);
  const n = nearestFib(p2, levels, 0.03, p1 - p0);
  assert.equal(n.hit, true, '정상 구간까지 막으면 검증이 지나치게 빡빡해진다');
  assert.equal(n.ratio, 0.5);
});
