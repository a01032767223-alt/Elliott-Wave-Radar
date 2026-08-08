import test from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeFull, detectPivots, detectDeveloping, developingFrame,
  developingVolume, developingConfluence
} from '../engine.mjs';

/* 진행 중 3파 구조를 합성한다. volMul로 3파 구간 거래량을 조절해
   거래량 검증이 실제로 동작하는지 확인한다. */
function makeDeveloping({ volMul = 2.0, overshoot = 0 } = {}) {
  const c = [];
  let t = 0;
  const push = (p, v) => {
    c.push({ t: t++, o: p, h: p * 1.002, l: p * 0.998, c: p, v });
  };
  for (let i = 0; i < 40; i++) push(100 + Math.sin(i / 3) * 0.3, 100);   // 평탄 구간
  for (let i = 0; i < 14; i++) push(100 + i * 0.9, 120);                  // 0 → 1파
  for (let i = 0; i < 8; i++) push(112.6 - i * 0.85, 90);                 // 1 → 2파
  const base = 112.6 - 7 * 0.85;
  for (let i = 0; i < 12 + overshoot; i++) push(base + i * 1.1, 100 * volMul); // 3파 진행
  return c;
}

test('무효화선이 한 곳에서만 산출된다 (프레임 = 카운트)', () => {
  const c = makeDeveloping();
  const R = analyzeFull(c, { mult: 2.2 });
  assert.ok(R.developing, '진행 중 구조가 잡혀야 한다');
  assert.ok(R.frame, '프레임이 있어야 한다');
  const shown = R.frame.available ? R.frame.invalidation : R.frame.invalidation;
  assert.equal(shown, R.developing.invalidation,
    '트레이딩 프레임과 카운트의 무효화선이 같아야 한다');
});

test('3파 진행 중 무효화선은 2파 저점이다', () => {
  const c = makeDeveloping();
  const piv = detectPivots(c, 2.2);
  const dev = detectDeveloping(c, piv);
  if (dev && dev.currentWave === 3) {
    assert.equal(dev.invalidation, dev.points[2]);
    assert.equal(dev.invalidationBasis, '2파 저점');
    assert.notEqual(dev.invalidation, dev.invalidationBase,
      '카운트 무효화선과 구조 무효화선은 구분되어야 한다');
  }
});

test('손익비가 공개된 근거 세 값으로 재현된다', () => {
  const c = makeDeveloping();
  const R = analyzeFull(c, { mult: 2.2 });
  const F = R.frame;
  if (F && F.available) {
    const B = F.rrBasis;
    const rr = Math.abs(B.target - B.entry) / Math.abs(B.entry - B.stop);
    assert.ok(Math.abs(rr - F.riskReward) < 0.02,
      `표시 손익비 ${F.riskReward}가 근거값으로 재현되지 않음 (${rr.toFixed(2)})`);
    assert.equal(B.stop, F.invalidation, '손익비의 손절가는 무효화선과 같아야 한다');
  }
});

test('진입존을 지나면 시점 경과로 표시된다', () => {
  const c = makeDeveloping({ overshoot: 6 });
  const R = analyzeFull(c, { mult: 2.2 });
  const F = R.frame;
  if (F && F.available && F.price != null) {
    const zHi = Math.max(F.entryZone.from, F.entryZone.to);
    if (F.direction === 'long_candidate' && F.price > zHi) {
      assert.equal(F.entryStale, true, '진입존 위인데 경과 표시가 없다');
      // 존이 성립할 때만 비교값을 낸다. 성립하지 않으면 숫자 대신 사유를 밝힌다.
      if (F.zoneValid) assert.ok(F.riskRewardAtZone > 0, '유효한 존이면 비교 손익비를 제공해야 한다');
      else assert.ok(F.zoneNote && F.riskRewardAtZone === null, '존이 성립하지 않으면 사유를 밝혀야 한다');
    }
  }
});

test('거래량이 붙지 않으면 3파 검증에 실패한다', () => {
  const weak = makeDeveloping({ volMul: 0.6 });
  const strong = makeDeveloping({ volMul: 2.5 });
  for (const [c, expect] of [[weak, false], [strong, true]]) {
    const piv = detectPivots(c, 2.2);
    const dev = detectDeveloping(c, piv);
    if (!dev) continue;
    const v = developingVolume(c, dev);
    assert.ok(v, '거래량 산출이 되어야 한다');
    assert.equal(v.ok, expect, `거래량 검증 결과가 기대와 다름 (ratio ${v.ratio})`);
  }
});

test('게이지 점수와 적중 수가 같은 출처에서 나온다', () => {
  const c = makeDeveloping();
  const R = analyzeFull(c, { mult: 2.2 });
  const F = R.frame;
  if (F && F.confluence) {
    const sum = F.confluence.items.reduce((s, i) => s + (i.ok ? i.weight : 0), 0);
    assert.equal(sum, F.confluence.score, '항목 배점 합과 총점이 일치해야 한다');
    assert.equal(F.confluence.hits, F.confluence.items.filter(i => i.ok).length);
    assert.equal(F.confluenceScore, F.confluence.score);
  }
});

test('3파가 아닌 구간에서도 무효화선은 제공된다', () => {
  const c = makeDeveloping();
  const piv = detectPivots(c, 2.2);
  const dev = detectDeveloping(c, piv);
  if (dev) {
    const F = developingFrame({ ...dev, currentWave: 4 }, c);
    assert.ok(F.invalidation != null, '3파가 아니어도 무효화선은 보여야 한다');
  }
});

test('진입존이 무효화선 너머면 허수 손익비를 내지 않는다', () => {
  const c = [];
  let t = 0;
  const push = (p, v) => c.push({ t: t++, o: p, h: p * 1.002, l: p * 0.998, c: p, v });
  for (let i = 0; i < 40; i++) push(100 + Math.sin(i / 3) * 0.3, 100);
  for (let i = 0; i < 14; i++) push(100 + i * 0.9, 120);
  for (let i = 0; i < 4; i++) push(112.6 - i * 0.4, 90);   // 매우 얕은 2파
  const b = 112.6 - 3 * 0.4;
  for (let i = 0; i < 10; i++) push(b + i * 1.1, 200);
  const R = analyzeFull(c, { mult: 2.2 });
  const F = R.frame;
  if (F && F.available && F.zoneValid === false) {
    assert.equal(F.riskRewardAtZone, null, '성립 불가한 존에서 숫자를 내면 안 된다');
    assert.ok(F.zoneNote, '사유가 있어야 한다');
  }
});

test('표시 손익비는 항상 재현 가능하다 (여러 시나리오)', () => {
  for (const over of [0, 3, 6, 9]) {
    for (const vm of [0.5, 1.0, 2.0, 3.0]) {
      const c = makeDeveloping({ volMul: vm, overshoot: over });
      const R = analyzeFull(c, { mult: 2.2 });
      const F = R.frame;
      if (!F || !F.available) continue;
      const B = F.rrBasis;
      const rr = Math.abs(B.target - B.entry) / Math.abs(B.entry - B.stop);
      assert.ok(Math.abs(rr - F.riskReward) < 0.02,
        `재현 실패 over=${over} vol=${vm}: 표시 ${F.riskReward} vs 계산 ${rr.toFixed(2)}`);
      assert.equal(B.stop, F.invalidation);
      assert.equal(F.invalidation, R.developing.invalidation);
    }
  }
});

test('목표를 이미 지났으면 진입 자리로 제시하지 않는다', () => {
  const c = makeDeveloping({ volMul: 2.0, overshoot: 40 });   // 목표 위로 크게 오버슛
  const R = analyzeFull(c, { mult: 2.2 });
  const F = R.frame;
  if (F && F.available && F.targetReached) {
    assert.equal(F.viable, false, '목표 달성 후를 진입 가능으로 두면 안 된다');
    assert.match(F.verdict, /목표 1/);
  }
});
