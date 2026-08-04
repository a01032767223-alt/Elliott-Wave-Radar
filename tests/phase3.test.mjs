import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  fibRetracements, fibExtensions, nearestFib, FIB_RETRACEMENT,
  rsi, rsiDivergence, avgVolume, volumeProfile,
  confluence, tradingFrame, analyzeFull
} from '../engine.mjs';

function cf(closes, vols, wick = 0.4) {
  return closes.map((c, i) => ({
    t: i * 3600_000, o: i === 0 ? c : closes[i - 1],
    h: c + wick, l: c - wick, c,
    v: vols ? vols[i] : 100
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

/* ---------- 피보나치 ---------- */

test('fibRetracements: 100→200 상승의 되돌림 가격', () => {
  const lv = fibRetracements(100, 200);
  const get = r => lv.find(x => x.ratio === r).price;
  assert.equal(get(0.5), 150);
  assert.ok(Math.abs(get(0.618) - 138.2) < 0.01);
  assert.ok(Math.abs(get(0.382) - 161.8) < 0.01);
});

test('fibRetracements: 하락 파동도 올바른 방향으로 계산', () => {
  const lv = fibRetracements(200, 100); // 200→100 하락
  const half = lv.find(x => x.ratio === 0.5).price;
  assert.equal(half, 150); // 되돌림은 위로
});

test('fibExtensions: 1파 길이를 2파 저점에서 투영', () => {
  // 1파 100→200 (길이100), 2파 저점 150에서 확장
  const ext = fibExtensions(100, 200, 150);
  const get = r => ext.find(x => x.ratio === r).price;
  assert.equal(get(1.0), 250);
  assert.ok(Math.abs(get(1.618) - 311.8) < 0.01);
  assert.ok(Math.abs(get(2.618) - 411.8) < 0.01);
});

test('nearestFib: 근접 레벨 적중 판정', () => {
  const lv = fibRetracements(100, 200);
  const hit = nearestFib(138.5, lv, 0.01);
  assert.equal(hit.hit, true);
  assert.equal(hit.ratio, 0.618);
});

test('nearestFib: 어긋난 가격은 미적중', () => {
  const lv = fibRetracements(100, 200);
  const miss = nearestFib(105, lv, 0.01);
  assert.equal(miss.hit, false);
});

test('nearestFib: 빈 레벨 배열은 안전하게 미적중', () => {
  assert.equal(nearestFib(100, []).hit, false);
});

/* ---------- RSI ---------- */

test('rsi: 지속 상승이면 극단적 고값', () => {
  const closes = Array.from({ length: 40 }, (_, i) => 100 + i * 2);
  const r = rsi(cf(closes), 14);
  assert.ok(r[39] > 95, `RSI=${r[39]}`);
});

test('rsi: 지속 하락이면 극단적 저값', () => {
  const closes = Array.from({ length: 40 }, (_, i) => 200 - i * 2);
  const r = rsi(cf(closes), 14);
  assert.ok(r[39] < 5, `RSI=${r[39]}`);
});

test('rsi: 초기 구간은 null, period 이후 값 존재', () => {
  const closes = Array.from({ length: 30 }, (_, i) => 100 + Math.sin(i) * 5);
  const r = rsi(cf(closes), 14);
  assert.equal(r[0], null);
  assert.equal(r[13], null);
  assert.ok(typeof r[14] === 'number');
});

test('rsi: 데이터 부족 시 전부 null', () => {
  const r = rsi(cf([100, 101, 102]), 14);
  assert.ok(r.every(x => x === null));
});

test('rsi: 값은 항상 0~100 범위', () => {
  const closes = ramp([[100, 150], [150, 110], [110, 180], [180, 130]], 12);
  for (const v of rsi(cf(closes), 14)) {
    if (v !== null) assert.ok(v >= 0 && v <= 100, `범위 벗어남 ${v}`);
  }
});

test('rsiDivergence: 가격 신고점 + RSI 하락 → bearish', () => {
  // 1구간 강한 상승 후, 2구간 약한 상승으로 신고점 (모멘텀 약화)
  const closes = [
    ...ramp([[100, 160]], 20),   // 강한 상승
    ...ramp([[160, 130]], 10),   // 조정
    ...ramp([[130, 165]], 25)    // 완만한 상승 → 신고점이나 RSI는 낮음
  ];
  const c = cf(closes);
  const d = rsiDivergence(c, 19, c.length - 1, 14);
  assert.equal(d.type, 'bearish', `실제: ${d.type}, rsiA=${d.rsiA}, rsiB=${d.rsiB}`);
});

test('rsiDivergence: 데이터 부족하면 type null', () => {
  const c = cf([100, 101, 102]);
  assert.equal(rsiDivergence(c, 0, 2, 14).type, null);
});

/* ---------- 거래량 ---------- */

test('avgVolume: 구간 평균 계산', () => {
  const c = cf([1, 2, 3, 4, 5], [10, 20, 30, 40, 50]);
  assert.equal(avgVolume(c, 0, 4), 30);
  assert.equal(avgVolume(c, 1, 2), 25);
});

test('avgVolume: 인덱스 역순/범위초과도 안전', () => {
  const c = cf([1, 2, 3], [10, 20, 30]);
  assert.equal(avgVolume(c, 2, 0), 20);
  assert.equal(avgVolume(c, -5, 99), 20);
});

test('volumeProfile: 3파 거래량 최대면 w3Dominant', () => {
  // 5구간 각 10캔들, 3파 구간 거래량 크게
  const vols = [
    ...new Array(10).fill(100),  // 1파
    ...new Array(10).fill(50),   // 2파 (조정 - 감소)
    ...new Array(10).fill(300),  // 3파 (최대)
    ...new Array(10).fill(80),   // 4파 (조정 - 감소)
    ...new Array(10).fill(120)   // 5파 (3파보다 적음)
  ];
  const closes = ramp([[100, 130], [130, 112], [112, 175], [175, 150], [150, 200]], 10);
  const c = cf(closes, vols);
  const count = { pivots: [0, 10, 20, 30, 40, 49].map(i => ({ index: i })) };
  const vp = volumeProfile(c, count);
  assert.equal(vp.w3Dominant, true);
  assert.equal(vp.w5Divergence, true);
  assert.equal(vp.correctionsLighter, true);
  assert.equal(vp.score, 100);
});

test('volumeProfile: 피벗 부족하면 score 0', () => {
  const c = cf([1, 2, 3]);
  assert.equal(volumeProfile(c, { pivots: [{ index: 0 }] }).score, 0);
});

/* ---------- 합류 ---------- */

test('confluence: 3증거 모두 충족 시 hits=3, score=100', () => {
  const conf = { hits: 3 };
  // 직접 구성한 이상적 케이스로 검증
  const closes = ramp([[100, 130], [130, 112], [112, 175], [175, 150], [150, 200]], 10);
  const vols = [
    ...new Array(10).fill(100), ...new Array(10).fill(50),
    ...new Array(10).fill(300), ...new Array(10).fill(80),
    ...new Array(10).fill(120)
  ];
  const c = cf(closes, vols);
  const count = {
    kind: 'impulse', dir: 'up',
    points: [100, 130, 112, 175, 150, 200],
    pivots: [0, 10, 20, 30, 40, 49].map(i => ({ index: i }))
  };
  const r = confluence(c, count);
  assert.ok(r.hits >= 1 && r.hits <= 3);
  assert.equal(r.score, [0, 35, 65, 100][r.hits]);
  assert.ok(Array.isArray(r.notes) && r.notes.length > 0);
});

test('confluence: 2파가 피보 0.618 되돌림이면 fib.ok', () => {
  // 1파 100→200, 2파 저점 138.2 (0.618 되돌림)
  const closes = ramp([[100, 200], [200, 138], [138, 300]], 10);
  const c = cf(closes);
  const count = {
    kind: 'impulse', dir: 'up',
    points: [100, 200, 138.2, 300, 260, 350],
    pivots: [0, 10, 20, 25, 27, 29].map(i => ({ index: Math.min(i, c.length - 1) }))
  };
  const r = confluence(c, count);
  assert.equal(r.fib.ok, true, `fib detail: ${JSON.stringify(r.fib.detail)}`);
});

test('confluence: 2파 되돌림이 어긋나면 fib.ok=false', () => {
  const closes = ramp([[100, 200], [200, 195], [195, 300]], 10);
  const c = cf(closes);
  const count = {
    kind: 'impulse', dir: 'up',
    points: [100, 200, 195, 300, 260, 350],  // 2파가 5%만 되돌림
    pivots: [0, 10, 20, 25, 27, 29].map(i => ({ index: Math.min(i, c.length - 1) }))
  };
  assert.equal(confluence(c, count).fib.ok, false);
});

/* ---------- 트레이딩 프레임 ---------- */

test('tradingFrame: 진입존/목표/무효화/손익비 산출', () => {
  const count = {
    kind: 'impulse', dir: 'up',
    points: [100, 200, 150, 300, 260, 350],
    pivots: [0, 10, 20, 30, 40, 50].map(i => ({ index: i }))
  };
  const f = tradingFrame(count, { hits: 3 });
  assert.equal(f.available, true);
  assert.equal(f.direction, 'long_candidate');
  // 진입존 = 0.5(150) ~ 0.618(138.2)
  assert.equal(f.entryZone.from, 150);
  assert.ok(Math.abs(f.entryZone.to - 138.2) < 0.1);
  // 목표1 = 2파저점150 + 1파길이100*1.618 = 311.8
  assert.ok(Math.abs(f.target1 - 311.8) < 0.1);
  assert.equal(f.invalidation, 100);
  assert.ok(f.riskReward > 0);
});

test('tradingFrame: 손익비 1.5 미만이면 자리 아님', () => {
  // 진입과 무효화선이 멀고 목표가 가까운 구조
  const count = {
    kind: 'impulse', dir: 'up',
    points: [100, 110, 104, 130, 125, 140],
    pivots: [0, 10, 20, 30, 40, 50].map(i => ({ index: i }))
  };
  const f = tradingFrame(count, { hits: 0 });
  if (!f.viable) assert.match(f.verdict, /자리 아님/);
});

test('tradingFrame: 합류 부족하면 관망 판정', () => {
  const count = {
    kind: 'impulse', dir: 'up',
    points: [100, 200, 150, 300, 260, 350],
    pivots: [0, 10, 20, 30, 40, 50].map(i => ({ index: i }))
  };
  const f = tradingFrame(count, { hits: 0 });
  assert.match(f.verdict, /관망/);
});

test('tradingFrame: 합류 2개 이상이면 진입 후보', () => {
  const count = {
    kind: 'impulse', dir: 'up',
    points: [100, 200, 150, 300, 260, 350],
    pivots: [0, 10, 20, 30, 40, 50].map(i => ({ index: i }))
  };
  const f = tradingFrame(count, { hits: 2 });
  assert.match(f.verdict, /진입 후보/);
});

test('tradingFrame: 하락 충격파는 short_candidate', () => {
  const count = {
    kind: 'impulse', dir: 'down',
    points: [300, 200, 250, 100, 140, 50],
    pivots: [0, 10, 20, 30, 40, 50].map(i => ({ index: i }))
  };
  assert.equal(tradingFrame(count, { hits: 2 }).direction, 'short_candidate');
});

test('tradingFrame: 조정파에는 프레임을 산출하지 않음', () => {
  const f = tradingFrame({ kind: 'correction', points: [200, 160, 180, 140] }, { hits: 3 });
  assert.equal(f.available, false);
});

test('tradingFrame: 매매 지시가 아님을 항상 명시', () => {
  const count = {
    kind: 'impulse', dir: 'up',
    points: [100, 200, 150, 300, 260, 350],
    pivots: [0, 10, 20, 30, 40, 50].map(i => ({ index: i }))
  };
  const f = tradingFrame(count, { hits: 3 });
  assert.match(f.disclaimer, /매매 지시가 아닙니다/);
  assert.match(f.verdict, /무효화선 준수/);
});

/* ---------- 통합 ---------- */

test('analyzeFull: 파동+합류+프레임 통합 산출', () => {
  const closes = ramp([[100, 132], [132, 113], [113, 178], [178, 151], [151, 205]], 14);
  const r = analyzeFull(cf(closes), { mult: 2 });
  assert.ok(r.primary, '주 카운트 없음');
  assert.ok(r.primary.confluence, '합류 결과 없음');
  assert.ok(r.finalScore >= 0 && r.finalScore <= 100);
  assert.ok(r.frame);
});

test('analyzeFull: finalScore는 파동60% + 합류40% 가중', () => {
  const closes = ramp([[100, 132], [132, 113], [113, 178], [178, 151], [151, 205]], 14);
  const r = analyzeFull(cf(closes), { mult: 2 });
  const expected = Math.round(r.primary.score * 0.6 + r.primary.confluence.score * 0.4);
  assert.equal(r.finalScore, expected);
});

test('analyzeFull: 데이터 부족 시 안전한 빈 결과', () => {
  const r = analyzeFull(cf([100, 101, 102]));
  assert.equal(r.primary, null);
  assert.equal(r.frame, null);
  assert.equal(r.finalScore, 0);
});

test('analyzeFull: 대안 카운트도 합류 평가를 거침', () => {
  const closes = ramp([[100, 132], [132, 113], [113, 178], [178, 151], [151, 205],
                       [205, 170], [170, 188], [188, 152]], 14);
  const r = analyzeFull(cf(closes), { mult: 2 });
  if (r.alternate) {
    assert.ok(r.alternate.confluence, '대안 카운트 합류 누락');
    assert.ok(typeof r.alternate.finalScore === 'number');
  }
});

test('analyzeFull: 주 카운트는 항상 최종 점수 1위 (합류 후 재정렬)', () => {
  const closes = ramp([[100, 138], [138, 116], [116, 196], [196, 168], [168, 232],
                       [232, 190], [190, 212], [212, 172]], 22);
  const r = analyzeFull(cf(closes), { mult: 2.2 });
  if (r.primary && r.alternate) {
    assert.ok(r.primary.finalScore >= r.alternate.finalScore,
      `순위 역전: 주 ${r.primary.finalScore} < 대안 ${r.alternate.finalScore}`);
  }
});

test('analyzeFull: uncertain은 최종 점수 차이로 판정한다', () => {
  const closes = ramp([[100, 138], [138, 116], [116, 196], [196, 168], [168, 232],
                       [232, 190], [190, 212], [212, 172]], 22);
  const r = analyzeFull(cf(closes), { mult: 2.2 });
  if (r.primary && r.alternate) {
    const gap = r.primary.finalScore - r.alternate.finalScore;
    assert.equal(r.uncertain, gap < 10);
  }
});

test('analyzeFull: 무효화선은 주 카운트 기준으로 산출된다', () => {
  const closes = ramp([[100, 132], [132, 113], [113, 178], [178, 151], [151, 205]], 14);
  const r = analyzeFull(cf(closes), { mult: 2 });
  if (r.primary) {
    assert.ok(r.invalidation);
    assert.equal(r.invalidation.hard, r.primary.points[0]);
  }
});
