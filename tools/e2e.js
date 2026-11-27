/** 브라우저 2개로 실제 대전 흐름을 점검하는 종단 테스트 (Playwright 필요, README 참고) */
const { chromium } = require('playwright');
const URL = process.env.URL || 'http://localhost:3100';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  const browser = await chromium.launch();
  const mk = async (name) => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    const pg = await ctx.newPage(); pg.errs = [];
    pg.on('pageerror', (e) => pg.errs.push(e.message)); pg.on('console', (m) => { if (m.type() === 'error') pg.errs.push(m.text()); });
    await pg.goto(URL); await pg.waitForTimeout(2500); await pg.fill('#rd-name', name); return pg;
  };
  const A = await mk('알파'), B = await mk('베타');
  await A.click('[data-act=create]'); await A.waitForSelector('#rd-roomcode');
  await A.waitForFunction(() => document.querySelector('#rd-roomcode').textContent.length === 4);
  const code = await A.textContent('#rd-roomcode'); console.log('room', code);
  await B.fill('#rd-code', code); await B.click('[data-act=join]');
  await sleep(1500); await A.screenshot({ path: '/tmp/e2e_a_countdown.png' });
  await A.waitForFunction(() => window.RuneOnline.game.phase === 'fight', null, { timeout: 8000 });
  await B.waitForFunction(() => window.RuneOnline.game.phase === 'fight', null, { timeout: 8000 });
  console.log('fight phase both');
  // 이동: (헤드리스 환경은 프레임이 느려 키 이동이 더딘 편이라, 정상 속도로 조금씩 위치를 옮겨 이동 동기화를 확인)
  const walk = (pg, to) => pg.evaluate(async (to) => {
    const pl = window.__rune.player; const dir = to > pl.x ? 1 : -1;
    while ((to - pl.x) * dir > 0) { pl.sprite.body.reset(pl.x + dir * 12, pl.y); await new Promise((r) => setTimeout(r, 30)); }
  }, to);
  await Promise.all([walk(A, 1200), walk(B, 1650)]); await sleep(500);
  const pos = async (pg) => pg.evaluate(() => ({ me: Math.round(window.__rune.player.x), foe: Math.round(window.RuneOnline.game.remote.x) }));
  console.log('A sees', await pos(A), 'B sees', await pos(B));
  // 마법: A 화염탄 J G H H
  await A.screenshot({ path: '/tmp/e2e_a_fight.png' });
  const hp0 = await B.evaluate(() => window.__rune.player.hp);
  for (const k of ['KeyJ', 'KeyG', 'KeyH']) { await A.keyboard.press(k); await sleep(60); }
  await B.screenshot({ path: '/tmp/e2e_b_sees_glow.png' });
  await A.keyboard.press('KeyH'); await sleep(250);
  await A.screenshot({ path: '/tmp/e2e_a_cast.png' }); await B.screenshot({ path: '/tmp/e2e_b_cast.png' });
  await sleep(1500);
  const hp1 = await B.evaluate(() => window.__rune.player.hp);
  console.log('B hp', hp0, '->', hp1, '| A sees foe hp', await A.evaluate(() => window.RuneOnline.game.remote.hp));
  console.log('A mana', await A.evaluate(() => Math.round(window.__rune.player.mana)));
  await B.screenshot({ path: '/tmp/e2e_b_after.png' });
  console.log('errors A:', A.errs, 'B:', B.errs);
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });
