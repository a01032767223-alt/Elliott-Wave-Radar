import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { distURL } from './_dist.mjs';
import { detectPrevious, detectPivots, analyzeFull, interpret, validateImpulse, classifyCorrection } from '../engine.mjs';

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

test('직전 완료 구조를 상당수 찾아낸다', () => {
  let ok = 0;
  for (let seed = 1; seed <= 60; seed++) {
    if (analyzeFull(synth(seed), { mult: 2.2 }).previous) ok++;
  }
  assert.ok(ok >= 25, `검출률이 너무 낮음: ${ok}/60`);
});

test('직전 구조의 끝은 현재 구조의 시작과 정확히 맞물린다', () => {
  for (let seed = 1; seed <= 60; seed++) {
    const c = synth(seed);
    const r = analyzeFull(c, { mult: 2.2 });
    if (!r.previous || !r.developing) continue;
    const prevEnd = r.previous.pivots[r.previous.pivots.length - 1].index;
    const devStart = r.developing.pivots[0].index;
    assert.equal(prevEnd, devStart,
      `시드 ${seed}: 직전 끝(${prevEnd})과 현재 시작(${devStart})이 어긋남`);
  }
});

test('직전 구조는 현재 구조와 시간적으로 겹치지 않는다', () => {
  for (let seed = 1; seed <= 60; seed++) {
    const c = synth(seed);
    const r = analyzeFull(c, { mult: 2.2 });
    if (!r.previous || !r.developing) continue;
    const prevPivots = r.previous.pivots.map(p => p.index);
    const devPivots = r.developing.pivots.map(p => p.index);
    // 접점(시작=끝) 하나만 공유해야 한다
    const shared = prevPivots.filter(i => devPivots.includes(i));
    assert.equal(shared.length, 1, `시드 ${seed}: 구조가 ${shared.length}개 지점에서 겹침`);
  }
});

test('직전 구조는 현재보다 과거에 있다', () => {
  for (let seed = 1; seed <= 60; seed++) {
    const c = synth(seed);
    const r = analyzeFull(c, { mult: 2.2 });
    if (!r.previous || !r.developing) continue;
    const prevStart = r.previous.pivots[0].index;
    const devStart = r.developing.pivots[0].index;
    assert.ok(prevStart < devStart, `시드 ${seed}: 직전 구조가 과거가 아님`);
    assert.ok(r.previous.endedBarsAgo >= 0);
  }
});

test('직전 구조도 엘리어트 규칙을 통과한 것만 쓴다', () => {
  for (let seed = 1; seed <= 60; seed++) {
    const c = synth(seed);
    const p = analyzeFull(c, { mult: 2.2 }).previous;
    if (!p) continue;
    if (p.kind === 'impulse') {
      assert.equal(validateImpulse({ dir: p.dir, points: p.points, waves: p.waves }).valid, true,
        `시드 ${seed}: 규칙 위반 충격파가 직전 구조로 선택됨`);
    } else if (p.kind === 'correction') {
      assert.equal(classifyCorrection({ ratios: p.ratios }).valid, true,
        `시드 ${seed}: 규칙 위반 조정파가 선택됨`);
    }
  }
});

test('직전 구조에 한글 설명과 라벨이 붙는다', () => {
  for (let seed = 1; seed <= 30; seed++) {
    const p = analyzeFull(synth(seed), { mult: 2.2 }).previous;
    if (!p) continue;
    assert.ok(p.label && p.label.length > 1, '라벨 누락');
    assert.match(p.note, /직전에는/);
    assert.ok(p.bars > 0, '구조 길이가 0');
  }
});

test('앵커 앞에 피벗이 부족하면 null을 반환한다', () => {
  const c = synth(1);
  const pv = detectPivots(c, 2.2);
  assert.equal(detectPrevious(c, pv, pv[0].index), null);
  assert.equal(detectPrevious(c, pv, 999999), null);
});

test('피벗이 없으면 안전하게 null', () => {
  assert.equal(detectPrevious(synth(1), [], 10), null);
  assert.equal(detectPrevious(synth(1), null, 10), null);
});

test('진행 중 구조가 없으면 직전 구조도 산출하지 않는다', () => {
  const flat = Array.from({ length: 120 }, (_, i) => 100 + Math.sin(i / 3) * 0.3)
    .map((c, i, a) => ({ t: i, o: i ? a[i - 1] : c, c, h: c + .1, l: c - .1, v: 100 }));
  const r = analyzeFull(flat, { mult: 2.2 });
  if (!r.developing) assert.equal(r.previous, null);
});

test('해석에 직전 구조 설명이 포함된다', () => {
  let found = 0;
  for (let seed = 1; seed <= 60; seed++) {
    const c = synth(seed);
    const r = analyzeFull(c, { mult: 2.2 });
    const I = interpret(c, r);
    if (!r.previous) continue;
    if (I.reading.some(x => x.title.includes('직전 구조'))) found++;
  }
  assert.ok(found > 0, '직전 구조 설명이 해석에 나타나지 않음');
});

/* ---------- 화면 ---------- */

const html = readFileSync(distURL('index.html'), 'utf8');

test('차트가 직전 파동을 흐린 점선으로 그린다', () => {
  assert.match(html, /직전 완료 구조/, '직전 구조 렌더링 코드 없음');
  assert.match(html, /setLineDash\(\[5,3\]\)/, '점선 스타일 없음');
});

test('직전 파동 표시를 켜고 끌 수 있다', () => {
  assert.match(html, /id="pv"/, '토글 버튼 없음');
  assert.match(html, /state\.showPrev=!state\.showPrev/, '토글 로직 없음');
});

test('범례에 직전 파동이 표시된다', () => {
  assert.match(html, /직전 파동/);
  assert.match(html, /현재 파동/);
});

test('직전 파동 표시 설정이 저장된다', () => {
  assert.match(html, /ewr\.showPrev/);
});
