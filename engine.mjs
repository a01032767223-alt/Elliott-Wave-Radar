/**
 * Elliott Wave Radar 엔진
 * build.mjs가 이 파일의 ENGINE_START~ENGINE_END 구간을 template.html에 주입한다.
 */

/*==ENGINE_START==*/
/**
 * Elliott Wave Radar — 분석 엔진 (Phase 1)
 * 순수 함수 모듈. DOM 의존 없음. 배포 시 index.html의 마커 구간에 그대로 삽입되며,
 * 테스트는 이 구간을 추출해 실행하므로 배포 코드와 테스트 대상이 항상 동일하다.
 *
 * Phase 1 범위: ZigZag 피벗 → 충격파(1-2-3-4-5) 후보 열거 → 엘리어트 3대 규칙 검증 → 기본 점수.
 * 조정파(ABC)·다중 급·지표 합류는 Phase 2 이후.
 *
 * 캔들 형식: { t:number(ms), o, h, l, c, v }  (시간 오름차순)
 */

/* ---------- 기초 지표 ---------- */

// True Range 기반 ATR. 피벗 임계값(노이즈 필터)의 기준으로 쓴다.
export function atr(candles, period = 14) {
  if (candles.length < 2) return 0;
  const trs = [];
  for (let i = 1; i < candles.length; i++) {
    const c = candles[i], p = candles[i - 1];
    trs.push(Math.max(
      c.h - c.l,
      Math.abs(c.h - p.c),
      Math.abs(c.l - p.c)
    ));
  }
  const n = Math.min(period, trs.length);
  if (n === 0) return 0;
  // 마지막 n개의 단순평균 (Phase 1은 Wilder 스무딩 대신 단순평균으로 충분)
  let sum = 0;
  for (let i = trs.length - n; i < trs.length; i++) sum += trs[i];
  return sum / n;
}

/* ---------- 피벗 검출 (ZigZag) ---------- */

/**
 * ATR 배수를 임계값으로 유효 고점/저점만 추출한다.
 * 반환: [{ index, price, type:'H'|'L' }]  — 고저 교대 보장
 *
 * 알고리즘: 현재 방향(up/down)을 유지하다가, 반대 방향으로 ATR*mult 이상
 * 되돌려지면 직전 극점을 확정 피벗으로 기록하고 방향을 전환한다.
 * 확정된 과거 피벗은 이후 캔들이 들어와도 바뀌지 않는다(미래 데이터 미참조).
 */
export function detectPivots(candles, mult = 3, atrPeriod = 14) {
  const n = candles.length;
  if (n < 3) return [];
  const threshold = atr(candles, atrPeriod) * mult;
  if (!(threshold > 0)) return [];

  const pivots = [];
  let dir = 0;                 // 0 미정, 1 상승 탐색, -1 하락 탐색
  let extIdx = 0;              // 현재 방향에서의 극점 인덱스
  let extHigh = candles[0].h;
  let extLow = candles[0].l;
  let extHighIdx = 0;
  let extLowIdx = 0;

  for (let i = 1; i < n; i++) {
    const { h, l } = candles[i];
    if (h > extHigh) { extHigh = h; extHighIdx = i; }
    if (l < extLow) { extLow = l; extLowIdx = i; }

    if (dir >= 0) {
      // 상승 극점 추적 중 — 고점 대비 threshold 이상 하락하면 고점 확정
      if (extHigh - l >= threshold) {
        pivots.push({ index: extHighIdx, price: extHigh, type: 'H' });
        dir = -1;
        // 하락 극점 추적을 현재 지점부터 재시작
        extLow = l; extLowIdx = i;
        extHigh = h; extHighIdx = i;
      }
    }
    if (dir <= 0) {
      // 하락 극점 추적 중 — 저점 대비 threshold 이상 상승하면 저점 확정
      if (h - extLow >= threshold) {
        pivots.push({ index: extLowIdx, price: extLow, type: 'L' });
        dir = 1;
        extHigh = h; extHighIdx = i;
        extLow = l; extLowIdx = i;
      }
    }
  }
  const confirmed = dedupeAlternating(pivots);

  // 진행 중인 마지막 파동(아직 되돌림으로 확정되지 않은 현재 극점)을 잡아
  // 잠정(tentative) 피벗으로 덧붙인다. 확정 피벗은 불변, 이 잠정 피벗만 새 캔들에 따라 갱신된다.
  if (confirmed.length >= 1) {
    const last = confirmed[confirmed.length - 1];
    const wantHigh = last.type === 'L';   // 저점 뒤엔 고점을 만들어가는 중
    let ext = wantHigh ? -Infinity : Infinity;
    let extI = last.index;
    for (let i = last.index + 1; i < n; i++) {
      if (wantHigh) { if (candles[i].h > ext) { ext = candles[i].h; extI = i; } }
      else { if (candles[i].l < ext) { ext = candles[i].l; extI = i; } }
    }
    if (extI > last.index) {
      // [구조 확인] 되돌림 극점 이후 가격이 직전 확정 피벗을 넘어섰다면,
      // ATR 임계나 minGap 삭제와 무관하게 그 되돌림은 끝난 것으로 본다.
      // 엘리어트에서 1파 고점 돌파는 2파 종료의 구조적 확인 신호다.
      let broke = false;
      let brkExt = wantHigh ? Infinity : -Infinity;
      let brkI = extI;
      for (let i = extI + 1; i < n; i++) {
        if (wantHigh) {                        // 잠정 = 고점 → 반대(저점) 추적
          if (candles[i].l < brkExt) { brkExt = candles[i].l; brkI = i; }
          if (candles[i].c < last.price) broke = true;   // 종가 기준 돌파
        } else {                               // 잠정 = 저점 → 반대(고점) 추적
          if (candles[i].h > brkExt) { brkExt = candles[i].h; brkI = i; }
          if (candles[i].c > last.price) broke = true;   // 종가 기준 돌파
        }
      }
      if (broke && brkI > extI) {
        confirmed.push({ index: extI, price: ext, type: wantHigh ? 'H' : 'L' });
        confirmed.push({ index: brkI, price: brkExt, type: wantHigh ? 'L' : 'H', tentative: true });
      } else {
        confirmed.push({ index: extI, price: ext, type: wantHigh ? 'H' : 'L', tentative: true });
      }
    }
  }
  return confirmed;
}

// 같은 타입이 연속되면 더 극단인 것만 남겨 고저 교대를 보장하고,
// 인덱스가 겹치거나 너무 붙은 피벗은 제거한다.
// (급등락 구간에서는 몇 봉 만에 임계값을 넘어 피벗이 뭉치는데,
//  그런 미세 구조를 파동으로 세면 라벨이 한자리에 겹치고 해석도 무의미해진다)
export function dedupeAlternating(pivots, minGap = 2) {
  const out = [];
  for (const p of pivots) {
    const last = out[out.length - 1];
    if (last && last.type === p.type) {
      const keepNew = p.type === 'H' ? p.price > last.price : p.price < last.price;
      if (keepNew) out[out.length - 1] = p;
    } else if (last && p.index - last.index < minGap) {
      // 너무 붙어 있으면 더 극단적인 쪽을 남긴다
      const prev = out[out.length - 2];
      const lastIsExtreme = prev
        ? (last.type === 'H' ? last.price > prev.price : last.price < prev.price)
        : true;
      if (!lastIsExtreme) out[out.length - 1] = p;
    } else {
      out.push(p);
    }
  }
  return out;
}

/* ---------- 충격파 후보 열거 ---------- */

/**
 * 피벗 열에서 6개 연속 피벗(시작0-1-2-3-4-5)으로 이뤄진 충격파 후보를 모두 만든다.
 * direction: 'up' | 'down'
 * 반환: [{ dir, pivots:[6], waves:{w1..w5 길이}, points:[6가격] }]
 */
export function enumerateImpulses(pivots, direction) {
  const out = [];
  const up = direction === 'up';
  // 상승 충격파는 L,H,L,H,L,H / 하락 충격파는 H,L,H,L,H,L
  const startType = up ? 'L' : 'H';
  for (let i = 0; i + 5 < pivots.length; i++) {
    const seg = pivots.slice(i, i + 6);
    if (seg[0].type !== startType) continue;
    // 교대 검증
    let ok = true;
    for (let k = 1; k < 6; k++) if (seg[k].type === seg[k - 1].type) { ok = false; break; }
    if (!ok) continue;

    const P = seg.map(s => s.price);
    const sign = up ? 1 : -1;
    const w1 = (P[1] - P[0]) * sign;
    const w2 = (P[1] - P[2]) * sign; // 되돌림 크기(양수)
    const w3 = (P[3] - P[2]) * sign;
    const w4 = (P[3] - P[4]) * sign;
    const w5 = (P[5] - P[4]) * sign;
    // 각 파동은 방향에 맞게 양수여야 함
    if (w1 <= 0 || w2 <= 0 || w3 <= 0 || w4 <= 0 || w5 <= 0) continue;

    out.push({
      dir: direction,
      pivots: seg,
      points: P,
      waves: { w1, w2, w3, w4, w5 },
      wave5InProgress: !!seg[5].tentative  // 5파가 아직 진행 중(잠정 고/저점)인가
    });
  }
  return out;
}

/* ---------- 엘리어트 3대 불가침 규칙 ---------- */

/**
 * 후보 하나를 검증. { valid:boolean, violations:[문자열] }
 * 규칙1: 2파는 1파를 100% 넘게 되돌리지 않는다 (1파 시작점 불침범)
 * 규칙2: 3파는 1·3·5파 중 가장 짧을 수 없다
 * 규칙3: 4파는 1파의 가격 영역과 겹치지 않는다
 */
export function validateImpulse(cand) {
  const up = cand.dir === 'up';
  const P = cand.points;
  const { w1, w3, w5 } = cand.waves;
  const violations = [];

  // 규칙1: 2파 저점(상승) / 고점(하락)이 1파 시작점을 침범하면 위반
  if (up ? P[2] <= P[0] : P[2] >= P[0]) {
    violations.push('rule1_wave2_over_100');
  }
  // 규칙2: 3파가 셋 중 최단이면 위반
  if (w3 < w1 && w3 < w5) {
    violations.push('rule2_wave3_shortest');
  }
  // 규칙3: 4파 종점이 1파 종점 영역과 겹치면 위반 (상승: P4<=P1, 하락: P4>=P1)
  if (up ? P[4] <= P[1] : P[4] >= P[1]) {
    violations.push('rule3_wave4_overlap');
  }
  return { valid: violations.length === 0, violations };
}

/* ---------- 가이드라인 기반 기본 점수 ---------- */

/**
 * 규칙을 통과한 후보에 0~100 신뢰도를 매긴다. (지표 합류는 Phase 3에서 가산)
 * 가점 요소:
 *  - 3파가 가장 긴가 (전형적)
 *  - 2파 되돌림이 피보 정상 범위(0.382~0.786)인가
 *  - 4파 되돌림이 정상 범위(0.236~0.618)인가
 *  - 교대(2파와 4파 되돌림 깊이 대비)
 */
export function scoreImpulse(cand) {
  const { w1, w2, w3, w4, w5 } = cand.waves;
  let score = 40; // 규칙 통과 기본점

  if (w3 >= w1 && w3 >= w5) score += 20;          // 3파 최장
  const r2 = w2 / w1;                              // 2파 되돌림 비율
  if (r2 >= 0.382 && r2 <= 0.786) score += 15;
  const r4 = w4 / w3;                              // 4파 되돌림 비율
  if (r4 >= 0.236 && r4 <= 0.618) score += 15;
  // 교대: 2파와 4파 깊이가 확연히 다르면 가점
  if (Math.abs(r2 - r4) >= 0.15) score += 10;

  return Math.min(100, score);
}

/* ---------- 통합 진입점 ---------- */

/**
 * 캔들 → 유효 충격파 후보(신뢰도순). Phase 1 최종 산출.
 * 반환: [{ dir, points, waves, score, retr:{w2,w4} }]
 */
export function analyzeImpulses(candles, opts = {}) {
  const mult = opts.mult ?? 3;
  const pivots = detectPivots(candles, mult, opts.atrPeriod ?? 14);
  const cands = [
    ...enumerateImpulses(pivots, 'up'),
    ...enumerateImpulses(pivots, 'down')
  ];
  const valid = [];
  for (const c of cands) {
    const v = validateImpulse(c);
    if (!v.valid) continue;
    valid.push({
      dir: c.dir,
      points: c.points,
      pivots: c.pivots,
      waves: c.waves,
      score: scoreImpulse(c),
      wave5InProgress: c.wave5InProgress,
      retr: { w2: c.waves.w2 / c.waves.w1, w4: c.waves.w4 / c.waves.w3 }
    });
  }
  valid.sort((a, b) => b.score - a.score);
  return valid;
}
/* ============================================================
 * Phase 2 — 조정파 / 다중 급 / 주·대안 카운트
 * ============================================================ */

/* ---------- 조정파 ABC 후보 열거 ---------- */

/**
 * 4개 연속 피벗(시작-A-B-C)으로 이뤄진 조정파 후보를 만든다.
 * direction: 조정의 순방향. 'down' = 하락 조정(상승 뒤), 'up' = 상승 조정(하락 뒤)
 * 반환: [{ dir, points[4], waves:{wA,wB,wC}, ratios:{bRetr,cRatio}, cInProgress }]
 */
export function enumerateCorrections(pivots, direction) {
  const out = [];
  const down = direction === 'down';
  const startType = down ? 'H' : 'L';   // 하락 조정은 고점에서 시작
  const sign = down ? -1 : 1;

  for (let i = 0; i + 3 < pivots.length; i++) {
    const seg = pivots.slice(i, i + 4);
    if (seg[0].type !== startType) continue;
    let ok = true;
    for (let k = 1; k < 4; k++) if (seg[k].type === seg[k - 1].type) { ok = false; break; }
    if (!ok) continue;

    const P = seg.map(s => s.price);
    const wA = (P[1] - P[0]) * sign;   // A파 크기(양수)
    const wB = (P[1] - P[2]) * sign;   // B파 되돌림(양수)
    const wC = (P[3] - P[2]) * sign;   // C파 크기(양수)
    if (wA <= 0 || wB <= 0 || wC <= 0) continue;

    out.push({
      dir: direction,
      pivots: seg,
      points: P,
      waves: { wA, wB, wC },
      ratios: { bRetr: wB / wA, cRatio: wC / wA },
      cInProgress: !!seg[3].tentative
    });
  }
  return out;
}

/* ---------- 조정파 분류 및 검증 ---------- */

/**
 * ABC 조정의 유형을 판정한다.
 *  - zigzag(5-3-5): B가 A를 얕게(<90%) 되돌림, C가 A 종점을 넘어 진행
 *  - flat(3-3-5): B가 A를 깊게(>=90%) 되돌림
 *      · regular : B≈A 되돌림, C가 A 종점 부근까지
 *      · expanded: B가 시작점을 넘어섬(>100%), C도 A 종점을 크게 초과
 *      · running : B가 시작점을 넘었으나 C가 A 종점에 못 미침
 * 반환: { type, valid, violations[] }
 */
export function classifyCorrection(cand) {
  const { bRetr, cRatio } = cand.ratios;
  const violations = [];

  // 공통 검증: B가 A를 과도하게 초과하면 조정으로 보기 어렵다
  if (bRetr > 1.382) violations.push('corr_B_excessive');
  // C가 지나치게 짧으면 조정 미완성/무의미
  if (cRatio < 0.236) violations.push('corr_C_too_short');

  let type;
  if (bRetr < 0.9) {
    type = 'zigzag';
    // 지그재그인데 C가 A 종점에도 못 미치면 약한 형태 — 경고성 위반
    if (cRatio < 0.618) violations.push('zigzag_C_weak');
  } else if (bRetr <= 1.0) {
    type = 'flat';
  } else {
    // B가 시작점을 초과 — 확장형 또는 러닝형
    type = cRatio >= 1.0 ? 'expanded_flat' : 'running_flat';
  }

  return { type, valid: violations.length === 0, violations };
}

/**
 * 조정파 신뢰도 0~100.
 * 전형적 비율에 가까울수록 가점.
 */
export function scoreCorrection(cand) {
  const { bRetr, cRatio } = cand.ratios;
  const { type } = classifyCorrection(cand);
  let score = 40;

  if (type === 'zigzag') {
    if (bRetr >= 0.382 && bRetr <= 0.786) score += 20;   // 전형적 B 되돌림
    if (cRatio >= 0.9 && cRatio <= 1.7) score += 20;     // C ≈ A의 1.0~1.618
  } else if (type === 'flat') {
    if (bRetr >= 0.9) score += 20;
    if (cRatio >= 0.9 && cRatio <= 1.2) score += 20;     // C ≈ A
  } else if (type === 'expanded_flat') {
    if (bRetr >= 1.0 && bRetr <= 1.382) score += 20;
    if (cRatio >= 1.236 && cRatio <= 1.618) score += 20;
  } else if (type === 'running_flat') {
    if (bRetr >= 1.0) score += 15;
    score += 5;                                          // 드문 형태 — 보수적 가점
  }
  // C가 A와 유사하거나 1.618 근방이면 추가 가점(피보 관계)
  if (near(cRatio, 1.0, 0.08) || near(cRatio, 1.618, 0.1)) score += 10;

  return Math.min(100, score);
}

export function near(v, target, tol) {
  return Math.abs(v - target) <= tol;
}

/* ---------- 삼각형(수렴형) ---------- */

/**
 * 6개 피벗(시작-A-B-C-D-E)에서 수렴 삼각형을 찾는다.
 * 수렴 조건: C<A, D<B, E<C (각 레그가 두 칸 전 레그보다 짧아짐)
 */
export function enumerateTriangles(pivots) {
  const out = [];
  for (let i = 0; i + 5 < pivots.length; i++) {
    const seg = pivots.slice(i, i + 6);
    let ok = true;
    for (let k = 1; k < 6; k++) if (seg[k].type === seg[k - 1].type) { ok = false; break; }
    if (!ok) continue;

    const P = seg.map(s => s.price);
    const legs = [];
    for (let k = 1; k < 6; k++) legs.push(Math.abs(P[k] - P[k - 1]));
    const [lA, lB, lC, lD, lE] = legs;

    if (lC < lA && lD < lB && lE < lC) {
      // 수렴 정도를 점수화 (급격히 수렴할수록 전형적)
      const ratio = (lC / lA + lD / lB + lE / lC) / 3;
      out.push({
        type: 'triangle',
        pivots: seg,
        points: P,
        legs: { lA, lB, lC, lD, lE },
        convergence: ratio,
        score: Math.min(100, 45 + (ratio >= 0.5 && ratio <= 0.85 ? 30 : 15)
          + (seg[5].tentative ? 0 : 10)),
        eInProgress: !!seg[5].tentative
      });
    }
  }
  return out;
}

/* ---------- 다중 급(Degree) 검출 ---------- */

const DEGREE_NAMES = ['Primary', 'Intermediate', 'Minor', 'Minute'];

/**
 * 서로 다른 ATR 배수로 피벗을 검출해 급별 계층을 만든다.
 * mults는 큰 값(큰 급)부터 작은 값(작은 급) 순.
 * 반환: [{ degree, name, mult, pivots }]
 */
export function detectPivotsMultiDegree(candles, mults = [6, 3, 1.5], atrPeriod = 14) {
  return mults.map((mult, i) => ({
    degree: i,
    name: DEGREE_NAMES[i] ?? `Degree${i}`,
    mult,
    pivots: detectPivots(candles, mult, atrPeriod)
  }));
}

/**
 * 하위 급 파동이 상위 급 파동의 캔들 구간 안에 포함되는지 검사한다.
 * 엘리어트의 프랙탈 구조 — 상위 3파 안에 하위 1-5파가 들어있어야 정합적이다.
 */
export function isNestedWithin(childPivots, parentStartIdx, parentEndIdx) {
  if (!childPivots.length) return false;
  const first = childPivots[0].index;
  const last = childPivots[childPivots.length - 1].index;
  return first >= parentStartIdx && last <= parentEndIdx;
}

/* ---------- 주 / 대안 카운트 선정 ---------- */

/**
 * 후보들에서 상위 2개를 주(primary)/대안(alternate)으로 뽑는다.
 * 점수 차가 gapThreshold 미만이면 uncertain=true → UI가 "카운트 불확실" 배지를 띄운다.
 * 단일 카운트를 우기지 않기 위한 안전장치.
 */
export function selectCounts(candidates, gapThreshold = 10) {
  const sorted = [...candidates].sort((a, b) => b.score - a.score);
  const primary = sorted[0] ?? null;
  const alternate = sorted[1] ?? null;
  const uncertain = !!(primary && alternate &&
    (primary.score - alternate.score) < gapThreshold);
  return { primary, alternate, uncertain, total: sorted.length };
}

/* ---------- 무효화 가격 산출 ---------- */

/**
 * 카운트가 폐기되는 가격을 계산한다. 이 앱의 핵심 산출물 중 하나.
 * 충격파: 진행 단계에 따라 무효화 기준이 다르다.
 *  - 2파 진행 중 → 1파 시작점 (규칙1)
 *  - 3파 이후    → 1파 종점(4파가 겹치면 무효, 규칙3)
 * 조정파: C파가 시작점을 넘어서면 조정이 아니라 새 추세
 */
export function invalidationLevel(count, kind = 'impulse') {
  const P = count.points;
  if (kind === 'impulse') {
    const up = count.dir === 'up';
    // 5파까지 나온 상태 → 4파 저점이 깨지면 카운트 재검토, 1파 종점이 최종 방어선
    return {
      primary: P[1],            // 1파 종점 — 4파 겹침 방어선(규칙3)
      hard: P[0],               // 1파 시작점 — 절대 무효선(규칙1)
      note: up
        ? '종가가 이 선 아래로 내려가면 해당 상승 카운트는 폐기'
        : '종가가 이 선 위로 올라가면 해당 하락 카운트는 폐기'
    };
  }
  return {
    primary: P[0],
    hard: P[0],
    note: '조정 시작점을 종가로 넘어서면 조정이 아닌 새로운 추세로 재해석'
  };
}

/* ---------- Phase 2 통합 진입점 ---------- */

/**
 * 캔들 → 충격파·조정파·삼각형 후보를 모두 분석하고 주/대안 카운트를 반환.
 */
export function analyzeWaves(candles, opts = {}) {
  const mult = opts.mult ?? 3;
  const pivots = detectPivots(candles, mult, opts.atrPeriod ?? 14);

  // 충격파
  const impulses = analyzeImpulses(candles, opts).map(x => ({ ...x, kind: 'impulse' }));

  // 조정파
  const corrections = [];
  for (const d of ['down', 'up']) {
    for (const c of enumerateCorrections(pivots, d)) {
      const cls = classifyCorrection(c);
      if (!cls.valid) continue;
      corrections.push({
        kind: 'correction',
        type: cls.type,
        dir: c.dir,
        points: c.points,
        pivots: c.pivots,
        waves: c.waves,
        ratios: c.ratios,
        cInProgress: c.cInProgress,
        score: scoreCorrection(c)
      });
    }
  }

  // 삼각형
  const triangles = enumerateTriangles(pivots).map(t => ({ ...t, kind: 'triangle' }));

  const all = [...impulses, ...corrections, ...triangles];
  const counts = selectCounts(all, opts.gapThreshold ?? 10);

  return {
    pivots,
    impulses,
    corrections,
    triangles,
    ...counts,
    invalidation: counts.primary
      ? invalidationLevel(counts.primary, counts.primary.kind)
      : null
  };
}
/* ============================================================
 * Phase 3 — 피보나치 / 거래량 / RSI / 합류 점수 / 트레이딩 프레임
 * ============================================================ */

/* ---------- 피보나치 ---------- */

export const FIB_RETRACEMENT = [0.236, 0.382, 0.5, 0.618, 0.786];
export const FIB_EXTENSION = [1.0, 1.272, 1.618, 2.0, 2.618];

/**
 * 두 가격 사이의 되돌림 레벨을 계산한다.
 * from → to 로 진행한 파동이 되돌려질 때 닿는 가격들.
 */
export function fibRetracements(from, to, ratios = FIB_RETRACEMENT) {
  const span = to - from;
  return ratios.map(r => ({ ratio: r, price: to - span * r }));
}

/**
 * 확장 레벨. base 길이(origin→pivot)를 start에서부터 배수로 투영한다.
 * 3파 목표 = 1파 길이 × 1.618을 2파 저점에서 투영.
 */
export function fibExtensions(origin, pivot, start, ratios = FIB_EXTENSION) {
  const base = pivot - origin;
  return ratios.map(r => ({ ratio: r, price: start + base * r }));
}

/**
 * 특정 가격이 어떤 피보 레벨에 근접한지 판정. tolerance는 비율(기본 1%).
 * 반환: { hit:boolean, ratio, price, distPct }
 */
/**
 * 가장 가까운 피보 되돌림 수준을 찾는다.
 *
 * span(파동 폭)을 넘기면 거리를 파동 폭 대비로 잰다. 이것이 옳은 기준이다.
 * 예전에는 거리를 가격 대비로 쟀는데, 6만 달러대 자산에서 1.5% 허용오차는
 * 900달러를 뜻한다. 파동 폭이 1,500달러라면 어느 되돌림 수준이든 "안착"으로
 * 통과해 버려, 검증이 사실상 무력화된다.
 */
export function nearestFib(price, levels, tolerance = 0.01, span = null) {
  const scale = (span != null && Math.abs(span) > 0) ? Math.abs(span) : null;
  let best = null;
  for (const lv of levels) {
    if (!(lv.price > 0)) continue;
    const denom = scale ?? lv.price;
    const distPct = Math.abs(price - lv.price) / denom;
    if (!best || distPct < best.distPct) best = { ...lv, distPct };
  }
  if (!best) return { hit: false };
  return { hit: best.distPct <= tolerance, basis: scale ? 'span' : 'price', ...best };
}

/* ---------- RSI ---------- */

/**
 * Wilder 스무딩 RSI. 반환: 각 캔들 인덱스에 대응하는 배열(초기 구간은 null).
 */
export function rsi(candles, period = 14) {
  const n = candles.length;
  const out = new Array(n).fill(null);
  if (n < period + 1) return out;

  let gain = 0, loss = 0;
  for (let i = 1; i <= period; i++) {
    const d = candles[i].c - candles[i - 1].c;
    if (d >= 0) gain += d; else loss -= d;
  }
  let avgGain = gain / period, avgLoss = loss / period;
  out[period] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);

  for (let i = period + 1; i < n; i++) {
    const d = candles[i].c - candles[i - 1].c;
    const g = d > 0 ? d : 0;
    const l = d < 0 ? -d : 0;
    avgGain = (avgGain * (period - 1) + g) / period;
    avgLoss = (avgLoss * (period - 1) + l) / period;
    out[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  }
  return out;
}

/**
 * 가격-RSI 다이버전스 검출.
 * 상승 다이버전스(약세 신호): 가격은 신고점, RSI는 이전 고점보다 낮음 → 5파 소진
 * 하락 다이버전스(강세 신호): 가격은 신저점, RSI는 이전 저점보다 높음
 * 반환: { type:'bearish'|'bullish'|null, priceA, priceB, rsiA, rsiB }
 */
export function rsiDivergence(candles, idxA, idxB, period = 14) {
  const r = rsi(candles, period);
  const rA = r[idxA], rB = r[idxB];
  if (rA == null || rB == null) return { type: null };
  const pA = candles[idxA].c, pB = candles[idxB].c;

  if (pB > pA && rB < rA) return { type: 'bearish', priceA: pA, priceB: pB, rsiA: rA, rsiB: rB };
  if (pB < pA && rB > rA) return { type: 'bullish', priceA: pA, priceB: pB, rsiA: rA, rsiB: rB };
  return { type: null, priceA: pA, priceB: pB, rsiA: rA, rsiB: rB };
}

/* ---------- 거래량 ---------- */

/**
 * 두 인덱스 구간의 평균 거래량.
 */
export function avgVolume(candles, startIdx, endIdx) {
  const a = Math.max(0, Math.min(startIdx, endIdx));
  const b = Math.min(candles.length - 1, Math.max(startIdx, endIdx));
  if (b < a) return 0;
  let sum = 0;
  for (let i = a; i <= b; i++) sum += (candles[i].v ?? 0);
  return sum / (b - a + 1);
}

/**
 * 충격파의 거래량 프로필을 검증한다.
 * 정상: 3파 거래량이 가장 크고, 조정파(2·4)는 감소, 5파는 3파보다 적음(다이버전스)
 * 반환: { w3Dominant, w5Divergence, correctionsLighter, score(0~100), vols }
 */
export function volumeProfile(candles, count) {
  const p = count.pivots;
  if (!p || p.length < 6) return { score: 0, w3Dominant: false, w5Divergence: false, correctionsLighter: false };

  const v1 = avgVolume(candles, p[0].index, p[1].index);
  const v2 = avgVolume(candles, p[1].index, p[2].index);
  const v3 = avgVolume(candles, p[2].index, p[3].index);
  const v4 = avgVolume(candles, p[3].index, p[4].index);
  const v5 = avgVolume(candles, p[4].index, p[5].index);

  const w3Dominant = v3 >= v1 && v3 >= v5;
  const w5Divergence = v5 < v3;
  const correctionsLighter = v2 < v1 && v4 < v3;

  let score = 0;
  if (w3Dominant) score += 45;         // 3파 거래량 최대 = 카운트 신뢰의 핵심 근거
  if (w5Divergence) score += 30;       // 5파 소진 징후
  if (correctionsLighter) score += 25; // 조정파 거래량 감소

  return { w3Dominant, w5Divergence, correctionsLighter, score, vols: { v1, v2, v3, v4, v5 } };
}

/* ---------- 합류(Confluence) 점수 ---------- */

/**
 * 이 앱의 핵심. 파동 카운트를 피보·거래량·RSI 세 증거로 교차 검증한다.
 * 세 증거가 같은 자리에서 일치할수록 신뢰도가 급격히 올라간다.
 *
 * 반환: {
 *   fib:{ ok, detail }, volume:{ ok, detail }, rsi:{ ok, detail },
 *   hits: 0~3, score: 0~100, notes: []
 * }
 */
export function confluence(candles, count, opts = {}) {
  const tol = opts.fibTolerance ?? 0.015;
  const notes = [];
  const P = count.points;

  /* 1) 피보나치 — 2파 되돌림이 정상 구간에 안착했는가 */
  let fibOk = false, fibDetail = null;
  if (count.kind === 'impulse' && P.length >= 6) {
    const levels = fibRetracements(P[0], P[1]);
    const span = P[1] - P[0];
    const n = nearestFib(P[2], levels, tol, span);
    const actual = Math.abs(span) > 0 ? Math.abs(P[1] - P[2]) / Math.abs(span) : 0;
    fibOk = n.hit && n.ratio >= 0.382 && n.ratio <= 0.786;
    fibDetail = n;
    if (fibOk) notes.push(`2파가 피보 ${(n.ratio * 100).toFixed(1)}% 되돌림에 안착`);
    else notes.push(`2파 되돌림 실측 ${(actual * 100).toFixed(1)}% — 전형적 피보 구간과 어긋남`);
  } else if (count.kind === 'correction' && P.length >= 4) {
    const levels = fibRetracements(P[0], P[1]);
    const n = nearestFib(P[2], levels, tol, P[1] - P[0]);
    fibOk = n.hit;
    fibDetail = n;
    notes.push(fibOk ? `B파가 피보 ${(n.ratio * 100).toFixed(1)}% 되돌림` : 'B파 피보 정합성 낮음');
  }

  /* 2) 거래량 — 3파 우위 / 5파 다이버전스 */
  let volOk = false, volDetail = null;
  if (count.kind === 'impulse') {
    volDetail = volumeProfile(candles, count);
    volOk = volDetail.w3Dominant;
    if (volDetail.w3Dominant) notes.push('3파 거래량이 최대 — 카운트 정합');
    else notes.push('3파 거래량이 빈약 — 카운트 신뢰도 감점');
    if (volDetail.w5Divergence) notes.push('5파 거래량 감소 — 추세 소진 경고');
  }

  /* 3) RSI — 3파 고점 대비 5파 다이버전스 */
  let rsiOk = false, rsiDetail = null;
  if (count.kind === 'impulse' && count.pivots?.length >= 6) {
    rsiDetail = rsiDivergence(candles, count.pivots[3].index, count.pivots[5].index, opts.rsiPeriod ?? 14);
    const expect = count.dir === 'up' ? 'bearish' : 'bullish';
    rsiOk = rsiDetail.type === expect;
    if (rsiOk) notes.push('RSI 다이버전스 확인 — 5파 종료 임박 근거');
    else notes.push('RSI 다이버전스 미확인');
  }

  const hits = [fibOk, volOk, rsiOk].filter(Boolean).length;
  // 합류는 가산이 아니라 상승 곡선 — 3개가 모이는 일은 드물고 그만큼 의미가 크다
  const score = [0, 35, 65, 100][hits];

  return {
    fib: { ok: fibOk, detail: fibDetail },
    volume: { ok: volOk, detail: volDetail },
    rsi: { ok: rsiOk, detail: rsiDetail },
    hits, score, notes
  };
}

/* ---------- 트레이딩 프레임 ---------- */

/**
 * [학습·복기용] 완성된 충격파에 대해 사후적으로 진입/목표/손익비를 계산한다.
 * 완성 구조의 2파는 이미 지나간 자리이므로 실시간 화면에는 쓰지 않는다.
 * 실시간 진입 프레임은 developingFrame()이 담당한다.
 *
 * 진입 구간 / 목표 / 무효화 / 손익비를 하나의 구조로 산출한다.
 * 매수·매도 지시가 아니라 "조건이 확인되면 후보, 이 선이 깨지면 폐기" 형식.
 *
 * 3파를 노리는 프레임: 2파 되돌림 구간에서 진입, 3파 피보 확장이 목표.
 */
export function tradingFrame(count, conf) {
  if (count.kind !== 'impulse' || !count.points || count.points.length < 6) {
    return { available: false, reason: '충격파 카운트가 아니면 3파 진입 프레임을 산출하지 않음' };
  }
  // 이미 무효화선이 깨졌거나 한참 지난 구조에는 진입 프레임을 내지 않는다.
  // 지나간 자리를 현재 기회처럼 보여주는 것이 가장 위험한 오류다.
  if (count.status?.invalidated) {
    return { available: false, reason: '이 카운트는 이미 무효화선이 깨져 진입 기준이 성립하지 않습니다' };
  }
  if (count.status && !count.status.isCurrent) {
    return { available: false, reason: `이 구조는 ${count.status.barsSince}봉 전에 끝나 현재 진입 기준으로 쓸 수 없습니다` };
  }
  const P = count.points;
  const up = count.dir === 'up';
  const sign = up ? 1 : -1;

  // 진입존: 1파에 대한 0.5~0.618 되돌림 구간
  const lv = fibRetracements(P[0], P[1], [0.5, 0.618]);
  const entryZone = {
    from: lv[0].price,   // 0.5
    to: lv[1].price      // 0.618
  };
  const entry = (entryZone.from + entryZone.to) / 2;

  // 목표: 1파 길이를 2파 저점에서 1.618 / 2.618 투영
  const ext = fibExtensions(P[0], P[1], P[2], [1.618, 2.618]);
  const target1 = ext[0].price;
  const target2 = ext[1].price;

  // 무효화: 1파 시작점 (규칙1 절대선)
  const inv = invalidationLevel(count, 'impulse');
  const stop = inv.hard;

  const risk = Math.abs(entry - stop);
  const reward = Math.abs(target1 - entry);
  const rr = risk > 0 ? reward / risk : 0;

  const viable = rr >= 1.5;

  return {
    available: true,
    direction: up ? 'long_candidate' : 'short_candidate',
    entryZone, entry,
    target1, target2,
    invalidation: stop,
    invalidationNote: inv.note,
    riskReward: +rr.toFixed(2),
    viable,
    confluenceHits: conf?.hits ?? 0,
    verdict: !viable
      ? '손익비 1.5 미만 — 자리 아님'
      : (conf?.hits ?? 0) >= 2
        ? '합류 조건 충족 — 3파 진입 후보 (무효화선 준수 전제)'
        : '손익비는 유리하나 합류 근거 부족 — 관망',
    disclaimer: '이 산출값은 분석 결과이며 매매 지시가 아닙니다. 최종 판단과 책임은 사용자에게 있습니다.'
  };
}

/* ---------- 구조 유의성 ---------- */

/**
 * 파동 구조의 크기(시간·가격)를 잰다.
 */
export function structureSpan(candles, count) {
  const P = count.pivots;
  if (!P || P.length < 2) return { bars: 0, priceRange: 0, atrMultiple: 0 };
  const bars = P[P.length - 1].index - P[0].index;
  const prices = count.points;
  const priceRange = Math.max(...prices) - Math.min(...prices);
  const a = atr(candles, 14);
  return { bars, priceRange, atrMultiple: a > 0 ? priceRange / a : 0 };
}

/**
 * 이 구조를 파동으로 볼 만한 크기인가.
 * 급등락 구간에서는 3~5봉짜리 미세 구조도 엘리어트 규칙을 완벽히 충족한다.
 * 그런 것을 카운트로 제시하면 라벨이 한자리에 겹치고 해석도 의미가 없으므로 걸러낸다.
 */
export function isSignificant(candles, count, opts = {}) {
  const s = structureSpan(candles, count);
  const n = candles.length;
  const minBars = opts.minBars ?? Math.max(24, Math.round(n * 0.10));
  const minAtr = opts.minAtrMultiple ?? 5;
  return {
    ok: s.bars >= minBars && s.atrMultiple >= minAtr,
    ...s, minBars, minAtr
  };
}

/**
 * 카운트가 "지금" 유효한지 판정한다.
 * 파동 구조는 규칙을 통과해도 이미 오래전에 끝났거나, 이후 가격이
 * 무효화선을 깨버렸을 수 있다. 그런 카운트를 현재 상황처럼 제시하면
 * 사용자를 크게 오도하므로 반드시 걸러내야 한다.
 *
 * 반환: { barsSince, isCurrent, invalidated, invalidatedAt }
 */
export function countStatus(candles, count, opts = {}) {
  const n = candles.length;
  const P = count.pivots;
  if (!P || !P.length) return { barsSince: Infinity, isCurrent: false, invalidated: false };

  const endIdx = P[P.length - 1].index;
  const barsSince = n - 1 - endIdx;
  // 구조 자체의 길이에 비례해 "최근"의 기준을 잡는다
  const spanLen = Math.max(1, endIdx - P[0].index);
  const isCurrent = barsSince <= Math.max(opts.freshBars ?? 10, spanLen * 0.35);

  // 구조 종료 이후 가격이 무효화선을 종가로 깼는가
  const inv = invalidationLevel(count, count.kind === 'impulse' ? 'impulse' : 'correction');
  const up = count.dir === 'up';
  let invalidated = false, invalidatedAt = null;
  for (let i = endIdx + 1; i < n; i++) {
    const c = candles[i].c;
    if (count.kind === 'impulse' ? (up ? c < inv.hard : c > inv.hard)
                                 : (up ? c > inv.hard : c < inv.hard)) {
      invalidated = true; invalidatedAt = i; break;
    }
  }
  return { barsSince, isCurrent, invalidated, invalidatedAt };
}

/**
 * 캔들 → 파동 분석 + 합류 검증 + 트레이딩 프레임까지의 최종 산출.
 * 신뢰도는 파동 규칙 점수와 합류 점수를 가중 결합한다.
 */
export function analyzeFull(candles, opts = {}) {
  const base = analyzeWaves(candles, opts);
  if (!base.primary) return { ...base, primary: null, alternate: null, confluence: null,
    frame: null, finalScore: 0, lowSignificance: false };

  const decorate = (c) => {
    if (!c) return null;
    const conf = confluence(candles, c, opts);
    const status = countStatus(candles, c, opts);
    // 오래되었거나 이미 깨진 구조는 크게 감점한다.
    // 규칙을 통과했더라도 지금 상황을 설명하지 못하면 쓸모가 없다.
    let penalty = 1;
    if (status.invalidated) penalty = 0.25;
    else if (!status.isCurrent) penalty = 0.55;

    return {
      ...c,
      confluence: conf,
      status,
      significance: isSignificant(candles, c, opts),
      // 파동 규칙 60% + 합류 40%, 최신성으로 가중
      finalScore: Math.round((c.score * 0.6 + conf.score * 0.4) * penalty)
    };
  };

  // 규칙 점수 상위 후보들에 합류를 평가한 뒤 최종 점수로 재정렬한다.
  // 합류를 나중에 얹으면 주/대안 순위가 뒤집힐 수 있으므로 여기서 다시 정렬해야 한다.
  // 그 전에, 파동으로 볼 만한 크기가 아닌 미세 구조는 후보에서 제외한다.
  const raw = [...base.impulses, ...base.corrections, ...base.triangles];
  const sized = raw.filter(c => isSignificant(candles, c, opts).ok);
  const lowSignificance = sized.length === 0;

  const pool = sized
    .sort((a, b) => b.score - a.score)
    .slice(0, opts.poolSize ?? 6)
    .map(decorate)
    .sort((a, b) => b.finalScore - a.finalScore);

  const primary = pool[0] ?? null;
  const alternate = pool[1] ?? null;

  // 진행 중 구조는 항상 계산한다. 실시간 끝단에서는 완성된 카운트보다 이쪽이 중요하다.
  let developing = detectDeveloping(candles, base.pivots, opts);
  let devPivots = base.pivots;
  // [감도 적응] 기본 임계(ATR×3)로 진행 중 구조가 안 잡히면 단계적으로 민감도를 올린다.
  // 넓은 구간을 볼수록 임계가 커져 최근 스윙이 피벗으로 등록되지 않고,
  // 그 결과 현재가 근처가 아니라 한참 전 구조만 남는 문제를 막는다.
  if (!developing) {
    for (const m of [2.2, 1.6, 1.2]) {
      const p2 = detectPivots(candles, m, opts.atrPeriod ?? 14);
      const d2 = detectDeveloping(candles, p2, opts);
      if (d2) { developing = d2; devPivots = p2; developing.mult = m; break; }
    }
  }
  // 충격파로 안 잡히면 진행 중 조정(A-B-C)을 본다.
  // 조정 국면에서도 현재가 근처에 구조가 그려져야 한다.
  if (!developing) {
    for (const m of [3, 2.2, 1.6, 1.2]) {
      const p2 = m === 3 ? base.pivots : detectPivots(candles, m, opts.atrPeriod ?? 14);
      const d2 = detectDevelopingCorrection(candles, p2, opts);
      if (d2) { developing = d2; devPivots = p2; if (m !== 3) developing.mult = m; break; }
    }
  }
  // 직전에 완료된 구조 — 지금 흐름이 어디서 출발했는지 맥락을 준다
  const previous = developing
    ? detectPrevious(candles, devPivots, developing.pivots[0].index, opts)
    : null;

  /* [문맥 재해석] 0-1-2-3 충격파와 0-A-B-C 조정은 피벗 모양이 완전히 같다.
     둘을 가르는 것은 직전 구조뿐이다 — 반대 방향 충격파가 막 끝났다면,
     지금 움직임은 새 추세가 아니라 그것을 되돌리는 조정으로 보는 것이 엘리어트 원칙이다.
     모양만 보고 무조건 1-2-3으로 세면 조정 국면에서 추세 진입 신호를 잘못 준다. */
  if (developing && developing.kind !== 'correction' && developing.currentWave <= 3
      && previous && previous.kind === 'impulse' && previous.dir !== developing.dir) {
    const asCorr = detectDevelopingCorrection(candles, devPivots, opts);
    if (asCorr && asCorr.dir === developing.dir
        && asCorr.pivots.length === developing.pivots.length) {
      asCorr.mult = developing.mult;
      asCorr.reinterpreted = true;
      asCorr.altCount = developing.currentWave;   // 대안: 새 추세 n파일 가능성
      developing = asCorr;
    }
  }

  if (!primary) return {
    ...base, primary: null, alternate: null, confluence: null,
    developing, previous,
    frame: developingFrame(developing, candles, opts),
    lowSignificance, total: raw.length, finalScore: 0
  };
  const uncertain = !!(alternate &&
    (primary.finalScore - alternate.finalScore) < (opts.gapThreshold ?? 10));

  // 진입 프레임은 오직 진행 중 구조에서만 만든다.
  // 완성된 1-5 구조의 2파 진입존은 정의상 이미 지나간 자리이므로,
  // 그것을 현재 기회처럼 보여주면 사용자를 크게 오도한다.
  const frame = developingFrame(developing, candles, opts);

  return {
    ...base,
    primary,
    alternate,
    uncertain,
    developing,
    previous,
    invalidation: invalidationLevel(primary, primary.kind),
    frame,
    lowSignificance,
    total: pool.length,
    finalScore: primary.finalScore
  };
}
/* ============================================================
 * 진행 중 구조 (Developing) — 실시간 끝단 분석
 * ============================================================
 * 완성된 1-2-3-4-5는 지금 이 순간의 차트에 거의 없다. 파동은 대개 진행 중이기 때문이다.
 * 실제 분석가가 "지금 3파가 전개 중"이라고 말하듯, 마지막 피벗에 붙어 있는
 * 미완성 구조를 읽어 현재 위치를 알려준다. 실시간 앱에서 가장 실용적인 정보다.
 */

const IMPULSE_NEXT = {
  1: '1파가 진행 중입니다. 아직 추세 전환이라 단정하기 이릅니다.',
  2: '2파 되돌림이 진행 중입니다. 되돌림이 끝나는 자리가 3파를 노리는 구간입니다.',
  3: '3파가 진행 중입니다. 보통 가장 길고 힘이 센 구간입니다.',
  4: '4파 조정이 진행 중입니다. 이후 5파가 나오면 추세 후반부입니다.',
  5: '5파가 진행 중입니다. 추세의 마지막 구간일 수 있습니다.'
};

/**
 * 마지막 피벗에 붙어 있는 미완성 충격파를 찾는다.
 * 피벗을 뒤에서부터 3~6개 잡아, 적용 가능한 규칙에 어긋나지 않는 가장 긴 구조를 고른다.
 */
/* ---------- 직전 완료 구조 ----------
 * 엘리어트에서는 직전 구조가 끝나는 지점이 곧 현재 구조의 시작점이다.
 * 그 성질을 이용해, 진행 중 구조의 0번 피벗에서 거꾸로 붙는 완성 구조를 찾는다.
 * 지금 흐름이 어디서 출발했는지 맥락을 보여주기 위한 것이다.
 */

/**
 * anchorIndex(현재 구조의 시작 피벗이 놓인 캔들 인덱스)에서 끝나는 완성 구조를 찾는다.
 * 충격파(6피벗) → 조정파(4피벗) → 삼각형(6피벗) 순으로 시도해 가장 점수가 높은 것을 고른다.
 */
export function detectPreviousAt(candles, pivots, anchorIndex, opts = {}) {
  if (!pivots || !pivots.length) return null;
  const k = pivots.findIndex(p => p.index === anchorIndex);
  if (k < 3) return null;

  const results = [];

  // 충격파: 앵커 포함 6개 피벗
  if (k >= 5) {
    const seg = pivots.slice(k - 5, k + 1);
    for (const dir of ['up', 'down']) {
      for (const c of enumerateImpulses(seg, dir)) {
        if (!validateImpulse(c).valid) continue;
        results.push({
          kind: 'impulse', type: null, dir: c.dir,
          pivots: c.pivots, points: c.points, waves: c.waves,
          score: scoreImpulse(c),
          retr: { w2: c.waves.w2 / c.waves.w1, w4: c.waves.w4 / c.waves.w3 }
        });
      }
    }
  }
  // 조정파: 앵커 포함 4개 피벗
  {
    const seg = pivots.slice(k - 3, k + 1);
    for (const dir of ['down', 'up']) {
      for (const c of enumerateCorrections(seg, dir)) {
        const cls = classifyCorrection(c);
        if (!cls.valid) continue;
        results.push({
          kind: 'correction', type: cls.type, dir: c.dir,
          pivots: c.pivots, points: c.points, waves: c.waves,
          ratios: c.ratios, score: scoreCorrection(c)
        });
      }
    }
  }
  // 삼각형: 앵커 포함 6개 피벗
  if (k >= 5) {
    const seg = pivots.slice(k - 5, k + 1);
    for (const t of enumerateTriangles(seg)) {
      results.push({
        kind: 'triangle', type: 'triangle', dir: null,
        pivots: t.pivots, points: t.points, legs: t.legs, score: t.score
      });
    }
  }
  if (!results.length) return null;

  results.sort((a, b) => b.score - a.score);
  const best = results[0];
  const first = best.pivots[0].index;
  const last = best.pivots[best.pivots.length - 1].index;
  best.bars = last - first;
  best.endedBarsAgo = candles.length - 1 - last;

  const KIND_KO = { impulse: '충격파', correction: '조정파', triangle: '삼각형' };
  const TYPE_KO = { zigzag: '지그재그', flat: '플랫', expanded_flat: '확장 플랫',
    running_flat: '러닝 플랫', triangle: '수렴 삼각형' };
  const dirWord = best.dir === 'up' ? '상승' : best.dir === 'down' ? '하락' : '';
  best.label = `${dirWord} ${TYPE_KO[best.type] || KIND_KO[best.kind]}`.trim();
  best.note = best.kind === 'impulse'
    ? `직전에는 ${dirWord} 1-5 충격파가 ${best.bars}봉에 걸쳐 진행되었고, 그 끝에서 지금 구조가 시작되었습니다.`
    : best.kind === 'correction'
      ? `직전에는 ${TYPE_KO[best.type] || '조정'} 형태의 A-B-C 조정이 ${best.bars}봉에 걸쳐 진행되었고, 그것이 끝나며 지금 구조가 시작되었습니다.`
      : `직전에는 변동폭이 좁아지는 삼각형이 ${best.bars}봉에 걸쳐 만들어졌고, 그 이탈에서 지금 구조가 시작되었습니다.`;

  return best;
}

/**
 * 직전 구조 탐색 — 현재 구조의 시작점에 정확히 맞붙는 완성 구조를 먼저 찾고,
 * 없으면 그 앞쪽 피벗으로 앵커를 조금씩 물려 가며 다시 찾는다.
 * 접점이 딱 맞아떨어지는 경우가 흔치 않아, 엄격히 보면 "직전 파동"이
 * 아예 표시되지 않는 문제가 있었다. 맥락용 표시이므로 근처까지 허용한다.
 */
export function detectPrevious(candles, pivots, anchorIndex, opts = {}) {
  const direct = detectPreviousAt(candles, pivots, anchorIndex, opts);
  if (direct) return direct;
  const k = pivots.findIndex(p => p.index === anchorIndex);
  if (k < 4) return null;
  for (let back = 1; back <= 3 && k - back >= 3; back++) {
    const alt = detectPreviousAt(candles, pivots, pivots[k - back].index, opts);
    if (alt) { alt.approxAnchor = true; return alt; }
  }
  return null;
}

/**
 * 진행 중인 A-B-C 조정을 감지한다.
 * detectDeveloping()은 충격파(1-5)만 보기 때문에, 지금 흐름이 조정이면
 * "진행 중 구조가 없습니다"가 되어 현재가 근처가 비어 버린다. 그 공백을 메운다.
 *
 * 마지막 다리가 잠정 피벗인 경우만 다룬다.
 *   4피벗(0-A-B-C) → C파 진행 중
 *   3피벗(0-A-B)   → B파 진행 중
 * A파 진행 중은 충격파 1파와 구분이 되지 않으므로 다루지 않는다.
 */
export function detectDevelopingCorrection(candles, pivots, opts = {}) {
  if (!pivots || pivots.length < 3) return null;
  const minLeg = opts.minLegBars ?? 2;
  const last = pivots[pivots.length - 1];
  if (!last.tentative) return null;

  let best = null;
  for (const dir of ['down', 'up']) {
    const down = dir === 'down';
    const startType = down ? 'H' : 'L';
    const sign = down ? -1 : 1;

    for (let m = 4; m >= 3; m--) {
      if (pivots.length < m) continue;
      const seg = pivots.slice(-m);
      if (seg[0].type !== startType) continue;

      let ok = true;
      for (let k = 1; k < m; k++) {
        if (seg[k].type === seg[k - 1].type) { ok = false; break; }
        const forming = k === m - 1;
        if (!forming && seg[k].index - seg[k - 1].index < minLeg) { ok = false; break; }
      }
      if (!ok) continue;

      const P = seg.map(p => p.price);
      const wA = (P[1] - P[0]) * sign;
      if (wA <= 0) continue;
      const wB = m >= 3 ? (P[1] - P[2]) * sign : 0;
      if (m >= 3 && wB <= 0) continue;
      const wC = m >= 4 ? (P[3] - P[2]) * sign : 0;
      if (m >= 4 && wC <= 0) continue;

      // B파가 시작점을 크게 넘어서면 조정으로 보기 어렵다(확장 플랫 허용선 1.4배)
      if (wB / wA > 1.4) continue;

      const leg = m === 4 ? 'C' : 'B';
      const bRetr = wB / wA;
      const cand = {
        kind: 'correction', dir, pivots: seg, points: P,
        waves: { wA, wB, wC },
        ratios: { bRetr, cRatio: wA > 0 ? wC / wA : 0 },
        currentLeg: leg,
        completed: m - 2,
        inProgress: true,
        invalidation: P[0],
        barsSince: 0,
        // 얕은 되돌림이면 지그재그, 깊으면 플랫 계열로 잠정 분류
        guess: bRetr < 0.9 ? '지그재그' : (bRetr > 1.0 ? '확장 플랫' : '플랫')
      };
      if (!best || cand.completed > best.completed) best = cand;
    }
  }
  if (!best) return null;

  const dw = best.dir === 'down' ? '하락' : '상승';
  best.label = `${dw} 조정 ${best.currentLeg}파`;
  best.note = best.currentLeg === 'C'
    ? `${best.guess} 형태로 읽히며, 마지막 C파가 진행 중입니다. C파가 끝나면 조정이 마무리되고 직전 추세 방향으로 돌아설 가능성이 커집니다.`
    : 'A파를 되돌리는 B파가 진행 중입니다. B파는 되돌림 폭에 따라 조정 유형이 갈리므로, 아직 형태를 단정하기 이릅니다.';
  return best;
}

export function detectDeveloping(candles, pivots, opts = {}) {
  if (!pivots || pivots.length < 3) return null;
  const minLeg = opts.minLegBars ?? 2;

  let best = null;
  for (const dir of ['up', 'down']) {
    const up = dir === 'up';
    const sign = up ? 1 : -1;
    for (let m = 6; m >= 3; m--) {
      if (pivots.length < m) continue;
      const seg = pivots.slice(-m);
      if (seg[0].type !== (up ? 'L' : 'H')) continue;

      let ok = true;
      for (let k = 1; k < m; k++) {
        if (seg[k].type === seg[k - 1].type) { ok = false; break; }
        // 마지막 다리는 지금 형성 중이라 짧은 것이 정상이므로 길이 검사에서 제외한다
        const formingLeg = k === m - 1 && seg[k].tentative;
        // 돌파로 확인된 되돌림(2파·4파)은 1봉짜리여도 구조적으로 유효하다
        const brokenOutLeg = k === m - 2 && seg[m - 1].tentative;
        if (!formingLeg && !brokenOutLeg && seg[k].index - seg[k - 1].index < minLeg) { ok = false; break; }
      }
      if (!ok) continue;

      const P = seg.map(s => s.price);
      const w = [];
      for (let k = 1; k < m; k++) w.push((P[k] - P[k - 1]) * sign * (k % 2 ? 1 : -1));
      if (w.some(v => v <= 0)) continue;

      // 적용 가능한 규칙만 검사한다 (미완성이므로 전부 볼 수는 없다)
      if (m >= 3 && (up ? P[2] <= P[0] : P[2] >= P[0])) continue;          // 규칙1
      if (m >= 5 && (up ? P[4] <= P[1] : P[4] >= P[1])) continue;          // 규칙3
      if (m >= 6 && w[2] < w[0] && w[2] < w[4]) continue;                  // 규칙2

      const tentative = !!seg[m - 1].tentative;
      const completed = tentative ? m - 2 : m - 1;
      const currentWave = tentative ? m - 1 : m;
      if (currentWave > 6 || completed < 1) continue;

      const cand = {
        dir, pivots: seg, points: P,
        waves: Object.fromEntries(w.map((v, i) => ['w' + (i + 1), v])),
        completed, currentWave, inProgress: tentative,
        // 무효화선은 "지금 진행 중인 파동이 깨지는 선"이어야 실전에서 쓸 수 있다.
        // 항상 0번 저점을 쓰면 4파·5파 구간에서 터무니없이 멀어진다.
        //   2파 진행 → 0번 침범 시 폐기
        //   3파 진행 → 2파 저점 침범 시 폐기
        //   4파 진행 → 1파 고점 침범 시 폐기 (비중첩 규칙)
        //   5파 진행 → 4파 저점 침범 시 폐기
        invalidation: (currentWave === 4 && m >= 5) ? P[1]
                    : (currentWave === 5 && m >= 6) ? P[4]
                    : (currentWave === 3 && m >= 4) ? P[2]
                    : P[0],
        invalidationBase: P[0],
        invalidationBasis: (currentWave === 4 && m >= 5) ? '1파 고점(비중첩 규칙)'
                         : (currentWave === 5 && m >= 6) ? '4파 저점'
                         : (currentWave === 3 && m >= 4) ? '2파 저점'
                         : '구조 시작점',
        // 잠정 피벗은 현재 극점이므로 그 자체가 최신이다.
        // 확정 피벗으로 끝나는 구조만 경과 봉 수를 따진다.
        barsSince: tentative ? 0 : candles.length - 1 - seg[m - 1].index
      };
      if (!best || cand.completed > best.completed) best = cand;
    }
  }
  if (!best) return null;

  best.note = best.currentWave >= 6
    ? '1-5 충격파가 마무리된 것으로 보입니다. 통상 조정(A-B-C)이 뒤따릅니다.'
    : IMPULSE_NEXT[best.currentWave];
  return best;
}

/* ---------- 프랙탈 세부 파동 검증 ----------
 * 엘리어트의 핵심 전제는 파동이 자기 닮음이라는 것이다.
 * 추진 파동(1·3·5)은 한 급 아래에서 같은 방향의 5파로 나뉘고,
 * 조정 파동(2·4)은 반대 방향의 3파(A-B-C)로 나뉜다.
 *
 * 시간봉 방향이 같다는 사실만으로는 이 관계를 확인할 수 없다.
 * 상위 파동이 진행된 구간만 잘라 하위 시간봉을 다시 세어,
 * 그 안에서 기대하는 세부 구조가 나오는지 직접 확인한다.
 */
const OPP = { up: 'down', down: 'up' };

export function subdivisionExpectation(parentDir, wave) {
  if (!parentDir || !Number.isFinite(wave)) return null;
  const motive = wave === 1 || wave === 3 || wave === 5;
  if (!motive && wave !== 2 && wave !== 4) return null;   // 6(완성) 등은 대상 아님
  return motive
    ? { kind: 'impulse', dir: parentDir, legs: 5,
        text: `${wave}파는 한 급 아래에서 같은 방향 5파로 나뉘어야 합니다` }
    : { kind: 'correction', dir: OPP[parentDir], legs: 3,
        text: `${wave}파는 한 급 아래에서 반대 방향 3파(A-B-C)로 나뉘어야 합니다` };
}

export function verifySubdivision(parent, childCandles, opts = {}) {
  const minBars = opts.minSubBars ?? 12;
  if (!parent || !parent.ok) return { status: 'no_parent', ok: null };
  const exp = subdivisionExpectation(parent.dir, parent.wave);
  if (!exp) return { status: 'unsupported', ok: null, detail: '세부 구조를 규정할 수 없는 구간입니다' };
  if (!childCandles || !childCandles.length) return { status: 'no_data', ok: null, detail: '하위 시간봉 자료 없음' };
  if (parent.waveStartTime == null) return { status: 'no_data', ok: null, detail: '상위 파동 시작 시각 불명' };

  /* 하위 시간봉 자료가 상위 파동 시작 시점까지 닿지 않으면
     "구조가 없다"가 아니라 "볼 수 없다"이다. 둘을 구분해야 한다. */
  if (childCandles[0].t > parent.waveStartTime) {
    return {
      status: 'out_of_range', ok: null, expected: exp,
      detail: '하위 시간봉 자료가 상위 파동 시작 시점까지 닿지 않아 세부 구조를 확인할 수 없습니다'
    };
  }
  const slice = childCandles.filter(c => c.t >= parent.waveStartTime);
  if (slice.length < minBars) {
    return {
      status: 'insufficient', ok: null, bars: slice.length, expected: exp,
      detail: `상위 파동 구간에 하위 봉이 ${slice.length}개뿐입니다. 세부 파동을 나누기에 부족합니다`
    };
  }

  /* 메인 파이프라인과 같은 감도 사다리로 세부 구조를 찾는다 */
  let sub = null;
  for (const m of [opts.mult ?? 2.2, 1.6, 1.2, 0.9]) {
    const p = detectPivots(slice, m, opts.atrPeriod ?? 14);
    const d = detectDeveloping(slice, p, opts);
    if (d) { sub = d; sub.mult = m; break; }
  }
  if (!sub) {
    return {
      status: 'no_structure', ok: null, bars: slice.length, expected: exp,
      detail: '상위 파동 구간 안에서 하위 파동 구조가 잡히지 않습니다. 확인도 반증도 되지 않은 상태입니다'
    };
  }

  const subKind = sub.kind === 'correction' ? 'correction' : 'impulse';
  const dirOk = sub.dir === exp.dir;
  const kindOk = subKind === exp.kind;
  const observedLegs = subKind === 'correction' ? sub.completed : sub.completed;
  const label = sub.label || (subKind === 'correction'
    ? `${sub.dir === 'up' ? '상승' : '하락'} 조정 ${sub.currentLeg}파`
    : `${sub.dir === 'up' ? '상승' : '하락'} ${sub.currentWave}파`);

  if (!dirOk) {
    return {
      status: 'conflict', ok: false, bars: slice.length, expected: exp, sub, label,
      detail: `기대는 ${exp.dir === 'up' ? '상승' : '하락'} 세부 구조인데 실제로는 ${label}입니다. 상위 카운트를 다시 봐야 합니다`
    };
  }
  if (!kindOk) {
    /* 진행 중 3파와 A-B-C 조정은 네 번째 파동이 나오기 전까지 형태가 같다.
       이 단계에서 상충으로 단정하면 정상적인 구간마다 경고가 뜬다.
       추진 5파가 실제로 전개됐을 때에만 조정이 아니라고 판정한다. */
    const resolved = exp.kind === 'correction'
      ? (subKind === 'impulse' && sub.currentWave >= 4)
      : (subKind === 'correction' && sub.completed >= 3);
    if (!resolved) {
      return {
        status: 'ambiguous', ok: null, bars: slice.length, expected: exp, sub, label,
        detail: exp.kind === 'correction'
          ? `${label} — 진행 중 3파와 A-B-C 조정은 아직 형태가 같아 구분되지 않습니다. 네 번째 파동이 나오면 판별됩니다`
          : `${label} — 세부 구조가 아직 초기라 추진과 조정을 구분할 수 없습니다`
      };
    }
    return {
      status: 'conflict', ok: false, bars: slice.length, expected: exp, sub, label,
      detail: exp.kind === 'correction'
        ? `${label} — 조정이라면 세 파동에서 끝나야 하는데 다섯 파동으로 전개되고 있습니다. 상위 카운트를 다시 봐야 합니다`
        : `방향은 맞지만 추진 5파가 아니라 ${label} 형태로 마무리됐습니다`
    };
  }

  /* 방향과 형태가 맞아도 세부 파동이 아직 다 나오지 않았을 수 있다.
     그 상태를 "확인"으로 부르면 진행 중인 것을 완료로 오인하게 된다. */
  const enough = exp.kind === 'impulse' ? sub.currentWave >= 3 : sub.completed >= 1;
  return {
    status: enough ? 'match' : 'partial',
    ok: enough, bars: slice.length, expected: exp, sub, label, observedLegs,
    detail: enough
      ? `상위 파동 구간 ${slice.length}봉 안에서 ${label}가 확인됩니다. 기대하는 세부 구조와 일치합니다`
      : `${label} — 방향과 형태는 맞지만 세부 파동이 아직 초기입니다`
  };
}

/* ---------- 진행 중 구조의 거래량 검증 ----------
 * volumeProfile()은 피벗 6개(완성 충격파)를 요구하므로 진행 중 구조에는 쓸 수 없다.
 * 그래서 지금까지는 3파를 가격 모양만으로 판정해 왔고, 거래량이 줄어드는데도
 * "3파 전개 중"이라고 단정하는 문제가 있었다. 엘리어트에서 3파는 거래량이
 * 가장 큰 구간이므로, 이 검증을 통과하지 못하면 조정일 가능성을 함께 알려야 한다.
 */
export function developingVolume(candles, dev, opts = {}) {
  if (!candles || !dev || !dev.pivots || dev.pivots.length < 4) return null;
  const p = dev.pivots;
  const need = opts.volRatio ?? 1.1;          // 3파 거래량이 1파보다 10% 이상 많아야 정합
  const lastIdx = candles.length - 1;

  const v1 = avgVolume(candles, p[0].index, p[1].index);
  // 3파는 진행 중이므로 2파 저점부터 현재까지를 3파 구간으로 본다
  const endIdx = dev.currentWave === 3 ? lastIdx : p[3].index;
  const v3 = avgVolume(candles, p[2].index, endIdx);
  if (!(v1 > 0)) return null;

  const ratio = v3 / v1;
  return {
    v1, v3,
    ratio: +ratio.toFixed(2),
    need,
    ok: ratio >= need,
    text: ratio >= need
      ? `3파 거래량이 1파의 ${ratio.toFixed(2)}배 — 추진 파동에 정합`
      : `3파 거래량이 1파의 ${ratio.toFixed(2)}배에 그침 — 추진 파동으로 보기 어려움`
  };
}

/* ---------- 진행 중 구조의 합류 평가 ----------
 * 완성 카운트용 confluence()와 산출 근거가 달라, 둘을 한 화면에 섞으면
 * "합류 지수 65"와 "합류 적중 0/3"처럼 모순된 숫자가 동시에 뜬다.
 * 진행 중 구조에는 이 함수의 결과만 쓴다. 항목별 배점을 그대로 노출해
 * 왜 그 점수인지 사용자가 직접 확인할 수 있게 한다.
 */
export function developingConfluence(candles, dev, opts = {}) {
  if (!dev || !dev.points || dev.points.length < 3) return null;
  const P = dev.points;
  const up = dev.dir === 'up';
  const tol = opts.fibTolerance ?? 0.015;
  const items = [];

  /* 1) 2파가 전형적 피보 되돌림 구간(38.2~78.6%)에 안착했는가 — 40점 */
  const levels = fibRetracements(P[0], P[1]);
  const span = P[1] - P[0];
  const n = nearestFib(P[2], levels, tol, span);
  const spanAbs = Math.abs(span);
  const actual = spanAbs > 0 ? Math.abs(P[1] - P[2]) / spanAbs : 0;
  const fibOk = n.hit && n.ratio >= 0.382 && n.ratio <= 0.786;
  /* 2파가 1파를 거의 다 되돌리면 규칙상 위반은 아니지만(100% 미만),
     2파 저점이 구조 시작점에 붙어 카운트가 매우 취약해진다.
     두 무효화선이 사실상 같은 자리가 되므로 이 사실을 반드시 알려야 한다. */
  const deep = actual >= 0.9 && actual < 1;
  items.push({
    key: 'fib', label: '2파 피보 되돌림', weight: 40, ok: fibOk,
    detail: fibOk
      ? `실측 ${(actual * 100).toFixed(1)}% — ${(n.ratio * 100).toFixed(1)}% 수준에 안착 (파동 폭 대비 오차 ${(n.distPct * 100).toFixed(1)}%)`
      : (deep
        ? `실측 ${(actual * 100).toFixed(1)}% — 1파를 거의 다 되돌렸습니다. 규칙 위반은 아니지만 카운트가 매우 취약합니다`
        : `실측 ${(actual * 100).toFixed(1)}% — 전형 구간(38.2~78.6%) 밖`)
  });

  /* 2) 3파 거래량 우위 — 40점. 이 앱에서 가장 오래 빠져 있던 검증이다 */
  const vol = developingVolume(candles, dev, opts);
  items.push({
    key: 'volume', label: '3파 거래량 우위', weight: 40,
    ok: !!(vol && vol.ok),
    detail: vol ? vol.text : '거래량 자료 부족 — 검증 불가'
  });

  /* 3) 모멘텀이 파동 방향과 일치하는가 — 20점 */
  const r = rsi(candles, opts.rsiPeriod ?? 14);
  const cur = Array.isArray(r) ? r[r.length - 1] : r;
  const momOk = Number.isFinite(cur) && (up ? cur >= 55 : cur <= 45);
  items.push({
    key: 'momentum', label: '모멘텀 방향 일치', weight: 20,
    ok: momOk,
    detail: Number.isFinite(cur)
      ? `RSI ${cur.toFixed(1)} — ${up ? '상승 추진 기준 55 이상' : '하락 추진 기준 45 이하'}`
      : 'RSI 산출 불가'
  });

  const score = items.reduce((s, i) => s + (i.ok ? i.weight : 0), 0);
  const hits = items.filter(i => i.ok).length;
  return {
    items, hits, total: items.length, score,
    retracement: +(actual * 100).toFixed(1),
    deepRetracement: deep,
    verified: !!(vol && vol.ok),
    notes: items.map(i => `${i.label} — ${i.detail}`)
  };
}

/**
 * 진행 중 구조에서 트레이딩 프레임을 만든다.
 * 2파가 끝나고 3파가 전개되기 시작하는 자리 — 엘리어트에서 손익비가 가장 좋은 구간이다.
 *
 * candles를 넘기면 현재가 기준으로 손익비를 다시 계산하고 거래량 검증을 붙인다.
 */
export function developingFrame(dev, candles = null, opts = {}) {
  if (!dev) return { available: false, reason: '진행 중 구조가 없습니다' };
  const up = dev.dir === 'up';
  const P = dev.points;

  // 진행 중 조정에는 3파 진입 프레임이 없다. 무효화선만 제공한다.
  if (dev.kind === 'correction') {
    return {
      available: false,
      invalidation: P[0],
      invalidationNote: up
        ? '종가가 이 선 위로 올라가면 이 조정 해석은 폐기'
        : '종가가 이 선 아래로 내려가면 이 조정 해석은 폐기',
      reason: `조정 ${dev.currentLeg}파 진행 중입니다. 조정이 끝나야 진입 기준을 잡을 수 있습니다 (무효화선만 표시)`
    };
  }

  if (dev.currentWave !== 3) {
    // 진입 기준(진입존·목표)은 3파 자리에서만 의미가 있지만,
    // 무효화선은 카운트가 살아 있는 한 어느 파동 구간에서도 유효하다.
    // 이것까지 감추면 "지금 이 해석이 언제 깨지는가"를 볼 수 없게 된다.
    return {
      available: false,
      invalidation: dev.invalidation,
      invalidationNote: (up
        ? '종가가 이 선 아래로 내려가면 이 상승 카운트는 폐기'
        : '종가가 이 선 위로 올라가면 이 하락 카운트는 폐기')
        + (dev.invalidationBasis ? ` · 기준: ${dev.invalidationBasis}` : ''),
      reason: dev.currentWave >= 4
        ? `이미 ${dev.currentWave >= 6 ? '충격파가 끝난' : dev.currentWave + '파'} 구간입니다. 3파 진입 자리는 지났습니다 (무효화선만 표시)`
        : '아직 2파 되돌림이 끝나지 않아 진입 기준을 정할 수 없습니다 (무효화선만 표시)'
    };
  }
  const zone = fibRetracements(P[0], P[1], [0.5, 0.618]);
  const ext = fibExtensions(P[0], P[1], P[2], [1.618, 2.618]);
  const target1 = ext[0].price, target2 = ext[1].price;

  let zLo = Math.min(zone[0].price, zone[1].price);
  let zHi = Math.max(zone[0].price, zone[1].price);

  /* 손절선은 detectDeveloping이 정한 값을 그대로 쓴다.
     예전에는 여기서 P[0](구조 시작점)을 따로 계산해, 같은 화면에 무효화선이
     두 개(2파 저점 / 구조 시작점) 뜨고 손익비도 실제보다 넓게 나왔다.
     카운트 무효화선은 한 곳에서만 만든다. */
  const stop = dev.invalidation;
  const hardStop = dev.invalidationBase ?? P[0];

  /* 이론 진입존(1파의 0.5~0.618 되돌림)과 실제 2파 저점이 어긋나는 경우가 있다.
     2파가 얕게 끝나면 이론 진입존이 무효화선 반대편에 놓여, 손절선 너머에서
     진입하는 계산이 되고 손익비가 20:1 같은 허수로 부풀려진다.
     진입존을 무효화선 쪽으로 잘라내고, 남는 폭이 없으면 성립하지 않는다고 밝힌다. */
  let zoneValid = up ? (zHi > stop) : (zLo < stop);
  if (zoneValid) {
    if (up) zLo = Math.max(zLo, stop);
    else zHi = Math.min(zHi, stop);
  }
  const zoneNote = zoneValid ? null
    : '실제 2파 되돌림이 얕아 이론 진입존이 무효화선 너머에 놓입니다. 되돌림을 기다리는 진입 자리는 성립하지 않습니다';

  /* 진입가는 실제로 체결될 값으로 잡아야 손익비가 의미를 갖는다.
     현재가를 알면 현재가를, 모르면 진입존 중앙을 쓴다.
     예전에는 2파 저점(P[2])으로 계산하면서 화면에는 그보다 높은 진입존을
     안내해, 표시된 손익비가 실제보다 부풀려졌다. */
  const price = (candles && candles.length) ? candles[candles.length - 1].c : null;
  const zoneMid = (zLo + zHi) / 2;
  const entry = price ?? zoneMid;
  const entryBasis = price ? '현재가' : '진입존 중앙';

  /* 진입존을 이미 지났는가 — 지났다면 표시된 손익비는 참고용이 아니라 경고 대상이다 */
  const entryStale = price != null && (up ? price > zHi : price < zLo);
  const entryPending = price != null && (up ? price < zLo : price > zHi);

  const risk = Math.abs(entry - stop);
  const reward = Math.abs(target1 - entry);
  const rr = risk > 0 ? reward / risk : 0;
  const stopDistPct = entry > 0 ? (risk / entry) * 100 : 0;
  const tightStop = stopDistPct < 0.5;   // 손절폭이 좁으면 노이즈에 먼저 걸린다

  /* 같은 조건에서 진입존 중앙에 들어갔을 때의 값 — 비교용.
     존이 성립하지 않거나 손절폭이 0.3% 미만이면 숫자를 내지 않는다.
     계산은 되지만 현실에서 성립하지 않는 값을 크게 띄우는 것이 가장 위험하다. */
  const zoneRisk = Math.abs(zoneMid - stop);
  const zoneRiskPct = zoneMid > 0 ? (zoneRisk / zoneMid) * 100 : 0;
  const rrZone = (zoneValid && zoneRiskPct >= 0.3)
    ? +(Math.abs(target1 - zoneMid) / zoneRisk).toFixed(2)
    : null;

  const conf = developingConfluence(candles, dev, opts);
  const hits = conf ? conf.hits : 0;
  const volVerified = !!(conf && conf.verified);

  /* 현재가가 목표1을 이미 넘었다면 이 프레임은 진입 자리가 아니라
     결과가 나온 자리다. 손익비만 낮게 표시하면 "자리 아님"으로만 읽혀,
     목표가 달성된 사실 자체가 묻힌다. */
  const targetReached = price != null && (up ? price >= target1 : price <= target1);

  const viable = rr >= 1.5 && !tightStop && !targetReached;
  let verdict;
  if (targetReached) {
    verdict = `목표 1(${target1.toFixed(2)})을 이미 지났습니다 — 새로 들어갈 자리가 아니라 이익 실현과 목표 2 연장을 저울질할 구간`;
  } else if (!viable) {
    verdict = tightStop
      ? `손절폭이 ${stopDistPct.toFixed(2)}%로 지나치게 좁음 — 노이즈에 먼저 걸릴 자리`
      : '손익비 1.5 미만 — 자리 아님';
  } else if (!volVerified) {
    verdict = '3파 후보이나 거래량 미검증 — 조정일 가능성을 함께 봐야 하는 자리';
  } else if (entryStale) {
    verdict = '3파 전개 확인 — 다만 진입존은 이미 지났음';
  } else {
    verdict = '3파 전개 초입 — 무효화선 준수를 전제로 한 관찰 구간';
  }

  return {
    available: true,
    direction: up ? 'long_candidate' : 'short_candidate',
    entryZone: { from: zLo, to: zHi },
    zoneValid, zoneNote, targetReached,
    entry, entryBasis, entryStale, entryPending,
    price,
    target1, target2,
    invalidation: stop,
    invalidationBasis: dev.invalidationBasis ?? '구조 시작점',
    invalidationHard: hardStop,
    invalidationNote: (up
      ? '종가가 이 선 아래로 내려가면 이 상승 카운트는 폐기'
      : '종가가 이 선 위로 올라가면 이 하락 카운트는 폐기')
      + (dev.invalidationBasis ? ` · 기준: ${dev.invalidationBasis}` : ''),
    riskReward: +rr.toFixed(2),
    riskRewardAtZone: rrZone,
    /* 손익비를 어떤 세 값으로 계산했는지 그대로 공개한다.
       근거 없는 숫자 하나만 띄우면 검증할 수가 없다. */
    rrBasis: { entry, stop, target: target1, risk, reward, entryBasis },
    stopDistPct: +stopDistPct.toFixed(2),
    tightStop,
    viable,
    fromDeveloping: true,
    confluence: conf,
    confluenceHits: hits,
    confluenceScore: conf ? conf.score : 0,
    volumeVerified: volVerified,
    verdict,
    disclaimer: '이 산출값은 분석 결과이며 매매 지시가 아닙니다. 최종 판단과 책임은 사용자에게 있습니다.'
  };
}

/* ============================================================
 * 시간봉 정렬 (Multi-Timeframe Alignment)
 * ============================================================
 * 파동은 프랙탈이라 급이 다르면 방향도 다를 수 있다. 일봉이 하락 3파인데
 * 4시간봉이 상승인 것은 모순이 아니라, 그 상승이 하락 도중의 되돌림(2파·4파)이라는 뜻이다.
 * 원칙: 방향은 상위 시간봉이 정하고, 타이밍은 하위 시간봉이 준다.
 */

/** 시간봉 하나를 요약한다. 진행 중 구조를 우선 본다. */
export function timeframeSummary(candles, opts = {}) {
  if (!candles || candles.length < 60) return { ok: false, reason: '데이터 부족' };
  let pivots = detectPivots(candles, opts.mult ?? 2.2, opts.atrPeriod ?? 14);
  let dev = detectDeveloping(candles, pivots, opts);
  // 메인 카운트와 같은 감도 사다리를 쓴다.
  // 여기만 고정 감도를 쓰면 차트는 "5파 전개 중"인데 정렬은 "구조 미형성"이라고
  // 말하는 모순이 생긴다.
  if (!dev) {
    for (const m of [1.6, 1.2]) {
      const p2 = detectPivots(candles, m, opts.atrPeriod ?? 14);
      const d2 = detectDeveloping(candles, p2, opts);
      if (d2) { dev = d2; pivots = p2; dev.mult = m; break; }
    }
  }
  if (!dev) return { ok: false, reason: '구조 미형성' };
  /* 프랙탈 포함 관계를 확인하려면 시각 정보가 필요하다.
     구조가 언제 시작했는지 모르면, 하위 시간봉의 파동이 상위 파동의
     내부 파동인지 아니면 무관한 별개 구조인지 판별할 수 없다. */
  const seg = dev.pivots;
  const waveStartPivot = dev.inProgress ? seg[seg.length - 2] : seg[seg.length - 1];
  const tOf = (p) => (p && candles[p.index] ? candles[p.index].t : null);
  return {
    ok: true,
    dir: dev.dir,
    wave: dev.currentWave,
    completed: dev.completed,
    inProgress: dev.inProgress,
    invalidation: dev.invalidation,
    invalidationBasis: dev.invalidationBasis,
    startTime: tOf(seg[0]),
    waveStartTime: tOf(waveStartPivot),
    endTime: candles[candles.length - 1].t,
    label: dev.currentWave >= 6
      ? `${dev.dir === 'up' ? '상승' : '하락'} 충격파 완성`
      : `${dev.dir === 'up' ? '상승' : '하락'} ${dev.currentWave}파`
  };
}

/** 되돌림 성격의 파동인가 (2파·4파) */
export function isRetracementWave(w) { return w === 2 || w === 4; }

/**
 * 여러 시간봉 요약을 받아 정렬 상태를 해석한다.
 * frames: [{ tf, order, summary }] — order가 클수록 상위 시간봉
 * 반환: { aligned, higher, lower[], headline, text, guidance[], watch[] }
 */
export function alignmentReading(frames, opts = {}) {
  const valid = frames.filter(f => f.summary?.ok).sort((a, b) => b.order - a.order);
  if (valid.length < 2) {
    return {
      aligned: null,
      headline: '시간봉 비교 불가',
      text: '구조가 잡힌 시간봉이 둘 이상이어야 정렬을 판단할 수 있습니다.',
      // 화면 쪽에서 항상 같은 모양을 기대할 수 있도록 빈 값을 채워 둔다
      nesting: [], nestedAll: false, nestingKnown: false,
      expectation: null, anyConflict: false, verifiedAlignment: false,
      guidance: [], watch: [], frames: valid
    };
  }
  const higher = valid[0];                  // 가장 상위 시간봉이 방향을 정한다
  const lower = valid.slice(1);
  const hDir = higher.summary.dir;
  const hUp = hDir === 'up';
  const hWord = hUp ? '상승' : '하락';

  const same = lower.filter(f => f.summary.dir === hDir);
  const diff = lower.filter(f => f.summary.dir !== hDir);
  const aligned = diff.length === 0;

  /* 방향이 같다는 것과 정렬됐다는 것은 다르다.
     각 시간봉은 같은 알고리즘을 독립적으로 돌린 결과일 뿐이므로,
     상위 파동이 진행된 구간을 잘라 하위 시간봉을 다시 세어
     기대하는 세부 구조(추진 5파 / 조정 3파)가 실제로 나오는지 확인한다.
     이 검증 없이 방향 일치만으로 "정렬"이라고 부르면
     사용자는 실제보다 훨씬 강한 근거로 받아들인다. */
  const hStart = higher.summary.waveStartTime;
  const expectation = subdivisionExpectation(hDir, higher.summary.wave);
  const nesting = lower.map(f => {
    const s = f.summary.startTime;
    const timeKnown = hStart != null && s != null;
    // 하위 캔들이 함께 넘어온 경우에만 세부 파동까지 검증한다
    const v = f.candles
      ? verifySubdivision(higher.summary, f.candles, opts)
      : { status: 'no_data', ok: null, detail: '하위 시간봉 자료가 없어 세부 구조를 확인하지 못했습니다' };
    return {
      tf: f.tf,
      known: timeKnown,
      // 시각 비교 — 하위 구조가 상위 현재 파동이 시작된 뒤에 출발했는가
      afterStart: timeKnown ? s >= hStart : null,
      // 세부 파동 검증 — 상위 파동 안에서 기대 구조가 나오는가
      status: v.status,
      verified: v.ok === true,
      // 상충은 반증된 경우만이다. 판단 보류(ambiguous·insufficient)와 구분한다
      conflict: v.status === 'conflict',
      pending: v.ok === null,
      label: v.label || null,
      bars: v.bars ?? null,
      detail: v.detail
    };
  });
  const verifiedAll = nesting.length > 0 && nesting.every(n => n.verified);
  const anyConflict = nesting.some(n => n.conflict);
  const nestedAll = verifiedAll;
  const nestingKnown = nesting.every(n => n.status !== 'no_data');

  const guidance = [], watch = [];
  let headline, text;

  if (aligned) {
    if (verifiedAll) {
      headline = `모든 시간봉이 ${hWord} 방향으로 정렬`;
      text = `${higher.tf} ${higher.summary.wave}파가 진행된 구간을 잘라 하위 시간봉을 다시 세어 보면, ${expectation ? expectation.text.replace(/합니다$/, '는데') : ''} 실제로 그 구조가 확인됩니다. 방향이 같을 뿐 아니라 하위 파동이 상위 파동의 내부 파동으로 읽히는, 엘리어트에서 가장 판단이 명확한 구간입니다.`;
    } else if (anyConflict) {
      headline = `${hWord} 방향은 같으나 세부 구조가 어긋남`;
      text = `확인된 시간봉이 모두 ${hWord}을 가리키지만, ${higher.tf} ${higher.summary.wave}파 구간을 하위 시간봉에서 다시 세어 보면 기대하는 세부 구조가 나오지 않습니다. 방향 일치가 상위 카운트를 확증해 주지 않는 상태이므로, 근거를 약하게 잡아야 합니다.`;
      guidance.push('세부 구조가 어긋나는 것은 상위 파동 번호가 틀렸을 수 있다는 신호입니다. 대안 시나리오를 함께 보세요.');
    } else {
      headline = `${hWord} 방향 일치 — 세부 구조 미확인`;
      text = `확인된 시간봉이 모두 ${hWord}을 가리킵니다. 다만 ${higher.tf} ${higher.summary.wave}파 안에서 하위 세부 파동이 아직 충분히 전개되지 않아, 프랙탈 관계까지 확인되지는 않았습니다. 각 시간봉을 따로 센 결과가 같은 방향을 가리키는 단계로 보는 편이 안전합니다.`;
      guidance.push('시간봉마다 파동을 따로 셉니다. 방향이 같다는 것만으로 서로를 확증해 주지는 않습니다.');
    }
    if (expectation) {
      watch.push(`${higher.tf} ${higher.summary.wave}파라면 ${expectation.text}. 하위 시간봉에서 그 구조가 완성되는지 지켜보세요.`);
    }
    for (const n of nesting) {
      if (n.conflict) watch.push(`${n.tf} — ${n.detail}`);
    }
    guidance.push(`방향은 ${higher.tf}이 정합니다. 하위 시간봉은 진입 시점을 고르는 데만 쓰세요.`);
    if (higher.summary.wave >= 5) {
      guidance.push(`다만 ${higher.tf}이 이미 ${higher.summary.wave}파 구간입니다. 추세 후반부이므로 새로 따라붙기에는 불리한 자리입니다.`);
    }
  } else {
    const dWord = hUp ? '하락' : '상승';
    headline = `${higher.tf} ${hWord} vs 하위 시간봉 ${dWord}`;
    // 하위의 반대 방향이 상위의 되돌림 파동과 맞아떨어지는가
    const inRetrace = isRetracementWave(higher.summary.wave);
    text = inRetrace
      ? `${higher.tf}은 ${hWord} ${higher.summary.wave}파, 즉 되돌림 구간에 있습니다. 하위 시간봉의 ${dWord} 움직임은 바로 그 되돌림을 하위 급에서 본 모습일 가능성이 큽니다. 모순이 아니라 정합적인 상태입니다.`
      : `${higher.tf}은 ${hWord} ${higher.summary.wave}파가 진행 중인데 하위 시간봉은 ${dWord}을 그리고 있습니다. 상위 추세 안에서 나오는 되돌림일 가능성이 크지만, 상위 카운트가 틀렸을 가능성도 함께 봐야 합니다.`;

    guidance.push(`방향은 ${higher.tf}을 따릅니다. 하위 시간봉의 ${dWord}은 추세 전환이 아니라 되돌림으로 보는 것이 기본입니다.`);
    guidance.push(`지금 하위 시간봉 ${dWord}을 근거로 들어가는 것은 상위 추세를 거스르는 선택입니다. 초보자가 가장 크게 물리는 자리입니다.`);

    watch.push(`하위 시간봉의 ${dWord}이 A-B-C 세 파동으로 끝나면 되돌림이 맞습니다. 다섯 파동으로 뚜렷하게 전개되면 상위 카운트를 다시 봐야 합니다.`);
    for (const n of nesting) {
      if (n.detail && (n.conflict || n.verified)) watch.push(`${n.tf} 세부 구조 — ${n.detail}`);
    }
    watch.push(`되돌림이 ${higher.tf} 직전 파동의 61.8%를 크게 넘어서면 상위 해석을 의심하세요.`);
    watch.push(`${higher.tf} 무효화선 ${higher.summary.invalidation.toFixed(2)}이 종가로 깨지면 그때 방향을 다시 정합니다.`);
  }

  return {
    aligned, higher, lower, same, diff,
    nesting, nestedAll, nestingKnown, expectation, anyConflict,
    // 방향 일치와 세부 파동 검증이 모두 성립할 때만 진짜 정렬로 본다
    verifiedAlignment: aligned && verifiedAll,
    headline, text, guidance, watch, frames: valid
  };
}

/* ============================================================
 * Phase 5 — 시장 맥락 / 초보자 해석
 * ============================================================ */

/**
 * 상황 인지에 필요한 기본 정보를 모은다.
 * 파동 카운트와 별개로, "지금 시장이 어떤 상태인가"를 알려주는 값들.
 */
export function marketContext(candles, opts = {}) {
  const n = candles.length;
  if (n < 20) return null;
  const last = candles[n - 1];
  const prev = candles[n - 2];

  const changePct = ((last.c - prev.c) / prev.c) * 100;
  const back = candles[Math.max(0, n - 21)];
  const change20Pct = ((last.c - back.c) / back.c) * 100;

  // 고점 대비 낙폭 / 저점 대비 반등
  let hi = -Infinity, lo = Infinity;
  for (const c of candles) { if (c.h > hi) hi = c.h; if (c.l < lo) lo = c.l; }
  const fromHighPct = ((last.c - hi) / hi) * 100;
  const fromLowPct = ((last.c - lo) / lo) * 100;

  const r = rsi(candles, opts.rsiPeriod ?? 14);
  const rsiVal = [...r].reverse().find(v => v != null) ?? null;
  const rsiState = rsiVal == null ? 'unknown'
    : rsiVal >= 70 ? 'overbought'
    : rsiVal <= 30 ? 'oversold'
    : rsiVal >= 55 ? 'strong'
    : rsiVal <= 45 ? 'weak' : 'neutral';

  // 거래량: 최근 10봉 대비 직전 50봉 평균
  const recentVol = avgVolume(candles, n - 10, n - 1);
  const baseVol = avgVolume(candles, Math.max(0, n - 60), n - 11);
  const volRatio = baseVol > 0 ? recentVol / baseVol : 1;
  const volState = volRatio >= 1.4 ? 'surging'
    : volRatio >= 1.1 ? 'rising'
    : volRatio <= 0.7 ? 'drying' : 'normal';

  // 변동성: ATR을 가격 대비 %로
  const volatilityPct = (atr(candles, 14) / last.c) * 100;

  return {
    price: last.c, changePct, change20Pct,
    high: hi, low: lo, fromHighPct, fromLowPct,
    rsi: rsiVal, rsiState,
    volRatio, volState,
    volatilityPct,
    candleCount: n
  };
}

/* ---------- 해석 문구 사전 ---------- */

const RSI_TEXT = {
  overbought: ['과매수 구간', '단기간에 많이 올라 열기가 과한 상태입니다. 추세가 이어질 수도 있지만, 되돌림이 나오기 쉬운 자리이기도 합니다.'],
  oversold: ['과매도 구간', '단기간에 많이 내려 매도세가 과한 상태입니다. 반등이 나오기 쉽지만, 하락이 더 이어질 수도 있습니다.'],
  strong: ['상승 우위', '매수 쪽 힘이 조금 더 강한 상태입니다.'],
  weak: ['하락 우위', '매도 쪽 힘이 조금 더 강한 상태입니다.'],
  neutral: ['중립', '어느 쪽으로도 치우치지 않은 상태입니다.'],
  unknown: ['측정 불가', '데이터가 부족해 계산하지 못했습니다.']
};

const VOL_TEXT = {
  surging: ['거래량 급증', '평소보다 훨씬 많은 사람이 사고팔고 있습니다. 지금 나오는 움직임에 힘이 실려 있다는 뜻입니다.'],
  rising: ['거래량 증가', '관심이 늘고 있습니다.'],
  normal: ['거래량 보통', '평소와 비슷한 수준입니다.'],
  drying: ['거래량 감소', '관심이 식었습니다. 가격이 움직여도 힘이 약할 수 있어, 방향을 신뢰하기 어렵습니다.']
};

/**
 * 초보자용 상황 해석. 규칙 기반으로만 문장을 조립한다(생성형 아님 → 환각 없음).
 *
 * 반환: {
 *   headline, stageLabel, stageText,
 *   facts:[{k,v,tone}],          // 지금 상황 숫자
 *   reading:[{title,text,tone}], // 무슨 뜻인지
 *   watch:[문자열],               // 무엇을 지켜봐야 하는지
 *   caution:[문자열],             // 초보자가 특히 조심할 것
 *   confidenceNote
 * }
 */
export function interpret(candles, result, opts = {}) {
  const ctx = marketContext(candles, opts);
  if (!ctx) return null;

  const facts = [];
  const reading = [];
  const watch = [];
  const caution = [];

  /* ---- 지금 상황 (숫자) ---- */
  facts.push({ k: '현재가', v: ctx.price, type: 'price' });
  facts.push({ k: '직전 봉 대비', v: ctx.changePct, type: 'pct' });
  facts.push({ k: '최근 20봉 대비', v: ctx.change20Pct, type: 'pct' });
  facts.push({ k: '기간 고점 대비', v: ctx.fromHighPct, type: 'pct' });
  facts.push({ k: 'RSI(14)', v: ctx.rsi, type: 'num', note: RSI_TEXT[ctx.rsiState][0] });
  facts.push({ k: '거래량 상태', v: VOL_TEXT[ctx.volState][0], type: 'text' });
  facts.push({ k: '변동성(ATR)', v: ctx.volatilityPct, type: 'pct_abs' });

  /* ---- 파동이 말하는 위치 ---- */
  let headline, stageLabel, stageText, confNote = null;
  const P = result?.primary;
  const D = result?.developing;
  const PREV = result?.previous;

  /* 진행 중 구조를 최우선으로 설명한다.
     사용자가 알고 싶은 것은 "완성된 과거 구조"가 아니라 "지금 어디인가"이기 때문이다. */
  if (D && (D.inProgress || D.barsSince <= 5)) {
    const up = D.dir === 'up';
    const dirWord = up ? '상승' : '하락';
    const n = D.currentWave;

    if (D.kind === 'correction') {
      const leg = D.currentLeg;
      headline = `${dirWord} 조정의 ${leg}파가 진행 중으로 보입니다`;
      stageLabel = `조정 ${leg}파 전개 중`;
      stageText = `직전 추세를 되돌리는 A-B-C 조정 구간으로 읽히며, ${D.note}`;
      if (D.mult) stageText += ` 이 구조는 민감도(ATR×${D.mult})를 올려 잡은 것이라 신뢰도는 낮게 보는 것이 안전합니다.`;

      if (leg === 'C') {
        watch.push('C파가 A파 종점을 넘어서는지 보세요. 넘어서면 지그재그, 못 넘고 멈추면 플랫 계열로 갈립니다.');
        watch.push(`무효화선(${D.invalidation.toFixed(2)})을 종가로 넘으면 조정 해석은 폐기하고 다시 세는 것이 규칙입니다.`);
        caution.push('C파는 조정의 마지막 구간이라 방향이 곧 바뀔 수 있습니다. 조정 방향을 추격하는 것이 가장 위험한 자리입니다.');
      } else {
        watch.push('B파 되돌림 폭이 A파의 90%를 넘는지 보세요. 넘으면 플랫, 못 넘으면 지그재그 쪽입니다.');
        caution.push('B파는 추세 재개로 착각하기 쉬운 구간입니다. 아직 조정 안이라는 점을 잊지 마세요.');
      }
      if (D.reinterpreted) {
        stageText += ` 모양만 보면 새 추세의 1-2-3으로도 읽히지만, 직전에 반대 방향 충격파가 완성되었기 때문에 조정으로 해석했습니다.`;
        watch.push(`대안 해석: 조정이 아니라 새 추세의 ${D.altCount}파일 가능성도 있습니다. 무효화선이 지켜지는지로 갈립니다.`);
      }
      confNote = '조정은 형태가 다양하고 변형이 많아, 충격파보다 카운트 신뢰도가 낮습니다.';
    } else if (n >= 6) {
      headline = `${dirWord} 1-5 파동이 마무리된 것으로 보입니다`;
      stageLabel = '충격파 완성';
      stageText = `${dirWord} 방향의 다섯 파동이 모두 나온 것으로 읽힙니다. 통상 이 다음에는 A-B-C 조정이 뒤따릅니다. 추세를 따라가기보다 조정 폭을 확인하며 기다리는 구간입니다.`;
      caution.push('다섯 파동이 끝난 자리에서 추격 매수하는 것이 가장 흔한 실패 경로입니다.');
      watch.push('조정이 3파 저점 부근까지 내려오는지 지켜보세요. 통상 그 부근에서 멈춥니다.');
    } else {
      headline = `${dirWord} ${n}파가 진행 중으로 보입니다`;
      stageLabel = `${n}파 전개 중`;
      stageText = `${D.completed}개 파동이 확인되었고, 지금은 ${n}파가 만들어지는 중입니다. ${D.note}`;
      // 기본 임계로는 안 잡혀 민감도를 올려 찾은 구조라면 신뢰도를 낮게 안내한다
      if (D.mult) stageText += ` 다만 이 구조는 작은 스윙까지 보는 민감도(ATR×${D.mult})에서 잡힌 것이라, 큰 흐름의 파동보다 신뢰도는 낮게 보는 것이 안전합니다.`;

      if (n === 3) {
        /* 거래량을 실제로 재서 알려준다. 예전에는 "거래량이 많아야 정상"이라는
           원칙만 적어두고 정작 검증은 하지 않아, 거래량이 줄어드는 국면에서도
           3파로 단정하는 일이 생겼다. */
        const dv = developingVolume(candles, D, opts);
        if (dv && dv.ok) {
          watch.push(`3파 거래량 검증 통과 — ${dv.text}. 카운트를 뒷받침하는 근거입니다.`);
        } else if (dv) {
          watch.push(`3파 거래량 검증 실패 — ${dv.text}. 3파는 거래량이 가장 많아야 정상이므로, 지금 흐름은 추진 파동이 아니라 조정일 가능성을 함께 봐야 합니다.`);
          caution.push('가격 모양만 3파처럼 보이고 거래량이 따라오지 않는 구간은, 되돌림을 추세로 착각하기 가장 쉬운 자리입니다.');
        } else {
          watch.push('3파는 거래량이 가장 많아야 정상입니다. 거래량이 따라오지 않으면 카운트를 의심해야 합니다.');
        }
      } else if (n === 2) {
        watch.push('2파가 1파의 50~61.8%를 되돌리는 자리에서 멈추는지 지켜보세요. 1파 시작점을 넘으면 이 해석은 폐기됩니다.');
      } else if (n === 5) {
        caution.push('5파는 추세의 마지막 구간입니다. 신고점이 나와도 거래량과 RSI가 3파보다 약하면 소진 신호로 봅니다.');
      } else if (n === 4) {
        watch.push('4파가 1파 가격 영역까지 내려오면 이 카운트는 어긋납니다.');
      }
      watch.push(`무효화선 ${D.invalidation.toFixed(2)}을 종가로 넘어서면 이 해석은 폐기됩니다.`);
    }
    caution.push('진행 중인 파동은 끝나봐야 몇 번째 파동이었는지 확정됩니다. 지금 번호는 잠정적인 것입니다.');

    // 직전 구조 — 지금 흐름이 어디서 출발했는지
    if (PREV) {
      reading.push({
        title: `직전 구조 · ${PREV.label}`,
        text: PREV.note + ' 차트에 회색 점선으로 함께 표시됩니다.',
        tone: 'plain'
      });
      if (PREV.kind === 'impulse' && D.currentWave <= 3) {
        watch.push('직전이 충격파였다면 지금은 그것을 되돌리는 조정일 수 있습니다. 조정과 새 추세는 초반에 잘 구분되지 않습니다.');
      }
      if (PREV.kind === 'correction' && D.dir !== PREV.dir) {
        watch.push('직전 조정이 끝나고 반대 방향으로 움직이기 시작한 모습입니다. 추세가 재개되는 국면일 수 있습니다.');
      }
    }

  } else if (!P) {
    headline = '지금은 파동을 셀 수 있는 상태가 아닙니다';
    stageLabel = '카운트 없음';
    stageText = result?.lowSignificance
      ? '엘리어트 규칙에 맞는 모양이 있기는 하지만, 모두 몇 봉 안 되는 아주 작은 구조입니다. 그런 미세한 흔들림을 파동으로 세면 해석이 무의미해지므로 표시하지 않았습니다. 아직 방향을 말할 만한 큰 구조가 만들어지지 않은 구간입니다.'
      : '엘리어트 규칙을 충족하는 파동 구조가 잡히지 않습니다. 가격이 뚜렷한 방향 없이 움직이고 있을 가능성이 큽니다. 이럴 때는 억지로 해석하기보다 기다리는 편이 낫습니다.';
    watch.push('뚜렷한 고점·저점이 새로 만들어지는지 지켜보세요.');
    watch.push('더 긴 시간봉(일봉·주봉)에서는 구조가 보일 수 있습니다.');
  } else if (P) {
    const up = P.dir === 'up';
    const dirWord = up ? '상승' : '하락';
    const st = P.status;

    if (st?.invalidated) {
      headline = '직전까지 잡혔던 파동 해석이 이미 깨졌습니다';
      stageLabel = '해석 무효';
      stageText = `${dirWord} 구조로 읽히던 흐름이 있었지만, 이후 가격이 무효화선을 넘어서면서 그 해석은 성립하지 않게 되었습니다. 새로운 구조가 만들어질 때까지는 방향을 판단하기 어려운 구간입니다.`;
      caution.push('해석이 깨진 뒤에 "그래도 다시 오르겠지" 하고 버티는 것이 손실을 키우는 전형적인 경로입니다. 규칙이 깨지면 판단을 새로 시작하는 편이 낫습니다.');
      watch.push('새로운 고점·저점이 만들어지며 구조가 다시 잡히는지 지켜보세요.');
    } else if (st && !st.isCurrent) {
      headline = `${st.barsSince}봉 전에 끝난 ${dirWord} 구조입니다`;
      stageLabel = '지난 구조';
      stageText = `규칙을 충족하는 ${dirWord} 파동이 있었지만 한참 전에 마무리되었고, 그 이후 구간은 아직 새로운 구조로 정리되지 않았습니다. 지금 상황을 설명해 주는 해석으로 보기는 어렵습니다.`;
      caution.push('차트에 그려진 파동이 곧 현재 기회를 뜻하지는 않습니다. 이미 지나간 자리입니다.');
      watch.push('더 짧은 시간봉에서 최근 구간의 구조를 확인해 보세요.');
    } else if (P.kind === 'impulse') {
      if (P.wave5InProgress) {
        headline = `${dirWord} 5파가 진행 중인 것으로 보입니다`;
        stageLabel = '추세 후반부';
        stageText = `${dirWord} 추세의 마지막 구간인 5파에 있는 것으로 읽힙니다. 엘리어트에서 5파는 추세가 끝나가는 자리입니다. 지금 들어가는 것은 남은 구간이 짧은 대신 되돌림 위험은 큰, 손익비가 불리한 선택이 되기 쉽습니다.`;
        caution.push('추세 후반부는 초보자가 가장 크게 물리는 자리입니다. "지금이라도 타야 하나" 하는 조급함이 들면 오히려 한 발 물러설 때입니다.');
        watch.push('5파가 끝나면 통상 3파 저점 부근까지 조정이 나옵니다. 그 자리를 기다리는 편이 유리합니다.');
      } else {
        headline = `${dirWord} 충격파 구조가 잡혔습니다`;
        stageLabel = '추세 진행 중';
        stageText = `${dirWord} 방향의 1-2-3-4-5 구조가 규칙을 충족합니다. 다만 이 카운트가 맞는지는 앞으로의 가격이 확인해 줍니다.`;
      }
    } else if (P.kind === 'correction') {
      const t = { zigzag: '지그재그', flat: '플랫', expanded_flat: '확장 플랫', running_flat: '러닝 플랫' }[P.type] || '조정';
      headline = `${t} 형태의 조정이 진행 중으로 보입니다`;
      stageLabel = '조정 국면';
      stageText = `직전 추세를 되돌리는 A-B-C 조정 구간으로 읽힙니다. 조정은 추세의 끝이 아니라 쉬어가는 구간인 경우가 많지만, 어디까지 되돌릴지는 미리 알 수 없습니다.`;
      if (P.cInProgress) watch.push('C파가 아직 진행 중입니다. 조정이 끝났다고 단정하기 이릅니다.');
      caution.push('조정 중에는 "바닥인가?" 싶은 반등이 여러 번 나옵니다. B파 반등을 추세 전환으로 착각하는 것이 가장 흔한 실수입니다.');
    } else {
      headline = '수렴 삼각형 구조가 나타나고 있습니다';
      stageLabel = '수렴 국면';
      stageText = '가격 변동폭이 점점 좁아지는 삼각형 구간입니다. 보통 큰 움직임이 나오기 직전에 나타나며, 방향은 이탈할 때 정해집니다.';
      watch.push('삼각형을 위아래 어느 쪽으로 이탈하는지가 방향의 단서입니다.');
      caution.push('수렴 구간에서는 위아래로 자주 속임수 움직임이 나옵니다. 이탈이 확인되기 전에 미리 방향을 정하지 마세요.');
    }

    /* ---- 합류 해석 ---- */
    const c = P.confluence;
    if (c) {
      const hitText = ['세 가지 근거가 모두 어긋납니다', '세 가지 중 하나만 맞습니다',
        '세 가지 중 둘이 맞습니다', '세 가지 근거가 모두 맞아떨어집니다'][c.hits];
      reading.push({
        title: `근거 합류 ${c.hits}/3`,
        text: `피보나치·거래량·RSI 세 가지로 이 파동 해석을 검증했을 때 ${hitText}. ` +
          (c.hits >= 2
            ? '서로 다른 근거가 같은 방향을 가리킬 때 신뢰도가 올라갑니다.'
            : '근거가 부족할 때는 해석이 틀릴 가능성을 더 크게 봐야 합니다.'),
        tone: c.hits >= 2 ? 'good' : 'weak'
      });
    }

    if (result.uncertain) {
      caution.push('주 시나리오와 대안 시나리오의 점수 차이가 작습니다. 즉 지금은 파동 해석 자체가 갈리는 구간이므로, 어느 한쪽을 확신해서는 안 됩니다.');
      watch.push('대안 시나리오 탭도 함께 확인해 보세요. 두 해석이 어디서 갈라지는지 보면 지켜볼 가격이 분명해집니다.');
    }
  }

  /* ---- RSI / 거래량 해석 ---- */
  reading.push({
    title: `RSI ${ctx.rsi != null ? ctx.rsi.toFixed(1) : '—'} · ${RSI_TEXT[ctx.rsiState][0]}`,
    text: RSI_TEXT[ctx.rsiState][1],
    tone: ctx.rsiState === 'overbought' || ctx.rsiState === 'oversold' ? 'warn' : 'plain'
  });
  reading.push({
    title: VOL_TEXT[ctx.volState][0],
    text: VOL_TEXT[ctx.volState][1],
    tone: ctx.volState === 'drying' ? 'warn' : 'plain'
  });

  if (ctx.volatilityPct >= 4) {
    caution.push(`변동성이 큽니다(한 봉 평균 ${ctx.volatilityPct.toFixed(1)}%). 같은 금액이라도 손실 폭이 평소보다 커질 수 있습니다.`);
  }

  /* ---- 프레임이 있으면 거리 정보 ---- */
  const F = result?.frame;
  if (F?.available) {
    const toInv = ((ctx.price - F.invalidation) / ctx.price) * 100;
    const toT1 = ((F.target1 - ctx.price) / ctx.price) * 100;
    facts.push({ k: '무효화선까지', v: toInv, type: 'pct_abs', note: '이만큼 움직이면 해석 폐기' });
    /* 목표를 이미 넘어선 상태를 절대값으로 표시하면 "아직 남았다"로 읽힌다.
       도달과 미도달은 뜻이 정반대이므로 부호를 살려야 한다. */
    if (F.invalidationHard != null && F.invalidation != null) {
      const gap = Math.abs(F.invalidation - F.invalidationHard);
      const gapPct = F.invalidation > 0 ? (gap / F.invalidation) * 100 : 0;
      if (gapPct < 0.2) {
        caution.push(`카운트 무효화선(${F.invalidation.toFixed(2)})과 구조 무효화선(${F.invalidationHard.toFixed(2)})이 ${gap.toFixed(2)}밖에 떨어져 있지 않습니다. 2파가 1파를 거의 다 되돌렸다는 뜻이며, 이 자리가 깨지면 카운트와 구조가 한꺼번에 무너집니다.`);
      }
    }
    if (F.targetReached) {
      facts.push({ k: '목표1 대비', v: -toT1, type: 'pct_abs', note: '이미 초과 달성' });
    } else {
      facts.push({ k: '목표1까지', v: toT1, type: 'pct_abs' });
    }

    const B = F.rrBasis;
    reading.push({
      title: `손익비 ${F.riskReward} : 1`,
      text: (F.riskReward >= 1.5
        ? `해석이 맞았을 때 얻는 폭이 틀렸을 때 잃는 폭보다 ${F.riskReward}배 큽니다. 이런 자리를 골라 반복하는 것이 수익의 원리입니다.`
        : '얻을 수 있는 폭에 비해 감수해야 할 폭이 큽니다. 굳이 이 자리를 잡을 이유가 크지 않습니다.')
        + (B ? ` 계산 기준은 진입 ${B.entry.toFixed(2)}(${B.entryBasis}) · 손절 ${B.stop.toFixed(2)} · 목표 ${B.target.toFixed(2)}입니다.` : ''),
      tone: F.riskReward >= 1.5 ? 'good' : 'weak'
    });
    if (F.invalidationHard != null && F.invalidation != null) {
      const gap = Math.abs(F.invalidation - F.invalidationHard);
      const gapPct = F.invalidation > 0 ? (gap / F.invalidation) * 100 : 0;
      if (gapPct < 0.2) {
        caution.push(`카운트 무효화선(${F.invalidation.toFixed(2)})과 구조 무효화선(${F.invalidationHard.toFixed(2)})이 ${gap.toFixed(2)}밖에 떨어져 있지 않습니다. 2파가 1파를 거의 다 되돌렸다는 뜻이며, 이 자리가 깨지면 카운트와 구조가 한꺼번에 무너집니다.`);
      }
    }
    if (F.targetReached) {
      caution.push(`목표 1(${F.target1.toFixed(2)})을 이미 지난 상태입니다. 표에 남아 있는 진입존과 손익비는 이 자리에 새로 들어가기 위한 값이 아니라, 이 카운트가 어디서 시작했는지를 보여주는 기록으로 읽으세요.`);
    }
    if (F.zoneNote) {
      caution.push(F.zoneNote + '. 이럴 때는 되돌림을 기다리기보다 카운트가 계속 유효한지만 지켜보는 편이 낫습니다.');
    } else if (F.entryStale) {
      const zTxt = `${Math.min(F.entryZone.from, F.entryZone.to).toFixed(2)} ~ ${Math.max(F.entryZone.from, F.entryZone.to).toFixed(2)}`;
      caution.push(F.riskRewardAtZone != null
        ? `현재가가 진입존(${zTxt})을 이미 벗어났습니다. 진입존 중앙에서 잡았다면 손익비가 ${F.riskRewardAtZone} : 1이었을 자리이고, 지금 들어가면 ${F.riskReward} : 1입니다.`
        : `현재가가 진입존(${zTxt})을 이미 벗어났습니다. 표시된 손익비는 지금 들어갈 때의 값입니다.`);
    }
    if (F.tightStop) {
      caution.push(`손절폭이 현재가 대비 ${F.stopDistPct}%밖에 되지 않습니다. 숫자상 손익비는 커 보여도 평범한 변동에 먼저 걸려 나갈 폭입니다.`);
    }
    if (!F.volumeVerified) {
      caution.push('거래량 검증을 통과하지 못한 카운트입니다. 진입 기준을 그대로 따르기보다 거래량이 붙는지 먼저 확인하는 편이 안전합니다.');
    }
  }

  /* ---- 초보자 공통 주의 ---- */
  caution.push('엘리어트 파동은 같은 차트를 두고도 사람마다 다르게 셉니다. 이 앱의 카운트도 여러 해석 중 하나일 뿐입니다.');
  caution.push('먼저 정할 것은 진입 가격이 아니라, 틀렸을 때 물러날 가격과 잃어도 되는 금액입니다.');

  const confidenceNote = confNote
    ? confNote
    : P
      ? `이 해석의 신뢰도는 ${P.finalScore}점(100점 만점)입니다. 점수가 높아도 예측이 맞는다는 뜻은 아니며, 규칙과 근거에 얼마나 잘 맞는 구조인지를 나타냅니다.`
      : '';

  return { headline, stageLabel, stageText, facts, reading, watch, caution, confidenceNote, ctx };
}

/* ==========================================================================
 * 카운트 변화 이력
 *
 * 엘리어트는 새 데이터가 들어오면 카운트가 바뀌는 것이 정상이다.
 * 문제는 바뀐 결과만 보여주고 이유를 대지 않는 것이다. 그러면 사용자는
 * 방법의 성질인지 앱의 결함인지 구분할 수 없다.
 *
 * 여기서는 판정 결과를 스냅샷으로 남기고, 두 스냅샷을 비교해
 * 무엇이 왜 바뀌었는지 분류한다. 원인을 모르면 모른다고 적는다.
 * 그럴듯한 사후 설명을 붙이는 것이 신뢰를 가장 크게 무너뜨린다.
 * ========================================================================== */

/** 지금 판정을 나중에 비교할 수 있는 형태로 굳혀 둔다. */
export function snapshotState(result, candles, meta = {}) {
  if (!result || !candles || !candles.length) return null;
  const last = candles[candles.length - 1];
  const D = result.developing;
  const F = result.frame;
  const P = result.primary;
  const A = result.alternate;
  const conf = F && F.confluence ? F.confluence : null;

  return {
    v: 1,
    ts: meta.ts ?? Date.now(),
    sym: meta.sym ?? null,
    tf: meta.tf ?? null,
    price: last.c,
    lastBarT: last.t,
    barCount: candles.length,
    // 진행 중 구조 — 사용자가 화면에서 보는 판정의 본체
    dir: D ? D.dir : null,
    wave: D ? (D.currentWave ?? null) : null,
    leg: D ? (D.currentLeg ?? null) : null,
    kind: D ? (D.kind === 'correction' ? 'correction' : 'impulse') : null,
    invalidation: D ? D.invalidation : null,
    invalidationBase: D ? (D.invalidationBase ?? null) : null,
    /* 어떤 피벗 감도로 셌는지 남긴다.
       가격이 아니라 세는 방식이 바뀌어 카운트가 달라진 경우를
       판별할 수 있는 유일한 단서다. */
    mult: D ? (D.mult ?? meta.mult ?? 3) : null,
    pivotCount: Array.isArray(result.pivots) ? result.pivots.length : null,
    target1: F && F.available ? F.target1 : null,
    entryFrom: F && F.available ? F.entryZone.from : null,
    entryTo: F && F.available ? F.entryZone.to : null,
    confScore: conf ? conf.score : null,
    confHits: conf ? conf.hits : null,
    volOk: F ? !!F.volumeVerified : null,
    // 주·대안 점수차가 좁으면 순위가 쉽게 뒤집힌다
    primaryScore: P ? P.finalScore : null,
    alternateScore: A ? A.finalScore : null,
    scoreGap: (P && A) ? (P.finalScore - A.finalScore) : null,
    label: D ? (D.label ?? null) : null
  };
}

const DIR_KO = { up: '상승', down: '하락' };
const dirKo = (d) => DIR_KO[d] ?? '방향 미정';

/** 스냅샷 하나를 사람이 읽는 한 줄로 만든다. */
export function describeSnapshot(s) {
  if (!s) return '판정 없음';
  if (!s.dir) return '구조 미형성';
  const w = s.kind === 'correction'
    ? `조정 ${s.leg ?? '?'}파`
    : `${s.wave ?? '?'}파`;
  return `${dirKo(s.dir)} ${w}`;
}

/**
 * 두 스냅샷을 비교해 무엇이 어떻게 바뀌었는지 분류한다.
 * 원인 코드는 A~F이며, 겹칠 수 있으므로 우선순위로 하나를 고른다.
 */
export function classifyChange(prev, curr) {
  if (!prev || !curr) return null;

  const dirChanged = prev.dir !== curr.dir;
  const waveChanged = prev.wave !== curr.wave || prev.leg !== curr.leg;
  const kindChanged = prev.kind !== curr.kind;
  const newBar = curr.lastBarT > prev.lastBarT;
  const multChanged = prev.mult != null && curr.mult != null && prev.mult !== curr.mult;
  const pivotSame = prev.pivotCount != null && prev.pivotCount === curr.pivotCount;

  if (!dirChanged && !waveChanged && !kindChanged) return null;   // 볼 만한 변화 없음

  /* G. 구조가 처음 잡혔거나 사라진 경우 — 이전 판정이 바뀐 것이 아니다.
     이것을 "원인 미상"으로 묶으면, 정작 설명이 필요한 변화와 뒤섞여
     원인 미상이라는 표시 자체가 의미를 잃는다. */
  if (!prev.dir && curr.dir) {
    return {
      code: 'G', severity: 'low', title: '구조 형성',
      text: '이전에는 파동으로 볼 만한 구조가 잡히지 않았습니다. 판정이 바뀐 것이 아니라 이제 처음 구조가 그려진 것입니다.',
      trustworthy: true
    };
  }
  if (prev.dir && !curr.dir) {
    return {
      code: 'G', severity: 'medium', title: '구조 소멸',
      text: '파동으로 볼 만한 구조가 더 이상 잡히지 않습니다. 방향을 제시할 수 없는 구간이며, 억지로 세기보다 기다리는 편이 낫습니다.',
      trustworthy: true
    };
  }

  /* A. 무효화선 이탈 — 규칙대로 폐기된 경우. 앱이 미리 예고한 대로다. */
  if (prev.invalidation != null && prev.dir) {
    const broke = prev.dir === 'up'
      ? curr.price < prev.invalidation
      : curr.price > prev.invalidation;
    if (broke) {
      return {
        code: 'A', severity: 'high', title: '무효화선 이탈',
        text: `이전 해석의 무효화선 ${prev.invalidation.toFixed(2)}을 종가가 넘어섰습니다. 앱이 미리 폐기 조건으로 안내했던 자리이며, 규칙대로 카운트를 버린 것입니다.`,
        trustworthy: true
      };
    }
  }

  /* B. 새 파동 확정 — 방향과 형태는 그대로이고 번호만 하나 진행했다. */
  if (!dirChanged && !kindChanged && prev.wave != null && curr.wave === prev.wave + 1) {
    return {
      code: 'B', severity: 'medium', title: '새 파동 확정',
      text: `${prev.wave}파가 끝나고 ${curr.wave}파로 넘어간 것으로 확정됐습니다. 방향은 그대로이며 정상적인 진행입니다.`,
      trustworthy: true
    };
  }

  /* D. 봉 마감 — 미완성 봉이 확정되면서 구조가 굳어진 경우. */
  if (newBar && pivotSame && !dirChanged) {
    return {
      code: 'D', severity: 'low', title: '봉 마감으로 확정',
      text: '새 봉이 마감되면서 직전까지 미완성이던 구간이 확정됐습니다. 시간이 지나면 자연히 생기는 변화입니다.',
      trustworthy: true
    };
  }

  /* E. 주·대안 역전 — 점수 차가 좁으면 순위가 쉽게 뒤집힌다. */
  if (prev.scoreGap != null && prev.scoreGap < 15 && (dirChanged || kindChanged)) {
    return {
      code: 'E', severity: 'high', title: '주·대안 시나리오 역전',
      text: `직전 판정에서 주 시나리오와 대안의 점수 차가 ${prev.scoreGap}점밖에 되지 않았습니다. 순위가 뒤집힌 것이며, 애초에 확신이 약한 국면이었다는 뜻입니다.`,
      trustworthy: true
    };
  }

  /* C. 피벗 감도 변화 — 가격이 아니라 세는 방식이 바뀐 경우.
     사용자가 가장 당황하는 유형이므로 앱 쪽 사정임을 분명히 밝힌다. */
  if (multChanged) {
    return {
      code: 'C', severity: 'high', title: '피벗 감도 변화',
      text: `파동을 세는 임계값이 ${prev.mult}에서 ${curr.mult}로 바뀌면서 같은 가격 구간이 다르게 세어졌습니다. 시장이 변한 것이 아니라 앱이 구조를 잡는 방식이 달라진 것입니다. 이 경우 이전 판정이 틀렸다기보다, 두 해석이 함께 가능한 구간으로 보는 편이 맞습니다.`,
      trustworthy: false
    };
  }

  /* F. 원인 미상 — 억지로 설명을 붙이지 않는다. */
  return {
    code: 'F', severity: 'medium', title: '원인 미상',
    text: '카운트가 바뀌었지만 무효화선 이탈·파동 확정·감도 변화 중 어디에도 해당하지 않습니다. 설명을 지어내기보다 그대로 알립니다. 대안 시나리오를 함께 확인해 보세요.',
    trustworthy: false
  };
}

/** 배너로 알릴 만한 변화인지 판정한다. 방향·파동 번호·구조 유형 변경이 대상이다. */
export function isNotableChange(prev, curr) {
  if (!prev || !curr) return false;
  if (prev.dir !== curr.dir) return true;
  if (prev.kind !== curr.kind) return true;
  if (prev.wave !== curr.wave) return true;
  if (prev.leg !== curr.leg) return true;
  return false;
}

/** 두 스냅샷 사이의 변화를 사람이 읽는 형태로 정리한다. */
export function diffSnapshots(prev, curr) {
  if (!prev || !curr) return null;
  const cause = classifyChange(prev, curr);
  if (!cause) return null;
  const held = prev.invalidation != null && prev.dir
    ? (prev.dir === 'up' ? curr.price >= prev.invalidation : curr.price <= prev.invalidation)
    : null;
  return {
    from: describeSnapshot(prev),
    to: describeSnapshot(curr),
    fromAt: prev.ts, toAt: curr.ts,
    fromPrice: prev.price, toPrice: curr.price,
    priceChangePct: prev.price > 0
      ? +(((curr.price - prev.price) / prev.price) * 100).toFixed(2) : null,
    prevInvalidation: prev.invalidation,
    invalidationHeld: held,
    notable: isNotableChange(prev, curr),
    cause
  };
}

/**
 * 최근 이력에서 방향이 몇 번 뒤집혔는지 센다.
 * 자주 바뀌는 시간봉은 그 자체가 "지금은 판단이 어렵다"는 정보다.
 */
export function stabilityReading(history, window = 10) {
  const h = (history || []).filter(s => s && s.dir).slice(-window);
  if (h.length < 2) {
    return { level: 'unknown', flips: 0, samples: h.length, label: '이력 부족',
      text: '변화를 판단할 만큼 기록이 쌓이지 않았습니다.' };
  }
  let flips = 0;
  for (let i = 1; i < h.length; i++) if (h[i].dir !== h[i - 1].dir) flips++;
  const level = flips <= 1 ? 'stable' : flips <= 3 ? 'shifting' : 'unstable';
  const label = level === 'stable' ? '안정' : level === 'shifting' ? '유동적' : '불안정';
  const text = level === 'stable'
    ? `최근 ${h.length}회 판정에서 방향이 ${flips}번 바뀌었습니다. 이 시간봉의 해석은 비교적 일관됩니다.`
    : level === 'shifting'
      ? `최근 ${h.length}회 판정에서 방향이 ${flips}번 바뀌었습니다. 아직 한쪽으로 정리되지 않은 국면입니다.`
      : `최근 ${h.length}회 판정에서 방향이 ${flips}번이나 바뀌었습니다. 이 시간봉만으로 판단하기 어려운 구간이며, 상위 시간봉을 기준으로 삼는 편이 낫습니다.`;
  return { level, flips, samples: h.length, label, text };
}

/*==ENGINE_END==*/
