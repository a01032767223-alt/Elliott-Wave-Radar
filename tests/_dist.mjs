/* 빌드 산출물 경로를 찾는다.
   개발 트리(tests/../dist)와 배포 폴더(tests/..) 양쪽에서 동작해야 한다. */
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const candidates = ['../dist/', '../'];
let base = null;
for (const c of candidates) {
  const p = new URL(c + 'index.html', import.meta.url);
  if (existsSync(fileURLToPath(p))) { base = new URL(c, import.meta.url); break; }
}
if (!base) throw new Error('빌드 산출물을 찾을 수 없습니다. 먼저 `node build.mjs ./dist`를 실행하세요.');

export const distURL = (name) => new URL(name, base);
