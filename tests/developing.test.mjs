import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { distURL } from './_dist.mjs';
import { detectDeveloping, developingFrame, detectPivots, analyzeFull, interpret } from '../engine.mjs';

/* 암호화폐와 유사한 시계열 */
function synth(seed, n = 300) {
  let s = seed >>> 0;
  const rnd = () => (s = (s * 1664525 + 1013904223) >>> 0) / 4294967296;
  const out = []; let p = 60000, vol = 1, t = 0;
  const trend = (rnd() - 0.45) * 0.0016;
  for (let i = 0; i < n; i++) {
    vol = vol * 0.94 + (0.6 + rnd() * 1.4) * 0.06;
    p *= 1 + trend + Math.sin(i / 26) * 0.004 + Math.sin(i / 9) * 0.0016 + (rnd() - 0.5) * 0.02 * vol;
    const o = out.length ? out[out.length - 1].c : p, c = +p.toFixed(2);
    const w = Math.abs(c - o) + p * 0.002 * vol;
    out.push({ t: t += 1, o, c, h: Math.max(o, c) + rnd() * w, l: Math.min(o, c) - rnd() * w, v: 100 + rnd() * 400 * vol });
  }
  return out;
}
const pv = seq => seq.map((x, i) => ({ index: x.i, price: x.p, type: x.t, tentative: !!x.tent }));

/* ---------- 진행 중 구조 검출 ---------- */

test('실시간 끝단에서 진행 중 구조를 대부분 찾아낸다', () => {
  let ok = 0;
  for (let seed = 1; seed <= 60; seed++) {
    const c = synth(seed);
    if (detectDeveloping(c, detectPivots(c, 2.2))) ok++;
  }
  assert.ok(ok >= 45, `검출률이 낮음: ${ok}/60`);
});

test('진행 중 구조는 항상 마지막 피벗에 붙어 있다', () => {
  for (let seed = 1; seed <= 20; seed++) {
    const c = synth(seed);
    const p = detectPivots(c, 2.2);
    const d = detectDeveloping(c, p);
    if (!d) continue;
    assert.equal(d.pivots[d.pivots.length - 1].index, p[p.length - 1].index,
      '과거 구조를 진행 중으로 잘못 보고함');
  }
});

test('형성 중인 마지막 다리는 짧아도 인정한다', () => {
  // 잠정 피벗이 직전 피벗 바로 다음 봉인 전형적 상황
  const p = pv([
    { i: 10, p: 100, t: 'L' }, { i: 40, p: 140, t: 'H' },
    { i: 70, p: 120, t: 'L' }, { i: 71, p: 124, t: 'H', tent: true }
  ]);
  const d = detectDeveloping(synth(1), p);
  assert.ok(d, '형성 중 다리가 짧다는 이유로 탈락함');
  assert.equal(d.inProgress, true);
});

test('잠정 피벗으로 끝나면 경과 봉 수는 0으로 본다', () => {
  const p = pv([
    { i: 10, p: 100, t: 'L' }, { i: 40, p: 140, t: 'H' },
    { i: 70, p: 120, t: 'L' }, { i: 71, p: 124, t: 'H', tent: true }
  ]);
  const d = detectDeveloping(synth(1), p);
  assert.equal(d.barsSince, 0);
});

test('2파가 1파 시작점을 넘으면 진행 중 구조로 인정하지 않는다', () => {
  const p = pv([
    { i: 10, p: 100, t: 'L' }, { i: 40, p: 140, t: 'H' },
    { i: 70, p: 95, t: 'L', tent: true }   // 시작점 100 아래
  ]);
  const d = detectDeveloping(synth(1), p);
  if (d) assert.notEqual(d.dir, 'up', '규칙1 위반 구조가 상승으로 인정됨');
});

test('4파가 1파와 겹치면 진행 중 구조로 인정하지 않는다', () => {
  const p = pv([
    { i: 10, p: 100, t: 'L' }, { i: 30, p: 140, t: 'H' },
    { i: 45, p: 120, t: 'L' }, { i: 60, p: 180, t: 'H' },
    { i: 75, p: 135, t: 'L', tent: true }  // 1파 고점 140 아래 → 겹침
  ]);
  const d = detectDeveloping(synth(1), p);
  if (d && d.dir === 'up') {
    assert.ok(d.pivots.length < 5, '규칙3 위반 구조가 통과됨');
  }
});

test('확인된 파동 수와 현재 파동 번호가 정합적이다', () => {
  for (let seed = 1; seed <= 30; seed++) {
    const c = synth(seed);
    const d = detectDeveloping(c, detectPivots(c, 2.2));
    if (!d) continue;
    assert.ok(d.completed >= 1, '확인된 파동이 없음');
    assert.equal(d.currentWave, d.completed + 1, '파동 번호 불일치');
    assert.ok(d.currentWave >= 2 && d.currentWave <= 6);
  }
});

test('진행 중 구조는 안내 문구를 갖는다', () => {
  const c = synth(3);
  const d = detectDeveloping(c, detectPivots(c, 2.2));
  assert.ok(d.note && d.note.length > 5);
});

/* ---------- 진행 중 구조 기반 프레임 ---------- */

test('3파 전개 초입에서만 진입 프레임을 산출한다', () => {
  const base = { dir: 'up', points: [100, 140, 120], invalidation: 100 };
  assert.equal(developingFrame({ ...base, currentWave: 3 }).available, true);
  assert.equal(developingFrame({ ...base, currentWave: 2 }).available, false);
  assert.equal(developingFrame({ ...base, currentWave: 4 }).available, false);
  assert.equal(developingFrame({ ...base, currentWave: 5 }).available, false);
});

test('이미 지난 자리는 그 이유를 밝힌다', () => {
  const f = developingFrame({ dir: 'up', points: [100, 140, 120], currentWave: 5 });
  assert.match(f.reason, /지났습니다/);
});

test('진행 중 프레임도 무효화선과 손익비를 낸다', () => {
  const f = developingFrame({ dir: 'up', points: [100, 200, 150], currentWave: 3 });
  assert.equal(f.invalidation, 100);
  assert.ok(Math.abs(f.target1 - 311.8) < 0.2, `목표 계산 오류: ${f.target1}`);
  assert.ok(f.riskReward > 0);
  assert.match(f.disclaimer, /매매 지시가 아닙니다/);
});

test('진행 중 프레임은 매매 지시가 아닌 관찰 표현을 쓴다', () => {
  const f = developingFrame({ dir: 'up', points: [100, 200, 150], currentWave: 3 });
  assert.equal(/매수|매도|사세요|파세요/.test(f.verdict), false);
});

/* ---------- 해석 통합 ---------- */

test('진행 중 구조가 있으면 그것을 현재 상황으로 설명한다', () => {
  let live = 0;
  for (let seed = 1; seed <= 60; seed++) {
    const c = synth(seed);
    const I = interpret(c, analyzeFull(c, { mult: 2.2 }));
    if (/전개 중|완성/.test(I.stageLabel)) live++;
  }
  assert.ok(live >= 45, `현재 상황을 설명하지 못하는 경우가 많음: ${live}/60`);
});

test('진행 중 파동 번호가 잠정적임을 알린다', () => {
  const c = synth(3);
  const I = interpret(c, analyzeFull(c, { mult: 2.2 }));
  if (/전개 중/.test(I.stageLabel)) {
    assert.ok(I.caution.some(t => t.includes('잠정')), '잠정성 안내 누락');
  }
});

test('진행 중 구조 설명에도 무효화선 안내가 포함된다', () => {
  const c = synth(3);
  const r = analyzeFull(c, { mult: 2.2 });
  const I = interpret(c, r);
  if (/전개 중/.test(I.stageLabel)) {
    assert.ok(I.watch.some(t => t.includes('무효화선')), '무효화선 안내 누락');
  }
});

test('과거 구조로 진입 프레임을 만들지 않는다', () => {
  for (let seed = 1; seed <= 40; seed++) {
    const c = synth(seed);
    const r = analyzeFull(c, { mult: 2.2 });
    if (!r.frame?.available) continue;
    // 프레임이 나왔다면 완성 카운트가 현재형이거나 진행 중 구조 기반이어야 한다
    const ok = r.frame.fromDeveloping || (r.primary?.status?.isCurrent && !r.primary.status.invalidated);
    assert.ok(ok, `시드 ${seed}: 지나간 구조로 프레임이 산출됨`);
  }
});

/* ---------- 차트와 설명의 일치 ---------- */

const html = readFileSync(distURL('index.html'), 'utf8');

test('차트가 설명 대상과 같은 구조를 그린다', () => {
  const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
  // drawPrice가 developing을 우선 선택하는 로직을 갖는지
  assert.match(script, /const devLive\s*=/, '진행 중 구조 선택 로직 없음');
  assert.match(script, /const wave\s*=\s*\(state\.view==='primary'&&devLive\)\?dev:cnt/,
    '차트가 진행 중 구조를 우선하지 않음');
});

test('진행 중 구조에도 0-5 라벨을 쓴다', () => {
  assert.ok(html.includes("isDev ? ['0','1','2','3','4','5']"), '진행 중 라벨 규칙 누락');
});

/* ---------- 진입존이 살아있는 자리인지 (초보자 보호의 핵심) ---------- */

test('산출된 진입존은 이미 지나간 자리가 아니다', () => {
  let checked = 0;
  for (let seed = 1; seed <= 60; seed++) {
    const c = synth(seed);
    const r = analyzeFull(c, { mult: 2.2 });
    const f = r.frame;
    if (!f?.available) continue;
    checked++;
    const now = c[c.length - 1].c;
    const lo = Math.min(f.entryZone.from, f.entryZone.to);
    const hi = Math.max(f.entryZone.from, f.entryZone.to);
    // 진입존에서 목표 방향으로 크게 벗어나 있으면 이미 지나간 자리다
    const passed = f.direction === 'long_candidate'
      ? now > hi * 1.12
      : now < lo * 0.88;
    assert.equal(passed, false,
      `시드 ${seed}: 현재가 ${now.toFixed(0)}가 진입존 ${lo.toFixed(0)}~${hi.toFixed(0)}를 이미 크게 지남`);
  }
  assert.ok(checked > 0, '검사할 프레임이 하나도 없음');
});

test('모든 진입 프레임은 진행 중 구조에서 나온다', () => {
  for (let seed = 1; seed <= 60; seed++) {
    const c = synth(seed);
    const f = analyzeFull(c, { mult: 2.2 }).frame;
    if (f?.available) assert.equal(f.fromDeveloping, true,
      `시드 ${seed}: 완성 구조에서 진입 프레임이 나옴`);
  }
});

test('진입 프레임의 무효화선은 현재가 반대편에 있다', () => {
  for (let seed = 1; seed <= 60; seed++) {
    const c = synth(seed);
    const f = analyzeFull(c, { mult: 2.2 }).frame;
    if (!f?.available) continue;
    const now = c[c.length - 1].c;
    if (f.direction === 'long_candidate') {
      assert.ok(f.invalidation < now, `시드 ${seed}: 상승인데 무효화선이 현재가 위`);
      assert.ok(f.target1 > now, `시드 ${seed}: 목표가 현재가 아래`);
    } else {
      assert.ok(f.invalidation > now, `시드 ${seed}: 하락인데 무효화선이 현재가 아래`);
      assert.ok(f.target1 < now, `시드 ${seed}: 목표가 현재가 위`);
    }
  }
});
