/**
 * 충돌 계산 — 싱글플레이 클라이언트의 U / G / K 함수를 그대로 옮긴 것입니다.
 */
const clamp = (e, t, n) => Math.max(t, Math.min(n, e));

/** 점 (e,t) 에서 사각형 n 까지의 거리 */
function distToRect(e, t, n) {
  const r = clamp(e, n.x, n.x + n.w);
  const i = clamp(t, n.y, n.y + n.h);
  return Math.hypot(e - r, t - i);
}

/** 선분 (e,t)→(n,r) 이 사각형 i(+여유 a)와 처음 만나는 비율(0~1). 만나지 않으면 null */
function segmentHitsRect(e, t, n, r, i, a = 0) {
  const o = i.x - a, s = i.x + i.w + a, c = i.y - a, l = i.y + i.h + a;
  const u = n - e, d = r - t;
  let f = 0, p = 1;
  const m = (e2, t2) => {
    if (e2 === 0) return t2 >= 0;
    const n2 = t2 / e2;
    if (e2 < 0) { if (n2 > p) return false; if (n2 > f) f = n2; }
    else { if (n2 < f) return false; if (n2 < p) p = n2; }
    return true;
  };
  return m(-u, e - o) && m(u, s - e) && m(-d, t - c) && m(d, l - t) ? f : null;
}

module.exports = { clamp, distToRect, segmentHitsRect };
