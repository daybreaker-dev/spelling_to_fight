/**
 * 서버 판정에 쓰는 게임 상수.
 * 값은 싱글플레이 빌드(singleplayer/rune-duel.html)의 설정과 동일하게 맞춰져 있습니다.
 * (마법 수치는 data/spells.json — `npm run sync` 로 갱신)
 */
const PLATFORMS = [
  { x: 560, y: 510, w: 200 },
  { x: 860, y: 390, w: 180 },
  { x: 1700, y: 510, w: 240 },
  { x: 2050, y: 400, w: 160 },
];

const WORLD = {
  width: 2800,
  groundY: 640,
  platforms: PLATFORMS,
  /** 발사체가 부딪히는 고정 지형 (클라이언트의 worldSolids 와 같은 계산) */
  solids: [
    { x: 0, y: 640, w: 2800, h: 80 },
    ...PLATFORMS.map((e) => ({ x: e.x - e.w / 2, y: e.y, w: e.w, h: 26 })),
  ],
};

const PLAYER = {
  maxHp: 100,
  maxMana: 100,
  manaRegenPerSec: 9,
  bodyW: 26,
  bodyH: 54,
  // 서버가 '맞았는지' 판정하는 피격 범위. 이동용 충돌 몸통(26x54)과 달리 캐릭터 전체 키에 맞춥니다.
  // (지팡이 끝이 머리 높이(-84px)에 있어서 몸통 크기로는 정면 사격이 빗나가기 때문)
  hurtW: 34,
  hurtH: 100,
  spawnY: 638,
};

const INPUT = { timeoutMs: 2000, restartOnError: false, cancelKey: 'K' };

const CANCEL = {
  manaPerKey: 6,
  strongManaPerKey: 15,
  lockBaseMs: 300,
  lockPerKeyMs: 150,
  strongLockMult: 1.8,
};

const MATCH = {
  roundsToWin: 2,          // 3판 2선승
  countdownMs: 3000,       // 라운드 시작 전 카운트다운
  roundEndMs: 3000,        // 라운드 종료 후 대기
  spawns: [{ x: 800 }, { x: 2000 }],
};

const NET = {
  tickHz: 60,              // 서버 시뮬레이션 주기
  snapshotHz: 20,          // 위치 스냅샷 송신 주기
  maxSpeedX: 1800,         // 이동 검증 한도 (px/s) — 가속·대시 포함 여유값
  maxSpeedY: 2600,
  aimOriginTolerance: 90,  // 클라이언트가 보낸 시전 위치가 서버 위치에서 벗어날 수 있는 한도(px)
};

module.exports = { WORLD, PLAYER, INPUT, CANCEL, MATCH, NET };
