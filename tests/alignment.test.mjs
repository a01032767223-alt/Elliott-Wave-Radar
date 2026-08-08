import test from 'node:test';
import assert from 'node:assert/strict';
import { timeframeSummary, alignmentReading } from '../engine.mjs';

/* 시각(t)을 실제 밀리초로 넣어 상·하위 시간봉의 포함 관계를 검증한다. */
function series({ barMs, bars, startT = 0, seed = 0 }) {
  const c = [];
  for (let i = 0; i < bars; i++) {
    const p = 100 + Math.sin((i + seed) / 9) * 6 + i * 0.05;
    c.push({ t: startT + i * barMs, o: p, h: p * 1.004, l: p * 0.996, c: p, v: 100 });
  }
  return c;
}

test('시간봉 요약이 구조 시작 시각을 함께 낸다', () => {
  const c = series({ barMs: 3600e3, bars: 220 });
  const s = timeframeSummary(c, { mult: 2.2 });
  if (s.ok) {
    assert.ok(Number.isFinite(s.startTime), '구조 시작 시각이 있어야 한다');
    assert.ok(Number.isFinite(s.waveStartTime), '현재 파동 시작 시각이 있어야 한다');
    assert.ok(s.waveStartTime >= s.startTime);
    assert.ok(s.endTime >= s.waveStartTime);
  }
});

test('시각만으로는 포함 관계를 확정하지 않는다', () => {
  const mk = (dir, waveStart, start) => ({
    tf: dir, order: 0,
    summary: { ok: true, dir: 'up', wave: 3, completed: 2, invalidation: 100,
      startTime: start, waveStartTime: waveStart, endTime: 9e9, label: '상승 3파' }
  });
  // 하위 구조가 상위 현재 파동보다 먼저 시작 → 포함 관계 성립 안 함
  const high = { ...mk(), tf: '일봉', order: 3 };
  high.summary.waveStartTime = 5000;
  high.summary.startTime = 1000;
  const low = { ...mk(), tf: '1시간봉', order: 1 };
  low.summary.startTime = 2000;          // 5000보다 이전
  low.summary.waveStartTime = 2500;

  const a = alignmentReading([high, low]);
  assert.equal(a.aligned, true, '방향은 일치해야 한다');
  // 2.2부터는 시각 비교만으로 정렬을 확정하지 않는다. 세부 파동 검증이 필요하다.
  assert.equal(a.verifiedAlignment, false, '세부 검증 없이 정렬로 확정하면 안 된다');
  assert.ok(a.nesting.some(n => n.afterStart === false), '시각 비교 결과는 그대로 남아야 한다');
});

test('시각 비교가 성립해도 캔들 없이는 정렬로 확정하지 않는다', () => {
  const high = { tf: '일봉', order: 3,
    summary: { ok: true, dir: 'up', wave: 3, completed: 2, invalidation: 100,
      startTime: 1000, waveStartTime: 5000, endTime: 9e9, label: '상승 3파' } };
  const low = { tf: '1시간봉', order: 1,
    summary: { ok: true, dir: 'up', wave: 3, completed: 2, invalidation: 100,
      startTime: 6000, waveStartTime: 7000, endTime: 9e9, label: '상승 3파' } };
  const a = alignmentReading([high, low]);
  assert.equal(a.nesting[0].afterStart, true, '시각상으로는 상위 파동 이후에 시작');
  assert.equal(a.verifiedAlignment, false, '세부 파동 검증 자료가 없으면 확정 불가');
  assert.match(a.headline, /미확인/);
});

test('방향이 어긋나면 기존 되돌림 해석을 유지한다', () => {
  const high = { tf: '일봉', order: 3,
    summary: { ok: true, dir: 'down', wave: 3, completed: 2, invalidation: 120,
      startTime: 1000, waveStartTime: 5000, endTime: 9e9, label: '하락 3파' } };
  const low = { tf: '4시간봉', order: 2,
    summary: { ok: true, dir: 'up', wave: 2, completed: 1, invalidation: 90,
      startTime: 6000, waveStartTime: 7000, endTime: 9e9, label: '상승 2파' } };
  const a = alignmentReading([high, low]);
  assert.equal(a.aligned, false);
  assert.equal(a.verifiedAlignment, false);
  assert.ok(a.watch.length >= 1, '방향 불일치 시 지켜볼 항목을 제시해야 한다');
});
