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

/* 캔버스별로 텍스트를 분리해 기록한다 (가격/거래량/RSI가 섞이면 판정이 틀어진다) */
function boot() {
  const script = html.match(/<script>([\s\S]*?)<\/script>/)[1] +
    '\n;globalThis.state=state;globalThis.analyze=analyze;globalThis.fmt=fmt;globalThis.PAD=PAD;';
  const byCanvas = {};
  const ctx = id => {
    const st = {};
    return new Proxy(st, {
      get: (t, k) => {
        if (k === 'measureText') return s => ({ width: String(s).length * 6 });
        if (k === 'fillText') return (s, x, y) => (byCanvas[id] ||= []).push({ s: String(s), x, y });
        if (k in t) return t[k];
        return () => {};
      },
      set: (t, k, v) => { t[k] = v; return true; }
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
    getContext: () => ctx(id),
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
  return { sb, byCanvas };
}
function draw(seed, vp = { s: 0, e: 300 }) {
  const { sb, byCanvas } = boot();
  sb.state.candles = synth(seed);
  sb.state.vp = vp;
  for (const k in byCanvas) delete byCanvas[k];
  sb.analyze();
  return { sb, texts: byCanvas['cPrice'] || [] };
}
const RIGHT = 800 - 74;
const isPrice = t => /^[\d,]+(\.\d+)?$/.test(t.s);

/* ---------- 겹침 ---------- */

test('오른쪽 가격표와 축 눈금이 겹치지 않는다', () => {
  for (let seed = 1; seed <= 60; seed++) {
    for (const vp of [{ s: 0, e: 300 }, { s: 180, e: 300 }]) {
      const { texts } = draw(seed, vp);
      const R = texts.filter(t => t.x >= RIGHT && isPrice(t));
      for (let i = 0; i < R.length; i++) {
        for (let j = i + 1; j < R.length; j++) {
          assert.ok(Math.abs(R[i].y - R[j].y) >= 16,
            `시드 ${seed}: 가격표 '${R[i].s}'와 '${R[j].s}'가 겹침`);
        }
      }
    }
  }
});

test('왼쪽 이름표와 피보 라벨이 겹치지 않는다', () => {
  for (let seed = 1; seed <= 60; seed++) {
    const { texts } = draw(seed);
    const L = texts.filter(t => t.x < 200 && /현재가|무효화선|목표|진입존|%/.test(t.s));
    for (let i = 0; i < L.length; i++) {
      for (let j = i + 1; j < L.length; j++) {
        assert.ok(Math.abs(L[i].y - L[j].y) >= 11,
          `시드 ${seed}: '${L[i].s}'와 '${L[j].s}'가 겹침`);
      }
    }
  }
});

test('확대 배율을 바꿔도 겹치지 않는다', () => {
  for (const vp of [{ s: 100, e: 300 }, { s: 220, e: 300 }, { s: 285, e: 300 }]) {
    for (const seed of [1, 3, 7, 19]) {
      const { texts } = draw(seed, vp);
      const R = texts.filter(t => t.x >= RIGHT && isPrice(t));
      for (let i = 0; i < R.length; i++)
        for (let j = i + 1; j < R.length; j++)
          assert.ok(Math.abs(R[i].y - R[j].y) >= 16,
            `배율 ${vp.s}-${vp.e} 시드 ${seed}: 가격표 겹침`);
    }
  }
});

/* ---------- 우선순위 ---------- */

test('자리가 부족하면 현재가가 우선 표시된다', () => {
  for (let seed = 1; seed <= 40; seed++) {
    const { sb, texts } = draw(seed);
    const last = sb.state.candles[sb.state.candles.length - 1].c;
    assert.ok(texts.some(t => t.s === sb.fmt(last)),
      `시드 ${seed}: 현재가가 밀려서 사라짐`);
  }
});

test('무효화선은 목표보다 우선 표시된다', () => {
  for (let seed = 1; seed <= 60; seed++) {
    const { sb, texts } = draw(seed);
    const F = sb.state.result?.frame;
    if (!F?.available) continue;
    assert.ok(texts.some(t => t.s === sb.fmt(F.invalidation)),
      `시드 ${seed}: 무효화선 가격이 밀려서 사라짐`);
  }
});

/* ---------- 기준선이 없을 때의 안내 ---------- */

test('기준선이 없으면 화면에 이유를 알린다', () => {
  let noFrame = 0, noted = 0;
  for (let seed = 1; seed <= 60; seed++) {
    const { sb, texts } = draw(seed);
    if (sb.state.result?.frame?.available) continue;
    noFrame++;
    if (texts.some(t => /기준선 없음/.test(t.s))) noted++;
  }
  assert.ok(noFrame > 0, '프레임 없는 경우가 없어 검증 불가');
  assert.equal(noted, noFrame,
    `기준선 없는 ${noFrame}개 화면 중 ${noted}개에만 안내가 표시됨`);
});

test('안내 문구에 구체적 이유가 담긴다', () => {
  for (let seed = 1; seed <= 40; seed++) {
    const { sb, texts } = draw(seed);
    const F = sb.state.result?.frame;
    if (F?.available) continue;
    const note = texts.find(t => /기준선 없음/.test(t.s));
    assert.ok(note, `시드 ${seed}: 안내 없음`);
    assert.ok(note.s.length > 12, `시드 ${seed}: 이유가 비어 있음 ("${note.s}")`);
    if (F?.reason) assert.ok(note.s.includes(F.reason.slice(0, 10)),
      `시드 ${seed}: 실제 이유와 다른 문구`);
  }
});

test('기준선이 있으면 안내를 띄우지 않는다', () => {
  for (let seed = 1; seed <= 60; seed++) {
    const { sb, texts } = draw(seed);
    if (!sb.state.result?.frame?.available) continue;
    assert.equal(texts.some(t => /기준선 없음/.test(t.s)), false,
      `시드 ${seed}: 기준선이 있는데 안내가 표시됨`);
  }
});

test('2파 진행 중에는 진입 기준 미산출 사유가 안내된다', async () => {
  const { developingFrame } = await import('../engine.mjs');
  const f = developingFrame({ dir: 'up', points: [1750, 2010, 1845], currentWave: 2 });
  assert.equal(f.available, false);
  assert.match(f.reason, /2파 되돌림이 끝나지 않아/);
});
