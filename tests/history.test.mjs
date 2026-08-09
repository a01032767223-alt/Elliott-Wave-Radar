import test from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeFull, snapshotState, diffSnapshots, classifyChange,
  isNotableChange, describeSnapshot, stabilityReading
} from '../engine.mjs';

const H = 3600e3;
function build(legs, { start = 100, startT = 0, v = 100 } = {}) {
  const c = []; let p = start, t = startT;
  const push = (x, vol) => { c.push({ t, o: x, h: x * 1.004, l: x * 0.996, c: x, v: vol }); t += H; };
  push(p, v);
  for (const lg of legs) {
    const st = (lg.to - p) / lg.bars;
    for (let i = 0; i < lg.bars; i++) { p += st; push(p, lg.v ?? v); }
  }
  return c;
}

const snapAt = (c, n) => {
  const cut = c.slice(0, n);
  const R = analyzeFull(cut, { mult: 2.2 });
  return snapshotState(R, cut, { sym: 'TEST', tf: '4h', mult: 2.2 });
};

test('판정이 같으면 변화로 기록하지 않는다', () => {
  const c = build([{ bars: 40, to: 100 }, { bars: 20, to: 130 }, { bars: 12, to: 118 }, { bars: 16, to: 150 }]);
  const a = snapAt(c, 80), b = snapAt(c, 80);
  assert.equal(diffSnapshots(a, b), null, '같은 판정에 변화 기록이 생기면 이력이 부풀어 쓸모없어진다');
});

test('무효화선 이탈은 A로 분류되고 신뢰할 수 있는 변화로 표시된다', () => {
  const prev = { dir: 'up', wave: 3, kind: 'impulse', invalidation: 100,
    price: 110, lastBarT: 1000, pivotCount: 6, mult: 2.2, scoreGap: 40 };
  const curr = { dir: 'down', wave: 1, kind: 'impulse', invalidation: 95,
    price: 96, lastBarT: 2000, pivotCount: 6, mult: 2.2, scoreGap: 40 };
  const ch = classifyChange(prev, curr);
  assert.equal(ch.code, 'A');
  assert.equal(ch.trustworthy, true);
  assert.equal(ch.severity, 'high');
});

test('파동 번호만 하나 진행하면 B로 분류된다', () => {
  const base = { dir: 'up', kind: 'impulse', invalidation: 100, price: 130,
    lastBarT: 1000, pivotCount: 6, mult: 2.2, scoreGap: 40 };
  const ch = classifyChange({ ...base, wave: 3 }, { ...base, wave: 4, lastBarT: 2000 });
  assert.equal(ch.code, 'B');
  assert.equal(ch.severity, 'medium');
});

test('감도가 바뀌어 카운트가 달라지면 C로 분류하고 앱 사정임을 밝힌다', () => {
  const prev = { dir: 'up', wave: 3, kind: 'impulse', invalidation: 100,
    price: 130, lastBarT: 1000, pivotCount: 6, mult: 2.2, scoreGap: 40 };
  const curr = { dir: 'up', wave: 1, kind: 'impulse', invalidation: 120,
    price: 130, lastBarT: 1000, pivotCount: 9, mult: 1.2, scoreGap: 40 };
  const ch = classifyChange(prev, curr);
  assert.equal(ch.code, 'C');
  assert.equal(ch.trustworthy, false, '세는 방식이 바뀐 것은 신뢰 가능한 변화가 아니다');
  assert.match(ch.text, /시장이 변한 것이 아니라/);
});

test('점수 차가 좁을 때 방향이 뒤집히면 E로 분류된다', () => {
  const prev = { dir: 'up', wave: 3, kind: 'impulse', invalidation: 100,
    price: 130, lastBarT: 1000, pivotCount: 6, mult: 2.2, scoreGap: 8 };
  const curr = { dir: 'down', wave: 3, kind: 'impulse', invalidation: 140,
    price: 130, lastBarT: 1000, pivotCount: 6, mult: 2.2, scoreGap: 5 };
  const ch = classifyChange(prev, curr);
  assert.equal(ch.code, 'E');
  assert.match(ch.text, /8점/);
});

test('설명할 수 없으면 원인 미상으로 남기고 지어내지 않는다', () => {
  const prev = { dir: 'up', wave: 3, kind: 'impulse', invalidation: 100,
    price: 130, lastBarT: 1000, pivotCount: 6, mult: 2.2, scoreGap: 40 };
  const curr = { dir: 'up', wave: 1, kind: 'correction', invalidation: 125,
    price: 130, lastBarT: 1000, pivotCount: 6, mult: 2.2, scoreGap: 40 };
  const ch = classifyChange(prev, curr);
  assert.equal(ch.code, 'F');
  assert.equal(ch.trustworthy, false);
  assert.match(ch.text, /지어내기보다/);
});

test('배너 대상은 방향·구조 유형·파동 번호 변경이다', () => {
  const b = { dir: 'up', wave: 3, kind: 'impulse', leg: null };
  assert.equal(isNotableChange(b, { ...b, wave: 4 }), true, '파동 번호 변경도 알린다');
  assert.equal(isNotableChange(b, { ...b, dir: 'down' }), true);
  assert.equal(isNotableChange(b, { ...b, kind: 'correction' }), true);
  assert.equal(isNotableChange(b, { ...b }), false);
  // 목표가나 진입존만 달라진 경우는 배너 대상이 아니다
  assert.equal(isNotableChange(b, { ...b, target1: 999 }), false);
});

test('실제 캔들을 늘려가며 만든 이력이 원인별로 분류된다', () => {
  const c = build([
    { bars: 40, to: 100 }, { bars: 20, to: 130, v: 140 },
    { bars: 12, to: 118 }, { bars: 24, to: 165, v: 200 },
    { bars: 14, to: 148 }, { bars: 18, to: 180 }
  ]);
  const hist = [];
  for (let n = 60; n <= c.length; n += 4) {
    const s = snapAt(c, n);
    if (!s) continue;
    const prev = hist[hist.length - 1];
    if (!prev || diffSnapshots(prev, s)) hist.push(s);
  }
  assert.ok(hist.length >= 2, '변화가 한 번은 잡혀야 한다');
  for (let i = 1; i < hist.length; i++) {
    const d = diffSnapshots(hist[i - 1], hist[i]);
    if (!d) continue;
    assert.ok('ABCDEFG'.includes(d.cause.code), `분류되지 않은 원인: ${d.cause.code}`);
    assert.ok(d.cause.text.length > 10, '설명이 비어 있으면 안 된다');
    assert.ok(typeof d.cause.trustworthy === 'boolean');
    assert.ok(d.from && d.to);
  }
});

test('방향이 자주 바뀌면 불안정으로 알린다', () => {
  const mk = (dir) => ({ dir, wave: 3 });
  const flappy = ['up', 'down', 'up', 'down', 'up', 'down'].map(mk);
  const steady = ['up', 'up', 'up', 'up', 'up', 'up'].map(mk);
  assert.equal(stabilityReading(flappy).level, 'unstable');
  assert.equal(stabilityReading(steady).level, 'stable');
  assert.equal(stabilityReading([]).level, 'unknown');
  assert.match(stabilityReading(flappy).text, /상위 시간봉/);
});

test('스냅샷 설명이 조정과 충격파를 구분한다', () => {
  assert.equal(describeSnapshot({ dir: 'up', wave: 3, kind: 'impulse' }), '상승 3파');
  assert.equal(describeSnapshot({ dir: 'down', leg: 2, kind: 'correction' }), '하락 조정 2파');
  assert.equal(describeSnapshot({ dir: null }), '구조 미형성');
});

test('구조 최초 형성은 원인 미상이 아니라 별도로 분류한다', () => {
  const none = { dir: null, wave: null, kind: null, leg: null, price: 100,
    lastBarT: 1000, invalidation: null, mult: null, pivotCount: 3, scoreGap: null };
  const born = { dir: 'up', wave: 3, kind: 'impulse', leg: null, price: 110,
    lastBarT: 2000, invalidation: 100, mult: 2.2, pivotCount: 6, scoreGap: 40 };
  const a = classifyChange(none, born);
  assert.equal(a.code, 'G');
  assert.equal(a.trustworthy, true, '처음 그려진 것을 설명 불가로 두면 안 된다');

  const gone = classifyChange(born, { ...none, lastBarT: 3000 });
  assert.equal(gone.code, 'G');
  assert.match(gone.text, /기다리는 편/);
});
