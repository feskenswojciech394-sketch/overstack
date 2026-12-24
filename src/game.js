/*
 * 一局游戏的全部逻辑：发牌、敌人、波次、方块攻击、技能、统计。
 * 不碰画面；画面需要的瞬时效果通过 events 队列取走。
 */
var Game = (() => {
  const BoardClass = typeof Board !== 'undefined' ? Board : require('./board.js');

  class Game {
    /**
     * settings: { bag, smash, stash, typeCount }
     * rng: 返回 [0,1) 的函数，测试时可换成固定序列
     */
    constructor(config, settings = {}, rng = Math.random) {
      this.cfg = config;
      this.settings = { ...config.defaults, ...settings };
      this.rng = rng;
      this.types = config.blocks.slice(0, this.settings.typeCount);
      this.typeById = Object.fromEntries(config.blocks.map((t) => [t.id, t]));
      this.board = new BoardClass({ ...config.grid, ...config.fall, onEvent: (e) => this._onBoardEvent(e) });

      this.nextId = 1;
      this.time = 0;
      this.phase = 'prep'; // prep | wave | gap | won | lost
      this.phaseTime = 0;
      this.wave = -1;
      this.toSpawn = [];
      this.baseHp = config.base.hp;
      this.enemies = [];
      this.shots = [];
      this.freezeLeft = 0;
      this.cooldowns = { move: 0, freeze: 0 };
      this.events = [];

      this.queue = [];
      this.pack = [];
      this.stashed = null;
      this.dealTimer = this._dealInterval();

      this.stats = {
        placed: 0,
        activated: 0,
        maxChain: 0,
        drought: { count: 0, type: null }, // 最久等了几块
        waves: [],                         // 每波结束时 { onField, total }
      };
      this.waiting = {}; // 种类 -> 已经等了几块
      for (let i = 0; i < config.queue.initial; i++) this._deal();
    }

    // ---------- 状态 ----------

    get over() { return this.phase === 'won' || this.phase === 'lost'; }
    get queueFull() { return this.queue.length >= this.cfg.queue.capacity; }

    activeCount() {
      let n = this.board.falling.filter((f) => f.block.active).length;
      this.board.forEach((b) => { if (b.active) n++; });
      return n;
    }

    /** 当前阶段还剩多少秒；进攻中没有倒计时则返回 null */
    countdown() {
      if (this.phase === 'prep') return Math.max(0, this.cfg.timing.prep - this.phaseTime);
      if (this.phase === 'gap') return Math.max(0, this.cfg.timing.waveGap - this.phaseTime);
      return null;
    }

    // ---------- 玩家操作（成功返回 true） ----------

    /** source 是队列里方块的 id，或 'stash' */
    place(source, col) {
      if (this.over || !this.board.canDrop(col)) return false;
      const fromStash = source === 'stash';
      const item = fromStash ? this.stashed : this.queue.find((q) => q.id === source);
      if (!item) return false;
      if (fromStash) this.stashed = null;
      else this.queue.splice(this.queue.indexOf(item), 1);
      const hp = this.cfg.blockHp.gray;
      this.board.drop(col, { id: item.id, type: item.type, active: false, hp, maxHp: hp, timer: 0 });
      this.stats.placed++;
      this.events.push({ type: 'place', col });
      return true;
    }

    stash(queueId) {
      const i = this.queue.findIndex((q) => q.id === queueId);
      if (this.over || !this.settings.stash || this.stashed || i < 0) return false;
      [this.stashed] = this.queue.splice(i, 1);
      return true;
    }

    move(blockId, col) {
      const from = this.board.find(blockId);
      if (this.over || this.cooldowns.move > 0 || !from || from.col === col || !this.board.canDrop(col)) return false;
      this.board.drop(col, this.board.remove(from.col, from.row));
      this.cooldowns.move = this.cfg.skills.move.cooldown;
      this.events.push({ type: 'move', col });
      return true;
    }

    freeze() {
      if (this.over || this.cooldowns.freeze > 0 || !this.enemies.length) return false;
      this.freezeLeft = this.cfg.skills.freeze.duration;
      this.cooldowns.freeze = this.cfg.skills.freeze.cooldown;
      this.events.push({ type: 'freeze' });
      return true;
    }

    // ---------- 主循环 ----------

    update(dt) {
      if (this.over) return;
      this.time += dt;
      this.phaseTime += dt;
      for (const k in this.cooldowns) this.cooldowns[k] = Math.max(0, this.cooldowns[k] - dt);
      this._updateQueue(dt);
      this.board.update(dt);
      if (this.freezeLeft > 0) this.freezeLeft = Math.max(0, this.freezeLeft - dt);
      else this._updateEnemies(dt);
      this._updateBlocks(dt);
      this._updateShots(dt);
      this.enemies = this.enemies.filter((e) => !e.dead);
      if (this.baseHp <= 0) this._finish('lost');
      else this._updatePhase(dt);
    }

    // ---------- 发牌 ----------

    _dealInterval() {
      const q = this.cfg.queue;
      return this.phase === 'prep' ? q.prepInterval : q.battleInterval;
    }

    _updateQueue(dt) {
      if (this.queueFull) return;
      this.dealTimer -= dt;
      if (this.dealTimer > 0) return;
      this._deal();
      this.dealTimer += this._dealInterval();
    }

    _nextType() {
      if (!this.settings.bag) return this.types[Math.floor(this.rng() * this.types.length)].id;
      if (!this.pack.length) {
        this.pack = this.types.map((t) => t.id);
        for (let i = this.pack.length - 1; i > 0; i--) {
          const j = Math.floor(this.rng() * (i + 1));
          [this.pack[i], this.pack[j]] = [this.pack[j], this.pack[i]];
        }
      }
      return this.pack.pop();
    }

    _deal() {
      const type = this._nextType();
      this._trackDrought(type);
      this.queue.push({ id: this.nextId++, type });
    }

    /** 「想凑的种类」= 场上再落一块就能合成，而手里（队列、暂存格）没有的种类 */
    wantedTypes() {
      const inHand = new Set(this.queue.map((q) => q.type));
      if (this.stashed) inHand.add(this.stashed.type);
      return this.types.map((t) => t.id).filter((id) => {
        if (inHand.has(id)) return false;
        for (let col = 0; col < this.board.cols; col++) {
          const p = this.board.preview(col, id);
          if (p && p.merge) return true;
        }
        return false;
      });
    }

    _trackDrought(dealt) {
      const wanted = this.wantedTypes();
      for (const { id } of this.types) {
        if (id === dealt || !wanted.includes(id)) { this.waiting[id] = 0; continue; }
        this.waiting[id] = (this.waiting[id] || 0) + 1;
        if (this.waiting[id] > this.stats.drought.count) this.stats.drought = { count: this.waiting[id], type: id };
      }
    }

    // ---------- 波次 ----------

    _setPhase(phase) {
      this.phase = phase;
      this.phaseTime = 0;
    }

    _updatePhase() {
      const { timing, waves } = this.cfg;
      if (this.phase === 'prep') {
        if (this.phaseTime >= timing.prep) this._startWave();
      } else if (this.phase === 'gap') {
        if (this.phaseTime >= timing.waveGap) this._startWave();
      } else if (this.phase === 'wave') {
        // 冰冻时出怪也暂停
        if (this.freezeLeft > 0) this.phaseTime = this.lastSpawnClock;
        this.lastSpawnClock = this.phaseTime;
        while (this.toSpawn.length && this.toSpawn[0].at <= this.phaseTime) this._spawn(this.toSpawn.shift());
        const last = this.wave === waves.length - 1;
        const cleared = !this.toSpawn.length && !this.enemies.length;
        if (cleared || (!last && this.phaseTime >= timing.waveMax)) this._endWave(last);
      }
    }

    _startWave() {
      this.wave++;
      this._setPhase('wave');
      this.lastSpawnClock = 0;
      const w = this.cfg.waves[this.wave];
      const spread = (kind, n) => Array.from({ length: n }, (_, i) => ({ kind, at: ((i + this.rng() * 0.8) / n) * w.duration }));
      this.toSpawn = [...spread('ground', w.ground), ...spread('jelly', w.jelly)].sort((a, b) => a.at - b.at);
      this.events.push({ type: 'wave', wave: this.wave });
    }

    _endWave(last) {
      this.stats.waves.push({ onField: this.activeCount(), total: this.stats.activated });
      if (last) this._finish('won');
      else this._setPhase('gap');
    }

    _finish(result) {
      this._setPhase(result);
      this.events.push({ type: result });
    }

    // ---------- 敌人 ----------

    _spawn({ kind }) {
      const c = this.cfg.enemies[kind];
      const hp = Math.round(c.hp * this.cfg.waves[this.wave].hpMul);
      const row = kind === 'jelly' ? c.rows[Math.floor(this.rng() * c.rows.length)] : 0;
      this.enemies.push({
        id: this.nextId++, kind, row, hp, maxHp: hp,
        x: this.board.cols + 0.7,
        y: kind === 'jelly' ? row + 0.5 : c.radius,
        radius: c.radius,
        biteTimer: 0, biting: false, hurt: 0, seed: this.rng(),
      });
    }

    _enrage() {
      const over = this.phaseTime - this.cfg.timing.waveMax;
      const last = this.phase === 'wave' && this.wave === this.cfg.waves.length - 1;
      return last && over > 0 ? 1 + over * this.cfg.timing.enrageRate : 1;
    }

    _updateEnemies(dt) {
      for (const e of this.enemies) {
        if (e.dead) continue;
        e.hurt = Math.max(0, e.hurt - dt);
        const c = this.cfg.enemies[e.kind];
        // 身体所在格（方块可能砸在头上）和前沿所在格
        const cells = [Math.floor(e.x), Math.floor(e.x - e.radius)];
        if (e.kind === 'jelly') {
          const col = cells.find((cc) => this.board.get(cc, e.row));
          if (col !== undefined) { this._jellyBlast(e, col); continue; }
          e.x -= c.speed * dt;
        } else {
          const col = cells.find((cc) => this.board.isBlocked(cc));
          e.biting = col !== undefined;
          if (e.biting) {
            this._bite(e, col, c, dt);
          } else {
            e.biteTimer = 0;
            e.x -= c.speed * dt;
          }
        }
        if (e.x - e.radius <= 0) {
          e.dead = true;
          this.baseHp = Math.max(0, this.baseHp - c.baseDamage);
          this.events.push({ type: 'baseHit', y: e.y });
        }
      }
    }

    _bite(e, col, c, dt) {
      e.biteTimer += dt;
      if (e.biteTimer < c.biteInterval) return;
      e.biteTimer -= c.biteInterval;
      this._damageBlock(col, 0, c.biteDamage * this._enrage());
    }

    _jellyBlast(e, col) {
      e.dead = true;
      this.events.push({ type: 'blast', x: e.x, y: e.y });
      this._damageBlock(col, e.row, this.cfg.enemies.jelly.blastDamage * this._enrage());
    }

    _damageBlock(col, row, amount) {
      const b = this.board.get(col, row);
      if (!b) return;
      b.hp -= amount;
      b.hurt = 0.15;
      if (b.hp > 0) return;
      this.board.remove(col, row);
      this.events.push({ type: 'blockBreak', col, row, block: b });
    }

    _damageEnemy(e, amount) {
      if (e.dead) return;
      e.hp -= amount;
      e.hurt = 0.12;
      if (e.hp > 0) return;
      e.dead = true;
      this.events.push({ type: 'kill', x: e.x, y: e.y, kind: e.kind });
    }

    // ---------- 方块攻击 ----------

    _nearest(x, y, range, airOnly) {
      let best = null;
      let bestD = range;
      for (const e of this.enemies) {
        if (e.dead || (airOnly && e.kind !== 'jelly') || e.x > this.board.cols + 0.3) continue;
        const d = Math.hypot(e.x - x, e.y - y);
        if (d <= bestD) { best = e; bestD = d; }
      }
      return best;
    }

    _updateBlocks(dt) {
      this.board.forEach((b, col, row) => {
        if (b.hurt > 0) b.hurt -= dt;
        if (!b.active) return;
        b.timer = Math.max(0, b.timer - dt);
        if (b.timer > 0) return;
        const t = this.typeById[b.type];
        if (this._act(t, col, row)) b.timer = t.cooldown;
      });
    }

    /** 执行一次攻击或修复；没有目标返回 false，不进入冷却 */
    _act(t, col, row) {
      const x = col + 0.5;
      const y = row + 0.5;
      if (t.attack === 'heal') {
        let healed = false;
        for (let c = col - t.range; c <= col + t.range; c++) {
          for (let r = row - t.range; r <= row + t.range; r++) {
            const b = this.board.get(c, r);
            if (!b || (c === col && r === row) || b.hp >= b.maxHp) continue;
            b.hp = Math.min(b.maxHp, b.hp + t.amount);
            healed = true;
          }
        }
        if (healed) this.events.push({ type: 'heal', x, y, color: t.color, range: t.range });
        return healed;
      }
      const target = this._nearest(x, y, t.range, t.attack === 'missile');
      if (!target) return false;
      if (t.attack === 'laser') {
        this._damageEnemy(target, t.damage);
        this.events.push({ type: 'laser', x, y, tx: target.x, ty: target.y, color: t.color });
      } else if (t.attack === 'pulse') {
        for (const e of this.enemies) if (Math.hypot(e.x - x, e.y - y) <= t.range) this._damageEnemy(e, t.damage);
        this.events.push({ type: 'pulse', x, y, color: t.color, range: t.range });
      } else {
        this.shots.push({ x, y, target, damage: t.damage, speed: t.speed, color: t.color, airOnly: t.attack === 'missile', dx: 0, dy: 1 });
        this.events.push({ type: 'shoot' });
      }
      return true;
    }

    _updateShots(dt) {
      for (const s of this.shots) {
        if (s.target.dead) s.target = this._nearest(s.x, s.y, 6, s.airOnly);
        if (!s.target) { s.done = true; continue; }
        const dx = s.target.x - s.x;
        const dy = s.target.y - s.y;
        const d = Math.hypot(dx, dy);
        const step = s.speed * dt;
        if (d <= step + 0.15) {
          this._damageEnemy(s.target, s.damage);
          this.events.push({ type: 'hit', x: s.target.x, y: s.target.y, color: s.color });
          s.done = true;
        } else {
          s.dx = dx / d;
          s.dy = dy / d;
          s.x += s.dx * step;
          s.y += s.dy * step;
        }
      }
      this.shots = this.shots.filter((s) => !s.done);
    }

    // ---------- 棋盘事件 ----------

    _onBoardEvent(e) {
      if (e.type === 'merge') {
        e.block.maxHp = this.cfg.blockHp.active;
        e.block.hp = e.block.maxHp;
        e.block.timer = 0;
        this.stats.activated++;
        this.stats.maxChain = Math.max(this.stats.maxChain, e.chain);
        this.events.push({ ...e, color: this.typeById[e.block.type].color });
      } else if (e.type === 'land') {
        this.events.push({ type: 'land', col: e.col, row: e.row });
        if (this.settings.smash) this._smash(e);
      }
    }

    _smash({ col, row }) {
      for (const e of this.enemies) {
        const overlap = Math.abs(e.x - (col + 0.5)) < 0.5 + e.radius && Math.abs(e.y - (row + 0.5)) < 0.5 + e.radius;
        if (!overlap || e.dead) continue;
        this._damageEnemy(e, this.cfg.smash.damage);
        this.events.push({ type: 'hit', x: e.x, y: e.y, color: '#ffffff' });
      }
    }
  }

  return Game;
})();
if (typeof module !== 'undefined') module.exports = Game;
