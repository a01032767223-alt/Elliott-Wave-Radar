import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { distURL } from './_dist.mjs';

const html = readFileSync(distURL('index.html'), 'utf8');

/* 바이낸스 24시간 티커 응답 목업 */
function tickers() {
  const mk = (s, chg, vol) => ({ symbol: s, priceChangePercent: String(chg), quoteVolume: String(vol) });
  return [
    mk('BTCUSDT', 1.23, 9_000_000_000),
    mk('ETHUSDT', -0.87, 4_000_000_000),
    mk('DOGEUSDT', 5.5, 800_000_000),
    mk('LINKUSDT', 2.1, 300_000_000),
    mk('PEPEUSDT', -3.4, 250_000_000),
    mk('SOLUSDT', 0.4, 1_500_000_000),
    mk('ETHBTC', 0.1, 700_000_000),          // USDT 아님 → 제외
    mk('BTCUPUSDT', 9.9, 50_000_000),        // 레버리지 토큰 → 제외
    mk('DEADUSDT', 0, 0)                     // 거래대금 0 → 제외
  ];
}

function boot({ tickerOk = true, klineOk = false, storage = true } = {}) {
  const script = html.match(/<script>([\s\S]*?)<\/script>/)[1] +
    '\n;globalThis.state=state;globalThis.market=market;globalThis.favs=()=>favs;' +
    'globalThis.loadMarket=loadMarket;globalThis.renderList=renderList;' +
    'globalThis.openSheet=openSheet;globalThis.closeSheet=closeSheet;' +
    'globalThis.pickSymbol=pickSymbol;globalThis.toggleFav=toggleFav;' +
    'globalThis.store=store;globalThis.FALLBACK=FALLBACK;\n';

  const nodes = new Map();
  const mk = id => {
    const el = {
      id, _html: '', _text: '', value: '', attrs: {}, style: {}, disabled: false,
      clientWidth: 800, clientHeight: 400, width: 0, height: 0,
      get innerHTML() { return this._html; }, set innerHTML(v) { this._html = String(v); },
      get textContent() { return this._text; }, set textContent(v) { this._text = String(v); },
      setAttribute(k, v) { this.attrs[k] = String(v); },
      getAttribute(k) { return this.attrs[k]; },
      hasAttribute(k) { return k in this.attrs; },
      removeAttribute(k) { delete this.attrs[k]; },
      classList: { add() {}, remove() {}, contains: () => false },
      getContext: () => new Proxy({}, { get: (t, k) => k === 'measureText' ? () => ({ width: 8 }) : () => {}, set: () => true }),
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 400 }),
      addEventListener() {}, setPointerCapture() {}, focus() {},
      onclick: null, onchange: null, oninput: null
    };
    return el;
  };
  const doc = {
    getElementById: id => nodes.get(id) ?? (nodes.set(id, mk(id)), nodes.get(id)),
    addEventListener() {}
  };

  const mem = new Map();
  const ls = storage ? {
    getItem: k => mem.has(k) ? mem.get(k) : null,
    setItem: (k, v) => mem.set(k, String(v)),
    removeItem: k => mem.delete(k)
  } : undefined;

  const fetchImpl = (url) => {
    if (String(url).includes('ticker/24hr')) {
      return tickerOk
        ? Promise.resolve({ ok: true, json: () => Promise.resolve(tickers()) })
        : Promise.reject(new Error('offline'));
    }
    return klineOk
      ? Promise.resolve({ ok: true, json: () => Promise.resolve([]) })
      : Promise.reject(new Error('offline'));
  };

  const sandbox = {
    document: doc, devicePixelRatio: 2, console, Math, JSON, Date, Number, String,
    Array, Object, Boolean, isFinite, parseFloat, parseInt, RegExp,
    setTimeout, clearTimeout, setInterval: () => 0, addEventListener() {},
    navigator: {}, fetch: fetchImpl, URL, localStorage: ls
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(script, sandbox, { timeout: 15000 });
  return { sandbox, nodes };
}

/* ---------- 목록 로드 ---------- */

test('전체 USDT 거래쌍을 불러온다', async () => {
  const { sandbox } = boot();
  const list = await sandbox.loadMarket();
  const syms = list.map(i => i.symbol);
  assert.ok(syms.includes('DOGEUSDT'), '기본 4종목 외 종목이 없음');
  assert.ok(syms.includes('PEPEUSDT'));
});

test('USDT 이외 거래쌍은 제외한다', async () => {
  const { sandbox } = boot();
  const list = await sandbox.loadMarket();
  assert.equal(list.some(i => i.symbol === 'ETHBTC'), false);
});

test('레버리지 토큰은 제외한다', async () => {
  const { sandbox } = boot();
  const list = await sandbox.loadMarket();
  assert.equal(list.some(i => i.symbol === 'BTCUPUSDT'), false, '레버리지 토큰 포함됨');
});

test('거래대금 0인 종목은 제외한다', async () => {
  const { sandbox } = boot();
  const list = await sandbox.loadMarket();
  assert.equal(list.some(i => i.symbol === 'DEADUSDT'), false);
});

test('거래대금 순으로 정렬된다', async () => {
  const { sandbox } = boot();
  const list = await sandbox.loadMarket();
  for (let i = 1; i < list.length; i++) {
    assert.ok(list[i - 1].vol >= list[i].vol, '정렬 어긋남');
  }
  assert.equal(list[0].base, 'BTC');
});

test('등락률을 함께 가져온다', async () => {
  const { sandbox } = boot();
  const list = await sandbox.loadMarket();
  const doge = list.find(i => i.base === 'DOGE');
  assert.equal(doge.change, 5.5);
});

test('목록 요청이 실패하면 기본 종목으로 대체한다', async () => {
  const { sandbox } = boot({ tickerOk: false });
  const list = await sandbox.loadMarket();
  assert.ok(list.length > 0, '대체 목록이 비어 있음');
  assert.ok(list.some(i => i.base === 'BTC'));
});

test('목록은 캐시되어 반복 호출해도 재요청하지 않는다', async () => {
  const { sandbox } = boot();
  const a = await sandbox.loadMarket();
  const b = await sandbox.loadMarket();
  assert.equal(a, b, '캐시가 동작하지 않음');
});

/* ---------- 검색 ---------- */

test('티커 일부만 입력해도 검색된다', async () => {
  const { sandbox, nodes } = boot();
  await sandbox.loadMarket();
  sandbox.renderList('DOG');
  const h = nodes.get('list').innerHTML;
  assert.ok(h.includes('DOGEUSDT'), 'DOGE를 찾지 못함');
  assert.equal(h.includes('BTCUSDT'), false, '무관한 종목이 포함됨');
});

test('소문자로 검색해도 찾는다', async () => {
  const { sandbox, nodes } = boot();
  await sandbox.loadMarket();
  sandbox.renderList('pepe');
  assert.ok(nodes.get('list').innerHTML.includes('PEPEUSDT'));
});

test('결과가 없으면 안내 문구를 보여준다', async () => {
  const { sandbox, nodes } = boot();
  await sandbox.loadMarket();
  sandbox.renderList('ZZZZQQ');
  assert.match(nodes.get('list').innerHTML, /해당하는 종목이 없습니다/);
});

test('검색어가 없으면 즐겨찾기를 먼저 보여준다', async () => {
  const { sandbox, nodes } = boot();
  await sandbox.loadMarket();
  sandbox.renderList('');
  const h = nodes.get('list').innerHTML;
  assert.ok(h.indexOf('즐겨찾기') >= 0, '즐겨찾기 구분이 없음');
  assert.ok(h.indexOf('즐겨찾기') < h.indexOf('거래대금 순'), '즐겨찾기가 아래에 있음');
});

test('검색 결과 건수를 표시한다', async () => {
  const { sandbox, nodes } = boot();
  await sandbox.loadMarket();
  sandbox.renderList('BTC');
  assert.match(nodes.get('qStat').textContent, /검색 결과/);
});

/* ---------- 선택 / 즐겨찾기 ---------- */

test('종목을 고르면 상태와 표시가 바뀐다', async () => {
  const { sandbox, nodes } = boot();
  await sandbox.loadMarket();
  sandbox.pickSymbol('DOGEUSDT');
  assert.equal(sandbox.state.sym, 'DOGEUSDT');
  assert.equal(nodes.get('symLab').textContent, 'DOGE');
});

test('선택한 종목은 다음 실행 때 복원된다', async () => {
  const { sandbox } = boot();
  await sandbox.loadMarket();
  sandbox.pickSymbol('LINKUSDT');
  assert.equal(sandbox.store.get('ewr.sym', null), 'LINKUSDT');
});

test('종목 선택 시 시트가 닫힌다', async () => {
  const { sandbox, nodes } = boot();
  await sandbox.openSheet();
  sandbox.pickSymbol('SOLUSDT');
  assert.equal(nodes.get('sheet').hasAttribute('hidden'), true);
});

test('즐겨찾기를 추가하고 해제할 수 있다', async () => {
  const { sandbox } = boot();
  await sandbox.loadMarket();
  const before = sandbox.favs().includes('DOGEUSDT');
  sandbox.toggleFav('DOGEUSDT');
  assert.notEqual(sandbox.favs().includes('DOGEUSDT'), before);
  sandbox.toggleFav('DOGEUSDT');
  assert.equal(sandbox.favs().includes('DOGEUSDT'), before);
});

test('즐겨찾기는 저장된다', async () => {
  const { sandbox } = boot();
  await sandbox.loadMarket();
  sandbox.toggleFav('PEPEUSDT');
  assert.ok(sandbox.store.get('ewr.favs', []).includes('PEPEUSDT'));
});

test('저장소가 없어도 즐겨찾기 조작이 예외를 던지지 않는다', async () => {
  const { sandbox } = boot({ storage: false });
  await sandbox.loadMarket();
  sandbox.toggleFav('DOGEUSDT');
  assert.ok(sandbox.favs().includes('DOGEUSDT'), '메모리 상태도 반영되지 않음');
});

/* ---------- 시트 동작 ---------- */

test('시트를 열면 목록이 채워지고 닫으면 감춰진다', async () => {
  const { sandbox, nodes } = boot();
  await sandbox.openSheet();
  assert.equal(nodes.get('sheet').hasAttribute('hidden'), false);
  assert.ok(nodes.get('list').innerHTML.length > 0);
  sandbox.closeSheet();
  assert.equal(nodes.get('sheet').hasAttribute('hidden'), true);
});

test('현재 선택된 종목이 목록에 표시된다', async () => {
  const { sandbox, nodes } = boot();
  await sandbox.loadMarket();
  sandbox.state.sym = 'ETHUSDT';
  sandbox.renderList('ETH');
  assert.match(nodes.get('list').innerHTML, /aria-current="true"/);
});

test('목록 렌더링은 표시 개수를 제한한다', async () => {
  const { sandbox, nodes } = boot();
  await sandbox.loadMarket();
  sandbox.renderList('');
  const count = (nodes.get('list').innerHTML.match(/class="it"/g) || []).length;
  assert.ok(count <= 130, `표시 개수 과다: ${count}`);
});
