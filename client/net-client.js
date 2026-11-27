/**
 * RUNE DUEL 온라인 — 네트워크 클라이언트 계층
 *
 * 기존 싱글플레이 코드(Phaser 게임)는 그대로 두고, 이 파일이 다음을 덧붙입니다.
 *   1) NetClient : Socket.IO 연결, 시계 동기화, 방 생성/참가 API  (Phaser와 무관)
 *   2) install() : 게임 번들이 만들어지기 직전에 호출되어 Scene 의 일부 메서드를 온라인용으로 바꿔 끼웁니다
 *                  - 로컬 마법 발동 → 서버 판정 결과(cast/hit/proj…)를 받아 기존 시각 효과 재사용
 *                  - 상대 캐릭터(RemoteZ) 보간 렌더링, 이름표·체력바
 *
 * 서버가 권위를 가집니다: 체력·마나·쿨타임·피해·충돌·승패는 모두 서버 값을 따릅니다.
 * 클라이언트는 이동(예측 후 전송)과 G/H/J/K 키 입력만 서버로 보냅니다.
 */
(function () {
  'use strict';

  // ───────────────────────── 아주 작은 이벤트 이미터 ─────────────────────────
  const listeners = new Map();
  const events = {
    on(name, fn) { (listeners.get(name) || listeners.set(name, []).get(name)).push(fn); },
    emit(name, data) { (listeners.get(name) || []).forEach((fn) => { try { fn(data); } catch (e) { console.error(`[${name}]`, e); } }); },
  };

  const SERVER_EVENTS = [
    'room:update', 'match:init', 'round:start', 'round:go', 'round:end', 'match:end', 'down', 'snap', 'cast', 'hit',
    'proj:end', 'proj:reflect', 'shield:break', 'pin', 'pcancel', 'spell:fail', 'cancel', 'correct', 'rematch:update',
  ];

  // ───────────────────────── 1) NetClient ─────────────────────────
  class NetClient {
    constructor() {
      this.socket = null; this.you = null; this.room = null;
      this.offset = 0; this.rtt = 0; this.connected = false; this.bestRtt = Infinity;
    }
    connect() {
      if (this.socket) return;
      const s = (this.socket = window.io({ transports: ['websocket', 'polling'] }));
      s.on('connect', () => { this.connected = true; this.you = s.id; this.bestRtt = Infinity; this.burstSync(); events.emit('status', { connected: true }); });
      s.on('disconnect', () => { this.connected = false; this.room = null; events.emit('status', { connected: false }); });
      s.on('connect_error', () => events.emit('status', { connected: false, error: true }));
      for (const name of SERVER_EVENTS) s.on(name, (d) => {
        if (name === 'room:update') this.room = d;
        events.emit('net:' + name, d);
      });
      setInterval(() => this.sync(), 4000);
    }
    burstSync() { for (let i = 0; i < 6; i++) setTimeout(() => this.sync(), i * 120); }
    /** 서버 시계 오프셋 추정 (왕복이 가장 짧았던 표본을 사용) */
    sync() {
      if (!this.connected) return;
      const t0 = performance.now();
      this.socket.emit('sync', t0, (r) => {
        const t1 = performance.now(), rtt = t1 - t0;
        this.rtt = this.rtt ? this.rtt * 0.7 + rtt * 0.3 : rtt;
        if (rtt <= this.bestRtt * 1.5) { this.bestRtt = Math.min(this.bestRtt, rtt); this.offset = r.ts + rtt / 2 - t1; }
        events.emit('ping', { rtt: this.rtt });
      });
    }
    serverNow() { return performance.now() + this.offset; }
    request(ev, data) {
      return new Promise((res) => {
        if (!this.connected) return res({ ok: false, error: '서버에 연결되어 있지 않습니다.' });
        this.socket.emit(ev, data, (r) => { if (r && r.ok) { this.room = r.room; this.you = r.you; } res(r); });
      });
    }
    createRoom(name) { return this.request('room:create', { name }); }
    joinRoom(code, name) { return this.request('room:join', { code, name }); }
    quickMatch(name) { return this.request('room:quick', { name }); }
    leave() { if (this.socket) this.socket.emit('room:leave'); this.room = null; events.emit('left', {}); }
    sendMove(mv) { this.socket.volatile.emit('mv', mv); }
    sendKey(k, aim) { this.socket.emit('key', { k, aim }); }
    rematch() { this.socket.emit('rematch'); }
  }

  const client = new NetClient();
  const RuneOnline = (window.RuneOnline = { events, client, game: null, install });

  // ───────────────────────── 2) 게임 연동 ─────────────────────────
  const INTERP_MS = 100;       // 상대 캐릭터 보간 지연 (스냅샷 20Hz 기준 2프레임)
  const MOVE_SEND_MS = 33;     // 내 위치 전송 주기 (~30Hz)
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

  function install(RD) {
    const { Scene, Z, de, Oe, ve, be, L, Ke, ORB_KEY_COLOR, DEPTH, P, CFG } = RD;

    // 훈련 표적은 대전에서 쓰지 않음, 쓰러진 뒤 자동 부활도 서버(다음 라운드)가 관리
    Ke.length = 0;
    CFG.respawnMs = 1e12;

    /** 상대 플레이어: 기존 Z(플레이어) 클래스를 그대로 써서 모습·오라·지팡이 발광을 똑같이 보여줍니다. */
    class RemoteZ extends Z {
      constructor(scene, x, y) {
        super(scene, x, y);
        this.name = '상대';
        this.sprite.body.setAllowGravity(false);
        this.sprite.body.moves = false;
        this.netBuf = '';
        this.netAnim = 'wiz-idle';
        this.afterAt = 0;
        this.dashFlag = false;
      }
      setNet(s) { this.netTarget = s; }
      update(now, dt) {
        this.buffs.update(now);
        if (!this.alive) { this.auras.update(now, dt); return; }
        const s = this.netTarget;
        if (s) {
          this.sprite.setPosition(s.x, s.y);
          this.facing = s.f;
          this.sprite.setFlipX(s.f < 0);
          if (s.a !== this.curAnim && this.scene.anims.exists(s.a)) { this.curAnim = s.a; this.sprite.anims.play(s.a); }
          this.sprite.anims.timeScale = this.curAnim === 'wiz-run' ? clamp(Math.abs(s.vx) / 300, 0.7, 2) : 1;
          if (s.d && now >= this.afterAt) { this.scene.fx.afterimage(this.sprite, 10469631, { alpha: 0.5, duration: 220 }); this.afterAt = now + 40; }
        }
        this.updateVisuals(now, dt, this.buffs.stats);
        this.updateOrb();
      }
      /** 지팡이 발광: 서버가 알려준 상대의 입력 버퍼(ib)로 같은 규칙의 빛을 만든다 */
      updateOrb() {
        const buf = this.netBuf, orb = this.auras;
        if (this.spellLocked) return orb.setOrb(6970061, 0.1);
        if (!buf) return orb.setOrb(8387824, 0);
        const power = buf.length / 4;
        if (buf[0] === 'K') {
          if (buf.length >= 2) orb.setOrb(ORB_KEY_COLOR[buf[1]] ?? 0xffffff, power, 'K', true);
          else orb.setOrb(0xffffff, power, 'K');
        } else orb.setOrb(ORB_KEY_COLOR[buf[0]] ?? 13625087, power, buf[0]);
      }
      /** 로컬 쓰러짐과 달리 HUD 로그(player:down)는 내보내지 않음 */
      die() {
        this.alive = false; this.diedAt = this.scene.now; this.buffs.clear(); this.shield = null;
        this.sprite.clearTint(); this.sprite.setAlpha(1); this.sprite.setVisible(true);
        this.curAnim = 'wiz-down'; this.sprite.anims.timeScale = 1; this.sprite.anims.play('wiz-down'); this.shadow.setVisible(false);
        const fx = this.scene.fx;
        fx.sparkle(10465535, this.x, this.y - 40, 30); fx.burst('arcane', this.x, this.y - 40, 16);
        fx.floatText(this.x, this.y - 90, '쓰러짐…', { color: '#ffffff', size: 26 });
      }
    }

    // ── 장면(Scene) 연결 ──
    const origCreate = Scene.prototype.create;
    Scene.prototype.create = function () {
      origCreate.call(this);
      this.net = RuneOnline.game = new NetGame(this);
    };
    const origUpdate = Scene.prototype.update;
    Scene.prototype.update = function (t, dt) {
      origUpdate.call(this, t, dt);
      if (this.net) this.net.afterUpdate(Math.min(dt, 50) / 1000);
    };
    // 판정은 서버가 하므로 클라이언트의 충돌 대상은 비워 둡니다 (시각 효과만 재생)
    Scene.prototype.getCombatants = function () { return []; };

    class NetGame {
      constructor(scene) {
        this.scene = scene;
        this.phase = 'lobby'; // lobby | countdown | fight | roundEnd | matchEnd
        this.remote = null; this.remoteId = null; this.names = {};
        this.snaps = []; this.projs = new Map();
        this.pendingProjId = null; this.lagMs = 0; this.lastMv = 0; this.lastPredict = -1e9;
        this.rtt = 0;

        // 테스트 패널·시험탄은 대전에서 쓰지 않음
        scene.testMode.enabled = false; scene.testMode.showProjectileInfo = false; scene.testMode.toggle = () => {};

        const net = this;
        // 입력 제어: 대전 중에만 조작 가능
        const poll = scene.controls.poll.bind(scene.controls);
        scene.controls.poll = () => {
          const r = poll();
          return net.canMove ? r : { ...r, moveX: 0, jumpPressed: false, dashPressed: false };
        };
        const drain = scene.controls.drainSpellKeys.bind(scene.controls);
        scene.controls.drainSpellKeys = () => { const k = drain(); return net.canCast ? k : []; };
        // 로컬 입력 상태기계가 처리한 키만 서버로 전송 (서버도 같은 규칙으로 따로 판정)
        const onKey = scene.onSpellKey.bind(scene);
        scene.onSpellKey = (key, t) => { net.sendKey(key); onKey(key, t); };
        // 마법 완성 시: 직접 발동하지 않고 서버 결과를 기다림 (즉각 반응용 시전 모션만 먼저 재생)
        scene.onInputEvent = function (e, t) {
          if (e.type === 'cancel') e = { ...e, ...this.applyCancelPenalty(e, t) };
          this.bus.emit('input', e);
          if (e.type === 'cast') net.predictCast(e.spell);
        };
        // 서버가 보낸 발사체를 만들 때: 서버 번호 부여 + 지연 보정, 피격은 서버가 판정하므로 항상 'player' 진영
        scene.spawnProjectile = (cfg) => {
          const pr = new de(scene, { ...cfg, faction: 'player' });
          pr.netId = net.pendingProjId;
          scene.projectiles.push(pr);
          if (pr.netId != null) net.projs.set(pr.netId, pr);
          if (net.lagMs > 0) pr.update(net.lagMs / 1000);
          return pr;
        };
        const addEffect = scene.addEffect.bind(scene);
        scene.addEffect = (eff) => {
          if (eff instanceof ve && net.lagMs > 0 && typeof eff.delay === 'number') eff.delay = Math.max(120, eff.delay - net.lagMs);
          return addEffect(eff);
        };

        this.makeOverlayObjects();
        this.bind();
      }

      get me() { return client.you; }
      get canMove() { return this.phase === 'fight' || this.phase === 'roundEnd'; }
      get canCast() { return this.phase === 'fight'; }
      get player() { return this.scene.player; }

      // ── 서버 이벤트 연결 ──
      bind() {
        const on = (n, f) => events.on('net:' + n, f.bind(this));
        on('match:init', this.onMatchInit); on('round:start', this.onRoundStart); on('round:go', () => { this.phase = 'fight'; });
        on('round:end', (d) => { this.phase = d.matchOver ? 'matchEnd' : 'roundEnd'; });
        on('match:end', (d) => { this.phase = 'matchEnd'; });
        on('snap', this.onSnap); on('cast', this.onCast); on('hit', this.onHit); on('down', this.onDown);
        on('proj:end', this.onProjEnd); on('proj:reflect', this.onProjReflect); on('shield:break', this.onShieldBreak);
        on('pin', (d) => { if (this.remote && d.id === this.remoteId) this.remote.netBuf = d.buf; });
        on('pcancel', (d) => { if (this.remote && d.id === this.remoteId) this.remote.applyCancelRecovery(this.scene.now, d.lockMs); });
        on('spell:fail', (d) => this.scene.bus.emit('spell:fail', { ok: false, reason: d.reason, spell: L[d.spellId], need: d.need, have: d.have, remaining: (d.remaining || 0) / 1000 }));
        on('correct', (d) => { this.player.sprite.body.reset(d.x, d.y); });
        events.on('left', () => this.onLeft());
        events.on('ping', (d) => { this.rtt = d.rtt; });
      }

      onMatchInit({ players }) {
        for (const p of players) this.names[p.id] = p.name;
        const foe = players.find((p) => p.id !== this.me);
        this.remoteId = foe.id;
        const me = players.find((p) => p.id === this.me);
        this.player.name = me.name;
        if (!this.remote) this.remote = new RemoteZ(this.scene, 2000, 638);
        this.remote.name = foe.name;
        this.remote.sprite.setVisible(true); this.remote.shadow.setVisible(true);
        this.nameMe.setText(me.name); this.nameFoe.setText(foe.name);
        this.phase = 'countdown';
      }

      resetPlayer(z, s) {
        z.alive = true; z.hp = z.maxHp; z.mana = z.maxMana;
        z.buffs.clear(); z.shield = null; z.dashing = false; z.hurtUntil = 0; z.castUntil = 0; z.spellLockUntil = 0; z.recoverUntil = 0;
        z.facing = s.f; z.curAnim = null;
        z.sprite.setPosition(s.x, s.y); z.sprite.body.reset(s.x, s.y); z.sprite.setFlipX(s.f < 0);
        z.sprite.setVisible(true); z.sprite.clearTint(); z.sprite.setAlpha(1); z.shadow.setVisible(true);
        if (z === this.remote) z.sprite.body.setAllowGravity(false); else z.sprite.body.setAllowGravity(true);
        z.netBuf = '';
        this.scene.fx.sparkle(10479871, s.x, s.y - 40, 20);
        this.scene.fx.ring(s.x, s.y - 4, { color: 10479871, radius: 90, scaleY: 0.3 });
      }

      onRoundStart(d) {
        const sc = this.scene;
        sc.projectiles.forEach((p) => p.kill && p.kill()); sc.projectiles.length = 0; this.projs.clear();
        sc.barriers.forEach((b) => b.destroy && b.destroy(true)); sc.barriers.length = 0;
        this.snaps = [];
        this.resetPlayer(this.player, d.spawns[this.me]);
        sc.caster.cooldownEnd.clear(); sc.spellInput.reset();
        if (this.remote) this.resetPlayer(this.remote, d.spawns[this.remoteId]);
        this.phase = 'countdown';
        sc.cameras.main.centerOn(d.spawns[this.me].x, 560);
      }

      onLeft() {
        this.phase = 'lobby';
        if (this.remote) { this.remote.sprite.setVisible(false); this.remote.shadow.setVisible(false); this.remote.auras.setOrb(8387824, 0); }
        this.nameFoe.setText(''); this.hpBar.clear(); this.hideIndicator();
        const sc = this.scene;
        sc.projectiles.forEach((p) => p.kill && p.kill()); sc.projectiles.length = 0; this.projs.clear();
        sc.barriers.forEach((b) => b.destroy && b.destroy(true)); sc.barriers.length = 0;
        this.player.buffs.clear(); this.player.alive = true; this.player.hp = this.player.maxHp;
      }

      // ── 스냅샷(상대 위치 + 내 상태) ──
      onSnap(d) {
        const sc = this.scene, me = d.me, pl = this.player;
        if (pl.alive) { pl.hp = me.hp; }
        pl.mana = me.mana;
        const now = sc.now;
        for (const id of [...sc.caster.cooldownEnd.keys()]) if (!(id in me.cd)) sc.caster.cooldownEnd.delete(id);
        for (const id in me.cd) sc.caster.cooldownEnd.set(id, now + me.cd[id]);
        if (pl.shield) pl.shield.hp = me.shield;
        const foe = d.players.find((p) => p.id === this.remoteId);
        if (foe && this.remote) {
          this.snaps.push({ ...foe, t: d.t });
          if (this.snaps.length > 30) this.snaps.shift();
          this.remote.hp = foe.hp; this.remote.netBuf = foe.ib;
          if (this.remote.shield) this.remote.shield.hp = foe.sh;
        }
      }

      /** 상대 위치 보간: 약 100ms 전 상태를 그린다 (끊김 없이 부드럽게) */
      interpolate() {
        const s = this.snaps; if (!s.length) return null;
        const rt = client.serverNow() - INTERP_MS;
        if (rt <= s[0].t) return s[0];
        for (let i = 0; i < s.length - 1; i++) {
          const a = s[i], b = s[i + 1];
          if (rt >= a.t && rt <= b.t) {
            const k = (rt - a.t) / Math.max(1, b.t - a.t);
            const near = k < 0.5 ? a : b;
            return { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k, vx: near.vx, vy: near.vy, f: b.f, a: near.a, d: near.d };
          }
        }
        const l = s[s.length - 1], ex = Math.min(rt - l.t, 150) / 1000; // 신호가 끊기면 잠깐 속도로 이어 그림
        return { ...l, x: l.x + l.vx * ex, y: l.y + l.vy * ex };
      }

      // ── 매 프레임 ──
      afterUpdate(dt) {
        const sc = this.scene, now = sc.now, pl = this.player;
        if (this.phase !== 'lobby') {
          if (this.remote) {
            this.remote.setNet(this.interpolate());
            this.remote.update(now, dt);
          }
          if (pl.alive && now - this.lastMv >= MOVE_SEND_MS && client.connected) {
            this.lastMv = now;
            const b = pl.sprite.body;
            client.sendMove({ x: Math.round(pl.x * 10) / 10, y: Math.round(pl.y * 10) / 10, vx: Math.round(b.velocity.x), vy: Math.round(b.velocity.y), f: pl.facing, a: pl.curAnim || 'wiz-idle', d: pl.dashing ? 1 : 0 });
          }
        }
        this.drawOverlay();
        for (const [id, p] of this.projs) if (!p.alive) this.projs.delete(id);
      }

      sendKey(k) {
        const a = this.scene.aimCtl.compute(this.player);
        client.sendKey(k, { ox: a.origin.x, oy: a.origin.y, dx: a.dir.x, dy: a.dir.y });
      }

      // ── 마법 ──
      predictCast(spell) {
        this.lastPredict = this.scene.now;
        const pl = this.player;
        pl.playCast();
        this.scene.fx.ring(pl.x, pl.y - 3, { color: spell.color, radius: 54, scaleY: 0.3, duration: 380 });
      }

      onCast(ev) {
        const sc = this.scene, spell = L[ev.spellId]; if (!spell) return;
        const mine = ev.owner === this.me, caster = mine ? this.player : this.remote; if (!caster) return;
        this.lagMs = clamp(client.serverNow() - ev.t, 0, 250);
        this.pendingProjId = ev.projId ?? null;
        const aim = { origin: ev.aim.origin, dir: ev.aim.dir, angle: ev.aim.angle };
        const ctx = { scene: sc, caster, spell, aim, now: sc.now, damage: 0, empowered: ev.empowered };
        if (spell.kind === 'barrier') {
          // 장벽은 한 사람당 하나: 상대 장벽은 건드리지 않고 시전자의 기존 장벽만 교체
          const others = sc.barriers.filter((b) => b.netOwner !== ev.owner);
          sc.barriers = sc.barriers.filter((b) => b.netOwner === ev.owner);
          ctx.caster = { x: ev.px, y: ev.py, facing: ev.f };
          Oe.barrier(ctx);
          sc.barriers.forEach((b) => { b.netOwner = ev.owner; });
          sc.barriers = others.concat(sc.barriers);
        } else {
          Oe[spell.kind](ctx);
        }
        this.pendingProjId = null; this.lagMs = 0;
        if (!mine || sc.now - this.lastPredict > 500) {
          caster.playCast();
          sc.fx.ring(caster.x, caster.y - 3, { color: spell.color, radius: 54, scaleY: 0.3, duration: 380 });
        }
        if (mine) {
          this.player.spendMana(ev.cost);
          sc.bus.emit('spell:cast', { spell, cost: ev.cost, damage: ev.damage, empowered: ev.empowered, aim });
        }
      }

      onProjEnd({ id, x, y, why }) {
        const pr = this.projs.get(id); if (!pr) return;
        this.projs.delete(id);
        if (!pr.alive) return;
        pr.x = x; pr.y = y;
        if (why === 'range' && pr.vis.fizzle) pr.vis.fizzle(x, y); else pr.vis.impact(x, y);
        pr.kill();
      }

      onProjReflect({ id, x, y, color, barrierOwner }) {
        const pr = this.projs.get(id); if (!pr || !pr.alive) return;
        const barrier = this.scene.barriers.find((b) => b.netOwner === barrierOwner)
          || { reflectMult: 1, color, onReflect() {} };
        pr.reflect(barrier, x, y);
      }

      onShieldBreak({ id }) {
        const z = id === this.me ? this.player : this.remote;
        if (z && z.shield) z.breakShield();
      }

      onHit(ev) {
        const sc = this.scene, fx = sc.fx, mine = ev.target === this.me;
        const z = mine ? this.player : this.remote; if (!z) return;
        const spell = L[ev.spellId], pt = ev.point || { x: z.x, y: z.y - 50 };
        const cy = z.y - 36;
        if (spell && spell.kind === 'hitscan' && fx.electricImpact) fx.electricImpact(pt.x, pt.y);
        if (spell && spell.pierce && ev.projId != null) { const pr = this.projs.get(ev.projId); if (pr && pr.alive) pr.vis.impact(pt.x, pt.y); }
        z.hp = ev.hp;
        const bus = sc.bus, by = ev.by === this.me;
        if (ev.invuln) {
          fx.floatText(z.x, cy - 30, '무적!', { color: '#fff0a0', size: 22 }); fx.sparkle(16773280, pt.x, pt.y, 10);
          return;
        }
        if (ev.absorbed > 0) {
          if (z.shield) z.shield.hp = ev.shield;
          z.auras.shieldHit && z.auras.shieldHit(pt.x, pt.y);
          fx.floatText(z.x, cy - 30, `방어 ${ev.absorbed}`, { color: '#8fd0ff', size: 20 }); fx.sparkle(9425151, pt.x, pt.y, 8);
        }
        if (ev.amount > 0) {
          z.hurtUntil = sc.now + 140;
          fx.floatText(z.x, cy - 30, `-${ev.amount}`, { color: '#ff7a7a', size: 24 });
          fx.sparkle(16738938, pt.x, pt.y, 8);
          if (mine) fx.shake(0.004, 100);
        }
        if (mine) bus.emit('damage', { target: z.name, amount: ev.amount, hpLeft: ev.hp, spellId: ev.spellId, side: 'taken' });
        if (by) bus.emit('damage', { target: z.name, amount: ev.amount, hpLeft: ev.hp, maxHp: z.maxHp, spellId: ev.spellId, spellName: spell ? spell.name : ev.spellId, reflected: !!ev.reflected, side: 'dealt' });
      }

      onDown({ id }) {
        if (id === this.me) this.player.die(); else if (this.remote) this.remote.die();
      }

      // ── 오버레이(이름표·체력바·화면 밖 상대 표시) ──
      makeOverlayObjects() {
        const sc = this.scene;
        const style = (color) => ({ fontFamily: '"Pretendard","Noto Sans KR","Malgun Gothic",sans-serif', fontSize: '13px', color, stroke: '#0a0820', strokeThickness: 3 });
        this.nameMe = sc.add.text(0, 0, '', style('#9fd0ff')).setOrigin(0.5, 1).setDepth(DEPTH.label || 60);
        this.nameFoe = sc.add.text(0, 0, '', style('#ff9f9f')).setOrigin(0.5, 1).setDepth(DEPTH.label || 60);
        this.hpBar = sc.add.graphics().setDepth(DEPTH.label || 60);
        this.indicator = sc.add.text(0, 0, '', { ...style('#ffb3b3'), fontSize: '15px' }).setScrollFactor(0).setDepth(200).setVisible(false);
      }
      hideIndicator() { this.indicator.setVisible(false); }
      drawOverlay() {
        const g = this.hpBar; g.clear();
        const draw = (z, text, color) => {
          if (!z || !z.alive || !z.sprite.visible) { text.setVisible(false); return; }
          text.setVisible(!!text.text).setPosition(z.x, z.y - 112);
          const w = 54, x = z.x - w / 2, y = z.y - 108;
          g.fillStyle(0x0a0820, 0.7).fillRect(x - 1, y - 1, w + 2, 7);
          g.fillStyle(color, 1).fillRect(x, y, w * clamp(z.hp / z.maxHp, 0, 1), 5);
        };
        if (this.phase === 'lobby') { this.nameMe.setVisible(false); this.nameFoe.setVisible(false); return; }
        draw(this.player, this.nameMe, 0x6fd0ff); draw(this.remote, this.nameFoe, 0xff6f6f);
        // 상대가 화면 밖이면 가장자리에 방향·거리 표시
        const cam = this.scene.cameras.main, r = this.remote;
        if (r && r.alive && this.phase !== 'lobby') {
          const v = cam.worldView, off = r.x < v.x || r.x > v.right;
          if (off) {
            const left = r.x < v.x, d = Math.round(Math.abs(r.x - this.player.x));
            this.indicator.setVisible(true).setText(left ? `◀ ${d}` : `${d} ▶`).setOrigin(left ? 0 : 1, 0.5)
              .setPosition(left ? 24 : 1256, clamp(r.y - 100 - cam.scrollY, 70, 650));
          } else this.hideIndicator();
        } else this.hideIndicator();
      }
    }
  }
})();
