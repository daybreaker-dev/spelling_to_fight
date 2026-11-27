/**
 * 한 판의 대전을 시뮬레이션하는 서버 권위(authoritative) 로직.
 *
 *  - 체력·마나·쿨타임·버프·방패·장벽은 모두 여기서만 계산합니다.
 *  - 발사체 이동·충돌·반사, 번개(즉발)·폭발(범위) 판정, 피해·승패 결정도 여기서 합니다.
 *  - 클라이언트는 위치(이동)와 G/H/J/K 키 입력만 보냅니다.
 *
 * 네트워크와는 분리되어 있습니다. 바깥(index.js)에서 넘겨주는 emitTo / emitAll 로만 내보냅니다.
 */
const { WORLD, PLAYER, INPUT, CANCEL, MATCH, NET } = require('./config');
const { distToRect, segmentHitsRect } = require('./geometry');
const { SpellInput } = require('./spellInput');

const STAFF_DEFAULT = { x: 28, y: -74 }; // 클라이언트 v 상수 (지팡이 끝 기본 위치)

const num = (v, d = 0) => (Number.isFinite(v) ? v : d);

class Match {
  /**
   * @param {object} o
   * @param {Array<{id:string,name:string}>} o.players 정확히 2명 (슬롯 0, 1)
   * @param {Array} o.spells 마법 데이터 (data/spells.json)
   * @param {() => number} o.clock 서버 시계(ms)
   * @param {(pid:string, ev:string, data:any)=>void} o.emitTo
   * @param {(ev:string, data:any)=>void} o.emitAll
   */
  constructor({ players, spells, clock, emitTo, emitAll }) {
    this.spells = spells;
    this.spellById = Object.fromEntries(spells.map((s) => [s.id, s]));
    this.clock = clock;
    this.emitTo = emitTo;
    this.emitAll = emitAll;

    this.players = players.map((p, slot) => this.makePlayer(p, slot));
    this.byId = new Map(this.players.map((p) => [p.id, p]));

    this.round = 0;
    this.scores = { [this.players[0].id]: 0, [this.players[1].id]: 0 };
    this.state = 'idle'; // idle | countdown | fight | roundEnd | matchEnd
    this.stateEndsAt = 0;
    this.projectiles = [];
    this.areas = [];
    this.barriers = [];
    this.projSeq = 0;
    this.lastTick = clock();
    this.nextSnapshotAt = 0;
    this.winner = null;
  }

  makePlayer({ id, name }, slot) {
    return {
      id, name, slot,
      x: 0, y: PLAYER.spawnY, vx: 0, vy: 0, f: slot === 0 ? 1 : -1, a: 'wiz-idle', d: false,
      hp: PLAYER.maxHp, mana: PLAYER.maxMana, alive: true,
      cd: new Map(),          // spellId → 쿨타임 종료 시각
      buffs: new Map(),       // spellId → { spell, exp, stats }
      shield: null,           // { id, hp, max, color }
      input: new SpellInput(this.spells, INPUT),
      lockUntil: 0,           // 입력 취소 후딜레이
      lastMvAt: 0,
      lastBuf: '',
    };
  }

  // ───────────────────────── 진행 ─────────────────────────
  start() { this.beginRound(); }

  beginRound() {
    const now = this.clock();
    this.round += 1;
    this.projectiles = []; this.areas = []; this.barriers = [];
    for (const p of this.players) {
      p.hp = PLAYER.maxHp; p.mana = PLAYER.maxMana; p.alive = true;
      p.cd.clear(); p.buffs.clear(); p.shield = null; p.input.reset(); p.lockUntil = 0; p.lastBuf = '';
      p.x = MATCH.spawns[p.slot].x; p.y = PLAYER.spawnY; p.vx = p.vy = 0; p.d = false;
      p.f = p.slot === 0 ? 1 : -1; p.a = 'wiz-idle'; p.lastMvAt = now;
    }
    this.state = 'countdown';
    this.stateEndsAt = now + MATCH.countdownMs;
    this.emitAll('round:start', {
      t: now, round: this.round, scores: this.scores, countdownMs: MATCH.countdownMs,
      roundsToWin: MATCH.roundsToWin,
      spawns: Object.fromEntries(this.players.map((p) => [p.id, { x: p.x, y: p.y, f: p.f }])),
    });
  }

  opponentOf(id) { return this.players.find((p) => p.id !== id); }

  tick() {
    const now = this.clock();
    const dt = Math.min(0.05, Math.max(0, (now - this.lastTick) / 1000));
    this.lastTick = now;

    if (this.state === 'countdown' && now >= this.stateEndsAt) {
      this.state = 'fight';
      this.emitAll('round:go', { t: now });
    } else if (this.state === 'roundEnd' && now >= this.stateEndsAt) {
      this.beginRound();
    }

    if (this.state === 'fight' || this.state === 'roundEnd') this.simulate(now, dt);

    if (now >= this.nextSnapshotAt) {
      this.nextSnapshotAt = now + 1000 / NET.snapshotHz;
      this.sendSnapshots(now);
    }
  }

  simulate(now, dt) {
    for (const p of this.players) {
      if (!p.alive) continue;
      p.mana = Math.min(PLAYER.maxMana, p.mana + PLAYER.manaRegenPerSec * dt);
      for (const [id, b] of p.buffs) if (now >= b.exp) p.buffs.delete(id);
      if (p.shield && (now >= p.shield.exp || p.shield.hp <= 0)) p.shield = null;
      p.input.update(now);
    }
    this.barriers = this.barriers.filter((b) => now < b.exp);
    if (this.state !== 'fight') return;
    this.updateProjectiles(dt);
    this.updateAreas(now);
    for (const p of this.players) this.pushInputState(p);
  }

  // ───────────────────────── 클라이언트 입력 ─────────────────────────
  onMove(pid, mv) {
    const p = this.byId.get(pid);
    if (!p || !p.alive || this.state === 'idle' || this.state === 'matchEnd') return;
    const now = this.clock();
    const x = num(mv.x, p.x), y = num(mv.y, p.y);
    // 경과 시간은 최대 0.25초로 제한 — 한동안 신호를 안 보내다가 한 번에 멀리 옮기는 순간이동을 막습니다.
    const dt = Math.min(0.25, Math.max(0.004, (now - p.lastMvAt) / 1000));
    const dx = Math.abs(x - p.x), dy = Math.abs(y - p.y);
    // 속도 한계(+여유 60px)를 넘는 이동은 거부하고 서버 위치로 되돌립니다.
    if (dx > NET.maxSpeedX * dt + 60 || dy > NET.maxSpeedY * dt + 60) {
      this.emitTo(pid, 'correct', { x: p.x, y: p.y });
      p.lastMvAt = now;
      return;
    }
    p.lastMvAt = now;
    p.x = Math.min(WORLD.width - 10, Math.max(10, x));
    p.y = Math.min(WORLD.groundY + 40, Math.max(-400, y));
    p.vx = num(mv.vx); p.vy = num(mv.vy);
    p.f = mv.f < 0 ? -1 : 1;
    p.a = typeof mv.a === 'string' ? mv.a.slice(0, 16) : 'wiz-idle';
    p.d = !!mv.d;
  }

  onKey(pid, key, aim) {
    const p = this.byId.get(pid);
    if (!p || !p.alive || this.state !== 'fight') return;
    if (key !== 'G' && key !== 'H' && key !== 'J' && key !== 'K') return;
    const now = this.clock();
    if (now < p.lockUntil) return; // 입력 취소 후딜레이 중에는 키가 먹히지 않음
    for (const ev of p.input.press(key, now)) {
      if (ev.type === 'cancel') this.applyCancel(p, ev, now);
      else if (ev.type === 'cast') this.castSpell(p, ev.spell, aim, now);
    }
    this.pushInputState(p);
  }

  /** 지팡이 발광 상태 동기화 — 입력 버퍼가 바뀔 때만 상대에게 알림 */
  pushInputState(p) {
    const buf = p.input.buffer.join('');
    if (buf === p.lastBuf) return;
    p.lastBuf = buf;
    const other = this.opponentOf(p.id);
    if (other) this.emitTo(other.id, 'pin', { id: p.id, buf });
  }

  applyCancel(p, ev, now) {
    const strong = ev.buffer[0] === 'K';
    const n = ev.buffer.length;
    const perKey = strong ? CANCEL.strongManaPerKey : CANCEL.manaPerKey;
    const loss = Math.round(Math.min(p.mana, perKey * n));
    const lockMs = Math.round((CANCEL.lockBaseMs + CANCEL.lockPerKeyMs * n) * (strong ? CANCEL.strongLockMult : 1));
    p.mana = Math.max(0, p.mana - loss);
    p.lockUntil = now + lockMs;
    this.emitTo(p.id, 'cancel', { loss, lockMs, strong });
    const other = this.opponentOf(p.id);
    if (other) this.emitTo(other.id, 'pcancel', { id: p.id, lockMs });
  }

  // ───────────────────────── 마법 시전 ─────────────────────────
  sanitizeAim(p, aim) {
    const a = aim && typeof aim === 'object' ? aim : {};
    let dx = num(a.dx, p.f), dy = num(a.dy, 0);
    const len = Math.hypot(dx, dy);
    if (len < 1e-3) { dx = p.f; dy = 0; } else { dx /= len; dy /= len; }
    let ox = num(a.ox, NaN), oy = num(a.oy, NaN);
    const fallback = { x: p.x + p.f * STAFF_DEFAULT.x, y: p.y + STAFF_DEFAULT.y };
    if (!Number.isFinite(ox) || !Number.isFinite(oy) || Math.hypot(ox - p.x, oy - (p.y - 40)) > NET.aimOriginTolerance) {
      ox = fallback.x; oy = fallback.y;
    }
    return { origin: { x: ox, y: oy }, dir: { x: dx, y: dy }, angle: Math.atan2(dy, dx) };
  }

  damageMult(p) {
    let m = 1;
    for (const b of p.buffs.values()) if (b.stats && b.stats.damageMult) m *= b.stats.damageMult;
    return m;
  }

  isInvulnerable(p) {
    for (const b of p.buffs.values()) if (b.spell.kind === 'guard') return true;
    return false;
  }

  castSpell(p, spell, aimRaw, now) {
    const cdEnd = p.cd.get(spell.id) ?? 0;
    if (now < cdEnd) return this.emitTo(p.id, 'spell:fail', { reason: 'cooldown', spellId: spell.id, remaining: cdEnd - now });
    if (p.mana < spell.manaCost) {
      return this.emitTo(p.id, 'spell:fail', { reason: 'mana', spellId: spell.id, need: Math.ceil(spell.manaCost), have: Math.floor(p.mana) });
    }
    p.mana -= spell.manaCost;
    p.cd.set(spell.id, now + spell.cooldown * 1000);

    const aim = this.sanitizeAim(p, aimRaw);
    const mult = this.damageMult(p);
    const empowered = spell.category === 'attack' && mult > 1;
    const damage = spell.category === 'attack' ? Math.round(spell.damage * mult) : 0;
    const info = { owner: p.id, spellId: spell.id, t: now, aim, px: p.x, py: p.y, f: p.f, damage, empowered, cost: Math.round(spell.manaCost) };

    switch (spell.kind) {
      case 'projectile': {
        const proj = {
          id: ++this.projSeq, owner: p.id, spell,
          x: aim.origin.x, y: aim.origin.y, dirX: aim.dir.x, dirY: aim.dir.y,
          speed: spell.speed, range: spell.range, radius: spell.radius,
          damage, pierce: spell.pierce ?? 0, color: spell.color,
          traveled: 0, reflected: false, hitSet: new Set(), alive: true,
        };
        this.projectiles.push(proj);
        info.projId = proj.id;
        break;
      }
      case 'hitscan': this.castHitscan(p, spell, aim, damage); break;
      case 'area': info.target = this.castArea(p, spell, aim, damage, now); break;
      case 'shield':
        p.shield = { id: spell.id, hp: spell.absorb, max: spell.absorb, color: spell.color, exp: now + spell.duration * 1000 };
        p.buffs.set(spell.id, { spell, exp: now + spell.duration * 1000, stats: {} });
        break;
      case 'barrier':
        this.barriers = this.barriers.filter((b) => b.owner !== p.id);
        this.barriers.push({
          owner: p.id, spell, x: p.x + p.f * spell.distance, bottom: p.y + 4, w: spell.width, h: spell.height,
          exp: now + spell.duration * 1000, color: spell.color, reflectMult: spell.reflectMult ?? 1,
        });
        info.barrier = { x: p.x + p.f * spell.distance, bottom: p.y + 4 };
        break;
      case 'guard':
      case 'buff':
        p.buffs.set(spell.id, { spell, exp: now + spell.duration * 1000, stats: spell.buff || {} });
        break;
      default: break;
    }
    this.emitAll('cast', info);
  }

  hitRect(p) { return { x: p.x - PLAYER.hurtW / 2, y: p.y - PLAYER.hurtH, w: PLAYER.hurtW, h: PLAYER.hurtH }; }
  center(p) { return { x: p.x, y: p.y - PLAYER.hurtH / 2 }; }

  castHitscan(p, spell, aim, damage) {
    const a = aim.origin;
    let end = { x: a.x + aim.dir.x * spell.range, y: a.y + aim.dir.y * spell.range };
    if (end.y > WORLD.groundY && aim.dir.y > 0) {
      const k = (WORLD.groundY - a.y) / (end.y - a.y);
      end = { x: a.x + (end.x - a.x) * k, y: WORLD.groundY };
    }
    const foe = this.opponentOf(p.id);
    if (foe && foe.alive && segmentHitsRect(a.x, a.y, end.x, end.y, this.hitRect(foe), spell.width / 2) !== null) {
      this.damagePlayer(foe, damage, { by: p.id, spellId: spell.id, color: spell.color, point: this.center(foe), dirX: aim.dir.x });
    }
  }

  castArea(p, spell, aim, damage, now) {
    const o = aim.origin;
    let x = o.x + aim.dir.x * spell.range * 0.75;
    let y = o.y + aim.dir.y * spell.range * 0.75;
    const dx = x - o.x, dy = y - o.y, d = Math.hypot(dx, dy);
    if (d > spell.range) { x = o.x + (dx / d) * spell.range; y = o.y + (dy / d) * spell.range; }
    y = Math.min(y, WORLD.groundY - 6);
    this.areas.push({ owner: p.id, spell, x, y, damage, at: now + spell.duration * 1000 });
    return { x, y };
  }

  // ───────────────────────── 발사체 / 범위 ─────────────────────────
  updateProjectiles(dt) {
    for (const pr of this.projectiles) {
      if (!pr.alive) continue;
      const x0 = pr.x, y0 = pr.y;
      let step = pr.speed * dt, fizzle = false;
      if (pr.traveled + step >= pr.range) { step = pr.range - pr.traveled; fizzle = true; }
      const x1 = x0 + pr.dirX * step, y1 = y0 + pr.dirY * step;

      const hits = [];
      const foe = this.opponentOf(pr.owner);
      if (foe && foe.alive && !pr.hitSet.has(foe.id)) {
        const t = segmentHitsRect(x0, y0, x1, y1, this.hitRect(foe), pr.radius * 0.6);
        if (t !== null) hits.push({ t, type: 'target', obj: foe });
      }
      if (!pr.reflected) {
        for (const b of this.barriers) {
          if (b.owner === pr.owner) continue;
          const t = segmentHitsRect(x0, y0, x1, y1, { x: b.x - b.w / 2, y: b.bottom - b.h, w: b.w, h: b.h }, pr.radius * 0.5);
          if (t !== null) hits.push({ t, type: 'barrier', obj: b });
        }
      }
      for (const s of WORLD.solids) {
        const t = segmentHitsRect(x0, y0, x1, y1, s, pr.radius * 0.4);
        if (t !== null) hits.push({ t, type: 'world', obj: s });
      }
      hits.sort((a, b) => a.t - b.t);

      let stopped = false;
      for (const h of hits) {
        const hx = x0 + (x1 - x0) * h.t, hy = y0 + (y1 - y0) * h.t;
        if (h.type === 'target') {
          pr.hitSet.add(h.obj.id);
          this.damagePlayer(h.obj, pr.damage, {
            by: pr.owner, spellId: pr.spell.id, color: pr.color, reflected: pr.reflected, point: { x: hx, y: hy }, dirX: pr.dirX, projId: pr.id,
          });
          if (pr.pierce > 0) { pr.pierce -= 1; continue; }
          this.endProjectile(pr, hx, hy, 'hit');
          stopped = true; break;
        }
        if (h.type === 'barrier') {
          this.reflectProjectile(pr, h.obj, hx, hy);
          stopped = true; break;
        }
        this.endProjectile(pr, hx, hy, 'world');
        stopped = true; break;
      }
      if (stopped) continue;
      pr.x = x1; pr.y = y1; pr.traveled += step;
      if (fizzle) this.endProjectile(pr, pr.x, pr.y, 'range');
    }
    this.projectiles = this.projectiles.filter((p) => p.alive);
  }

  endProjectile(pr, x, y, why) {
    pr.alive = false; pr.x = x; pr.y = y;
    this.emitAll('proj:end', { id: pr.id, x, y, why });
  }

  reflectProjectile(pr, barrier, x, y) {
    pr.reflected = true;
    pr.owner = barrier.owner;               // 반사된 발사체는 장벽 주인의 것이 됨
    pr.dirX = -pr.dirX;
    pr.x = x + pr.dirX * (pr.radius + 4); pr.y = y;
    pr.damage = Math.round(pr.damage * barrier.reflectMult);
    pr.range = pr.traveled + 1400;
    pr.color = barrier.color;
    pr.hitSet.clear();
    this.emitAll('proj:reflect', { id: pr.id, x, y, dirX: pr.dirX, dirY: pr.dirY, color: barrier.color, barrierOwner: barrier.owner });
  }

  updateAreas(now) {
    const keep = [];
    for (const a of this.areas) {
      if (now < a.at) { keep.push(a); continue; }
      const foe = this.opponentOf(a.owner);
      if (!foe || !foe.alive) continue;
      const d = distToRect(a.x, a.y, this.hitRect(foe));
      if (d > a.spell.radius) continue;
      const factor = 1 - (1 - a.spell.falloff) * (d / a.spell.radius);
      this.damagePlayer(foe, a.damage * factor, { by: a.owner, spellId: a.spell.id, color: a.spell.color, point: this.center(foe) });
    }
    this.areas = keep;
  }

  // ───────────────────────── 피해 · 승패 ─────────────────────────
  damagePlayer(target, amount, info) {
    if (this.state !== 'fight' || !target.alive || amount <= 0) return 0;
    const base = { target: target.id, by: info.by, spellId: info.spellId, color: info.color, point: info.point, reflected: !!info.reflected, dirX: info.dirX ?? 1, projId: info.projId };
    if (this.isInvulnerable(target)) {
      this.emitAll('hit', { ...base, amount: 0, invuln: true, hp: Math.round(target.hp) });
      return 0;
    }
    let rest = amount, absorbed = 0, broke = false;
    if (target.shield && target.shield.hp > 0) {
      absorbed = Math.min(target.shield.hp, rest);
      target.shield.hp -= absorbed; rest -= absorbed;
      if (target.shield.hp <= 0) { broke = true; target.buffs.delete(target.shield.id); target.shield = null; }
    }
    if (rest > 0) target.hp = Math.max(0, target.hp - rest);
    this.emitAll('hit', {
      ...base, amount: Math.round(rest), absorbed: Math.round(absorbed),
      hp: Math.round(target.hp), shield: target.shield ? Math.round(target.shield.hp) : 0,
    });
    if (broke) this.emitAll('shield:break', { id: target.id });
    if (target.hp <= 0) this.onDown(target, info.by);
    return rest;
  }

  onDown(target, byId) {
    if (this.state !== 'fight') return;
    const now = this.clock();
    target.alive = false;
    target.buffs.clear(); target.shield = null; target.input.reset();
    const winner = this.opponentOf(target.id);
    this.scores[winner.id] += 1;
    this.emitAll('down', { id: target.id, by: byId });
    const matchOver = this.scores[winner.id] >= MATCH.roundsToWin;
    this.emitAll('round:end', { winner: winner.id, scores: this.scores, matchOver, round: this.round });
    if (matchOver) {
      this.state = 'matchEnd'; this.winner = winner.id;
      this.emitAll('match:end', { winner: winner.id, scores: this.scores });
    } else {
      this.state = 'roundEnd';
      this.stateEndsAt = now + MATCH.roundEndMs;
    }
  }

  /** 상대가 나가면 남은 플레이어의 몰수승 */
  forfeit(leaverId) {
    if (this.state === 'matchEnd' || this.state === 'idle') return;
    const winner = this.opponentOf(leaverId);
    this.state = 'matchEnd'; this.winner = winner.id;
    this.emitAll('match:end', { winner: winner.id, scores: this.scores, forfeit: true });
  }

  // ───────────────────────── 스냅샷 ─────────────────────────
  sendSnapshots(now) {
    const list = this.players.map((p) => ({
      id: p.id, x: Math.round(p.x * 10) / 10, y: Math.round(p.y * 10) / 10,
      vx: Math.round(p.vx), vy: Math.round(p.vy), f: p.f, a: p.a, d: p.d ? 1 : 0,
      ib: p.input.buffer.join(''), hp: Math.round(p.hp), al: p.alive ? 1 : 0,
      sh: p.shield ? Math.round(p.shield.hp) : 0,
    }));
    for (const p of this.players) {
      const cd = {};
      for (const [id, end] of p.cd) if (end > now) cd[id] = Math.round(end - now);
      this.emitTo(p.id, 'snap', {
        t: now, players: list,
        me: { hp: p.hp, mana: p.mana, cd, lock: Math.max(0, Math.round(p.lockUntil - now)), shield: p.shield ? p.shield.hp : 0 },
      });
    }
  }
}

module.exports = { Match };
