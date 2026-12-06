/*
 * 로또 6/45 추천 번호 엔진
 * - 번호 구조: 1~45 중 서로 다른 6개 + 보너스 1개
 * - 번호별 확률 = Σ(이벤트 가중치 × 이벤트별 번호 확률분포) / Σ가중치
 * - 6개는 비복원 추출: 하나 뽑을 때마다 뽑힌 번호를 빼고 확률을 다시 정규화
 * - 필터는 생성 후 조건 불만족 시 다시 뽑는 방식(rejection sampling)
 * 연금복권 엔진(pension-engine.js)과 같은 이벤트·가중치 구조를 쓴다.
 * 브라우저(window.LottoEngine)와 Node(module.exports) 양쪽에서 사용한다.
 * 데이터 형식: { round, nums: [6개 오름차순], bonus, date }
 */
(function (root) {
  'use strict';

  const NUMBERS = Array.from({ length: 45 }, (_, i) => i + 1);
  const PICK = 6;

  // 이벤트 정의: key, 이름, 설명
  const EVENTS = [
    { key: 'random',   name: '순수 랜덤',      desc: '모든 번호 동일 확률' },
    { key: 'history',  name: '역대 당첨 빈도', desc: '역대 1등 번호에서 많이 나온 번호' },
    { key: 'recent',   name: '최근 당첨 빈도', desc: '최근 N회차에서 많이 나온 번호' },
    { key: 'cold',     name: '콜드 넘버',      desc: '오래 안 나온 번호' },
    { key: 'carry',    name: '이월 번호',      desc: '직전 회차 당첨 번호' },
    { key: 'personal', name: '개인 번호',      desc: '생일·기념일 등 내가 고른 번호' },
  ];

  const DEFAULT_WEIGHTS = { random: 30, history: 40, recent: 15, cold: 10, carry: 5, personal: 0 };

  const DEFAULT_FILTERS = {
    oddEvenBalance: true,   // 홀수 0개 또는 6개 제외
    highLowBalance: true,   // 고(23~45) 0개 또는 6개 제외
    sumRange: true,         // 6개 합계가 역대 하위·상위 10% 구간이면 제외
    noLongRun: true,        // 3개 이상 연속 번호(예: 7·8·9) 제외
    sameEnding: true,       // 끝수가 같은 번호 4개 이상 제외
    excludePastFirst: true, // 과거 1등 조합과 동일하면 제외
  };

  /** 회차 오름차순 정렬된 사본 */
  function sortDraws(draws) {
    return [...draws].sort((a, b) => a.round - b.round);
  }

  /** 카운트 배열을 확률분포로 변환(전부 0이면 균등) */
  function normalize(counts) {
    const total = counts.reduce((s, v) => s + v, 0);
    if (total <= 0) return counts.map(() => 1 / counts.length);
    return counts.map(v => v / total);
  }

  /** 번호별 출현 횟수 [45] (index 0 = 1번) */
  function numberCounts(draws, includeBonus) {
    const c = Array(45).fill(0);
    for (const d of draws) {
      d.nums.forEach(n => c[n - 1]++);
      if (includeBonus && d.bonus) c[d.bonus - 1]++;
    }
    return c;
  }

  /**
   * 콜드 분포: 마지막 출현 이후 지난 회차 수 + 1 에 비례.
   * 한 번도 안 나온 번호는 전체 회차 수 + 1 로 취급.
   */
  function coldDist(draws, includeBonus) {
    const n = draws.length;
    const gap = NUMBERS.map(num => {
      for (let k = n - 1; k >= 0; k--) {
        const d = draws[k];
        if (d.nums.includes(num) || (includeBonus && d.bonus === num)) return n - 1 - k;
      }
      return n;
    });
    return normalize(gap.map(g => g + 1));
  }

  /** 이벤트별 확률분포 계산: { event: [45] } */
  function buildEventDists(drawsIn, opts) {
    const draws = sortDraws(drawsIn);
    const recentN = Math.max(1, opts.recentN || 10);
    const includeBonus = !!opts.includeBonus;
    const personal = (opts.personalNumbers || []).filter(n => n >= 1 && n <= 45);
    const uniform = NUMBERS.map(() => 1 / 45);
    const last = draws[draws.length - 1];

    return {
      random: uniform,
      history: normalize(numberCounts(draws, includeBonus)),
      recent: normalize(numberCounts(draws.slice(-recentN), includeBonus)),
      cold: draws.length ? coldDist(draws, includeBonus) : uniform,
      carry: last ? normalize(NUMBERS.map(n => (last.nums.includes(n) ? 1 : 0))) : uniform,
      personal: normalize(NUMBERS.map(n => (personal.includes(n) ? 1 : 0))),
    };
  }

  /** 가중치 합이 1이 되도록 정규화 (전부 0이면 순수 랜덤 100%) */
  function normalizeWeights(weights) {
    const total = EVENTS.reduce((s, e) => s + Math.max(0, weights[e.key] || 0), 0);
    const out = {};
    for (const e of EVENTS) out[e.key] = total > 0 ? Math.max(0, weights[e.key] || 0) / total : (e.key === 'random' ? 1 : 0);
    return out;
  }

  /** 최종 확률표: { p: [45], w, dists } */
  function buildModel(draws, weights, opts) {
    const w = normalizeWeights(weights);
    const dists = buildEventDists(draws, opts);
    const p = Array(45).fill(0);
    for (const e of EVENTS) for (let k = 0; k < 45; k++) p[k] += w[e.key] * dists[e.key][k];
    return { w, dists, p: normalize(p) };
  }

  /** 암호학적 난수(가능 시) 0~1 */
  function rand() {
    const c = (typeof root.crypto !== 'undefined' && root.crypto.getRandomValues) ? root.crypto : null;
    if (c) {
      const a = new Uint32Array(1);
      c.getRandomValues(a);
      return a[0] / 4294967296;
    }
    return Math.random();
  }

  /** 확률 p 로 6개를 비복원 추출해 오름차순 번호 배열로 반환 */
  function pickSix(p) {
    const left = p.slice();
    const out = [];
    for (let n = 0; n < PICK; n++) {
      const total = left.reduce((s, v) => s + v, 0);
      let k;
      if (total <= 0) {
        // 남은 확률이 0뿐이면(개인 번호 100% 등) 아직 안 뽑힌 번호에서 균등 추출
        const pool = NUMBERS.filter(x => !out.includes(x));
        k = pool[Math.floor(rand() * pool.length)] - 1;
      } else {
        let r = rand() * total;
        k = left.length - 1;
        for (let i = 0; i < left.length; i++) {
          r -= left[i];
          if (r < 0 && left[i] > 0) { k = i; break; }
        }
        if (left[k] <= 0) k = left.findIndex(v => v > 0);
      }
      out.push(k + 1);
      left[k] = 0;
    }
    return out.sort((a, b) => a - b);
  }

  /** 6개 합계의 역대 10%~90% 구간 (데이터 20회 미만이면 null) */
  function sumBounds(draws) {
    if (draws.length < 20) return null;
    const sums = draws.map(d => d.nums.reduce((s, n) => s + n, 0)).sort((a, b) => a - b);
    const q = f => sums[Math.min(sums.length - 1, Math.floor(f * (sums.length - 1)))];
    return [q(0.1), q(0.9)];
  }

  /** 필터 검사: 통과하면 null, 아니면 사유 문자열 (nums 는 오름차순) */
  function checkFilters(nums, filters, ctx) {
    if (filters.oddEvenBalance) {
      const odd = nums.filter(n => n % 2 === 1).length;
      if (odd === 0 || odd === 6) return '홀짝 극단';
    }
    if (filters.highLowBalance) {
      const high = nums.filter(n => n >= 23).length;
      if (high === 0 || high === 6) return '고저 극단';
    }
    if (filters.sumRange && ctx.sumBounds) {
      const s = nums.reduce((a, b) => a + b, 0);
      if (s < ctx.sumBounds[0] || s > ctx.sumBounds[1]) return '합계 구간 이탈';
    }
    if (filters.noLongRun) {
      let run = 1;
      for (let i = 1; i < nums.length; i++) {
        run = nums[i] === nums[i - 1] + 1 ? run + 1 : 1;
        if (run >= 3) return '3개 이상 연속 번호';
      }
    }
    if (filters.sameEnding) {
      const cnt = Array(10).fill(0);
      nums.forEach(n => cnt[n % 10]++);
      if (Math.max(...cnt) >= 4) return '같은 끝수 4개 이상';
    }
    if (filters.excludePastFirst && ctx.pastCombos.has(nums.join(','))) return '과거 1등 조합';
    return null;
  }

  /** 번호 하나에 대한 이벤트별 기여도(비율) */
  function contribution(dists, w, num) {
    const parts = {};
    let total = 0;
    for (const e of EVENTS) {
      const v = w[e.key] * dists[e.key][num - 1];
      parts[e.key] = v;
      total += v;
    }
    for (const e of EVENTS) parts[e.key] = total > 0 ? parts[e.key] / total : 0;
    return parts;
  }

  /**
   * 추천 번호 생성
   * @returns {{sets: Array<{nums:number[], contrib:Object[]}>, model: Object, rejected: Object}}
   */
  function generate(draws, weights, opts, filters, count, mode) {
    const model = buildModel(draws, weights, opts);
    const ctx = { sumBounds: sumBounds(draws), pastCombos: new Set(draws.map(d => [...d.nums].sort((a, b) => a - b).join(','))) };
    const rejected = {};
    const sets = [];
    const seen = new Set();
    const MAX_TRY = 20000;

    // 끝자리 연속 모드: 앞 5개는 고정, 마지막(가장 큰) 번호만 1씩 오르거나 내리는 세트 묶음 (방향은 랜덤)
    if (mode && mode.lastConsecutive) {
      for (let tries = 0; tries < MAX_TRY; tries++) {
        const dir = rand() < 0.5 ? 1 : -1;
        const base = pickSix(model.p);
        const head = base.slice(0, 5);
        const last = base[5];
        const end = last + dir * (count - 1);
        if (end > 45 || end <= head[4]) continue;   // 마지막 번호가 앞 5개보다 크고 45 이하여야 함
        const group = [];
        for (let k = 0; k < count; k++) group.push([...head, last + dir * k]);
        let reason = null;
        for (const nums of group) { reason = checkFilters(nums, filters, ctx); if (reason) break; }
        if (reason) { rejected[reason] = (rejected[reason] || 0) + 1; continue; }
        group.forEach(nums => sets.push({ nums, contrib: nums.map(x => contribution(model.dists, model.w, x)) }));
        return { sets, model, rejected, consecutive: { dir: dir > 0 ? 'asc' : 'desc' } };
      }
      throw new Error('끝자리 연속 번호를 만들 수 없습니다. 필터를 줄이거나 생성 개수를 줄여 주세요.');
    }

    for (let n = 0; n < count; n++) {
      let tries = 0, result = null;
      while (tries++ < MAX_TRY) {
        const nums = pickSix(model.p);
        const key = nums.join(',');
        const reason = seen.has(key) ? '중복 세트' : checkFilters(nums, filters, ctx);
        if (reason) { rejected[reason] = (rejected[reason] || 0) + 1; continue; }
        seen.add(key);
        result = { nums, contrib: nums.map(x => contribution(model.dists, model.w, x)) };
        break;
      }
      if (!result) throw new Error('필터 조건이 너무 엄격해 번호를 만들 수 없습니다. 필터나 가중치를 조정해 주세요.');
      sets.push(result);
    }
    return { sets, model, rejected };
  }

  /**
   * 등수 판정 (로또 6/45)
   * 1등: 6개 일치 / 2등: 5개 + 보너스 / 3등: 5개 / 4등: 4개 / 5등: 3개
   */
  function rank(ticket, draw) {
    const hit = ticket.nums.filter(n => draw.nums.includes(n)).length;
    if (hit === 6) return '1등';
    if (hit === 5) return ticket.nums.includes(draw.bonus) ? '2등' : '3등';
    if (hit === 4) return '4등';
    if (hit === 3) return '5등';
    return '낙첨';
  }

  /** 볼 색상 구간 (1~10, 11~20, 21~30, 31~40, 41~45) */
  function colorBand(n) {
    return n <= 10 ? 1 : n <= 20 ? 2 : n <= 30 ? 3 : n <= 40 ? 4 : 5;
  }

  const api = {
    EVENTS, DEFAULT_WEIGHTS, DEFAULT_FILTERS,
    buildModel, generate, rank, sortDraws, numberCounts, sumBounds, normalizeWeights, colorBand, checkFilters,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.LottoEngine = api;
})(typeof window !== 'undefined' ? window : globalThis);
