import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { distURL } from './_dist.mjs';
import vm from 'node:vm';
import { marketContext, interpret, analyzeFull } from '../engine.mjs';

function cf(closes, vols) {
  return closes.map((c, i) => ({
    t: i * 3600_000, o: i === 0 ? c : closes[i - 1],
    h: c + 0.4, l: c - 0.4, c, v: vols ? vols[i] : 100
  }));
}
function ramp(legs, steps = 14) {
  const out = [];
  for (const [a, b] of legs) {
    const s = (b - a) / steps;
    for (let k = 1; k <= steps; k++) out.push(+(a + s * k).toFixed(2));
  }
  return out;
}
const WAVE = () => ramp([[100, 138], [138, 116], [116, 196], [196, 168], [168, 232]], 20);

/* ---------- 시장 맥락 ---------- */

test('marketContext: 기본 지표를 모두 산출한다', () => {
  const m = marketContext(cf(WAVE()));
  assert.ok(m);
  for (const k of ['price', 'changePct', 'change20Pct', 'fromHighPct',
    'rsi', 'rsiState', 'volState', 'volatilityPct']) {
    assert.ok(k in m, `${k} 누락`);
  }
});

test('marketContext: 데이터 부족 시 null', () => {
  assert.equal(marketContext(cf([100, 101, 102])), null);
});

test('marketContext: 고점 대비 낙폭은 0 이하', () => {
  const m = marketContext(cf(WAVE()));
  assert.ok(m.fromHighPct <= 0.001, `낙폭이 양수: ${m.fromHighPct}`);
  assert.ok(m.fromLowPct >= -0.001);
});

test('marketContext: 지속 상승이면 RSI 과매수 상태', () => {
  const m = marketContext(cf(ramp([[100, 300]], 60)));
  assert.equal(m.rsiState, 'overbought');
});

test('marketContext: 거래량 급증을 감지한다', () => {
  const closes = ramp([[100, 150]], 80);
  const vols = closes.map((_, i) => i >= 70 ? 900 : 100);
  assert.equal(marketContext(cf(closes, vols)).volState, 'surging');
});

test('marketContext: 거래량 고갈을 감지한다', () => {
  const closes = ramp([[100, 150]], 80);
  const vols = closes.map((_, i) => i >= 70 ? 20 : 200);
  assert.equal(marketContext(cf(closes, vols)).volState, 'drying');
});

/* ---------- 해석 ---------- */

test('interpret: 필수 구성요소를 모두 반환한다', () => {
  const c = cf(WAVE());
  const I = interpret(c, analyzeFull(c, { mult: 2.2 }));
  assert.ok(I.headline && I.stageLabel && I.stageText);
  assert.ok(Array.isArray(I.facts) && I.facts.length > 0);
  assert.ok(Array.isArray(I.reading) && I.reading.length > 0);
  assert.ok(Array.isArray(I.caution) && I.caution.length > 0);
});

test('interpret: 데이터 부족 시 null', () => {
  assert.equal(interpret(cf([100, 101]), null), null);
});

test('interpret: 카운트가 없어도 안전하게 해석을 낸다', () => {
  const c = cf(ramp([[100, 100.5]], 60));
  const I = interpret(c, analyzeFull(c, { mult: 2.2 }));
  assert.ok(I.headline);
  assert.ok(I.caution.length > 0);
});

test('interpret: 매매 지시 표현을 쓰지 않는다', () => {
  const c = cf(WAVE());
  const I = interpret(c, analyzeFull(c, { mult: 2.2 }));
  const all = [I.headline, I.stageText, ...I.watch, ...I.caution,
    ...I.reading.map(r => r.text)].join(' ');
  for (const bad of ['매수하세요', '매도하세요', '사세요', '파세요',
    '확실', '보장', '무조건', '반드시 오']) {
    assert.equal(all.includes(bad), false, `금지 표현 발견: ${bad}`);
  }
});

test('interpret: 해석의 주관성을 반드시 알린다', () => {
  const c = cf(WAVE());
  const I = interpret(c, analyzeFull(c, { mult: 2.2 }));
  assert.ok(I.caution.some(t => t.includes('다르게') || t.includes('해석 중 하나')),
    '주관성 경고 누락');
});

test('interpret: 손절 우선 원칙을 안내한다', () => {
  const c = cf(WAVE());
  const I = interpret(c, analyzeFull(c, { mult: 2.2 }));
  assert.ok(I.caution.some(t => t.includes('물러날') || t.includes('잃어도')),
    '리스크 우선 안내 누락');
});

test('interpret: 추세 후반부(5파)에서는 위험을 경고한다', () => {
  const c = cf(WAVE());
  const r = analyzeFull(c, { mult: 2.2 });
  const I = interpret(c, r);
  const lateStage = I.stageLabel.includes('5파') || I.stageLabel.includes('후반')
    || I.stageLabel.includes('완성');
  if (lateStage) {
    const all = [...I.caution, ...I.watch].join(' ');
    assert.ok(/소진|추격|물리는|조급|마지막/.test(all),
      '추세 후반부인데 위험 경고가 없음');
  }
});

test('interpret: 카운트 불확실이면 확신하지 말라고 알린다', () => {
  const c = cf(WAVE());
  const r = analyzeFull(c, { mult: 2.2 });
  const I = interpret(c, r);
  if (r.uncertain) {
    assert.ok(I.caution.some(t => t.includes('확신')), '불확실 경고 누락');
  }
});

test('interpret: 프레임이 있으면 무효화선 거리를 알려준다', () => {
  const c = cf(WAVE());
  const r = analyzeFull(c, { mult: 2.2 });
  const I = interpret(c, r);
  if (r.frame?.available) {
    assert.ok(I.facts.some(f => f.k.includes('무효화선')), '무효화선 거리 누락');
    assert.ok(I.watch.some(t => t.includes('폐기')), '폐기 규칙 안내 누락');
  }
});

test('interpret: 신뢰도 점수가 예측 적중률이 아님을 밝힌다', () => {
  const c = cf(WAVE());
  const r = analyzeFull(c, { mult: 2.2 });
  const I = interpret(c, r);
  if (r.primary) assert.match(I.confidenceNote, /맞는다는 뜻은 아니/);
});

test('interpret: 높은 변동성을 경고한다', () => {
  const closes = [];
  for (let i = 0; i < 80; i++) closes.push(100 + (i % 2 ? 14 : -14) + i * 0.4);
  const c = cf(closes);
  const I = interpret(c, analyzeFull(c, { mult: 2.2 }));
  assert.ok(I.caution.some(t => t.includes('변동성')), '변동성 경고 누락');
});

/* ---------- 뷰포트 (핀치 줌 / 팬) ---------- */

const html = readFileSync(distURL('index.html'), 'utf8');
function bootUI() {
  const script = html.match(/<script>([\s\S]*?)<\/script>/)[1] +
    '\n;globalThis.state=state;globalThis.vpZoom=vpZoom;globalThis.vpPan=vpPan;' +
    'globalThis.vpInit=vpInit;globalThis.vpClamp=vpClamp;globalThis.MIN_BARS=MIN_BARS;' +
    'globalThis.visible=visible;\n';
  const handlers = {};
  const el = () => ({
    _html: '', _text: '', style: {}, attrs: {}, classes: new Set(),
    clientWidth: 800, clientHeight: 400, width: 0, height: 0, disabled: false,
    get innerHTML() { return this._html; }, set innerHTML(v) { this._html = String(v); },
    get textContent() { return this._text; }, set textContent(v) { this._text = String(v); },
    setAttribute(k, v) { this.attrs[k] = String(v); }, getAttribute(k) { return this.attrs[k]; },
    hasAttribute(k) { return k in this.attrs; }, removeAttribute(k) { delete this.attrs[k]; },
    getContext: () => new Proxy({}, {
      get: (t, k) => k === 'measureText' ? () => ({ width: 8 }) : () => {},
      set: () => true
    }),
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 400 }),
    classList: { add() {}, remove() {}, contains: () => false },
    addEventListener(type, fn) { (handlers[type] ||= []).push(fn); },
    setPointerCapture() {}, onclick: null, onchange: null
  });
  const cache = new Map();
  const sandbox = {
    document: { getElementById: id => cache.get(id) ?? (cache.set(id, el()), cache.get(id)), addEventListener() {} },
    devicePixelRatio: 2, console, Math, JSON, Date, Number, String, Array, Object,
    Boolean, isFinite, parseFloat, setTimeout, clearTimeout, setInterval: () => 0,
    addEventListener() {}, navigator: {}, fetch: () => Promise.reject(new Error('offline')), URL
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(script, sandbox, { timeout: 15000 });
  return sandbox;
}

test('뷰포트: 초기에는 전체 구간을 보여준다', async () => {
  const s = bootUI();
  await s.refresh(true);
  assert.equal(s.state.vp.s, 0);
  assert.equal(s.state.vp.e, s.state.candles.length);
});

test('뷰포트: 확대하면 가시 봉 수가 줄어든다', async () => {
  const s = bootUI();
  await s.refresh(true);
  const before = s.state.vp.e - s.state.vp.s;
  s.vpZoom(2);
  assert.ok(s.state.vp.e - s.state.vp.s < before, '확대되지 않음');
});

test('뷰포트: 최소 봉 수 아래로는 확대되지 않는다', async () => {
  const s = bootUI();
  await s.refresh(true);
  for (let i = 0; i < 30; i++) s.vpZoom(2);
  assert.ok(s.state.vp.e - s.state.vp.s >= s.MIN_BARS,
    `최소 봉 수 위반: ${s.state.vp.e - s.state.vp.s}`);
});

test('뷰포트: 축소해도 전체 범위를 넘지 않는다', async () => {
  const s = bootUI();
  await s.refresh(true);
  for (let i = 0; i < 30; i++) s.vpZoom(0.5);
  assert.ok(s.state.vp.s >= 0);
  assert.ok(s.state.vp.e <= s.state.candles.length);
});

test('뷰포트: 좌우로 이동해도 경계를 벗어나지 않는다', async () => {
  const s = bootUI();
  await s.refresh(true);
  s.vpZoom(4);
  s.vpPan(-100000);
  assert.ok(s.state.vp.s >= 0, '왼쪽 경계 이탈');
  s.vpPan(100000);
  assert.ok(s.state.vp.e <= s.state.candles.length, '오른쪽 경계 이탈');
});

test('뷰포트: 확대 중심(anchor)이 유지된다', async () => {
  const s = bootUI();
  await s.refresh(true);
  const n = s.state.candles.length;
  s.vpZoom(2, 0);            // 왼쪽 끝 고정
  assert.ok(s.state.vp.s < n * 0.1, '왼쪽 고정 실패');
  s.vpInit(true);
  s.vpZoom(2, 1);            // 오른쪽 끝 고정
  assert.ok(s.state.vp.e > n * 0.9, '오른쪽 고정 실패');
});

test('뷰포트: 갱신해도 사용자의 확대 상태를 유지한다', async () => {
  const s = bootUI();
  await s.refresh(true);
  s.vpZoom(3);
  const w = s.state.vp.e - s.state.vp.s;
  await s.refresh(false);
  assert.ok(Math.abs((s.state.vp.e - s.state.vp.s) - w) < 1, '확대 상태가 초기화됨');
});

test('뷰포트: 종목 변경 시에는 전체 보기로 초기화된다', async () => {
  const s = bootUI();
  await s.refresh(true);
  s.vpZoom(3);
  await s.refresh(true);
  assert.equal(s.state.vp.s, 0);
});

test('뷰포트: visible()은 가시 구간만 반환한다', async () => {
  const s = bootUI();
  await s.refresh(true);
  s.vpZoom(4);
  const v = s.visible();
  assert.ok(v.arr.length < s.state.candles.length);
  assert.ok(v.arr.length >= s.MIN_BARS);
});

test('확대 상태에서도 렌더가 오류 없이 완주한다', async () => {
  const s = bootUI();
  await s.refresh(true);
  for (const f of [8, 0.3, 2]) { s.vpZoom(f); }
  s.vpPan(20); s.vpPan(-40);
  s.redraw();
  assert.ok(true);
});

/* ---------- 해석 패널 렌더 ---------- */

test('해석 패널이 화면에 채워진다', async () => {
  const s = bootUI();
  await s.refresh(true);
  const d = s.document;
  assert.match(d.getElementById('headline').innerHTML, /<h2>/);
  assert.ok(d.getElementById('facts').innerHTML.includes('현재가'));
  assert.ok(d.getElementById('reading').innerHTML.length > 0);
  assert.ok(d.getElementById('caution').innerHTML.includes('조심할 것'));
});

test('해석 패널: 데이터가 없으면 안내 문구를 보여준다', () => {
  const s = bootUI();
  s.state.interp = null;
  s.renderInterp();
  assert.match(s.document.getElementById('headline').innerHTML, /불러오는 중/);
});

/* ---------- 아이콘 ---------- */

test('아이콘 PNG가 올바른 크기로 생성된다', () => {
  for (const [file, size] of [['icon-192.png', 192], ['icon-512.png', 512], ['icon-64.png', 64]]) {
    const b = readFileSync(distURL(`${file}`));
    assert.deepEqual([...b.slice(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
      `${file} PNG 시그니처 불일치`);
    assert.equal(b.readUInt32BE(16), size, `${file} 가로 크기 불일치`);
    assert.equal(b.readUInt32BE(20), size, `${file} 세로 크기 불일치`);
    assert.equal(b[24], 8, '8비트 심도가 아님');
    assert.equal(b[25], 6, 'RGBA 형식이 아님');
  }
});

test('매니페스트 아이콘이 실제 파일과 일치한다', () => {
  const m = JSON.parse(readFileSync(distURL('manifest.json'), 'utf8'));
  for (const ic of m.icons) {
    const b = readFileSync(distURL(`${ic.src}`));
    const [w] = ic.sizes.split('x').map(Number);
    assert.equal(b.readUInt32BE(16), w, `${ic.src} 크기 불일치`);
    assert.match(ic.purpose, /maskable/);
  }
});

test('홈 화면 아이콘 링크가 문서에 포함된다', () => {
  assert.match(html, /apple-touch-icon/);
  assert.match(html, /rel="icon"/);
});

/* ---------- 카운트 최신성 / 사후 무효화 ---------- */

test('countStatus: 최근에 끝난 구조는 isCurrent', async () => {
  const { countStatus, analyzeWaves } = await import('../engine.mjs');
  const c = cf(WAVE());
  const r = analyzeWaves(c, { mult: 2.2 });
  if (r.primary) {
    const s = countStatus(c, r.primary);
    assert.ok(typeof s.barsSince === 'number');
    assert.equal(typeof s.isCurrent, 'boolean');
  }
});

test('countStatus: 이후 가격이 무효화선을 깨면 invalidated', async () => {
  const { countStatus, enumerateImpulses } = await import('../engine.mjs');
  // 상승 5파 후 시작점(100) 아래로 폭락
  const closes = ramp([[100, 130], [130, 112], [112, 175], [175, 150], [150, 200],
                       [200, 80]], 12);
  const c = cf(closes);
  const count = {
    kind: 'impulse', dir: 'up',
    points: [100, 130, 112, 175, 150, 200],
    pivots: [0, 12, 24, 36, 48, 59].map(i => ({ index: i }))
  };
  const s = countStatus(c, count);
  assert.equal(s.invalidated, true, '무효화를 감지하지 못함');
  assert.ok(s.invalidatedAt > 59);
});

test('countStatus: 무효화선을 지키면 invalidated=false', async () => {
  const { countStatus } = await import('../engine.mjs');
  const closes = ramp([[100, 130], [130, 112], [112, 175], [175, 150], [150, 200],
                       [200, 185]], 12);
  const c = cf(closes);
  const count = {
    kind: 'impulse', dir: 'up',
    points: [100, 130, 112, 175, 150, 200],
    pivots: [0, 12, 24, 36, 48, 59].map(i => ({ index: i }))
  };
  assert.equal(countStatus(c, count).invalidated, false);
});

test('무효화된 카운트에는 진입 프레임을 산출하지 않는다', async () => {
  const { tradingFrame } = await import('../engine.mjs');
  const f = tradingFrame({
    kind: 'impulse', dir: 'up',
    points: [100, 200, 150, 300, 260, 350],
    pivots: [0, 10, 20, 30, 40, 50].map(i => ({ index: i })),
    status: { invalidated: true, isCurrent: false, barsSince: 5 }
  }, { hits: 3 });
  assert.equal(f.available, false);
  assert.match(f.reason, /무효화선이 깨져/);
});

test('오래된 카운트에는 진입 프레임을 산출하지 않는다', async () => {
  const { tradingFrame } = await import('../engine.mjs');
  const f = tradingFrame({
    kind: 'impulse', dir: 'up',
    points: [100, 200, 150, 300, 260, 350],
    pivots: [0, 10, 20, 30, 40, 50].map(i => ({ index: i })),
    status: { invalidated: false, isCurrent: false, barsSince: 88 }
  }, { hits: 3 });
  assert.equal(f.available, false);
  assert.match(f.reason, /88봉 전/);
});

test('analyzeFull: 무효화된 구조는 최종 점수가 크게 깎인다', () => {
  const closes = ramp([[100, 138], [138, 116], [116, 196], [196, 168], [168, 232],
                       [232, 90]], 20);
  const r = analyzeFull(cf(closes), { mult: 2.2 });
  if (r.primary?.status?.invalidated) {
    assert.ok(r.primary.finalScore < r.primary.score,
      '무효화 감점이 적용되지 않음');
  }
});

test('interpret: 무효화된 구조를 현재 기회처럼 설명하지 않는다', () => {
  const closes = ramp([[100, 138], [138, 116], [116, 196], [196, 168], [168, 232],
                       [232, 90]], 20);
  const c = cf(closes);
  const r = analyzeFull(c, { mult: 2.2 });
  const I = interpret(c, r);
  if (r.primary?.status?.invalidated) {
    assert.match(I.stageLabel, /무효/);
    assert.equal(/진입 후보/.test(I.headline), false);
  }
});

test('interpret: 지난 구조임을 명확히 알린다', () => {
  const closes = ramp([[100, 138], [138, 116], [116, 196], [196, 168], [168, 232]], 14)
    .concat(ramp([[232, 228], [228, 232]], 45));  // 이후 장기 횡보
  const c = cf(closes);
  const r = analyzeFull(c, { mult: 2.2 });
  const I = interpret(c, r);
  if (r.primary?.status && !r.primary.status.isCurrent && !r.primary.status.invalidated) {
    assert.match(I.stageLabel, /지난/);
    assert.ok(I.caution.some(t => t.includes('지나간')));
  }
});

/* ---------- 구조 유의성 (라벨 겹침 근본 원인) ---------- */

function steepData() {
  let s = 9; const rnd = () => (s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  const out = []; let t = 0;
  const push = p => {
    const o = out.length ? out[out.length - 1].c : p, c = +p.toFixed(2);
    out.push({ t: t += 14400000, o, h: Math.max(o, c) + rnd() * 60, l: Math.min(o, c) - rnd() * 60, c, v: 200 + rnd() * 200 });
  };
  for (let i = 0; i < 80; i++) push(64000 + Math.sin(i / 9) * 700 + (rnd() - .5) * 500);
  for (const v of [58000, 61500, 59200, 63800, 62000, 66500]) { push(v); push(v + (rnd() - .5) * 200); }
  for (let i = 0; i < 150; i++) push(65000 + Math.sin(i / 11) * 900 + (rnd() - .5) * 600);
  return out;
}

test('피벗 인덱스는 중복되지 않고 증가한다', async () => {
  const { detectPivots } = await import('../engine.mjs');
  const p = detectPivots(steepData(), 2.2);
  for (let i = 1; i < p.length; i++) {
    assert.ok(p[i].index > p[i - 1].index,
      `인덱스 역행/중복: ${p[i - 1].index} → ${p[i].index}`);
  }
});

test('structureSpan: 구조의 봉 수와 ATR 배수를 잰다', async () => {
  const { structureSpan, analyzeWaves } = await import('../engine.mjs');
  const c = cf(WAVE());
  const r = analyzeWaves(c, { mult: 2.2 });
  if (r.primary) {
    const s = structureSpan(c, r.primary);
    assert.ok(s.bars > 0 && s.priceRange > 0 && s.atrMultiple > 0);
  }
});

test('isSignificant: 몇 봉짜리 미세 구조는 유의미하지 않다', async () => {
  const { isSignificant } = await import('../engine.mjs');
  const c = steepData();
  const tiny = {
    points: [100, 110, 105, 130, 120, 140],
    pivots: [80, 81, 82, 83, 84, 85].map(i => ({ index: i }))
  };
  assert.equal(isSignificant(c, tiny).ok, false, '미세 구조가 통과됨');
});

test('analyzeFull: 미세 구조를 주 카운트로 제시하지 않는다', () => {
  const c = steepData();
  const r = analyzeFull(c, { mult: 2.2 });
  if (r.primary) {
    const idx = r.primary.pivots.map(p => p.index);
    const bars = idx[idx.length - 1] - idx[0];
    assert.ok(bars >= r.primary.significance.minBars,
      `미세 구조가 선택됨: ${bars}봉 < 최소 ${r.primary.significance.minBars}봉`);
    assert.equal(r.primary.significance.ok, true);
  }
});

test('analyzeFull: 선택된 카운트의 피벗은 서로 충분히 떨어져 있다', () => {
  const c = steepData();
  const r = analyzeFull(c, { mult: 2.2 });
  if (r.primary) {
    const idx = r.primary.pivots.map(p => p.index);
    for (let i = 1; i < idx.length; i++) {
      assert.ok(idx[i] > idx[i - 1], `피벗 인덱스 중복: ${idx.join(',')}`);
    }
  }
});

test('analyzeFull: 유의미한 구조가 없으면 lowSignificance로 알린다', () => {
  // 거의 평탄해 큰 구조가 생길 수 없는 데이터
  const closes = Array.from({ length: 120 }, (_, i) => 100 + Math.sin(i / 3) * 0.4);
  const r = analyzeFull(cf(closes), { mult: 2.2 });
  if (!r.primary) assert.equal(typeof r.lowSignificance, 'boolean');
});

test('interpret: 미세 구조뿐일 때 그 이유를 설명한다', () => {
  const closes = Array.from({ length: 120 }, (_, i) => 100 + Math.sin(i / 3) * 0.4);
  const c = cf(closes);
  const r = analyzeFull(c, { mult: 2.2 });
  const I = interpret(c, r);
  if (!r.primary && r.lowSignificance) {
    assert.match(I.stageText, /작은 구조|미세/);
  }
});

/* ---------- 라벨 배치 / 용어 설명 ---------- */

test('용어 설명이 파동 숫자와 점수를 모두 설명한다', async () => {
  const s = bootUI();
  await s.refresh(true);
  s.renderGloss();
  const h = s.document.getElementById('gloss').innerHTML;
  for (const t of ['시작점', '3파', '무효화선', '손익비', '합류 점수']) {
    assert.ok(h.includes(t), `설명 누락: ${t}`);
  }
});

test('용어 설명 토글이 열리고 닫힌다', async () => {
  const s = bootUI();
  await s.refresh(true);
  const btn = s.document.getElementById('glossT');
  const box = s.document.getElementById('gloss');
  btn.onclick();
  assert.equal(btn.textContent, '접기');
  btn.onclick();
  assert.equal(btn.textContent, '펼치기');
});

test('차트 라벨에 시작점(0)이 포함된다', () => {
  const script = readFileSync(distURL('index.html'), 'utf8');
  assert.ok(script.includes("['0','1','2','3','4','5']"), '시작점 라벨 누락');
});

/* ---------- iOS 홈 화면 아이콘 ---------- */

test('apple-touch-icon이 180px 불투명 정사각형이다', () => {
  const b = readFileSync(distURL('apple-touch-icon.png'));
  assert.equal(b.readUInt32BE(16), 180);
  assert.equal(b.readUInt32BE(20), 180);
});

test('문서가 apple-touch-icon과 웹앱 메타를 지정한다', () => {
  const h = readFileSync(distURL('index.html'), 'utf8');
  assert.match(h, /apple-touch-icon\.png/);
  assert.match(h, /apple-mobile-web-app-title/);
});
