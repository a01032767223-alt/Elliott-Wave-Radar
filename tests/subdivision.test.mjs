import test from 'node:test';
import assert from 'node:assert/strict';
import {
  subdivisionExpectation, verifySubdivision, timeframeSummary, alignmentReading
} from '../engine.mjs';

const HOUR = 3600e3;

/* 지정한 꺾임점들을 따라 캔들을 만든다. legs = [{bars, to}] */
function build(legs, { barMs = HOUR, startT = 0, start = 100, v = 100 } = {}) {
  const c = [];
  let p = start, t = startT;
  const push = (x) => {
    c.push({ t, o: x, h: x * 1.003, l: x * 0.997, c: x, v });
    t += barMs;
  };
  push(p);
  for (const lg of legs) {
    const step = (lg.to - p) / lg.bars;
    for (let i = 0; i < lg.bars; i++) { p += step; push(p); }
  }
  return c;
}

test('추진 파동과 조정 파동의 기대 세부 구조가 다르다', () => {
  const m = subdivisionExpectation('up', 3);
  assert.equal(m.kind, 'impulse');
  assert.equal(m.dir, 'up');
  assert.equal(m.legs, 5);

  const r = subdivisionExpectation('up', 2);
  assert.equal(r.kind, 'correction');
  assert.equal(r.dir, 'down', '2파는 상위 방향의 반대여야 한다');
  assert.equal(r.legs, 3);

  assert.equal(subdivisionExpectation('up', 6), null, '완성 구간은 대상이 아니다');
});

test('상위 파동 구간에 하위 봉이 부족하면 확인 불가로 낸다', () => {
  const parent = { ok: true, dir: 'up', wave: 3, waveStartTime: 1000 * HOUR };
  const child = build([{ bars: 5, to: 110 }], { startT: 1000 * HOUR });
  const v = verifySubdivision(parent, child);
  assert.equal(v.status, 'insufficient');
  assert.equal(v.ok, null, '판단 불가는 참·거짓 어느 쪽도 아니어야 한다');
});

test('상위 3파 안에서 같은 방향 세부 구조가 나오면 일치로 판정한다', () => {
  const T = 500 * HOUR;
  // 상위 상승 3파 구간을 하위에서 1-2-3-4-5로 전개
  const child = build([
    { bars: 10, to: 118 }, { bars: 6, to: 111 },
    { bars: 14, to: 134 }, { bars: 6, to: 126 },
    { bars: 10, to: 145 }
  ], { startT: T, start: 100 });
  const parent = { ok: true, dir: 'up', wave: 3, waveStartTime: T };
  const v = verifySubdivision(parent, child);
  assert.ok(['match', 'partial'].includes(v.status), `기대와 다름: ${v.status} / ${v.detail}`);
  assert.equal(v.expected.dir, 'up');
});

test('세부 구조가 반대 방향이면 상충으로 판정한다', () => {
  const T = 500 * HOUR;
  const child = build([
    { bars: 10, to: 88 }, { bars: 6, to: 94 },
    { bars: 14, to: 74 }, { bars: 6, to: 80 },
    { bars: 10, to: 64 }
  ], { startT: T, start: 100 });
  const parent = { ok: true, dir: 'up', wave: 3, waveStartTime: T };
  const v = verifySubdivision(parent, child);
  assert.equal(v.status, 'conflict');
  assert.equal(v.ok, false);
  assert.match(v.detail, /상위 카운트/);
});

test('방향만 같고 세부 구조가 어긋나면 정렬로 확정하지 않는다', () => {
  const T = 500 * HOUR;
  const higher = {
    tf: '일봉', order: 3,
    summary: { ok: true, dir: 'up', wave: 3, completed: 2, invalidation: 90,
      startTime: 100 * HOUR, waveStartTime: T, endTime: 9e15, label: '상승 3파' }
  };
  // 방향은 up이지만 세부 구조는 하락으로 전개 → 상충
  const badChild = build([
    { bars: 10, to: 88 }, { bars: 6, to: 94 }, { bars: 14, to: 74 }
  ], { startT: T, start: 100 });
  const lower = {
    tf: '4시간봉', order: 2, candles: badChild,
    summary: { ok: true, dir: 'up', wave: 3, completed: 2, invalidation: 90,
      startTime: T, waveStartTime: T, endTime: 9e15, label: '상승 3파' }
  };
  const a = alignmentReading([higher, lower]);
  assert.equal(a.aligned, true, '요약 방향은 일치');
  assert.equal(a.verifiedAlignment, false, '세부 구조가 어긋나면 정렬 확정 불가');
  assert.equal(a.anyConflict, true);
  assert.match(a.headline, /어긋/);
});

test('캔들이 없으면 정렬을 확정하지 않는다', () => {
  const mk = (tf, order) => ({ tf, order,
    summary: { ok: true, dir: 'up', wave: 3, completed: 2, invalidation: 90,
      startTime: 1000, waveStartTime: 5000, endTime: 9e9, label: '상승 3파' } });
  const a = alignmentReading([mk('일봉', 3), mk('4시간봉', 2)]);
  assert.equal(a.aligned, true);
  assert.equal(a.verifiedAlignment, false, '검증 자료 없이 정렬로 부르면 안 된다');
  assert.ok(a.nesting.every(n => n.status === 'no_data'));
});

test('시간봉 요약이 세부 검증에 필요한 값을 갖춘다', () => {
  const c = build(Array.from({ length: 12 }, (_, i) =>
    ({ bars: 8, to: 100 + (i % 2 ? -4 : 9) * (i + 1) / 2 })), { startT: 0 });
  const s = timeframeSummary(c, { mult: 2.2 });
  if (s.ok) {
    assert.ok(Number.isFinite(s.waveStartTime));
    assert.ok(['up', 'down'].includes(s.dir));
  }
});

test('진행 중 3파와 A-B-C는 4파 전까지 상충으로 단정하지 않는다', () => {
  const T = 500 * HOUR;
  // 상위 상승 2파(되돌림) 안에서 하락 3다리만 나온 상태
  const child = build([
    { bars: 14, to: 88 }, { bars: 8, to: 94 }, { bars: 18, to: 78 }
  ], { startT: T, start: 100 });
  const parent = { ok: true, dir: 'up', wave: 2, waveStartTime: T };
  const v = verifySubdivision(parent, child);
  assert.equal(v.status, 'ambiguous', `과잉 경고: ${v.status}`);
  assert.equal(v.ok, null, '판단 보류는 반증이 아니다');
  assert.match(v.detail, /구분되지 않습니다/);
});

test('되돌림 안에서 5파가 전개되면 상충으로 판정한다', () => {
  const T = 500 * HOUR;
  const child = build([
    { bars: 12, to: 88 }, { bars: 7, to: 93 }, { bars: 16, to: 74 },
    { bars: 7, to: 79 }, { bars: 12, to: 66 }
  ], { startT: T, start: 100 });
  const parent = { ok: true, dir: 'up', wave: 2, waveStartTime: T };
  const v = verifySubdivision(parent, child);
  assert.equal(v.status, 'conflict');
  assert.equal(v.ok, false);
  assert.match(v.detail, /다섯 파동/);
});
