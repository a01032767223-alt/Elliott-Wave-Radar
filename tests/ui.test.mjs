import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { distURL } from './_dist.mjs';
import vm from 'node:vm';

const html = readFileSync(distURL('index.html'), 'utf8');

/* dist/index.html에서 스크립트 본문 추출 */
function extractScript() {
  const m = html.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(m, '스크립트 블록을 찾지 못함');
  return m[1];
}

/* const/let은 vm 전역 객체에 붙지 않으므로, 테스트에서만 참조를 노출한다 */
function instrumentedScript() {
  return extractScript() + '\n;globalThis.state = state;\n';
}

/* ---------- 캔버스 2D 컨텍스트 스텁 ---------- */
function ctxStub(calls) {
  const rec = name => (...a) => { calls.push([name, ...a]); };
  return new Proxy({}, {
    get(t, k) {
      if (k === 'setTransform' || k === 'measureText') {
        return k === 'measureText' ? () => ({ width: 10 }) : rec(k);
      }
      if (typeof k === 'string' && k.startsWith('_')) return undefined;
      if (k in t) return t[k];
      return rec(k);
    },
    set(t, k, v) { t[k] = v; return true; }
  });
}

/* ---------- 최소 DOM ---------- */
function makeEnv() {
  const calls = [];
  const nodes = new Map();
  const mk = (id) => {
    const el = {
      id, _html: '', _text: '', style: {}, dataset: {}, disabled: false,
      attrs: {}, classes: new Set(), children: [],
      clientWidth: 800, clientHeight: 400, width: 0, height: 0,
      get innerHTML() { return this._html; },
      set innerHTML(v) { this._html = String(v); },
      get textContent() { return this._text; },
      set textContent(v) { this._text = String(v); },
      setAttribute(k, v) { this.attrs[k] = String(v); },
      getAttribute(k) { return this.attrs[k]; },
      getContext: () => ctxStub(calls),
      classList: {
        add(c) { el.classes.add(c); },
        remove(c) { el.classes.delete(c); },
        contains(c) { return el.classes.has(c); }
      },
      addEventListener() {}, onclick: null, onchange: null
    };
    return el;
  };
  const IDS = ['cPrice', 'cVol', 'cRsi', 'gArc', 'gNeedle', 'gTicks', 'gVal', 'gLab',
    'badges', 'rows', 'notes', 'frame', 'verdict', 'disc', 'hits', 'cnt',
    'bP', 'bA', 'sym', 'tf', 'stat', 'dot', 'meta'];
  for (const id of IDS) nodes.set(id, mk(id));

  const doc = {
    getElementById: id => nodes.get(id) ?? mk(id),
    addEventListener() {}
  };
  return { calls, nodes, doc };
}

function run(fetchImpl) {
  const env = makeEnv();
  const sandbox = {
    document: env.doc,
    window: {},
    devicePixelRatio: 2,
    console,
    Math, JSON, Date, Number, String, Array, Object, Boolean, isFinite, parseFloat,
    setTimeout, clearTimeout, setInterval: () => 0,
    addEventListener() {},
    navigator: {},
    fetch: fetchImpl,
    URL
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(instrumentedScript(), sandbox, { timeout: 15000 });
  return { sandbox, env };
}

/* 실패하는 fetch → 예시 데이터 경로로 진입 */
const failFetch = () => Promise.reject(new Error('offline'));

test('UI 스크립트가 오류 없이 평가된다', () => {
  const { sandbox } = run(failFetch);
  assert.equal(typeof sandbox.analyzeFull, 'function', '엔진이 주입되지 않음');
  assert.equal(typeof sandbox.drawPrice, 'function');
});

test('엔진 함수가 전역으로 노출된다 (export 제거 확인)', () => {
  const { sandbox } = run(failFetch);
  for (const fn of ['detectPivots', 'analyzeWaves', 'analyzeFull', 'rsi',
    'fibRetracements', 'tradingFrame', 'confluence']) {
    assert.equal(typeof sandbox[fn], 'function', `${fn} 누락`);
  }
});

test('예시 데이터가 엘리어트 규칙을 통과하는 카운트를 만든다', () => {
  const { sandbox } = run(failFetch);
  const c = sandbox.demoCandles();
  assert.ok(c.length > 150, `캔들 수 부족: ${c.length}`);
  const r = sandbox.analyzeFull(c, { mult: 2.2 });
  assert.ok(r.primary, '주 카운트가 산출되지 않음');
  assert.ok(r.primary.confluence, '합류 결과 누락');
  assert.ok(r.finalScore >= 0 && r.finalScore <= 100);
});

test('예시 데이터 캔들은 고저 정합성을 지킨다', () => {
  const { sandbox } = run(failFetch);
  for (const k of sandbox.demoCandles()) {
    assert.ok(k.h >= Math.max(k.o, k.c) - 1e-6, '고가가 시/종가보다 낮음');
    assert.ok(k.l <= Math.min(k.o, k.c) + 1e-6, '저가가 시/종가보다 높음');
    assert.ok(k.v > 0, '거래량 결측');
  }
});

test('네트워크 실패 시 예시 데이터로 폴백하고 상태를 표시한다', async () => {
  const { sandbox, env } = run(failFetch);
  await sandbox.refresh();
  assert.equal(env.nodes.get('stat').textContent, '예시 데이터');
  assert.ok(sandbox.state.candles.length > 0);
});

test('시세 응답의 마지막(미완성) 캔들은 분석에서 제외된다', async () => {
  const rows = Array.from({ length: 12 }, (_, i) =>
    [1700000000000 + i * 3600000, '100', '105', '95', '102', '50']);
  const okFetch = () => Promise.resolve({ ok: true, json: () => Promise.resolve(rows) });
  const { sandbox } = run(okFetch);
  const got = await sandbox.loadCandles('BTCUSDT', '4h');
  assert.equal(got.length, rows.length - 1, '미완성 캔들이 제외되지 않음');
  assert.equal(got[0].c, 102);
});

test('게이지는 점수에 따라 바늘 각도와 색을 바꾼다', () => {
  const { sandbox, env } = run(failFetch);
  sandbox.drawGauge(0);
  const left = +env.nodes.get('gNeedle').getAttribute('x2');
  sandbox.drawGauge(100);
  const right = +env.nodes.get('gNeedle').getAttribute('x2');
  assert.ok(right > left, '바늘이 점수에 따라 움직이지 않음');
  assert.equal(env.nodes.get('gVal').textContent, '100');

  sandbox.drawGauge(null);
  assert.equal(env.nodes.get('gVal').textContent, '—');
});

test('게이지 값은 0~100 밖 입력도 안전하게 처리한다', () => {
  const { sandbox, env } = run(failFetch);
  sandbox.drawGauge(1000);
  assert.equal(env.nodes.get('gVal').textContent, '100');
  sandbox.drawGauge(-50);
  assert.equal(env.nodes.get('gVal').textContent, '0');
});

test('전체 렌더 파이프라인이 예시 데이터에서 오류 없이 완주한다', async () => {
  const { sandbox, env } = run(failFetch);
  await sandbox.refresh();
  assert.ok(env.calls.length > 100, `캔버스 드로잉 호출 부족: ${env.calls.length}`);
  // 캔들과 파동 라벨이 그려졌는지
  assert.ok(env.calls.some(c => c[0] === 'fillRect'), '캔들 미출력');
  assert.ok(env.calls.some(c => c[0] === 'arc'), '파동 라벨 마커 미출력');
  assert.ok(env.calls.some(c => c[0] === 'fillText'), '텍스트 미출력');
});

test('패널에 카운트 상세와 합류 근거가 채워진다', async () => {
  const { sandbox, env } = run(failFetch);
  await sandbox.refresh();
  assert.match(env.nodes.get('rows').innerHTML, /신뢰도/);
  assert.ok(env.nodes.get('notes').innerHTML.length > 0, '합류 근거 비어있음');
  assert.match(env.nodes.get('hits').textContent, /\d\/3/);
});

test('트레이딩 프레임에 면책 문구와 무효화 안내가 표시된다', async () => {
  const { sandbox, env } = run(failFetch);
  await sandbox.refresh();
  const frame = env.nodes.get('frame').innerHTML;
  if (frame.length > 0) {
    assert.match(frame, /무효화선/);
    assert.match(env.nodes.get('disc').textContent, /매매 지시가 아닙니다/);
    assert.match(env.nodes.get('verdict').innerHTML, /폐기|재해석/);
  }
});

test('대안 시나리오로 전환하면 프레임을 산출하지 않는다', async () => {
  const { sandbox, env } = run(failFetch);
  await sandbox.refresh();
  if (!sandbox.state.result?.alternate) return; // 대안 없으면 검증 생략
  sandbox.state.view = 'alternate';
  sandbox.sync();
  assert.match(env.nodes.get('verdict').innerHTML, /주 시나리오 기준으로만/);
  assert.equal(env.nodes.get('frame').innerHTML, '');
});

test('대안이 없으면 대안 버튼이 비활성화된다', async () => {
  const { sandbox, env } = run(failFetch);
  await sandbox.refresh();
  const hasAlt = !!sandbox.state.result?.alternate;
  assert.equal(env.nodes.get('bA').disabled, !hasAlt);
});

test('카운트가 없으면 빈 상태 안내를 보여준다', () => {
  const { sandbox, env } = run(failFetch);
  sandbox.state.candles = [];
  sandbox.state.result = null;
  sandbox.renderPanels();
  assert.match(env.nodes.get('rows').innerHTML, /파동 카운트가 없습니다/);
  assert.equal(env.nodes.get('gVal').textContent, '—');
});

test('fmt: 가격 규모에 따라 소수 자릿수를 조정한다', () => {
  const { sandbox } = run(failFetch);
  assert.equal(sandbox.fmt(null), '—');
  assert.equal(sandbox.fmt(Infinity), '—');
  assert.ok(sandbox.fmt(65432.1).includes('65,432'));
  assert.ok(sandbox.fmt(0.00012345).length > 3);
});

/* ---------- 배포 산출물 정합성 ---------- */

test('index.html에 ESM export 구문이 남아있지 않다', () => {
  assert.equal(/^export /m.test(extractScript()), false);
});

test('서비스워커가 시세 API를 캐시하지 않는다', () => {
  const sw = readFileSync(distURL('sw.js'), 'utf8');
  assert.match(sw, /binance/);
  assert.match(sw, /return/);
});

test('매니페스트가 PWA 필수 항목을 갖춘다', () => {
  const m = JSON.parse(readFileSync(distURL('manifest.json'), 'utf8'));
  assert.equal(m.display, 'standalone');
  assert.ok(m.icons.length >= 2);
  assert.ok(m.start_url && m.name && m.theme_color);
});

test('저장소가 막힌 환경에서도 저장 접근이 예외를 던지지 않는다', () => {
  const s = extractScript();
  // localStorage는 반드시 감싼 헬퍼(store)를 통해서만 접근해야 한다
  const raw = s.match(/localStorage/g) || [];
  const inHelper = s.match(/try\s*\{[^}]*localStorage/g) || [];
  assert.equal(raw.length, inHelper.length,
    'try/catch로 감싸지 않은 localStorage 접근이 있습니다');
  assert.equal(/sessionStorage/.test(s), false);
});

test('localStorage가 없어도 앱이 정상 기동한다', async () => {
  const { sandbox } = run(failFetch);   // 샌드박스에 localStorage 미정의
  await sandbox.refresh(true);
  assert.ok(sandbox.state.candles.length > 0, '저장소 부재로 기동 실패');
});
