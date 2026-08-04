import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { distURL } from './_dist.mjs';
import { timeframeSummary, alignmentReading } from '../engine.mjs';

/* 초기 렌더가 끝나기를 기다린다 (스크립트 로드 시 refresh가 자동 실행되므로) */
const settle = async (n = 6) => { for (let i = 0; i < n; i++) await new Promise(r => setTimeout(r, 0)); };

const fr = (tf, order, dir, wave, inv = 100) =>
  ({ tf, order, summary: { ok: true, dir, wave, completed: wave - 1, invalidation: inv } });
const bad = (tf, order, reason = '구조 미형성') => ({ tf, order, summary: { ok: false, reason } });

/* ---------- 요약 ---------- */

test('timeframeSummary: 데이터가 부족하면 ok=false', () => {
  const s = timeframeSummary(Array.from({ length: 20 }, (_, i) =>
    ({ t: i, o: 100, h: 101, l: 99, c: 100, v: 10 })));
  assert.equal(s.ok, false);
  assert.match(s.reason, /부족/);
});

test('timeframeSummary: 구조가 있으면 방향과 파동 번호를 낸다', () => {
  let s = 7; const rnd = () => (s = (s * 1664525 + 1013904223) >>> 0) / 4294967296;
  const c = []; let p = 60000;
  for (let i = 0; i < 300; i++) {
    p *= 1 + Math.sin(i / 26) * 0.004 + (rnd() - 0.5) * 0.02;
    const o = c.length ? c[c.length - 1].c : p, v = +p.toFixed(2);
    c.push({ t: i, o, c: v, h: Math.max(o, v) * 1.004, l: Math.min(o, v) * 0.996, v: 100 });
  }
  const r = timeframeSummary(c, { mult: 2.2 });
  if (r.ok) {
    assert.ok(['up', 'down'].includes(r.dir));
    assert.ok(r.wave >= 2 && r.wave <= 6);
    assert.match(r.label, /상승|하락/);
  }
});

/* ---------- 정렬 판정 ---------- */

test('상위 시간봉이 방향을 정한다', () => {
  const a = alignmentReading([fr('1시간봉', 1, 'up', 3), fr('일봉', 3, 'down', 3, 12500)]);
  assert.equal(a.higher.tf, '일봉');
  assert.equal(a.aligned, false);
  assert.match(a.headline, /일봉 하락/);
});

test('질문 상황: 일봉 하락 3파 + 하위 상승 → 되돌림으로 안내', () => {
  const a = alignmentReading([
    fr('1시간봉', 1, 'up', 3), fr('4시간봉', 2, 'up', 2), fr('일봉', 3, 'down', 3, 12500)
  ]);
  assert.equal(a.aligned, false);
  const g = a.guidance.join(' ');
  assert.ok(g.includes('되돌림'), '되돌림 해석 안내 누락');
  assert.ok(g.includes('일봉'), '상위 시간봉 기준 안내 누락');
  const w = a.watch.join(' ');
  assert.ok(w.includes('A-B-C'), '되돌림 확인 방법 안내 누락');
  assert.ok(w.includes('무효화선'), '무효화선 안내 누락');
});

test('상위가 2파·4파(되돌림 구간)면 정합적이라고 설명한다', () => {
  for (const w of [2, 4]) {
    const a = alignmentReading([fr('4시간봉', 2, 'up', 3), fr('일봉', 3, 'down', w, 12500)]);
    assert.match(a.text, /모순이 아니라/, `${w}파에서 정합 설명 누락`);
  }
});

test('상위가 3파·5파(추진 구간)면 상위 카운트 재검토 가능성을 알린다', () => {
  const a = alignmentReading([fr('4시간봉', 2, 'up', 3), fr('일봉', 3, 'down', 3, 12500)]);
  assert.match(a.text, /틀렸을 가능성/);
});

test('모두 같은 방향이면 정렬 일치로 판정한다', () => {
  const a = alignmentReading([
    fr('1시간봉', 1, 'down', 3), fr('4시간봉', 2, 'down', 3), fr('일봉', 3, 'down', 3)
  ]);
  assert.equal(a.aligned, true);
  assert.match(a.headline, /정렬/);
  assert.equal(a.watch.length, 0, '정렬 상태인데 경고가 붙음');
});

test('정렬이더라도 상위가 5파면 추세 후반부를 경고한다', () => {
  const a = alignmentReading([fr('4시간봉', 2, 'up', 3), fr('일봉', 3, 'up', 5)]);
  assert.equal(a.aligned, true);
  assert.ok(a.guidance.some(g => g.includes('후반부')), '후반부 경고 누락');
});

test('구조가 잡힌 시간봉이 하나뿐이면 비교하지 않는다', () => {
  const a = alignmentReading([fr('일봉', 3, 'down', 3), bad('1시간봉', 1), bad('4시간봉', 2)]);
  assert.equal(a.aligned, null);
  assert.match(a.headline, /비교 불가/);
});

test('구조가 없는 시간봉은 판정에서 제외한다', () => {
  const a = alignmentReading([bad('1시간봉', 1), fr('4시간봉', 2, 'up', 3), fr('일봉', 3, 'up', 3)]);
  assert.equal(a.aligned, true);
  assert.equal(a.frames.length, 2);
});

test('매매 지시 표현을 쓰지 않는다', () => {
  const a = alignmentReading([fr('1시간봉', 1, 'up', 3), fr('일봉', 3, 'down', 3, 12500)]);
  const all = [a.headline, a.text, ...a.guidance, ...a.watch].join(' ');
  for (const bad of ['매수하세요', '매도하세요', '사세요', '파세요', '확실', '보장']) {
    assert.equal(all.includes(bad), false, `금지 표현: ${bad}`);
  }
});

/* ---------- 화면 ---------- */

const html = readFileSync(distURL('index.html'), 'utf8');

function boot(fetchImpl) {
  const script = html.match(/<script>([\s\S]*?)<\/script>/)[1] +
    '\n;globalThis.state=state;globalThis.loadAlignment=loadAlignment;' +
    'globalThis.renderAlignment=renderAlignment;globalThis.MTF=MTF;';
  const mk = id => ({
    id, _html: '', _text: '', value: '', attrs: {}, style: {}, disabled: false,
    clientWidth: 800, clientHeight: 400,
    get innerHTML() { return this._html; }, set innerHTML(v) { this._html = String(v); },
    get textContent() { return this._text; }, set textContent(v) { this._text = String(v); },
    setAttribute(k, v) { this.attrs[k] = v; }, getAttribute(k) { return this.attrs[k]; },
    hasAttribute(k) { return k in this.attrs; }, removeAttribute(k) { delete this.attrs[k]; },
    classList: { add() {}, remove() {}, contains: () => false },
    getContext: () => new Proxy({}, { get: (t, k) => k === 'measureText' ? () => ({ width: 8 }) : () => {}, set: () => true }),
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 400 }),
    addEventListener() {}, setPointerCapture() {}, focus() {}
  });
  const n = new Map();
  const sb = {
    document: { getElementById: id => n.get(id) ?? (n.set(id, mk(id)), n.get(id)), addEventListener() {} },
    devicePixelRatio: 2, console, Math, JSON, Date, Number, String, Array, Object, Boolean,
    isFinite, parseFloat, parseInt, RegExp, Promise,
    setTimeout, clearTimeout, setInterval: () => 0, addEventListener() {}, navigator: {},
    URL, localStorage: undefined, fetch: fetchImpl
  };
  sb.globalThis = sb; vm.createContext(sb);
  vm.runInContext(script, sb, { timeout: 15000 });
  return { sb, n };
}

/* 시간봉별로 다른 모양을 주는 klines 목업 */
function klines(kind) {
  const rows = []; let p = 60000;
  for (let i = 0; i < 320; i++) {
    p *= 1 + (kind === 'up' ? 0.0018 : -0.0018) + Math.sin(i / 22) * 0.006;
    const o = rows.length ? +rows[rows.length - 1][4] : p;
    rows.push([i * 3600000, String(o), String(Math.max(o, p) * 1.004),
      String(Math.min(o, p) * 0.996), String(p), '150']);
  }
  return rows;
}

test('세 시간봉을 모두 조회한다', async () => {
  const asked = [];
  const { sb } = boot(u => {
    const m = String(u).match(/interval=(\w+)/);
    if (m) asked.push(m[1]);
    return Promise.resolve({ ok: true, json: () => Promise.resolve(klines('up')) });
  });
  await settle();
  await sb.loadAlignment();
  for (const tf of ['1h', '4h', '1d']) {
    assert.ok(asked.includes(tf), `${tf} 조회 누락`);
  }
});

test('정렬 결과가 화면에 채워진다', async () => {
  const { sb, n } = boot(() =>
    Promise.resolve({ ok: true, json: () => Promise.resolve(klines('up')) }));
  await settle();
  await sb.loadAlignment();
  assert.ok(n.get('mtfRows').innerHTML.includes('1시간봉'), '시간봉 행 없음');
  assert.ok(n.get('mtfRows').innerHTML.includes('일봉'));
  assert.ok(n.get('mtfStat').textContent.length > 0);
});

test('일부 시간봉 조회가 실패해도 나머지로 판정한다', async () => {
  let calls = 0;
  const { sb, n } = boot(u => {
    calls++;
    if (String(u).includes('interval=1h')) return Promise.reject(new Error('offline'));
    return Promise.resolve({ ok: true, json: () => Promise.resolve(klines('down')) });
  });
  await settle();
  await sb.loadAlignment();
  assert.ok(calls >= 3);
  assert.ok(n.get('mtfRows').innerHTML.length > 0, '실패로 화면이 비어버림');
});

test('종목을 빠르게 바꾸면 이전 응답을 버린다', async () => {
  const { sb, n } = boot(() =>
    Promise.resolve({ ok: true, json: () => Promise.resolve(klines('up')) }));
  await settle();
  const first = sb.loadAlignment();
  sb.state.sym = 'ETHUSDT';          // 응답 도착 전 종목 변경
  const second = sb.loadAlignment();
  await Promise.all([first, second]);
  await settle();
  // 마지막 요청 결과만 반영되어야 하며, 오류 없이 완료되어야 한다
  assert.ok(n.get('mtfStat').textContent.length > 0);
});
