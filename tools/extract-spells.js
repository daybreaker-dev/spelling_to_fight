/**
 * 싱글플레이 빌드(singleplayer/rune-duel.html)에서 마법 데이터 배열(I=[...])을 꺼내
 * server/data/spells.json 으로 저장합니다.
 *
 * 마법을 추가·수정했다면 `npm run sync` 한 번이면 서버 판정 데이터가 클라이언트와 같아집니다.
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const SRC = path.join(__dirname, '..', 'singleplayer', 'rune-duel.html');
const OUT = path.join(__dirname, '..', 'server', 'data', 'spells.json');

const html = fs.readFileSync(SRC, 'utf8');
const start = html.indexOf('I=[{id:`');
if (start < 0) throw new Error('마법 데이터(I=[{id:...)를 찾지 못했습니다.');
let depth = 0, i = html.indexOf('[', start), end = -1, inTpl = false;
for (let k = i; k < html.length; k++) {
  const ch = html[k];
  if (ch === '`') inTpl = !inTpl;
  if (inTpl) continue;
  if (ch === '[') depth++;
  else if (ch === ']' && --depth === 0) { end = k + 1; break; }
}
const spells = vm.runInNewContext('(' + html.slice(i, end) + ')');
for (const s of spells) {
  if (!s.id || !s.combo || !s.kind) throw new Error('잘못된 마법 데이터: ' + JSON.stringify(s));
}
fs.writeFileSync(OUT, JSON.stringify(spells, null, 1));
console.log(`[extract-spells] ${spells.length}종 → ${path.relative(process.cwd(), OUT)}`);
