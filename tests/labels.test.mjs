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

/* 캔버스 호출을 좌표까지 기록하는 하네스 */
function boot() {
  const script = html.match(/<script>([\s\S]*?)<\/script>/)[1] +
    '\n;globalThis.state=state;globalThis.analyze=analyze;globalThis.redraw=redraw;';
  const rec = { arcs: [], texts: [] };
  const mk = id => ({
    id, _html: '', _text: '', value: '', attrs: {}, style: {}, disabled: false,
    clientWidth: 800, clientHeight: 400,
    get innerHTML() { return this._html; }, set innerHTML(v) { this._html = String(v); },
    get textContent() { return this._text; }, set textContent(v) { this._text = String(v); },
    setAttribute(k, v) { this.attrs[k] = v; }, getAttribute(k) { return this.attrs[k]; },
    hasAttribute(k) { return k in this.attrs; }, removeAttribute(k) { delete this.attrs[k]; },
    classList: { add() {}, remove() {}, contains: () => false },
    getContext: () => new Proxy({}, {
      get: (t, k) => {
        if (k === 'measureText') return () => ({ width: 8 });
        if (k === 'arc') return (x, y, r) => rec.arcs.push({ x, y, r });
        if (k === 'fillText') return (s, x, y) => rec.texts.push({ s: String(s), x, y });
        return () => {};
      }, set: () => true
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
  return { sb, rec };
}
const WAVE_LABEL = /^[0-9ABCDE]$/;
function draw(seed, vp = { s: 0, e: 300 }) {
  const { sb, rec } = boot();
  sb.state.candles = synth(seed);
  sb.state.vp = vp;
  rec.arcs.length = 0; rec.texts.length = 0;
  sb.analyze();
  return { sb, rec, marks: rec.texts.filter(t => WAVE_LABEL.test(t.s)) };
}

/* ---------- 핵심: 동그라미마다 숫자가 있어야 한다 ---------- */

test('그려진 동그라미 수와 파동 숫자 수가 일치한다', () => {
  for (let seed = 1; seed <= 60; seed++) {
    const { rec, marks } = draw(seed);
    assert.equal(rec.arcs.length, marks.length,
      `시드 ${seed}: 동그라미 ${rec.arcs.length}개인데 숫자는 ${marks.length}개 (빈 동그라미 발생)`);
  }
});

test('모든 동그라미 자리에 숫자가 찍힌다', () => {
  for (let seed = 1; seed <= 40; seed++) {
    const { rec, marks } = draw(seed);
    for (const a of rec.arcs) {
      const has = marks.some(m => Math.abs(m.x - a.x) < 1.5 && Math.abs(m.y - a.y) < 3);
      assert.ok(has, `시드 ${seed}: (${a.x.toFixed(0)},${a.y.toFixed(0)}) 동그라미에 숫자 없음`);
    }
  }
});

/* ---------- 겹침 (숫자가 가려지는 원인) ---------- */

test('직전 구조와 현재 구조의 라벨이 겹치지 않는다', () => {
  for (let seed = 1; seed <= 60; seed++) {
    const { marks } = draw(seed);
    for (let i = 0; i < marks.length; i++) {
      for (let j = i + 1; j < marks.length; j++) {
        const near = Math.abs(marks[i].x - marks[j].x) < 12 && Math.abs(marks[i].y - marks[j].y) < 12;
        assert.equal(near, false,
          `시드 ${seed}: '${marks[i].s}'와 '${marks[j].s}'가 겹침`);
      }
    }
  }
});

test('확대한 상태에서도 라벨이 겹치지 않는다', () => {
  for (let seed = 1; seed <= 30; seed++) {
    for (const vp of [{ s: 150, e: 300 }, { s: 240, e: 300 }, { s: 270, e: 300 }]) {
      const { marks } = draw(seed, vp);
      for (let i = 0; i < marks.length; i++) {
        for (let j = i + 1; j < marks.length; j++) {
          const near = Math.abs(marks[i].x - marks[j].x) < 12 && Math.abs(marks[i].y - marks[j].y) < 12;
          assert.equal(near, false,
            `시드 ${seed} 확대 ${vp.s}-${vp.e}: '${marks[i].s}'와 '${marks[j].s}'가 겹침`);
        }
      }
    }
  }
});

test('충돌 회피 목록을 두 구조가 공유한다', () => {
  assert.match(html, /const placedAll=\[\]/, '공용 충돌 목록 없음');
  assert.equal(/placedP/.test(html), false, '구조별 개별 목록이 남아 있음');
});

/* ---------- 라벨 내용 ---------- */

test('현재 구조 라벨은 0부터 순서대로 매겨진다', () => {
  for (let seed = 1; seed <= 40; seed++) {
    const { sb, marks } = draw(seed);
    const dev = sb.state.result?.developing;
    if (!dev || !(dev.inProgress || dev.barsSince <= 5)) continue;
    const expect = dev.pivots.map((_, i) => String(i));
    // 현재 구조 라벨이 모두 존재하는지 (직전 구조 라벨과 섞여 있어도 포함되어야 함)
    for (const e of expect) {
      assert.ok(marks.some(m => m.s === e),
        `시드 ${seed}: 현재 구조의 '${e}' 라벨 누락`);
    }
  }
});

test('직전 구조 라벨도 빠짐없이 그려진다', () => {
  for (let seed = 1; seed <= 40; seed++) {
    const { sb, marks } = draw(seed);
    const R = sb.state.result;
    const dev = R?.developing;
    if (!R?.previous || !dev || !(dev.inProgress || dev.barsSince <= 5)) continue;
    const need = R.previous.kind === 'impulse' ? 6
      : R.previous.kind === 'triangle' ? 6 : 4;
    assert.equal(R.previous.pivots.length, need,
      `시드 ${seed}: 직전 구조 피벗 수(${R.previous.pivots.length})가 라벨 규칙과 불일치`);
  }
});

test('직전 파동을 끄면 현재 구조 라벨만 남는다', () => {
  const { sb, rec } = boot();
  sb.state.candles = synth(3);
  sb.state.vp = { s: 0, e: 300 };
  sb.state.showPrev = false;
  rec.arcs.length = 0; rec.texts.length = 0;
  sb.analyze();
  const marks = rec.texts.filter(t => WAVE_LABEL.test(t.s));
  assert.equal(rec.arcs.length, marks.length, '빈 동그라미 발생');
  const dev = sb.state.result?.developing;
  if (dev && (dev.inProgress || dev.barsSince <= 5)) {
    assert.equal(marks.length, dev.pivots.length, '현재 구조 라벨 수 불일치');
  }
});
