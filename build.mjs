/**
 * 빌드: engine.mjs를 template.html의 마커 위치에 주입해 단일 index.html을 만든다.
 * 엔진은 engine.mjs 하나만 유지되므로 테스트 대상과 배포 코드가 항상 동일하다.
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';

const OUT = process.argv[2] || './dist';
mkdirSync(OUT, { recursive: true });

const engineSrc = readFileSync('./engine.mjs', 'utf8');
const start = engineSrc.indexOf('/*==ENGINE_START==*/');
const end = engineSrc.indexOf('/*==ENGINE_END==*/');
if (start < 0 || end < 0) throw new Error('엔진 마커를 찾을 수 없습니다');

// ESM export 제거 → 브라우저 전역 스크립트로 사용
const engine = engineSrc
  .slice(start, end + '/*==ENGINE_END==*/'.length)
  .replace(/^export function /gm, 'function ')
  .replace(/^export const /gm, 'const ');

const tpl = readFileSync('./template.html', 'utf8');
if (!tpl.includes('/*==ENGINE_INJECT==*/')) throw new Error('주입 마커 없음');
const html = tpl.replace('/*==ENGINE_INJECT==*/', engine);

writeFileSync(`${OUT}/index.html`, html);

/* PWA 매니페스트 */
writeFileSync(`${OUT}/manifest.json`, JSON.stringify({
  name: 'Elliott Wave Radar',
  short_name: 'EW Radar',
  description: '엘리어트 파동 자동 카운팅과 피보나치·거래량·RSI 합류 분석',
  start_url: './',
  scope: './',
  display: 'standalone',
  background_color: '#0A1E28',
  theme_color: '#0A1E28',
  orientation: 'any',
  icons: [
    { src: 'icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any maskable' },
    { src: 'icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any maskable' }
  ]
}, null, 2));

/* 서비스워커 — 앱 셸만 캐시, 시세는 항상 네트워크 우선 */
writeFileSync(`${OUT}/sw.js`, `const C='ewr-v8';
const SHELL=['./','./index.html','./manifest.json'];
self.addEventListener('install',e=>{
  e.waitUntil(caches.open(C).then(c=>c.addAll(SHELL)).then(()=>self.skipWaiting()));
});
self.addEventListener('activate',e=>{
  e.waitUntil(caches.keys().then(k=>Promise.all(
    k.filter(x=>x!==C).map(x=>caches.delete(x)))).then(()=>self.clients.claim()));
});
self.addEventListener('fetch',e=>{
  const u=new URL(e.request.url);
  // 시세 API는 캐시하지 않는다 — 오래된 가격을 보여주면 안 됨
  if(u.hostname.includes('binance')) return;
  if(e.request.mode==='navigate'){
    e.respondWith(fetch(e.request).catch(()=>caches.match('./index.html')));
    return;
  }
  e.respondWith(caches.match(e.request).then(r=>r||fetch(e.request)));
});
`);

/* ---------- 빌드 무결성 검사 ----------
 * 테스트는 engine.mjs를 직접 불러 검사하므로, 함수가 주입 구간 밖에 있어도
 * 전부 통과한다. 실제로 그런 일이 있었다: 새로 추가한 함수들이
 * ENGINE_END 뒤에 붙어 index.html에 들어가지 않았고, 테스트는 모두 녹색인데
 * 앱은 화면 절반이 비어 있었다. 그래서 빌드 결과물을 직접 검사한다.
 */
const declared = [...engineSrc.matchAll(/^export\s+function\s+([A-Za-z0-9_$]+)/gm)]
  .map(m => m[1]);
const missing = declared.filter(n =>
  !new RegExp(`function\\s+${n}\\s*\\(`).test(html));
if (missing.length) {
  console.error('빌드 실패 — 다음 함수가 index.html에 주입되지 않았습니다:');
  console.error('  ' + missing.join(', '));
  console.error('  ENGINE_START ~ ENGINE_END 구간 안에 있는지 확인하세요.');
  process.exit(1);
}

// 주입 구간 밖에 코드가 남아 있으면 알린다
const after = engineSrc.split('/*==ENGINE_END==*/')[1] || '';
if (after.trim()) {
  console.error('빌드 실패 — ENGINE_END 뒤에 코드가 남아 있습니다. 이 부분은 앱에 포함되지 않습니다.');
  process.exit(1);
}

const bytes = Buffer.byteLength(html, 'utf8');
console.log(`빌드 완료 → ${OUT}/index.html (${(bytes / 1024).toFixed(1)} KB, 엔진 함수 ${declared.length}개 확인)`);
