/**
 * 앱 아이콘 생성기.
 * 외부 이미지 라이브러리 없이 zlib(내장)만으로 PNG를 직접 인코딩한다.
 * 디자인: 해도 계기판 컨셉 — 심해 청록 바탕, 황동 반원 눈금,
 *         그 위를 지나는 엘리어트 5파 궤적(상승 적색). 작은 크기에서도 파동이 읽히도록 굵게.
 */
import { deflateSync } from 'node:zlib';
import { writeFileSync } from 'node:fs';

/* ---------- PNG 인코딩 ---------- */
function crc32(buf) {
  let c, table = crc32.t;
  if (!table) {
    table = crc32.t = [];
    for (let n = 0; n < 256; n++) {
      c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      table[n] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) crc = table[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function encodePNG(w, h, rgba) {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 4 + 1)] = 0; // filter: none
    rgba.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0))
  ]);
}

/* ---------- 기하 계산 ---------- */
const hex = h => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
const ABYSS = hex('#0A1E28');
const DEEP = hex('#123243');
const BRASS = hex('#C9A227');
const RISE = hex('#E4574C');
const FOAM = hex('#EAF2F3');

// 점-선분 거리
function distSeg(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1, dy = y2 - y1;
  const L = dx * dx + dy * dy;
  let t = L === 0 ? 0 : ((px - x1) * dx + (py - y1) * dy) / L;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}
function distPoly(px, py, pts) {
  let m = Infinity;
  for (let i = 1; i < pts.length; i++) {
    const d = distSeg(px, py, pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1]);
    if (d < m) m = d;
  }
  return m;
}
// 둥근 사각형 SDF (음수 = 내부)
function sdRoundRect(px, py, cx, cy, hw, hh, r) {
  const qx = Math.abs(px - cx) - (hw - r), qy = Math.abs(py - cy) - (hh - r);
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}

/**
 * 한 픽셀(서브샘플 좌표)의 색을 결정한다. 좌표계는 0~1 정규화.
 * maskable 아이콘을 고려해 주요 도형은 중앙 80% 안전영역에 배치.
 * flat=true면 모서리를 둥글게 깎지 않고 정사각형을 꽉 채운다
 * (iOS 홈 화면은 자체적으로 모서리를 깎으므로, 투명 모서리를 두면 검게 비친다).
 */
function shade(u, v, flat) {
  let col = null, a = 0;

  // 배경: 둥근 사각형 + 미세한 수직 그라데이션(심해 느낌)
  if (!flat) {
    const bg = sdRoundRect(u, v, .5, .5, .5, .5, .22);
    if (bg > 0) return [0, 0, 0, 0];
  }
  const g = Math.min(1, Math.max(0, (v - .1) / .9));
  col = [
    Math.round(DEEP[0] + (ABYSS[0] - DEEP[0]) * g),
    Math.round(DEEP[1] + (ABYSS[1] - DEEP[1]) * g),
    Math.round(DEEP[2] + (ABYSS[2] - DEEP[2]) * g)
  ];
  a = 1;

  const put = (c, alpha) => {
    if (alpha <= 0) return;
    const k = Math.min(1, alpha);
    col = [
      Math.round(col[0] * (1 - k) + c[0] * k),
      Math.round(col[1] * (1 - k) + c[1] * k),
      Math.round(col[2] * (1 - k) + c[2] * k)
    ];
  };
  const AA = 0.006; // 안티에일리어싱 폭
  const band = d => Math.max(0, Math.min(1, (AA - d) / AA + 1)); // d<=0 → 1

  /* 반원 계기 눈금 (황동) — 하단 중앙 기준 */
  const gx = .5, gy = .74, R = .335;
  const dr = Math.abs(Math.hypot(u - gx, v - gy) - R);
  const ang = Math.atan2(gy - v, u - gx); // 위쪽이 양수
  if (ang >= 0.06 && ang <= Math.PI - 0.06) {
    put(hex('#1D4356'), band(dr - .022));       // 눈금 베이스 링
  }
  // 눈금 마크
  for (let i = 0; i <= 8; i++) {
    const t = 0.10 + (Math.PI - 0.20) * (i / 8);
    const maj = i % 4 === 0;
    const r1 = R + .018, r2 = R + (maj ? .052 : .038);
    const x1 = gx + r1 * Math.cos(t), y1 = gy - r1 * Math.sin(t);
    const x2 = gx + r2 * Math.cos(t), y2 = gy - r2 * Math.sin(t);
    const d = distSeg(u, v, x1, y1, x2, y2);
    put(maj ? BRASS : hex('#3A6376'), band(d - (maj ? .017 : .011)));
  }

  /* 엘리어트 5파 궤적 — 이 아이콘의 주인공.
     원형 마스크에서 잘리지 않도록 중앙 기준 88%로 축소해 안전영역 안에 둔다. */
  const K = 0.88;
  const wave = [
    [.175, .705], [.315, .545], [.245, .625],
    [.520, .335], [.430, .445], [.815, .215]
  ].map(([x, y]) => [.5 + (x - .5) * K, .5 + (y - .5) * K]);
  const dw = distPoly(u, v, wave);
  put(RISE, band(dw - .049));                    // 궤적 본체
  put(hex('#F08A80'), band(dw - .021) * .55);    // 상단 하이라이트

  /* 파동 전환점 마커 — 측량 표지 느낌 */
  for (const [mx, my] of [wave[1], wave[3], wave[5]]) {
    const d = Math.hypot(u - mx, v - my) - .058;
    put(ABYSS, band(d));
    put(BRASS, band(Math.abs(d + .019) - .017));
  }

  /* 계기 바늘 축 */
  const dh = Math.hypot(u - gx, v - gy) - .036;
  put(ABYSS, band(dh));
  put(BRASS, band(Math.abs(dh + .012) - .012));

  return [col[0], col[1], col[2], Math.round(a * 255)];
}

/* ---------- 렌더 ---------- */
function render(size, ss = 3, flat = false) {
  const buf = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          const u = (x + (sx + .5) / ss) / size;
          const v = (y + (sy + .5) / ss) / size;
          const c = shade(u, v, flat);
          r += c[0] * c[3]; g += c[1] * c[3]; b += c[2] * c[3]; a += c[3];
        }
      }
      const n = ss * ss;
      const i = (y * size + x) * 4;
      if (a > 0) {
        buf[i] = Math.round(r / a); buf[i + 1] = Math.round(g / a); buf[i + 2] = Math.round(b / a);
      }
      buf[i + 3] = Math.round(a / n);
    }
  }
  return encodePNG(size, size, buf);
}

/* ---------- 실행 ---------- */
const OUT = process.argv[2] || './dist';

/* 매니페스트용(maskable): 투명 둥근 모서리 */
for (const size of [192, 512]) {
  const png = render(size, size >= 512 ? 2 : 3);
  writeFileSync(`${OUT}/icon-${size}.png`, png);
  console.log(`icon-${size}.png (${(png.length / 1024).toFixed(1)} KB)`);
}
/* iOS 홈 화면용: 모서리까지 꽉 채운 불투명 정사각형.
   iOS는 매니페스트를 무시하고 apple-touch-icon을 쓰며, 모서리는 스스로 깎는다.
   투명 영역을 남기면 그 부분이 검게 비쳐 다른 아이콘처럼 보인다. */
writeFileSync(`${OUT}/apple-touch-icon.png`, render(180, 3, true));
console.log('apple-touch-icon.png (180, 전면 채움)');

/* 파비콘 */
writeFileSync(`${OUT}/icon-64.png`, render(64, 4));
console.log('icon-64.png');
