/**
 * 싱글플레이 빌드(singleplayer/rune-duel.html)를 온라인 클라이언트(client/index.html)로 변환합니다.
 *
 * 원본 파일은 수정하지 않고, 아래 4가지만 바꿔 끼웁니다.
 *   1) <head> 에 Socket.IO 클라이언트 · lobby.css · net-client.js · lobby.js 를 추가
 *   2) 게임 생성(new Phaser.Game) 직전에 내부 클래스를 window.__RD 로 노출하고 RuneOnline.install() 호출
 *   3) 제목 변경
 *   4) 온라인에서는 부활이 없으므로 쓰러짐 로그 문구에서 '곧 부활합니다' 제거
 *
 * 마법을 추가하거나 싱글플레이를 고친 뒤에는 `npm run sync` 로 다시 만들면 됩니다.
 */
const fs = require('fs');
const path = require('path');

const SRC = path.join(__dirname, '..', 'singleplayer', 'rune-duel.html');
const OUT = path.join(__dirname, '..', 'client', 'index.html');
let html = fs.readFileSync(SRC, 'utf8');

function replaceOnce(from, to, label) {
  const n = html.split(from).length - 1;
  if (n !== 1) throw new Error(`[build-client] '${label}' 패턴이 ${n}번 발견됨 (1번이어야 함) — 싱글플레이 빌드 구조가 바뀌었는지 확인하세요.`);
  html = html.replace(from, () => to);
}

replaceOnce('<title>RUNE DUEL — 4키 마법 연습장</title>', '<title>RUNE DUEL — 온라인 2인 대전</title>', 'title');

replaceOnce('<script type="module">',
  `<link rel="stylesheet" href="lobby.css" />
    <script src="/socket.io/socket.io.js"></script>
    <script src="net-client.js"></script>
    <script src="lobby.js"></script>
    <script type="module">`, 'module script');

const hook = '__rdHook=(window.__RD={Scene:qe,Z,de,Oe,ve,L,Ke,ORB_KEY_COLOR,DEPTH:_,CFG:p},window.RuneOnline&&window.RuneOnline.install(window.__RD)),';
replaceOnce('Je=new l.default.Game(', hook + 'Je=new l.default.Game(', 'Game boot');

replaceOnce('쓰러졌습니다 — 곧 부활합니다', '쓰러졌습니다', 'down log');

fs.writeFileSync(OUT, html);
console.log(`[build-client] ${path.relative(process.cwd(), OUT)} 생성 (${(html.length / 1024).toFixed(0)} KB)`);
