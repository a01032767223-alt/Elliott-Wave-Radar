/**
 * 빌드 결과물(index.html) 스모크 테스트.
 *
 * 기존 테스트는 engine.mjs를 직접 불러 검사한다. 그래서 함수가 주입 구간
 * 밖에 있어도 전부 통과했고, 실제로 앱 화면 절반이 비어 있는데 테스트는
 * 모두 녹색인 일이 있었다. 여기서는 실제로 만들어진 index.html을 브라우저
 * 유사 환경에서 실행해, 예외 없이 주요 패널이 채워지는지 확인한다.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

let JSDOM;
try { ({ JSDOM } = await import('jsdom')); } catch { JSDOM = null; }

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');

test('빌드 결과물에 엔진 함수가 모두 주입돼 있다', () => {
  const src = readFileSync(new URL('../engine.mjs', import.meta.url), 'utf8');
  const declared = [...src.matchAll(/^export\s+function\s+([A-Za-z0-9_$]+)/gm)].map(m => m[1]);
  assert.ok(declared.length > 30, '엔진 함수를 찾지 못했다');
  const missing = declared.filter(n => !new RegExp(`function\\s+${n}\\s*\\(`).test(html));
  assert.deepEqual(missing, [], `index.html에 빠진 함수: ${missing.join(', ')}`);
});

test('ENGINE_END 뒤에 코드가 남아 있지 않다', () => {
  const src = readFileSync(new URL('../engine.mjs', import.meta.url), 'utf8');
  const after = src.split('/*==ENGINE_END==*/')[1] || '';
  assert.equal(after.trim(), '', '주입 구간 밖의 코드는 앱에 포함되지 않는다');
});

test('앱이 예외 없이 화면을 채운다', { skip: !JSDOM && 'jsdom 미설치' }, async () => {
  const H = 864e5;
  const k = []; let p = 74000, t = 0;
  const push = (x, v) => { k.push([t, x, x * 1.01, x * 0.99, x, v, t + H, 0, 0, 0, 0, 0]); t += H; };
  push(p, 100);
  // 하락 충격파 이후 2파 되돌림이 진행 중인 상황
  for (const l of [
    { bars: 26, to: 68000, v: 120 }, { bars: 14, to: 74000, v: 80 },
    { bars: 30, to: 58000, v: 200 }, { bars: 16, to: 64000, v: 90 },
    { bars: 22, to: 52000, v: 170 }, { bars: 18, to: 61000, v: 95 }
  ]) { const st = (l.to - p) / l.bars; for (let i = 0; i < l.bars; i++) { p += st; push(p, l.v); } }

  const dom = new JSDOM(html, { runScripts: 'outside-only', pretendToBeVisual: true, url: 'https://x.test/' });
  const w = dom.window;
  w.fetch = async () => ({ ok: true, json: async () => k });
  w.HTMLCanvasElement.prototype.getContext = () => new Proxy({}, {
    get: (_, key) => key === 'measureText' ? (() => ({ width: 10 }))
      : key === 'canvas' ? { width: 800, height: 400 } : (() => {})
  });
  const errs = [];
  w.addEventListener('error', e => errs.push(e.error || e.message));
  const script = html.match(/<script(?![^>]*src=)[^>]*>([\s\S]*?)<\/script>/)[1];
  try { w.eval(script); } catch (e) { errs.push(e); }
  await new Promise(r => setTimeout(r, 1200));

  const txt = (id) => (w.document.getElementById(id)?.textContent || '').trim();
  const stab = txt('stabBadge');
  const head = txt('headline');
  w.close();

  assert.deepEqual(errs.map(e => e?.message ?? String(e)), [], '실행 중 예외가 발생했다');
  assert.ok(head.length > 0, '지금 상황 읽기가 비어 있다');
  assert.notEqual(stab, '—', '판정 복기가 초기 상태 그대로다 — 렌더가 중단됐다는 뜻');
});
