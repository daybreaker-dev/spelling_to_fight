/**
 * G/H/J/K 마법 입력 상태기계 — 싱글플레이 클라이언트의 SpellInput(Y) 클래스를 그대로 옮긴 것입니다.
 * 서버가 플레이어별로 하나씩 들고 있으며, 키 입력만으로 마법 발동 여부를 판정합니다.
 */
class SpellInput {
  constructor(spells, opts = {}) {
    this.spells = spells;
    this.timeoutMs = opts.timeoutMs ?? 2000;
    this.restartOnError = opts.restartOnError ?? false;
    this.cancelKey = opts.cancelKey ?? null;
    this.buffer = [];
    this.startedAt = 0;
  }
  get active() { return this.buffer.length > 0; }
  get candidates() {
    const e = this.buffer.join('');
    return this.spells.filter((t) => t.combo.startsWith(e));
  }
  reset() { this.buffer = []; this.startedAt = 0; }
  update(now) {
    if (this.active && now - this.startedAt >= this.timeoutMs) {
      const buffer = this.buffer.slice();
      this.reset();
      return [{ type: 'timeout', buffer }];
    }
    return [];
  }
  press(key, now) {
    const out = this.update(now);
    if (this.cancelKey && key === this.cancelKey && this.active) {
      const buffer = this.buffer.slice();
      this.reset();
      out.push({ type: 'cancel', key, buffer });
      return out;
    }
    const joined = this.buffer.join('') + key;
    const cands = this.spells.filter((s) => s.combo.startsWith(joined));
    if (cands.length === 0) {
      const buffer = this.buffer.slice();
      this.reset();
      out.push({ type: 'error', key, buffer });
      if (this.restartOnError) {
        const again = this.spells.filter((s) => s.combo.startsWith(key));
        if (again.length > 0) {
          this.buffer = [key];
          this.startedAt = now;
          out.push({ type: 'start', buffer: [key], candidates: again });
        }
      }
      return out;
    }
    if (!this.active) this.startedAt = now;
    this.buffer.push(key);
    const hit = cands.find((s) => s.combo === joined);
    if (hit) {
      this.reset();
      out.push({ type: 'cast', spell: hit, combo: joined });
    } else {
      out.push({ type: this.buffer.length === 1 ? 'start' : 'progress', buffer: this.buffer.slice(), candidates: cands });
    }
    return out;
  }
}

module.exports = { SpellInput };
