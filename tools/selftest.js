/**
 * 서버 단독 자체 테스트 (브라우저 없이 socket.io-client 2개로 대전 흐름을 검증합니다)
 *   npm test
 */
const { io: connect } = require('socket.io-client');
const { httpServer } = require('../server/index');

const results = [];
const check = (name, ok, extra = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  — ' + extra : ''}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const once = (sock, ev, timeout = 5000) => new Promise((res, rej) => {
  const t = setTimeout(() => rej(new Error('timeout waiting ' + ev)), timeout);
  sock.once(ev, (d) => { clearTimeout(t); res(d); });
});

(async () => {
  await new Promise((r) => httpServer.listen(0, r));
  const url = `http://localhost:${httpServer.address().port}`;
  const A = connect(url), B = connect(url);
  await Promise.all([once(A, 'connect'), once(B, 'connect')]);

  const ev = { A: [], B: [] };
  for (const [k, s] of [['A', A], ['B', B]]) {
    for (const name of ['cast', 'hit', 'proj:end', 'proj:reflect', 'round:start', 'round:go', 'round:end', 'match:end', 'down', 'pin', 'spell:fail', 'cancel', 'shield:break', 'correct']) {
      s.on(name, (d) => ev[k].push({ name, d }));
    }
  }
  const last = (k, n) => ev[k].filter((e) => e.name === n).map((e) => e.d);
  const snap = { A: null, B: null };
  A.on('snap', (d) => { snap.A = d; }); B.on('snap', (d) => { snap.B = d; });

  // 1) 방 생성·참가
  const created = await new Promise((r) => A.emit('room:create', { name: '가' }, r));
  check('방 생성', created.ok && created.room.code.length === 4, created.room.code);
  const bad = await new Promise((r) => B.emit('room:join', { code: 'ZZZZ', name: '나' }, r));
  check('없는 방 코드 거부', bad.ok === false);
  const joined = await new Promise((r) => B.emit('room:join', { code: created.room.code, name: '나' }, r));
  check('코드로 참가', joined.ok && joined.room.players.length === 2);
  const third = connect(url); await once(third, 'connect');
  const full = await new Promise((r) => third.emit('room:join', { code: created.room.code, name: '다' }, r));
  check('3번째 접속 거부', full.ok === false); third.close();

  // 2) 시작 / 카운트다운
  await once(A, 'round:go', 8000);
  check('카운트다운 후 시작', last('A', 'round:start').length === 1 && last('A', 'round:go').length === 1);
  const idA = A.id, idB = B.id;

  // 3) 이동 동기화 (정상 속도) + 순간이동 거부
  const move = async (sock, from, to, y = 638) => {
    let x = from; const dir = to > from ? 1 : -1;
    while ((to - x) * dir > 0) { x += dir * 20; sock.emit('mv', { x, y, vx: dir * 800, vy: 0, f: -dir, a: 'wiz-run', d: 1 }); await sleep(25); }
  };
  await Promise.all([move(A, 800, 700), move(B, 2000, 1000)]);
  await sleep(150);
  const pa = snap.B.players.find((p) => p.id === idA), pb = snap.A.players.find((p) => p.id === idB);
  check('이동이 상대 스냅샷에 반영', Math.abs(pa.x - 700) < 30 && Math.abs(pb.x - 1000) < 30, `A.x=${pa.x} B.x=${pb.x}`);
  A.emit('mv', { x: 2500, y: 638, vx: 0, vy: 0, f: 1, a: 'wiz-idle', d: 0 });
  await sleep(120);
  check('순간이동 거부(correct)', last('A', 'correct').length >= 1);

  // 4) 마법 입력 → 화염탄(JGHH) 발동·피격
  const aim = { ox: 728, oy: 564, dx: 1, dy: 0 };
  const hp0 = snap.A.players.find((p) => p.id === idB).hp;
  for (const k of ['J', 'G', 'H']) { A.emit('key', { k, aim }); await sleep(40); }
  await sleep(100);
  check('입력 중 지팡이 발광 상태(pin)가 상대에게 전달', last('B', 'pin').some((p) => p.id === idA && p.buf === 'JGH'), JSON.stringify(last('B', 'pin').map((p) => p.buf)));
  A.emit('key', { k: 'H', aim });
  await sleep(150);
  const casts = last('B', 'cast');
  check('cast 이벤트 브로드캐스트', casts.length === 1 && casts[0].spellId === 'fireball' && casts[0].projId > 0);
  // 5) 마나/쿨타임: 같은 마법을 쿨타임(0.8s) 안에 다시 시전하면 거부
  for (const k of ['J', 'G', 'H', 'H']) { A.emit('key', { k, aim }); await sleep(30); }
  await sleep(80);
  check('쿨타임 중 재시전 거부(spell:fail)', last('A', 'spell:fail').some((f) => f.reason === 'cooldown'));
  await sleep(600);
  const hits = last('A', 'hit');
  check('서버가 발사체 충돌·피해 판정', hits.length === 1 && hits[0].target === idB && hits[0].amount === 25, JSON.stringify(hits[0]));
  check('proj:end(hit) 전달', last('B', 'proj:end').some((e) => e.why === 'hit'));
  await sleep(120);
  check('피해가 체력에 반영', snap.B.players.find((p) => p.id === idB).hp === hp0 - 25, `hp=${snap.B.players.find((p) => p.id === idB).hp}`);

  check('마나 소모 서버 반영', snap.A.me.mana < 100, `mana=${snap.A.me.mana.toFixed(1)}`);

  // 6) 방어: B 순간 보호막(GGHG) → 번개 무효
  for (const k of ['G', 'G', 'H', 'G']) { B.emit('key', { k, aim: { ox: 1028, oy: 564, dx: -1, dy: 0 } }); await sleep(30); }
  await sleep(100);
  const hpBefore = snap.A.players.find((p) => p.id === idB).hp;
  for (const k of ['J', 'H', 'J', 'G']) { A.emit('key', { k, aim }); await sleep(30); } // 번개
  await sleep(200);
  const inv = last('A', 'hit').filter((h) => h.invuln);
  check('순간 보호막이 번개를 무효화(무적)', inv.length === 1 && snap.A.players.find((p) => p.id === idB).hp === hpBefore);

  // 7) 입력 취소(K 도중) → 마나 손실 + 후딜레이
  for (const k of ['H', 'J']) { B.emit('key', { k, aim: { ox: 1028, oy: 564, dx: -1, dy: 0 } }); await sleep(20); }
  B.emit('key', { k: 'K', aim: {} });
  await sleep(100);
  const cancels = last('B', 'cancel');
  check('입력 취소 페널티', cancels.length === 1 && cancels[0].loss > 0 && cancels[0].lockMs >= 600, JSON.stringify(cancels[0]));

  // 8) 승패: 폭풍 번개(KJGG) 등으로 체력을 깎아 라운드/매치 종료까지
  let guard = 0;
  while (last('A', 'round:end').length === 0 && guard++ < 40) {
    for (const k of ['K', 'J', 'G', 'G']) { A.emit('key', { k, aim }); await sleep(25); }
    for (const k of ['J', 'H', 'J', 'G']) { A.emit('key', { k, aim }); await sleep(25); }
    await sleep(600);
    A.emit('mv', { x: 700, y: 638, vx: 0, vy: 0, f: 1, a: 'wiz-idle', d: 0 });
  }
  const re = last('A', 'round:end');
  check('체력 0 → 라운드 종료·승자 판정', re.length >= 1 && re[0].winner === idA && last('A', 'down').some((d) => d.id === idB), JSON.stringify(re[0]));
  await once(A, 'round:start', 6000).catch(() => {});
  check('다음 라운드 자동 시작(체력 초기화)', last('A', 'round:start').length >= 2);

  // 9) 접속 종료 → 몰수승
  B.close();
  const end = await once(A, 'match:end', 3000).catch(() => null);
  check('상대 이탈 시 몰수승 처리', !!end && end.forfeit === true && end.winner === idA);

  A.close();
  const failed = results.filter((x) => !x).length;
  console.log(`\n${results.length - failed}/${results.length} 통과`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error('테스트 오류:', e); process.exit(1); });
