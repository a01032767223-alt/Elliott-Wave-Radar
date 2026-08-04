import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  atr, detectPivots, enumerateImpulses, validateImpulse, scoreImpulse, analyzeImpulses
} from '../engine.mjs';

/* 헬퍼: 지정 종가 배열을 캔들로. 고저는 종가 주변으로 살짝 벌린다. */
function candlesFrom(closes, wick = 0.2) {
  return closes.map((c, i) => ({
    t: i * 3600_000,
    o: i === 0 ? c : closes[i - 1],
    h: c + wick,
    l: c - wick,
    c,
    v: 100
  }));
}

/* 지정 피벗 가격을 그대로 통과시키는 합성 피벗 배열 */
function pv(seq) {
  // seq: [{p, type}]  → {index, price, type}
  return seq.map((s, i) => ({ index: i, price: s.p, type: s.type }));
}

test('atr: 상수 시계열이면 변동폭 기반 양수', () => {
  const c = candlesFrom([100, 100, 100, 100, 100], 1);
  assert.ok(atr(c, 3) > 0);
});

test('atr: 캔들 부족 시 0', () => {
  assert.equal(atr([{ t: 0, o: 1, h: 1, l: 1, c: 1, v: 0 }]), 0);
});

test('detectPivots: 뚜렷한 톱니에서 고저 교대 피벗 추출', () => {
  // 100 → 130 → 105 → 160 → 120 → 180 (상승 충격파 모양)
  const closes = [];
  const legs = [[100, 130], [130, 105], [105, 160], [160, 120], [120, 180]];
  for (const [a, b] of legs) {
    const step = (b - a) / 10;
    for (let k = 1; k <= 10; k++) closes.push(a + step * k);
  }
  const p = detectPivots(candlesFrom(closes, 0.5), 2);
  // 최소한 시작 저점 + 몇 개의 교대 피벗
  assert.ok(p.length >= 4, `피벗 수 부족: ${p.length}`);
  for (let i = 1; i < p.length; i++) {
    assert.notEqual(p[i].type, p[i - 1].type, '고저가 교대하지 않음');
  }
});

test('detectPivots: 확정 피벗은 캔들 추가에도 불변 (미래 데이터 미참조)', () => {
  const base = [];
  for (const [a, b] of [[100, 130], [130, 105], [105, 160]]) {
    const step = (b - a) / 8;
    for (let k = 1; k <= 8; k++) base.push(a + step * k);
  }
  const p1 = detectPivots(candlesFrom(base, 0.5), 2).filter(p => !p.tentative);
  const extended = base.concat([158, 140, 150, 170, 165, 190]);
  const p2 = detectPivots(candlesFrom(extended, 0.5), 2).filter(p => !p.tentative);
  // p1에서 확정된 피벗들은 p2 앞부분에 동일하게 존재 (잠정 피벗 제외)
  for (let i = 0; i < p1.length; i++) {
    assert.equal(p2[i].index, p1[i].index);
    assert.equal(p2[i].type, p1[i].type);
  }
});

test('enumerateImpulses: 이상적 상승 충격파 후보 1개 생성', () => {
  const pivots = pv([
    { p: 100, type: 'L' }, // 0 시작
    { p: 130, type: 'H' }, // 1파
    { p: 112, type: 'L' }, // 2파 되돌림
    { p: 175, type: 'H' }, // 3파
    { p: 150, type: 'L' }, // 4파
    { p: 200, type: 'H' }  // 5파
  ]);
  const c = enumerateImpulses(pivots, 'up');
  assert.equal(c.length, 1);
  const w = c[0].waves;
  assert.equal(w.w1, 30);
  assert.equal(w.w2, 18);
  assert.equal(w.w3, 63);
});

test('validateImpulse: 이상적 충격파는 통과', () => {
  const pivots = pv([
    { p: 100, type: 'L' }, { p: 130, type: 'H' }, { p: 112, type: 'L' },
    { p: 175, type: 'H' }, { p: 150, type: 'L' }, { p: 200, type: 'H' }
  ]);
  const [c] = enumerateImpulses(pivots, 'up');
  assert.equal(validateImpulse(c).valid, true);
});

test('규칙1 위반: 2파가 1파 시작점 아래로 (100% 초과 되돌림)', () => {
  const pivots = pv([
    { p: 100, type: 'L' }, { p: 130, type: 'H' }, { p: 95, type: 'L' }, // 2파가 100 밑
    { p: 175, type: 'H' }, { p: 150, type: 'L' }, { p: 200, type: 'H' }
  ]);
  const [c] = enumerateImpulses(pivots, 'up');
  const v = validateImpulse(c);
  assert.equal(v.valid, false);
  assert.ok(v.violations.includes('rule1_wave2_over_100'));
});

test('규칙2 위반: 3파가 1·3·5 중 최단', () => {
  const pivots = pv([
    { p: 100, type: 'L' }, { p: 150, type: 'H' }, // w1=50
    { p: 130, type: 'L' }, { p: 140, type: 'H' }, // w3=10 (최단)
    { p: 135, type: 'L' }, { p: 175, type: 'H' }  // w5=40
  ]);
  const [c] = enumerateImpulses(pivots, 'up');
  const v = validateImpulse(c);
  assert.equal(v.valid, false);
  assert.ok(v.violations.includes('rule2_wave3_shortest'));
});

test('규칙3 위반: 4파가 1파 고점 영역과 겹침', () => {
  const pivots = pv([
    { p: 100, type: 'L' }, { p: 140, type: 'H' }, // 1파 고점 140
    { p: 120, type: 'L' }, { p: 175, type: 'H' },
    { p: 135, type: 'L' }, // 4파 저점 135 < 140 → 겹침
    { p: 200, type: 'H' }
  ]);
  const [c] = enumerateImpulses(pivots, 'up');
  const v = validateImpulse(c);
  assert.equal(v.valid, false);
  assert.ok(v.violations.includes('rule3_wave4_overlap'));
});

test('하락 충격파도 동일 규칙으로 검증', () => {
  // 하락: H,L,H,L,H,L / 아래로 진행
  const pivots = pv([
    { p: 200, type: 'H' }, { p: 170, type: 'L' }, // 1파 하락 30
    { p: 188, type: 'H' }, { p: 125, type: 'L' }, // 3파 하락 63
    { p: 150, type: 'H' }, { p: 100, type: 'L' }  // 5파 하락 50
  ]);
  const [c] = enumerateImpulses(pivots, 'down');
  assert.ok(c, '하락 후보 생성 실패');
  assert.equal(validateImpulse(c).valid, true);
});

test('scoreImpulse: 3파 최장 + 정상 되돌림이면 고득점', () => {
  const pivots = pv([
    { p: 100, type: 'L' }, { p: 130, type: 'H' }, { p: 112, type: 'L' },
    { p: 175, type: 'H' }, { p: 150, type: 'L' }, { p: 200, type: 'H' }
  ]);
  const [c] = enumerateImpulses(pivots, 'up');
  assert.ok(scoreImpulse(c) >= 80, `점수 낮음: ${scoreImpulse(c)}`);
});

test('analyzeImpulses: 규칙 위반 후보는 결과에서 제외', () => {
  // 규칙2 위반 형태만 만들어지는 피벗열을 캔들로 재현하긴 어려우므로
  // 합성 피벗을 직접 검증하는 대신, 통합 함수가 유효 후보만 반환하는지 확인
  const closes = [];
  for (const [a, b] of [[100, 130], [130, 112], [112, 175], [175, 150], [150, 200]]) {
    const step = (b - a) / 12;
    for (let k = 1; k <= 12; k++) closes.push(a + step * k);
  }
  const res = analyzeImpulses(candlesFrom(closes, 0.4), { mult: 2 });
  for (const r of res) {
    assert.equal(validateImpulse({ dir: r.dir, points: r.points, waves: r.waves }).valid, true);
    assert.ok(r.score >= 0 && r.score <= 100);
  }
});

test('경계값: 캔들 부족 시 빈 결과', () => {
  assert.deepEqual(detectPivots(candlesFrom([100, 101]), 2), []);
  assert.deepEqual(analyzeImpulses(candlesFrom([100, 101])), []);
});

test('경계값: 완전 평탄 구간이면 피벗 없음', () => {
  const flat = candlesFrom(new Array(30).fill(100), 0);
  assert.deepEqual(detectPivots(flat, 2), []);
});
