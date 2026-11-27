/**
 * RUNE DUEL 온라인 — 로비 / 대전 UI (DOM)
 * 게임(Phaser) 코드와는 RuneOnline.events 로만 대화합니다.
 */
(function () {
  'use strict';
  const { events, client } = window.RuneOnline;
  const $ = (sel, root = document) => root.querySelector(sel);

  document.addEventListener('DOMContentLoaded', () => {
    const wrap = document.createElement('div');
    wrap.innerHTML = `
      <div id="rd-lobby" class="show">
        <div class="rd-card">
          <h1>RUNE DUEL</h1>
          <p class="sub">ONLINE 2P · 4키 마법 대전</p>
          <div data-view="menu">
            <label for="rd-name">이름</label>
            <input id="rd-name" maxlength="12" autocomplete="off" spellcheck="false" />
            <div class="rd-row">
              <button class="rd-btn" data-act="quick">빠른 대전</button>
              <button class="rd-btn alt" data-act="create">방 만들기</button>
            </div>
            <div class="rd-row">
              <input id="rd-code" maxlength="4" placeholder="방 코드 4자리" autocomplete="off" spellcheck="false" style="text-transform:uppercase;letter-spacing:.2em;text-align:center" />
              <button class="rd-btn alt" data-act="join" style="flex:0 0 96px">참가</button>
            </div>
            <div class="rd-hint">
              <kbd>A</kbd><kbd>D</kbd> 이동 · <kbd>W</kbd>/<kbd>Space</kbd> 점프 · <kbd>Shift</kbd> 대시<br>
              <kbd>G</kbd><kbd>H</kbd><kbd>J</kbd><kbd>K</kbd> 4키 조합으로 마법 · 3판 2선승
            </div>
          </div>
          <div data-view="wait" hidden>
            <div class="rd-wait">친구에게 방 코드를 알려주세요</div>
            <div class="rd-code" id="rd-roomcode" title="클릭해서 복사">----</div>
            <div class="rd-wait">상대를 기다리는 중<span class="rd-dots"></span></div>
            <div class="rd-row" style="margin-top:18px"><button class="rd-btn alt" data-act="leave">나가기</button></div>
          </div>
          <div class="rd-msg" id="rd-msg"></div>
        </div>
      </div>
      <div id="rd-bar">
        <div class="side me"><span class="nm" id="rd-nm-me"></span><div class="hp"><i id="rd-hp-me"></i></div></div>
        <div class="mid"><small id="rd-round">ROUND 1</small><span class="pips" id="rd-pips"></span></div>
        <div class="side foe"><span class="nm" id="rd-nm-foe"></span><div class="hp"><i id="rd-hp-foe"></i></div></div>
        <button data-act="leave" title="대전에서 나가기">나가기</button>
      </div>
      <div id="rd-banner"><div class="big"></div><div class="small"></div></div>
      <div id="rd-result">
        <div class="rd-card">
          <div class="big" id="rd-res-title"></div>
          <div class="score" id="rd-res-score"></div>
          <div class="rd-row">
            <button class="rd-btn" data-act="rematch" id="rd-rematch">다시 대전</button>
            <button class="rd-btn alt" data-act="leave">로비로</button>
          </div>
          <div class="rd-msg ok" id="rd-res-msg"></div>
        </div>
      </div>
      <div id="rd-net"></div>`;
    while (wrap.firstChild) document.body.appendChild(wrap.firstChild);

    const lobby = $('#rd-lobby'), bar = $('#rd-bar'), banner = $('#rd-banner'), result = $('#rd-result');
    const msg = $('#rd-msg'), nameInput = $('#rd-name'), codeInput = $('#rd-code');
    const views = { menu: $('[data-view=menu]'), wait: $('[data-view=wait]') };
    const showView = (v) => { for (const k in views) views[k].hidden = k !== v; };
    const say = (t, ok = false) => { msg.textContent = t || ''; msg.className = 'rd-msg' + (ok ? ' ok' : ''); };

    // 입력창에서는 게임 단축키(WASD/GHJK 등)가 눌리지 않도록 키 이벤트를 막아 둠
    for (const el of [nameInput, codeInput]) for (const t of ['keydown', 'keyup', 'keypress']) el.addEventListener(t, (e) => e.stopPropagation());

    try { nameInput.value = localStorage.getItem('rd_name') || ''; } catch (e) { /* 저장소 사용 불가 */ }
    if (!nameInput.value) nameInput.value = '마법사' + ((Math.random() * 900 + 100) | 0);
    const myName = () => {
      const n = nameInput.value.trim().slice(0, 12) || '마법사';
      try { localStorage.setItem('rd_name', n); } catch (e) { /* 무시 */ }
      return n;
    };

    let me = null, names = {}, scores = {}, roundsToWin = 2, round = 1, timers = [], ended = false;
    const clearTimers = () => { timers.forEach(clearTimeout); timers = []; };
    const showBanner = (big, small = '', ms = 0) => {
      $('.big', banner).textContent = big; $('.small', banner).textContent = small;
      banner.classList.remove('show'); void banner.offsetWidth; banner.classList.add('show');
      if (ms) timers.push(setTimeout(() => banner.classList.remove('show'), ms));
    };
    const hideBanner = () => banner.classList.remove('show');

    function resetToMenu() {
      ended = false; clearTimers(); hideBanner(); bar.classList.remove('show'); result.classList.remove('show');
      lobby.classList.add('show'); showView('menu'); say('');
    }

    async function enterRoom(p) {
      say('연결 중…', true);
      if (!client.connected) { say('서버에 연결할 수 없습니다. 서버가 실행 중인지 확인하세요.'); return; }
      const r = await p;
      if (!r.ok) { say(r.error || '입장에 실패했습니다.'); return; }
      say('');
      me = r.you;
      if (r.room.players.length < 2) { $('#rd-roomcode').textContent = r.room.code; showView('wait'); }
    }

    document.body.addEventListener('click', (e) => {
      const b = e.target.closest('[data-act]'); if (!b) return;
      b.blur();
      switch (b.dataset.act) {
        case 'quick': enterRoom(client.quickMatch(myName())); break;
        case 'create': enterRoom(client.createRoom(myName())); break;
        case 'join': {
          const c = codeInput.value.trim().toUpperCase();
          if (c.length !== 4) return say('방 코드 4자리를 입력하세요.');
          enterRoom(client.joinRoom(c, myName())); break;
        }
        case 'leave': client.leave(); break;
        case 'rematch': client.rematch(); b.disabled = true; $('#rd-res-msg').textContent = '상대의 수락을 기다리는 중…'; break;
        default: break;
      }
    });
    codeInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') $('[data-act=join]').click(); });
    $('#rd-roomcode').addEventListener('click', () => {
      const code = $('#rd-roomcode').textContent;
      if (navigator.clipboard) navigator.clipboard.writeText(code).then(() => say('방 코드를 복사했습니다.', true)).catch(() => {});
    });

    // ── 서버 이벤트 ──
    events.on('status', (s) => {
      if (!s.connected) { say(s.error ? '서버에 연결할 수 없습니다…' : '연결이 끊어졌습니다.'); if (bar.classList.contains('show') || result.classList.contains('show')) resetToMenu(); }
      else if (lobby.classList.contains('show')) say('서버에 연결되었습니다.', true);
    });
    events.on('left', resetToMenu);
    events.on('ping', ({ rtt }) => { $('#rd-net').textContent = `핑 ${Math.round(rtt)}ms`; });

    events.on('net:room:update', (room) => {
      if (!ended && room.state === 'waiting' && room.players.length === 1 && !lobby.classList.contains('show')) {
        // 대전 중 상대가 나가서 혼자 남은 경우
        clearTimers(); hideBanner(); bar.classList.remove('show'); result.classList.remove('show');
        $('#rd-roomcode').textContent = room.code; lobby.classList.add('show'); showView('wait');
      }
    });

    events.on('net:match:init', ({ players }) => {
      me = client.you; names = {}; players.forEach((p) => { names[p.id] = p.name; });
      const foe = players.find((p) => p.id !== me);
      $('#rd-nm-me').textContent = names[me]; $('#rd-nm-foe').textContent = foe ? foe.name : '';
      ended = false;
      lobby.classList.remove('show'); result.classList.remove('show'); bar.classList.add('show');
      $('#rd-rematch').disabled = false; $('#rd-res-msg').textContent = '';
      scores = {}; renderPips();
    });

    function renderPips() {
      const foe = Object.keys(names).find((id) => id !== me);
      const pip = (n) => Array.from({ length: roundsToWin }, (_, i) => `<span class="${i < n ? 'w' : 'l'}">●</span>`).join('');
      $('#rd-pips').innerHTML = `${pip(scores[me] || 0)}  :  ${pip(scores[foe] || 0)}`;
      $('#rd-round').textContent = `ROUND ${round}`;
    }

    events.on('net:round:start', (d) => {
      clearTimers(); result.classList.remove('show');
      scores = d.scores; round = d.round; roundsToWin = d.roundsToWin; renderPips();
      $('#rd-hp-me').style.width = '100%'; $('#rd-hp-foe').style.width = '100%';
      const end = d.t + d.countdownMs;
      showBanner(`ROUND ${d.round}`, '준비하세요');
      const tick = () => {
        const left = end - client.serverNow();
        if (left <= 0) return;
        const n = Math.ceil(left / 1000);
        $('.big', banner).textContent = String(n); $('.small', banner).textContent = `ROUND ${d.round}`;
        timers.push(setTimeout(tick, left - (n - 1) * 1000 + 10));
      };
      timers.push(setTimeout(tick, 500));
    });
    events.on('net:round:go', () => showBanner('FIGHT!', '', 900));

    events.on('net:snap', (d) => {
      const foe = d.players.find((p) => p.id !== me);
      $('#rd-hp-me').style.width = Math.max(0, d.me.hp) + '%';
      if (foe) $('#rd-hp-foe').style.width = Math.max(0, foe.hp) + '%';
    });
    events.on('net:hit', (h) => {
      const id = h.target === me ? '#rd-hp-me' : '#rd-hp-foe';
      $(id).style.width = Math.max(0, h.hp) + '%';
    });

    events.on('net:round:end', (d) => {
      scores = d.scores; renderPips();
      if (d.matchOver) return;
      showBanner(d.winner === me ? '라운드 승리!' : '라운드 패배', `${scores[me] || 0} : ${scores[Object.keys(names).find((i) => i !== me)] || 0}`, 2400);
    });

    events.on('net:match:end', (d) => {
      const win = d.winner === me, foeId = Object.keys(names).find((i) => i !== me);
      ended = true; clearTimers(); hideBanner();
      const t = $('#rd-res-title'); t.textContent = win ? '승리!' : '패배'; t.className = 'big ' + (win ? 'win' : 'lose');
      $('#rd-res-score').textContent = d.forfeit ? '상대가 대전에서 나갔습니다' : `${names[me]} ${scores[me] || 0} : ${scores[foeId] || 0} ${names[foeId] || ''}`;
      $('#rd-rematch').disabled = !!d.forfeit; $('#rd-rematch').style.display = d.forfeit ? 'none' : '';
      $('#rd-res-msg').textContent = '';
      timers.push(setTimeout(() => result.classList.add('show'), d.forfeit ? 0 : 1400));
    });
    events.on('net:rematch:update', (d) => {
      if (d.ready.includes(me) && d.ready.length < 2) $('#rd-res-msg').textContent = '상대의 수락을 기다리는 중…';
      else if (!d.ready.includes(me) && d.ready.length === 1) $('#rd-res-msg').textContent = '상대가 다시 대전을 원합니다!';
    });

    client.connect();
  });
})();
