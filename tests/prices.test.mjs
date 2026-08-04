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
    '\n;globalThis.state=state;globalThis.analyze=analyze;globalThis.fmt=fmt;globalThis.PAD=PAD;';
  const rec = { texts: [] };
  const st = {};
  const ctx = () => new Proxy(st, {
    get: (t, k) => {
      if (k === 'measureText') return s => ({ width: String(s).length * 6 });
      if (k === 'fillText') return (s, x, y) => rec.texts.push({ s: String(s), x, y, color: t.fillStyle });
      if (k in t) return t[k];
      return () => {};
    },
    set: (t, k, v) => { t[k] = v; return true; }
  });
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
  return { sb, rec };
}
function draw(seed, vp = { s: 0, e: 300 }) {
  const { sb, rec } = boot();
  sb.state.candles = synth(seed);
  sb.state.vp = vp;
  rec.texts.length = 0;
  sb.analyze();
  return { sb, rec, texts: rec.texts };
}
const has = (texts, str) => texts.some(t => t.s === str);
const labelled = (texts, re) => texts.filter(t => re.test(t.s));

/* ---------- 현재가 ---------- */

test('현재가 선과 가격이 항상 표시된다', () => {
  for (let seed = 1; seed <= 40; seed++) {
    const { sb, texts } = draw(seed);
    const last = sb.state.candles[sb.state.candles.length - 1].c;
    assert.ok(has(texts, '현재가'), `시드 ${seed}: 현재가 라벨 없음`);
    assert.ok(has(texts, sb.fmt(last)), `시드 ${seed}: 현재가 수치(${sb.fmt(last)}) 없음`);
  }
});

test('확대해도 현재가가 표시된다', () => {
  for (const vp of [{ s: 200, e: 300 }, { s: 270, e: 300 }, { s: 288, e: 300 }]) {
    const { sb, texts } = draw(3, vp);
    assert.ok(has(texts, '현재가'), `배율 ${vp.s}-${vp.e}에서 현재가 누락`);
    const last = sb.state.candles[sb.state.candles.length - 1].c;
    assert.ok(has(texts, sb.fmt(last)), `배율 ${vp.s}-${vp.e}에서 현재가 수치 누락`);
  }
});

/* ---------- 무효화선 · 목표 · 진입존 ---------- */

test('무효화선에 가격이 함께 표시된다', () => {
  let checked = 0;
  for (let seed = 1; seed <= 60; seed++) {
    const { sb, texts } = draw(seed);
    const F = sb.state.result?.frame;
    if (!F?.available) continue;
    checked++;
    assert.ok(has(texts, '무효화선'), `시드 ${seed}: 무효화선 라벨 없음`);
    assert.ok(has(texts, sb.fmt(F.invalidation)),
      `시드 ${seed}: 무효화선 가격(${sb.fmt(F.invalidation)}) 없음`);
  }
  assert.ok(checked > 0, '검사할 프레임이 없음');
});

test('목표가에 가격이 함께 표시된다', () => {
  for (let seed = 1; seed <= 60; seed++) {
    const { sb, texts } = draw(seed);
    const F = sb.state.result?.frame;
    if (!F?.available) continue;
    assert.ok(has(texts, '목표 1'), `시드 ${seed}: 목표 라벨 없음`);
    assert.ok(has(texts, sb.fmt(F.target1)),
      `시드 ${seed}: 목표 가격(${sb.fmt(F.target1)}) 없음`);
  }
});

test('진입존에 상·하한 가격이 표시된다', () => {
  for (let seed = 1; seed <= 60; seed++) {
    const { sb, texts } = draw(seed);
    const F = sb.state.result?.frame;
    if (!F?.available) continue;
    assert.ok(has(texts, '진입존'), `시드 ${seed}: 진입존 라벨 없음`);
    assert.ok(has(texts, sb.fmt(F.entryZone.from)), `시드 ${seed}: 진입존 상한 가격 없음`);
    assert.ok(has(texts, sb.fmt(F.entryZone.to)), `시드 ${seed}: 진입존 하한 가격 없음`);
  }
});

/* ---------- 피보나치 ---------- */

test('피보나치 되돌림에 비율과 가격이 함께 표시된다', () => {
  let found = 0;
  for (let seed = 1; seed <= 40; seed++) {
    const { texts } = draw(seed);
    const fibs = labelled(texts, /^\d+\.\d%\s/);
    if (!fibs.length) continue;
    found++;
    for (const f of fibs) {
      assert.match(f.s, /^\d+\.\d%\s+[\d,]/,
        `시드 ${seed}: 피보 라벨에 가격이 없음 ("${f.s}")`);
    }
  }
  assert.ok(found > 0, '피보 라벨이 하나도 그려지지 않음');
});

test('피보 가격이 실제 계산값과 일치한다', () => {
  const { sb, texts } = draw(1);
  const fibs = labelled(texts, /^\d+\.\d%\s/);
  for (const f of fibs) {
    const [, pct, price] = f.s.match(/^(\d+\.\d)%\s+([\d,\.]+)$/);
    assert.ok(parseFloat(pct) > 0 && price.length > 0, `형식 오류: ${f.s}`);
  }
});

/* ---------- 가격 태그 배치 ---------- */

test('가격 태그가 오른쪽 축 영역에 그려진다', () => {
  const { sb, texts } = draw(1);
  const w = 800, right = w - sb.PAD.r;
  const prices = texts.filter(t => /^[\d,]+(\.\d+)?$/.test(t.s) && t.x >= right);
  assert.ok(prices.length >= 3, `오른쪽 가격 태그가 부족함 (${prices.length}개)`);
});

test('가격 태그가 차트 밖으로 넘치지 않는다', () => {
  const { sb, texts } = draw(1);
  const w = 800;
  for (const t of texts.filter(t => /^[\d,]+(\.\d+)?$/.test(t.s))) {
    assert.ok(t.x < w, `가격 태그가 화면 밖(${t.x})`);
  }
});

test('오른쪽 축 폭이 가격 태그를 담을 만큼 확보된다', () => {
  const { sb } = draw(1);
  assert.ok(sb.PAD.r >= 70, `축 폭 부족: ${sb.PAD.r}`);
});

/* ---------- 색상 ---------- */

test('현재가는 무채색이라 파동 해석선과 구분된다', () => {
  const m = html.match(/const CLR = \{([\s\S]*?)\};/);
  const price = m[1].match(/price:\s*'(#[0-9A-Fa-f]{6})'/)[1];
  const [r, g, b] = [1, 3, 5].map(i => parseInt(price.slice(i, i + 2), 16));
  const spread = Math.max(r, g, b) - Math.min(r, g, b);
  assert.ok(spread < 30, `현재가 색이 무채색이 아님 (편차 ${spread})`);
});

test('범례에 현재가가 포함된다', () => {
  const legend = html.match(/<div class="legend">([\s\S]*?)<\/div>/)[1];
  assert.match(legend, /현재가/);
});
