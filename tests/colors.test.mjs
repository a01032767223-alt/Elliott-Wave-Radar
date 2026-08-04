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
  const m = html.match(/const CLR = \{([\s\S]*?)\};/);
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
  assert.match(html, /CLR\.invalid,\[7,4\],'무효화선',9/, '무효화선 발광 없음');
  assert.match(html, /glow\(x,CLR\.entry,6\)/, '진입존 발광 없음');
  assert.match(html, /CLR\.target,\[3,4\],'목표 1',6/, '목표 발광 없음');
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

/* ============================================================
 * 실제 캔버스 렌더링 검증
 * 색상 정의만 검사하면 변수 가려짐(shadowing) 같은 버그를 놓친다.
 * 실제 그리기 호출에 어떤 색이 들어가는지 감시한다.
 * ============================================================ */
import vm from 'node:vm';

function synth(seed, N = 300) {
  let s = seed >>> 0;
  const rnd = () => (s = (s * 1664525 + 1013904223) >>> 0) / 4294967296;
  const out = []; let p = 60000, vol = 1, t = 0;
  const tr = (rnd() - 0.45) * 0.0016;
  for (let i = 0; i < N; i++) {
    vol = vol * 0.94 + (0.6 + rnd() * 1.4) * 0.06;
    p *= 1 + tr + Math.sin(i / 26) * 0.004 + Math.sin(i / 9) * 0.0016 + (rnd() - 0.5) * 0.02 * vol;
    const o = out.length ? out[out.length - 1].c : p, c = +p.toFixed(2);
    const w = Math.abs(c - o) + p * 0.002 * vol;
    out.push({ t: t += 1, o, c, h: Math.max(o, c) + rnd() * w, l: Math.min(o, c) - rnd() * w, v: 100 + rnd() * 400 * vol });
  }
  return out;
}

/** 캔버스에 지정된 색을 모두 기록하는 하네스 */
function bootPainter() {
  const script = html.match(/<script>([\s\S]*?)<\/script>/)[1] +
    '\n;globalThis.state=state;globalThis.analyze=analyze;globalThis.redraw=redraw;';
  const log = { invalid: [], used: new Set() };
  const ctx = () => {
    const st = {};
    return new Proxy(st, {
      get: (t, k) => {
        if (k === 'measureText') return () => ({ width: 8 });
        if (k in t) return t[k];
        return () => {};
      },
      set: (t, k, v) => {
        if (k === 'strokeStyle' || k === 'fillStyle') {
          if (v === undefined || v === null || String(v) === 'undefined') {
            log.invalid.push(String(k));
          } else if (typeof v === 'string' && v.startsWith('#')) {
            log.used.add(v.toUpperCase());
          }
        }
        t[k] = v; return true;
      }
    });
  };
  const mk = id => ({
    id, _html: '', _text: '', value: '', attrs: {}, style: {}, disabled: false,
    clientWidth: 800, clientHeight: 400,
    get innerHTML() { return this._html; }, set innerHTML(v) { this._html = String(v); },
    get textContent() { return this._text; }, set textContent(v) { this._text = String(v); },
    setAttribute(k, v) { this.attrs[k] = v; }, getAttribute(k) { return this.attrs[k]; },
    hasAttribute(k) { return k in this.attrs; }, removeAttribute(k) { delete this.attrs[k]; },
    classList: { add() {}, remove() {}, contains: () => false },
    getContext: ctx,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 400 }),
    addEventListener() {}, setPointerCapture() {}, focus() {}
  });
  const n = new Map();
  const sb = {
    document: { getElementById: id => n.get(id) ?? (n.set(id, mk(id)), n.get(id)), addEventListener() {} },
    devicePixelRatio: 2, console, Math, JSON, Date, Number, String, Array, Object, Boolean,
    isFinite, parseFloat, parseInt, RegExp, Promise,
    setTimeout, clearTimeout, setInterval: () => 0, addEventListener() {}, navigator: {},
    URL, localStorage: undefined, fetch: () => Promise.reject(new Error('offline'))
  };
  sb.globalThis = sb; vm.createContext(sb);
  vm.runInContext(script, sb, { timeout: 15000 });
  return { sb, log };
}

function paint(seeds = [1, 3, 7], views = [{ s: 0, e: 300 }, { s: 200, e: 300 }, { s: 270, e: 300 }]) {
  const { sb, log } = bootPainter();
  for (const seed of seeds) {
    for (const vp of views) {
      sb.state.candles = synth(seed);
      sb.state.vp = vp;
      sb.analyze();
    }
  }
  return log;
}

test('캔버스에 undefined 색상이 지정되지 않는다', () => {
  const log = paint();
  assert.equal(log.invalid.length, 0,
    `잘못된 색상 지정 ${log.invalid.length}건 — 변수 이름이 가려졌을 수 있습니다`);
});

test('정의된 오버레이 색이 실제로 캔버스에 쓰인다', () => {
  const p = paletteFromBuild();
  const log = paint();
  for (const [key, ko] of Object.entries(KO)) {
    assert.ok(log.used.has(p[key].toUpperCase()),
      `${ko} 색(${p[key]})이 실제 그리기에 사용되지 않음`);
  }
});

test('확대·축소를 바꿔도 파동 색이 유지된다', () => {
  const p = paletteFromBuild();
  const views = [{ s: 0, e: 300 }, { s: 150, e: 300 }, { s: 260, e: 300 }, { s: 285, e: 300 }];
  for (const v of views) {
    const log = paint([3], [v]);
    assert.equal(log.invalid.length, 0,
      `배율 ${v.s}-${v.e}에서 잘못된 색상 지정 발생`);
    assert.ok(log.used.has(p.wave.toUpperCase()),
      `배율 ${v.s}-${v.e}에서 현재 파동 색이 바뀜`);
  }
});

test('배율이 달라도 캔들 색이 오버레이로 새어 나가지 않는다', () => {
  // 이 버그의 실제 증상: 오버레이가 마지막 캔들 색으로 그려졌다
  const p = paletteFromBuild();
  const CANDLE_HEX = ['#E4574C', '#4A9BD1'];
  for (const v of [{ s: 0, e: 300 }, { s: 200, e: 300 }, { s: 280, e: 300 }]) {
    for (const seed of [1, 3, 5, 7]) {
      const log = paint([seed], [v]);
      assert.equal(log.invalid.length, 0,
        `시드 ${seed} 배율 ${v.s}-${v.e}: 색상이 지정되지 않아 직전 색이 유지됨`);
      // 오버레이 색이 하나도 안 쓰였다면 캔들 색으로 그려졌다는 뜻
      assert.ok(log.used.has(p.wave.toUpperCase()),
        `시드 ${seed} 배율 ${v.s}-${v.e}: 파동이 오버레이 색으로 그려지지 않음`);
      for (const c of CANDLE_HEX) assert.ok(log.used.has(c), `캔들 색 ${c} 미사용 — 하네스 오류`);
    }
  }
});

test('색상 상수가 지역 변수에 가려지지 않는 이름을 쓴다', () => {
  // drawPrice 등에서 const C=state.candles 를 쓰므로 색상 상수는 C가 아니어야 한다
  assert.equal(/const C = \{\s*\n\s*wave:/.test(html), false,
    '색상 상수 이름이 지역 변수와 충돌합니다');
  assert.match(html, /const CLR = \{/, '색상 상수 정의를 찾을 수 없음');
});
