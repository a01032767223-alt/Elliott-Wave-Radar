import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { distURL } from './_dist.mjs';

const html = readFileSync(distURL('index.html'), 'utf8');

/* CIE Lab 색차(ΔE). 25를 넘으면 일반적으로 명확히 구별된다. */
function lab(hex) {
  const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16))
    .map(v => { v /= 255; return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); });
  let X = (r * .4124 + g * .3576 + b * .1805) / .95047;
  let Y = r * .2126 + g * .7152 + b * .0722;
  let Z = (r * .0193 + g * .1192 + b * .9505) / 1.08883;
  const f = t => t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116;
  X = f(X); Y = f(Y); Z = f(Z);
  return [116 * Y - 16, 500 * (X - Y), 200 * (Y - Z)];
}
const dE = (a, b) => {
  const A = lab(a), B = lab(b);
  return Math.hypot(A[0] - B[0], A[1] - B[1], A[2] - B[2]);
};

/* 배포된 index.html에서 실제 색상값을 읽어온다 (하드코딩 방지) */
function paletteFromBuild() {
  const m = html.match(/const C = \{([\s\S]*?)\};/);
  assert.ok(m, '색상 정의를 찾을 수 없음');
  const out = {};
  for (const [, k, v] of m[1].matchAll(/(\w+):\s*'(#[0-9A-Fa-f]{6})'/g)) out[k] = v;
  return out;
}

const CANDLE = { '상승 캔들': '#E4574C', '하락 캔들': '#4A9BD1' };
const BG = '#0F2A36';
const KO = {
  wave: '현재 파동', wavePrev: '직전 파동', fib: '피보 되돌림',
  entry: '진입존', invalid: '무효화선', target: '목표'
};

test('차트 색상 정의가 빌드 결과에 포함된다', () => {
  const p = paletteFromBuild();
  for (const k of Object.keys(KO)) assert.ok(p[k], `${k} 색상 누락`);
});

test('모든 오버레이 색이 서로 구별된다 (ΔE ≥ 25)', () => {
  const p = paletteFromBuild();
  const keys = Object.keys(KO);
  for (let i = 0; i < keys.length; i++) {
    for (let j = i + 1; j < keys.length; j++) {
      const d = dE(p[keys[i]], p[keys[j]]);
      assert.ok(d >= 25,
        `${KO[keys[i]]}와 ${KO[keys[j]]}가 너무 비슷함 (ΔE ${d.toFixed(1)})`);
    }
  }
});

test('오버레이 색이 캔들 색과 구별된다 (가장 흔한 혼동 원인)', () => {
  const p = paletteFromBuild();
  for (const k of Object.keys(KO)) {
    for (const [cn, cv] of Object.entries(CANDLE)) {
      const d = dE(p[k], cv);
      assert.ok(d >= 25,
        `${KO[k]}가 ${cn}과 너무 비슷함 (ΔE ${d.toFixed(1)})`);
    }
  }
});

test('무효화선과 진입존은 캔들과 확실히 다르다 (ΔE ≥ 60)', () => {
  const p = paletteFromBuild();
  // 가장 중요한 두 선은 어떤 경우에도 캔들에 묻히면 안 된다
  for (const k of ['invalid', 'entry']) {
    for (const [cn, cv] of Object.entries(CANDLE)) {
      const d = dE(p[k], cv);
      assert.ok(d >= 60, `${KO[k]}가 ${cn}과 충분히 다르지 않음 (ΔE ${d.toFixed(1)})`);
    }
  }
});

test('모든 오버레이 색이 배경에서 충분히 보인다', () => {
  const p = paletteFromBuild();
  for (const k of Object.keys(KO)) {
    const d = dE(p[k], BG);
    assert.ok(d >= 35, `${KO[k]}가 배경에 묻힘 (ΔE ${d.toFixed(1)})`);
  }
});

test('중요한 선에는 발광 효과가 적용된다', () => {
  assert.match(html, /function glow\(/, '발광 함수 없음');
  // 무효화선·진입존·목표에 blur 인자가 전달되는지
  assert.match(html, /C\.invalid,\[7,4\],'무효화선',9/, '무효화선 발광 없음');
  assert.match(html, /glow\(x,C\.entry,6\)/, '진입존 발광 없음');
  assert.match(html, /C\.target,\[3,4\],'목표 1',6/, '목표 발광 없음');
});

test('범례가 실제 차트 색상과 일치한다', () => {
  const p = paletteFromBuild();
  const legend = html.match(/<div class="legend">([\s\S]*?)<\/div>/)[1];
  const pairs = [['invalid', '무효화선'], ['entry', '진입존'], ['target', '목표'],
    ['wave', '현재 파동'], ['fib', '피보 되돌림'], ['wavePrev', '직전 파동']];
  for (const [key, ko] of pairs) {
    const re = new RegExp(`background:${p[key]}"[^>]*></b>${ko}`, 'i');
    assert.match(legend, re, `범례의 ${ko} 색이 차트와 다름`);
  }
});

test('범례가 중요도 순으로 배열된다', () => {
  const legend = html.match(/<div class="legend">([\s\S]*?)<\/div>/)[1];
  const order = ['무효화선', '진입존', '목표', '현재 파동'];
  let last = -1;
  for (const t of order) {
    const i = legend.indexOf(t);
    assert.ok(i > last, `${t}의 순서가 잘못됨`);
    last = i;
  }
});
