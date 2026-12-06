/*
 * 연금복권720+ 추천 번호 엔진
 * - 번호 구조: 조(1~5) + 6자리(각 0~9), 보너스는 6자리만(조 무관)
 * - 자리별 확률 = Σ(이벤트 가중치 × 이벤트별 자리 확률분포) / Σ가중치
 * - 필터는 생성 후 조건 불만족 시 다시 뽑는 방식(rejection sampling)
 * 브라우저(window.PensionEngine)와 Node(module.exports) 양쪽에서 사용한다.
 */
(function (root) {
  'use strict';

  const GROUPS = [1, 2, 3, 4, 5];
  const DIGITS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];

  // 이벤트 정의: key, 이름, 설명
  const EVENTS = [
    { key: 'random',   name: '순수 랜덤',      desc: '모든 숫자 동일 확률' },
    { key: 'history',  name: '역대 당첨 빈도', desc: '자리별로 역대 1등에서 많이 나온 숫자' },
    { key: 'recent',   name: '최근 당첨 빈도', desc: '최근 N회차에서 많이 나온 숫자' },
    { key: 'cold',     name: '콜드 넘버',      desc: '자리별로 오래 안 나온 숫자' },
    { key: 'carry',    name: '이월 숫자',      desc: '직전 회차 같은 자리 숫자' },
    { key: 'personal', name: '개인 숫자',      desc: '생일·기념일 등 내가 고른 숫자' },
  ];

  const DEFAULT_WEIGHTS = { random: 30, history: 40, recent: 15, cold: 10, carry: 5, personal: 0 };

  const DEFAULT_FILTERS = {
    maxSameDigit: true,   // 같은 숫자 4개 이상 제외
    noStraight: true,     // 4자리 이상 연속(1234, 9876) 제외
    sumRange: true,       // 6자리 합계가 역대 하위·상위 10% 구간이면 제외
    oddEvenBalance: true, // 홀수 0개 또는 6개 제외
    highLowBalance: true, // 고(5~9) 0개 또는 6개 제외
    excludePastFirst: true, // 과거 1등 6자리와 동일하면 제외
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

  /** 분석 대상 번호 목록: 1등 번호 + (옵션) 보너스 번호 */
  function numberSamples(draws, includeBonus) {
    const list = [];
    for (const d of draws) {
      list.push(d.num);
      if (includeBonus && d.bonus) list.push(d.bonus);
    }
    return list;
  }

  /** 자리별(6자리) 숫자 출현 횟수 [6][10] */
  function digitCounts(nums) {
    const c = Array.from({ length: 6 }, () => Array(10).fill(0));
    for (const n of nums) for (let i = 0; i < 6; i++) c[i][Number(n[i])]++;
    return c;
  }

  /** 조별 출현 횟수 [5] */
  function groupCounts(draws) {
    const c = Array(5).fill(0);
    for (const d of draws) c[d.group - 1]++;
    return c;
  }

  /**
   * 콜드 분포: 마지막 출현 이후 지난 회차 수 + 1 에 비례.
   * 한 번도 안 나온 값은 전체 회차 수 + 1 로 취급.
   */
  function coldDist(sequence, values) {
    const n = sequence.length;
    const gap = values.map(v => {
      for (let k = n - 1; k >= 0; k--) if (sequence[k] === v) return n - 1 - k;
      return n;
    });
    return normalize(gap.map(g => g + 1));
  }

  /**
   * 이벤트별 확률분포 계산.
   * 반환: { group: {event: [5]}, pos: [ {event: [10]} ×6 ] }
   */
  function buildEventDists(drawsIn, opts) {
    const draws = sortDraws(drawsIn);
    const recentN = Math.max(1, opts.recentN || 10);
    const recent = draws.slice(-recentN);
    const includeBonus = !!opts.includeBonus;
    const personal = (opts.personalDigits || []).filter(d => d >= 0 && d <= 9);
    const uniform10 = DIGITS.map(() => 0.1);
    const uniform5 = GROUPS.map(() => 0.2);

    const histC = digitCounts(numberSamples(draws, includeBonus));
    const recC = digitCounts(numberSamples(recent, includeBonus));
    const last = draws[draws.length - 1];

    const pos = [];
    for (let i = 0; i < 6; i++) {
      const seq = draws.map(d => Number(d.num[i]));
      const personalCounts = DIGITS.map(d => (personal.includes(d) ? 1 : 0));
      pos.push({
        random: uniform10,
        history: normalize(histC[i]),
        recent: normalize(recC[i]),
        cold: draws.length ? coldDist(seq, DIGITS) : uniform10,
        carry: last ? DIGITS.map(d => (d === Number(last.num[i]) ? 1 : 0)) : uniform10,
        personal: normalize(personalCounts),
      });
    }

    const group = {
      random: uniform5,
      history: normalize(groupCounts(draws)),
      recent: normalize(groupCounts(recent)),
      cold: draws.length ? coldDist(draws.map(d => d.group), GROUPS) : uniform5,
      carry: last ? GROUPS.map(g => (g === last.group ? 1 : 0)) : uniform5,
      personal: uniform5, // 조에는 개인 숫자 미적용
    };
    return { group, pos };
  }

  /** 가중치 합이 1이 되도록 정규화 (전부 0이면 순수 랜덤 100%) */
  function normalizeWeights(weights) {
    const total = EVENTS.reduce((s, e) => s + Math.max(0, weights[e.key] || 0), 0);
    const out = {};
    for (const e of EVENTS) out[e.key] = total > 0 ? Math.max(0, weights[e.key] || 0) / total : (e.key === 'random' ? 1 : 0);
    return out;
  }

  /** 이벤트 분포들을 가중 합산한 최종 분포 */
  function mix(dists, w) {
    const len = dists.random.length;
    const p = Array(len).fill(0);
    for (const e of EVENTS) for (let k = 0; k < len; k++) p[k] += w[e.key] * dists[e.key][k];
    return normalize(p);
  }

  /** 최종 확률표: { group: [5], pos: [[10] ×6], w, dists } */
  function buildModel(draws, weights, opts) {
    const w = normalizeWeights(weights);
    const dists = buildEventDists(draws, opts);
    return {
      w,
      dists,
      group: mix(dists.group, w),
      pos: dists.pos.map(d => mix(d, w)),
    };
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

  function pick(p) {
    let r = rand();
    for (let k = 0; k < p.length; k++) {
      r -= p[k];
      if (r < 0) return k;
    }
    return p.length - 1;
  }

  /** 6자리 합계의 역대 10%~90% 구간 (데이터 20회 미만이면 null) */
  function sumBounds(draws) {
    if (draws.length < 20) return null;
    const sums = draws.map(d => [...d.num].reduce((s, c) => s + Number(c), 0)).sort((a, b) => a - b);
    const q = f => sums[Math.min(sums.length - 1, Math.floor(f * (sums.length - 1)))];
    return [q(0.1), q(0.9)];
  }

  /** 필터 검사: 통과하면 null, 아니면 사유 문자열 */
  function checkFilters(digits, filters, ctx) {
    if (filters.maxSameDigit) {
      const cnt = Array(10).fill(0);
      digits.forEach(d => cnt[d]++);
      if (Math.max(...cnt) >= 4) return '같은 숫자 4개 이상';
    }
    if (filters.noStraight) {
      let up = 1, down = 1;
      for (let i = 1; i < 6; i++) {
        up = digits[i] === digits[i - 1] + 1 ? up + 1 : 1;
        down = digits[i] === digits[i - 1] - 1 ? down + 1 : 1;
        if (up >= 4 || down >= 4) return '4자리 이상 연속수';
      }
    }
    if (filters.sumRange && ctx.sumBounds) {
      const s = digits.reduce((a, b) => a + b, 0);
      if (s < ctx.sumBounds[0] || s > ctx.sumBounds[1]) return '합계 구간 이탈';
    }
    if (filters.oddEvenBalance) {
      const odd = digits.filter(d => d % 2 === 1).length;
      if (odd === 0 || odd === 6) return '홀짝 극단';
    }
    if (filters.highLowBalance) {
      const high = digits.filter(d => d >= 5).length;
      if (high === 0 || high === 6) return '고저 극단';
    }
    if (filters.excludePastFirst && ctx.pastNums.has(digits.join(''))) return '과거 1등 번호';
    return null;
  }

  /** 각 숫자에 대한 이벤트별 기여도(%) */
  function contribution(dists, w, value) {
    const parts = {};
    let total = 0;
    for (const e of EVENTS) {
      const v = w[e.key] * dists[e.key][value];
      parts[e.key] = v;
      total += v;
    }
    for (const e of EVENTS) parts[e.key] = total > 0 ? parts[e.key] / total : 0;
    return parts;
  }

  /**
   * 추천 번호 생성
   * @returns {{sets: Array, model: Object, rejected: Object}}
   */
  function generate(draws, weights, opts, filters, count, mode) {
    const model = buildModel(draws, weights, opts);
    const ctx = { sumBounds: sumBounds(draws), pastNums: new Set(draws.map(d => d.num)) };
    const rejected = {};
    const sets = [];
    const seen = new Set();
    const MAX_TRY = 20000;

    // 끝자리 연속 모드: 조와 앞 5자리는 고정, 마지막 자리만 1씩 오르거나 내리는 세트 묶음 (방향은 랜덤, 9↔0 순환)
    if (mode && mode.lastConsecutive) {
      for (let tries = 0; tries < MAX_TRY; tries++) {
        const dir = rand() < 0.5 ? 1 : -1;
        const g = pick(model.group) + 1;
        const head = model.pos.slice(0, 5).map(p => pick(p));
        const last = pick(model.pos[5]);
        const group = [];
        for (let k = 0; k < count; k++) group.push([...head, (last + dir * k + 10) % 10]);
        let reason = null;
        for (const digits of group) { reason = checkFilters(digits, filters, ctx); if (reason) break; }
        if (reason) { rejected[reason] = (rejected[reason] || 0) + 1; continue; }
        group.forEach(digits => sets.push({
          group: g,
          num: digits.join(''),
          groupContrib: contribution(model.dists.group, model.w, g - 1),
          digitContrib: digits.map((d, i) => contribution(model.dists.pos[i], model.w, d)),
        }));
        return { sets, model, rejected, consecutive: { dir: dir > 0 ? 'asc' : 'desc' } };
      }
      throw new Error('끝자리 연속 번호를 만들 수 없습니다. 필터를 줄여 주세요.');
    }

    for (let n = 0; n < count; n++) {
      let tries = 0, result = null;
      while (tries++ < MAX_TRY) {
        const g = pick(model.group) + 1;
        const digits = model.pos.map(p => pick(p));
        const key = g + '-' + digits.join('');
        const reason = seen.has(key) ? '중복 세트' : checkFilters(digits, filters, ctx);
        if (reason) { rejected[reason] = (rejected[reason] || 0) + 1; continue; }
        seen.add(key);
        result = {
          group: g,
          num: digits.join(''),
          groupContrib: contribution(model.dists.group, model.w, g - 1),
          digitContrib: digits.map((d, i) => contribution(model.dists.pos[i], model.w, d)),
        };
        break;
      }
      if (!result) throw new Error('필터 조건이 너무 엄격해 번호를 만들 수 없습니다. 필터나 가중치를 조정해 주세요.');
      sets.push(result);
    }
    return { sets, model, rejected };
  }

  /**
   * 등수 판정 (연금복권720+)
   * 1등: 조+6자리 일치 / 2등: 6자리 일치(조 다름)
   * 3~7등: 끝자리부터 연속 5·4·3·2·1자리 일치 / 보너스: 보너스 6자리 일치
   */
  function rank(ticket, draw) {
    const res = [];
    if (ticket.num === draw.num) res.push(ticket.group === draw.group ? '1등' : '2등');
    else {
      let k = 0;
      while (k < 6 && ticket.num[5 - k] === draw.num[5 - k]) k++;
      const map = { 5: '3등', 4: '4등', 3: '5등', 2: '6등', 1: '7등' };
      if (map[k]) res.push(map[k]);
    }
    if (draw.bonus && ticket.num === draw.bonus) res.push('보너스');
    return res.length ? res.join(', ') : '낙첨';
  }

  /**
   * 붙여넣은 텍스트 파싱: 한 줄에 "회차, 조, 6자리, [보너스6자리], [추첨일]"
   * 구분자는 쉼표·탭·공백 모두 허용. 잘못된 줄은 errors 로 반환.
   */
  function parseText(text) {
    const draws = [], errors = [];
    text.split(/\r?\n/).forEach((line, idx) => {
      const t = line.trim();
      if (!t || t.startsWith('#')) return;
      const f = t.split(/[,\t ]+/).filter(Boolean);
      const round = parseInt(f[0], 10);
      const group = parseInt(String(f[1]).replace('조', ''), 10);
      const num = f[2];
      const bonus = f[3] && /^\d{6}$/.test(f[3]) ? f[3] : '';
      const date = f.find(x => /^\d{4}[-.]\d{1,2}[-.]\d{1,2}$/.test(x)) || '';
      if (!(round > 0) || !(group >= 1 && group <= 5) || !/^\d{6}$/.test(num || '')) {
        errors.push(`${idx + 1}번째 줄: "${t}"`);
        return;
      }
      draws.push({ round, group, num, bonus, date });
    });
    return { draws, errors };
  }

  /** 회차 기준으로 병합(새 값이 우선) */
  function mergeDraws(oldDraws, newDraws) {
    const m = new Map(oldDraws.map(d => [d.round, d]));
    newDraws.forEach(d => m.set(d.round, d));
    return sortDraws([...m.values()]);
  }

  const api = {
    EVENTS, DEFAULT_WEIGHTS, DEFAULT_FILTERS,
    buildModel, generate, rank, parseText, mergeDraws, sortDraws, digitCounts, sumBounds, normalizeWeights,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.PensionEngine = api;
})(typeof window !== 'undefined' ? window : globalThis);
