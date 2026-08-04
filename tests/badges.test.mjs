import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { distURL } from './_dist.mjs';

const html = readFileSync(distURL('index.html'), 'utf8');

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

function boot() {
  const script = html.match(/<script>([\s\S]*?)<\/script>/)[1] +
    '\n;globalThis.state=state;globalThis.analyze=analyze;globalThis.drawGauge=drawGauge;';
  const mk = id => ({
    id, _html: '', _text: '', value: '', attrs: {}, style: {}, disabled: false,
    clientWidth: 800, clientHeight: 400,
    get innerHTML() { return this._html; }, set innerHTML(v) { this._html = String(v); },
    get textContent() { return this._text; }, set textContent(v) { this._text = String(v); },
    setAttribute(k, v) { this.attrs[k] = v; }, getAttribute(k) { return this.attrs[k]; },
    hasAttribute(k) { return k in this.attrs; }, removeAttribute(k) { delete this.attrs[k]; },
    classList: { add() {}, remove() {}, contains: () => false },
    getContext: () => new Proxy({}, {
      get: (t, k) => k === 'measureText' ? (s => ({ width: String(s).length * 6 })) : () => {},
      set: () => true
    }),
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
  return { sb, n };
}
function render(seed) {
  const { sb, n } = boot();
  sb.state.candles = synth(seed);
  sb.state.vp = { s: 0, e: 300 };
  sb.analyze();
  return { sb, n, html: n.get('badges').innerHTML };
}
const groups = h => [...h.matchAll(/<h4>(.*?)<\/h4><div class="row-b">([\s\S]*?)<\/div>/g)]
  .map(([, title, body]) => ({ title, body }));

/* ---------- 배지 구역 분리 ---------- */

test('배지가 출처별 구역으로 나뉜다', () => {
  const { html: h } = render(3);
  const g = groups(h);
  assert.ok(g.length >= 2, `구역이 나뉘지 않음 (${g.length}개)`);
  assert.ok(g.every(x => x.title.length > 0), '구역 제목 없음');
});

test('진행 중 구조가 맨 위 구역에 온다', () => {
  const { sb, html: h } = render(3);
  const dev = sb.state.result?.developing;
  if (!dev || !(dev.inProgress || dev.barsSince <= 5)) return;
  const g = groups(h);
  assert.match(g[0].title, /지금/, '진행 중 구조가 최상단이 아님');
});

test('완성 카운트는 참고 구역으로 내려간다', () => {
  const { sb, html: h } = render(3);
  const dev = sb.state.result?.developing;
  if (!dev || !(dev.inProgress || dev.barsSince <= 5)) return;
  const g = groups(h);
  const ref = g.find(x => x.title.includes('참고'));
  assert.ok(ref, '참고 구역 없음');
  assert.ok(ref.body.includes('badge ref'), '참고 배지 스타일이 적용되지 않음');
});

test('C파와 3파처럼 상충하는 표시가 같은 구역에 섞이지 않는다', () => {
  for (let seed = 1; seed <= 40; seed++) {
    const { html: h } = render(seed);
    for (const g of groups(h)) {
      const hasWaveNum = /\d파 전개 중/.test(g.body);
      const hasABC = /[ABC]파 진행 중/.test(g.body);
      assert.equal(hasWaveNum && hasABC, false,
        `시드 ${seed}: "${g.title}" 구역에 상충 표시가 함께 있음`);
    }
  }
});

test('지금 상황 배지는 채운 스타일로 강조된다', () => {
  const { sb, html: h } = render(3);
  const dev = sb.state.result?.developing;
  if (!dev || !(dev.inProgress || dev.barsSince <= 5)) return;
  assert.match(h, /badge now/, '강조 배지 스타일 없음');
});

test('구역이 여럿일 때 무엇이 현재인지 안내 문구가 붙는다', () => {
  const { sb, html: h } = render(3);
  const dev = sb.state.result?.developing;
  if (!dev || !(dev.inProgress || dev.barsSince <= 5)) return;
  assert.match(h, /지금 이 순간/, '안내 문구 누락');
  assert.match(h, /gl-note/, '안내 문단 없음');
});

test('직전 구조가 있으면 별도 구역으로 표시된다', () => {
  let seen = 0;
  for (let seed = 1; seed <= 40; seed++) {
    const { sb, html: h } = render(seed);
    if (!sb.state.result?.previous) continue;
    const dev = sb.state.result.developing;
    if (!dev || !(dev.inProgress || dev.barsSince <= 5)) continue;
    if (groups(h).some(g => g.title.includes('직전'))) seen++;
  }
  assert.ok(seen > 0, '직전 구조 구역이 표시되지 않음');
});

test('모든 배지에 스타일 등급이 지정된다', () => {
  const { html: h } = render(3);
  for (const [, cls] of h.matchAll(/<span class="badge([^"]*)"/g)) {
    assert.ok(/now|sub|ref|warn/.test(cls), `등급 없는 배지: "${cls}"`);
  }
});

/* ---------- 게이지 ---------- */

test('게이지 숫자가 바늘 축과 겹치지 않도록 아래에 배치된다', () => {
  assert.match(html, /\.g-read\{[^}]*margin-top:2px/,
    '숫자가 여전히 게이지 위로 겹쳐 올라가 있음');
  assert.equal(/\.g-read\{[^}]*margin-top:-\d/.test(html), false);
});

test('게이지에 눈금 의미가 표시된다', () => {
  assert.match(html, /g-scale/, '눈금 라벨 없음');
  assert.match(html, /근거 없음/);
  assert.match(html, /3\/3/);
});

test('게이지 색이 현재 파동 색과 통일된다', () => {
  const m = html.match(/const CLR = \{([\s\S]*?)\};/);
  const wave = m[1].match(/wave:\s*'(#[0-9A-Fa-f]{6})'/)[1];
  assert.ok(html.includes(`stroke="${wave}" stroke-width="13"`),
    '게이지 호 색이 현재 파동 색과 다름');
});

test('게이지 값이 점수에 따라 색을 바꾼다', () => {
  const { sb, n } = boot();
  sb.drawGauge(90);
  const high = n.get('gVal').style.color;
  sb.drawGauge(10);
  assert.notEqual(n.get('gVal').style.color, high, '점수대별 색 구분 없음');
});
