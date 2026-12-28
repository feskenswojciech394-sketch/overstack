/*
 * 一局游戏的全部逻辑：发牌、敌人、波次、方块攻击、技能、统计。
 * 不碰画面；画面需要的瞬时效果通过 events 队列取走。
 */
var Game = (() => {
  const BoardClass = typeof Board !== 'undefined' ? Board : require('./board.js');

  class Game {
    /**
     * settings: { bag, smash, stash, easy, loadout: [模块 id], stage: 第几关, cleared: 已通几关（决定技能，不填按 stage 算）, upgrades: { 模块 id: 强化几次 },
     *             retries: 这一关已经连输几次（简单模式的失败支援用） }
     * rng: 返回 [0,1) 的函数，测试时可换成固定序列
     */
    constructor(config, settings = {}, rng = Math.random) {
      this.cfg = config;
      this.settings = { ...config.defaults, loadout: config.loadout.initial, stage: 0, upgrades: {}, ...settings };
      this.stage = config.stages[this.settings.stage];
      this.ease = Game.ease(config, this.settings); // 失败支援：敌人血量和伤害打几折
      this.waves = this.stage.waves;
      this.rng = rng;
      this.types = config.blocks.filter((t) => !t.special && this.settings.loadout.includes(t.id));
      this.typeById = Object.fromEntries(config.blocks.map((t) => [t.id, t]));
      this.board = new BoardClass({ ...config.grid, ...config.fall, onEvent: (e) => this._onBoardEvent(e) });

      this.levelStats = {};
      this.nextId = 1;
      this.time = 0;
      this.phase = 'prep'; // prep | wave | gap | won | lost
      this.phaseTime = 0;
      this.wave = -1;
      this.toSpawn = [];
      this.baseHp = config.base.hp;
      this.baseMend = 0;  // 维修块给基地补的零头，攒够 1 点才加血
      this.enemies = [];
      this.shots = [];
      this.foeShots = []; // 敌人吐的酸、投的弹
      this.mines = [];    // 布在墙外的雷
      this.beams = [];    // 正照着的激光，每步重算，给画面用
      this.drones = [];   // 放出去的无人机
      this.newborn = [];  // 这一步分裂出来的，下一步才参战
      this.freezeLeft = 0;
      this.lastStandUsed = false;
      this.cooldowns = { move: 0, freeze: 0, bomb: 0, ray: 0 };
      this.openSkills = Game.skills(config, this.settings.cleared ?? this.settings.stage);
      this.bombs = [];    // 正在往下落的炸弹
      this.rayNow = null; // 正照着的轨道射线
      this.barriers = config.skills.barrier.initial; // 手上攒着的路障
      this.barrierTimer = config.skills.barrier.cooldown;
      this.events = [];

      this.queue = [];
      this.pack = [];
      this.stashed = null;
      this.dealTimer = this._dealInterval();

      this.stats = {
        placed: 0,
        activated: 0,                      // 未激活的合成次数
        upgraded: 0,                       // 激活后继续升级的次数
        intercepted: 0,                    // 拦下的敌弹
        merges: {},                        // 每一档各合成了几次：{ 3: n, 4: n, 5: n }
        maxLevel: 0,
        kills: 0,                          // 打死的敌人
        lost: 0,                           // 被打掉的模块，路障不算
        lastStandAt: null,                 // 最后防线在第几秒触发
        maxChain: 0,
        drought: { count: 0, type: null }, // 最久等了几块
        waves: [],                         // 每波结束时 { onField, total }
      };
      this.waiting = {}; // 种类 -> 已经等了几块
      for (let i = 0; i < config.queue.initial; i++) this._deal();
    }

    /** 同一关连输几次后，敌人血量和伤害的倍率；只在简单模式里有 */
    static ease(config, { easy, retries = 0 }) {
      const { step, max } = config.easy.retry;
      return easy ? 1 - step * Math.min(max, Math.max(0, Math.floor(retries) || 0)) : 1;
    }

    /** 通了 cleared 关之后能用的模块 */
    static modules(config, cleared) {
      return config.stages.slice(0, cleared + 1).flatMap((s) => s.gives);
    }

    /** 通了 cleared 关之后能用的技能。挪动、冰冻、路障一直都有，不在里面 */
    static skills(config, cleared) {
      return config.stages.slice(0, cleared + 1).flatMap((s) => s.skill || []);
    }

    // ---------- 状态 ----------

    get over() { return this.phase === 'won' || this.phase === 'lost'; }
    /** 守住后得几颗星，没守住是 0 */
    get stars() {
      const { hp } = this.cfg.stars;
      if (this.phase !== 'won') return 0;
      return 1 + (this.baseHp >= this.cfg.base.hp * hp) + (this.stats.lost <= this.lostCap);
    }
    /** 这一关最多丢几块还能拿第三颗星 */
    get lostCap() { return this.cfg.stars.lost + (this.cfg.stars.lostStep || 0) * this.settings.stage; }
    get nextWave() { return this.waves[this.wave + 1] || null; }
    /** 场上活着的巢主 */
    get boss() { return this.enemies.find((e) => e.boss && !e.dead) || null; }
    skillOpen(name) { return !['bomb', 'ray'].includes(name) || this.openSkills.includes(name); }
    get queueFull() { return this.queue.length >= this.cfg.queue.capacity; }

    activeCount() {
      return this._blocks().filter((b) => b.level > 0 && !this.typeById[b.type].special).length;
    }

    /** 场上有没有能打伤敌人的方块 */
    hasAttackers() {
      return this._blocks().some((b) => b.level > 0 && this._isAttack(b.type));
    }

    _isAttack(type) { return !['heal', 'wall', 'emp'].includes(this.typeById[type].attack); }

    _blocks() {
      return [...this.board.stacks.flat(), ...this.board.falling.map((f) => f.block)];
    }

    /** 当前阶段还剩多少秒；进攻中没有倒计时则返回 null */
    countdown() {
      if (this.phase === 'prep') return Math.max(0, this.cfg.timing.prep - this.phaseTime);
      if (this.phase === 'gap') return Math.max(0, this.cfg.timing.waveGap - this.phaseTime);
      return null;
    }

    // ---------- 玩家操作（成功返回 true） ----------

    /** source 是队列里方块的 id，或 'stash'、'barrier' */
    place(source, col) {
      if (this.over || !this.board.canDrop(col)) return false;
      if (source === 'barrier') {
        if (!this.barriers) return false;
        this.barriers--;
        this._drop(col, { id: this.nextId++, type: 'barrier' });
        return true;
      }
      const fromStash = source === 'stash';
      const item = fromStash ? this.stashed : this.queue.find((q) => q.id === source);
      if (!item) return false;
      if (fromStash) this.stashed = null;
      else this.queue.splice(this.queue.indexOf(item), 1);
      this._drop(col, item);
      return true;
    }

    _drop(col, { id, type }) {
      const level = this.typeById[type].startLevel || 0;
      const hp = this._maxHp(type, level);
      this.board.drop(col, { id, type, level, hp, maxHp: hp, shield: 0, timer: 0 });
      this.stats.placed++;
      this.events.push({ type: 'place', col });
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
      for (const e of this.enemies) this._interrupt(e, false);
      this.events.push({ type: 'freeze' });
      return true;
    }

    _canCast(name) { return !this.over && this.skillOpen(name) && !(this.cooldowns[name] > 0) && this.enemies.length > 0; }

    /** 技能伤害跟着敌人的血量涨，后期不至于没用 */
    _skillPower() { return Math.max(1, (this.waves[this.wave]?.hpMul || 1) / 2); }

    /** 点哪炸哪，落下来要一小会儿。不伤自己的方块 */
    bomb(x, y) {
      if (!this._canCast('bomb')) return false;
      const { cooldown, fall } = this.cfg.skills.bomb;
      this.cooldowns.bomb = cooldown;
      this.bombs.push({ x, y, left: fall });
      this.events.push({ type: 'bombDrop', x, y, time: fall });
      return true;
    }

    /** 从天上照一整列，只伤敌人 */
    ray(x) {
      if (!this._canCast('ray')) return false;
      const { cooldown, time, width } = this.cfg.skills.ray;
      this.cooldowns.ray = cooldown;
      this.rayNow = { x, left: time, time, width };
      this.events.push({ type: 'ray', x, time, width });
      return true;
    }

    /** 提前开下一波，省下的时间换成方块 */
    callWave() {
      const left = this.countdown();
      if (left === null || this.over) return false;
      let bonus = 0;
      while (bonus < Math.floor(left / (this.cfg.timing.callBonus || 10)) && !this.queueFull) { this._deal(); bonus++; }
      this.events.push({ type: 'callWave', bonus });
      this._startWave();
      return true;
    }

    // ---------- 主循环 ----------

    update(dt) {
      if (this.over) return;
      this.time += dt;
      this.phaseTime += dt;
      for (const k in this.cooldowns) this.cooldowns[k] = Math.max(0, this.cooldowns[k] - dt);
      this._updateQueue(dt);
      this._updateBarriers(dt);
      this.board.update(dt);
      if (this.freezeLeft > 0) this.freezeLeft = Math.max(0, this.freezeLeft - dt);
      else this._updateEnemies(dt);
      this._updateBlocks(dt);
      this._updateShots(dt);
      this._updateMines(dt);
      this._updateDrones(dt);
      this._updateFoeShots(dt);
      this._updateSkills(dt);
      this.enemies = this.enemies.filter((e) => !e.dead).concat(this.newborn);
      this.newborn = [];
      if (this.baseHp <= 0) this._finish('lost');
      else this._updatePhase(dt);
    }

    _maxHp(type, level) {
      return Math.round(this.typeById[type].hp * this.cfg.levels[level].hp * this._boost(type));
    }

    /** 强化带来的倍率。次数来自存档，坏值当 0，超过上限按上限 */
    _boost(type) {
      const { max, step } = this.cfg.upgrade;
      return 1 + Math.min(max, Math.max(0, Math.floor(this.settings.upgrades?.[type]) || 0)) * step;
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

    _updateBarriers(dt) {
      const { cooldown, max } = this.cfg.skills.barrier;
      if (this.barriers >= max) return;
      this.barrierTimer -= dt;
      if (this.barrierTimer > 0) return;
      this.barriers++;
      this.barrierTimer = cooldown;
    }

    /** 保底：等得最久的「想凑的种类」如果等够了，下一块就发它 */
    _pityType() {
      const { pityWait, pityWaitNoAttack } = this.cfg.queue;
      const isAttack = (id) => this._isAttack(id);
      const desperate = this.phase !== 'prep' && !this.hasAttackers();
      const due = this.wantedTypes().filter((id) => (this.waiting[id] || 0) >= (desperate && isAttack(id) ? pityWaitNoAttack : pityWait));
      due.sort((a, b) => (desperate ? isAttack(b) - isAttack(a) : 0) || this.waiting[b] - this.waiting[a]);
      return due[0] || null;
    }

    _nextType() {
      const pity = this._pityType();
      if (pity) {
        const i = this.pack.indexOf(pity); // 抽牌模式下算作从包里提前抽出
        if (i >= 0) this.pack.splice(i, 1);
        return pity;
      }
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
      const { cfg: { timing }, waves } = this;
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
      const w = this.waves[this.wave];
      // 每一股占用自己那段时间的前 60%，后 40% 是喘息
      const slot = w.duration / w.bursts;
      const spread = (kind, n) => Array.from({ length: n }, (_, i) => {
        const t = ((i + this.rng() * 0.8) / n) * w.bursts;
        const burst = Math.floor(t);
        return { kind, at: (burst + (t - burst) * 0.6) * slot };
      });
      this.toSpawn = Object.entries(w.enemies).flatMap(([kind, n]) => spread(kind, n)).sort((a, b) => a.at - b.at);
      const earlier = [...this.cfg.stages.slice(0, this.settings.stage).flatMap((s) => s.waves), ...this.waves.slice(0, this.wave)];
      const kinds = (p) => Object.keys(p.enemies).map((k) => k.replace('+', '')); // 强化型和普通型算同一种
      const seen = new Set(earlier.flatMap(kinds));
      this.events.push({ type: 'wave', wave: this.wave, name: w.name, fresh: [...new Set(kinds(w))].filter((k) => !seen.has(k)) });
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
      const e = this._makeEnemy(kind, this.board.cols + 0.7);
      this.enemies.push(e);
      if (e.boss) this.events.push({ type: 'boss', x: e.x, y: e.y });
    }

    /** name 是敌人 id，后面带 + 的是强化型 */
    _makeEnemy(name, x) {
      const elite = name.endsWith('+');
      const kind = elite ? name.slice(0, -1) : name;
      const c = this.cfg.enemies[kind];
      const up = elite ? this.cfg.elite : { hp: 1, shield: 0, damage: 1, scale: 1, baseDamage: 1 };
      const hp = Math.round(c.hp * up.hp * this.waves[this.wave].hpMul * this.ease);
      const shield = Math.round(hp * ((c.shield || 0) + up.shield));
      const row = c.fly ? c.rows[Math.floor(this.rng() * c.rows.length)] : 0;
      const radius = c.radius * up.scale;
      const slow = c.missile || c.rays || c.volley;
      return {
        id: this.nextId++, kind, elite, boss: !!c.boss, row, hp, maxHp: hp, x,
        y: c.fly ? row + 0.5 : radius,
        home: row + 0.5, bob: this.rng(), // 飞行怪绕着哪个高度起伏；起伏到哪了，0–1
        radius,
        power: up.damage, toll: c.baseDamage * up.baseDamage, // 伤害倍率；闯进基地扣多少血
        // 要蓄力的，走到位后很快就打第一下
        timer: slow ? Math.max(0, slow.interval - slow.windup - 0.5) : 0,
        fired: 0, biting: false, hurt: 0, seed: this.rng(),
        shield, maxShield: shield, // 护膜
        stun: 0, immune: 0, expose: 0, // 瘫痪还剩几秒；几秒内不会再被瘫痪；瘫痪时多受几成伤害
        aura: 0, mend: 0,
        charge: 0, aims: [], // 蓄力进度 0–1；蓄力时锁定的落点，给画面画预瞄
        prey: null,     // 盯上的方块 id（俯冲、叮吸用）
        diving: false, latched: null,
        rays: [], lit: [], rayLeft: 0, // 光束这一刻照着的点；照着的方块 id；还照几秒
        marks: [], hits: 0,            // 蓄力时锁定的方块 id，连打时轮流打；这一轮还剩几下
      };
    }

    /** 打断蓄力、光束和连打。letGo：连俯冲、叮吸也松开（冰冻只是停住，不松） */
    _interrupt(e, letGo = true) {
      const { missile, rays, volley } = this.cfg.enemies[e.kind];
      const slow = missile || rays || volley;
      // 出手慢的只打断这一次，攒的时间不清零，不然几个电磁轮流电能把它锁到天荒地老
      e.timer = slow ? Math.min(e.timer, slow.interval - slow.windup - 0.5) : 0;
      e.charge = e.rayLeft = e.hits = 0;
      e.rays = [];
      e.aims = [];
      e.marks = [];
      e.biting = false;
      if (!letGo) return;
      e.prey = e.latched = null;
      e.diving = false;
    }

    /** 敌人伤害的总倍率：失败支援，加上最后一波拖太久后的加码 */
    _enrage() {
      const over = this.phaseTime - this.cfg.timing.enrageAfter;
      const last = this.phase === 'wave' && this.wave === this.waves.length - 1;
      return this.ease * (last && over > 0 ? 1 + over * this.cfg.timing.enrageRate : 1);
    }

    _updateEnemies(dt) {
      const walls = []; // walls[x]：站在第 x 列往左看，第一堵墙在哪列；没有是 -1
      for (let col = 0; col < this.board.cols; col++) walls[col] = this.board.isBlocked(col) ? col : col ? walls[col - 1] : -1;
      for (const e of this.enemies) {
        if (e.dead) continue;
        e.hurt = Math.max(0, e.hurt - dt);
        e.immune = Math.max(0, e.immune - dt);
        if (e.stun > 0) { e.stun = Math.max(0, e.stun - dt); continue; }
        const c = this.cfg.enemies[e.kind];
        if (c.aura) this._shieldOthers(e, c.aura, dt);
        if (c.mend) this._mendOthers(e, c.mend, dt);
        if (c.fly) this._fly(e, c, dt);
        else this._walk(e, c, walls[Math.max(0, Math.min(this.board.cols - 1, Math.floor(e.x)))], dt);
        if (!e.dead && !e.latched && e.x - e.radius <= 0) {
          e.dead = true;
          this.baseHp = Math.max(0, this.baseHp - e.toll);
          this.events.push({ type: 'baseHit', y: e.y, toll: e.toll });
          if (this._lastStand()) return;
        }
      }
    }

    // ---------- 空中的 ----------

    _fly(e, c, dt) {
      if (c.drain && this._leech(e, c, dt)) return;
      if (e.diving) { this._plunge(e, c, dt); return; }
      const pace = c.bob ? this._bob(e, c.bob, dt) : 1;
      if (c.blast) {
        // 身体所在格（方块可能砸在头上）和前沿所在格
        const cells = [Math.floor(e.x), Math.floor(e.x - e.radius)];
        if (cells.some((col) => this.board.get(col, e.row))) { this._blast(e, c); return; }
      }
      if (c.dive && this._aimDive(e, c.dive, dt)) return;
      if (c.missile && this._siege(e, c.missile, dt)) return;
      e.x -= c.speed * pace * dt;
      if (c.shot) this._shoot(e, c.shot, Math.floor(e.x), dt);
    }

    /** 上下起伏：上去快、下来慢。返回这一刻的前进速度倍率，一个来回平均是 1 */
    _bob(e, { height, period, rise, surge }, dt) {
      e.bob = (e.bob + dt / period) % 1;
      const up = e.bob < rise;
      const k = up ? e.bob / rise : (e.bob - rise) / (1 - rise);
      const ease = k * k * (3 - 2 * k);
      const y = e.home + height * ((up ? ease : 1 - ease) * 2 - 1);
      e.y += Math.max(-1.5 * dt, Math.min(1.5 * dt, y - e.y)); // 俯冲、叮吸被打断后慢慢飞回原来的高度
      e.row = Math.min(this.board.rows - 1, Math.max(0, Math.floor(e.y)));
      return 1 - surge + (up ? (surge * 2 * Math.sin(Math.PI * k) ** 2) / rise : 0);
    }

    /** 离 (x,y) 不超过 r 格的已落定方块，由近到远；d 量到方块边缘 */
    _near(x, y, r) {
      const found = [];
      const last = Math.min(this.board.cols - 1, Math.floor(x + r));
      for (let col = Math.max(0, Math.floor(x - r)); col <= last; col++) {
        const dx = Math.max(col - x, 0, x - col - 1);
        this.board.stacks[col].forEach((b, row) => {
          const d = Math.hypot(dx, Math.max(row - y, 0, y - row - 1));
          if (d <= r) found.push({ b, col, row, d });
        });
      }
      return found.sort((p, q) => p.d - q.d);
    }

    /** 从列表里随便挑 n 个不同的 */
    _pick(list, n) {
      const rest = [...list];
      return Array.from({ length: Math.min(n, rest.length) }, () => rest.splice(Math.floor(this.rng() * rest.length), 1)[0]);
    }

    /** 有方块进到俯冲距离就停下，锁住最近的蓄力，蓄满冲过去。返回 true 表示这一步不往前飞 */
    _aimDive(e, dive, dt) {
      let at = this._preyAt(e, dive.range);
      if (!at) [at] = this._near(e.x, e.y, dive.range);
      if (!at) { e.charge = e.timer = 0; e.prey = null; e.aims = []; return false; }
      e.prey = (at.b || at.block).id;
      e.timer += dt;
      if (e.timer < dive.delay) {
        e.charge = e.timer / dive.delay;
        e.aims = [this._middleOf(at)];
        return true;
      }
      Object.assign(e, { charge: 0, timer: 0, aims: [], diving: true });
      this.events.push({ type: 'dive', x: e.x, y: e.y, kind: e.kind });
      return true;
    }

    /** 盯上的方块现在在哪；没了或者被挪远了就不追 */
    _preyAt(e, range) {
      const at = e.prey && this.board.find(e.prey);
      return at && Math.hypot(at.col + 0.5 - e.x, at.row + 0.5 - e.y) <= range + 1.5 ? at : null;
    }

    _middleOf({ col, row }) { return { x: col + 0.5, y: row + 0.5 }; }

    /** 俯冲：朝盯上的方块直飞，碰到方块就炸；目标没了就换最近的，附近都没了就飞回去 */
    _plunge(e, c, dt) {
      let at = this._preyAt(e, c.dive.range);
      if (!at) {
        [at] = this._near(e.x, e.y, c.dive.range);
        if (!at) { e.diving = false; e.prey = null; return; }
        e.prey = at.b.id;
      }
      this._toward(e, at.col + 0.5, at.row + 0.5, c.dive.speed * dt);
      if (this._near(e.x, e.y, e.radius * 0.6).length) this._blast(e, c);
    }

    /** 往一个点挪一步，到了返回 true */
    _toward(e, x, y, step) {
      const d = Math.hypot(x - e.x, y - e.y);
      const k = d > step ? step / d : 1;
      e.x += (x - e.x) * k;
      e.y += (y - e.y) * k;
      e.row = Math.min(this.board.rows - 1, Math.max(0, Math.floor(e.y)));
      return d <= step;
    }

    /** 贴在方块露出来的哪一面：右、上、左；都被围住返回 null */
    _perch({ col, row }, r) {
      const free = (c, y) => !this.board.get(c, y);
      if (free(col + 1, row)) return { x: col + 1 + r * 0.5, y: row + 0.5 };
      if (free(col, row + 1)) return { x: col + 0.5, y: row + 1 + r * 0.5 };
      if (col > 0 && free(col - 1, row)) return { x: col - r * 0.5, y: row + 0.5 };
      return null;
    }

    /** 叮吸：先挑没被叮的模块，飞过去贴住再吸。返回 true 表示有目标，不走普通飞行 */
    _leech(e, c, dt) {
      const { range, dps, heal } = c.drain;
      const tick = 0.4;
      let at = this._preyAt(e, range);
      if (!at) {
        e.latched = null;
        const taken = new Set(this.enemies.filter((o) => o !== e && !o.dead).map((o) => o.prey));
        const free = (o) => !taken.has(o.id) && !this.typeById[o.type].special;
        const list = this._near(e.x, e.y, range).filter((o) => this._perch(o, e.radius));
        at = list.find((o) => free(o.b));
        // 够得着的都有同伴叮着：前面还有空着的就接着飞，没有才挤一块；一块模块都没有才啃路障
        if (!at && !this.board.stacks.slice(0, Math.max(0, Math.floor(e.x))).flat().some(free)) at = list.find((o) => !this.typeById[o.b.type].special) || list[0];
        e.prey = at ? at.b.id : null;
        if (!at) return false;
      }
      const spot = this._perch(at, e.radius) || { x: at.col + 0.5, y: at.row + 0.5 };
      if (e.latched && Math.hypot(spot.x - e.x, spot.y - e.y) > 0.4) e.latched = null; // 方块挪走了，得重新追上去
      if (!e.latched) {
        if (!this._toward(e, spot.x, spot.y, c.speed * dt)) return true;
        e.timer = 0;
        this.events.push({ type: 'latch', x: e.x, y: e.y });
      }
      Object.assign(e, spot);
      e.latched = { col: at.col, row: at.row, ...spot };
      e.timer += dt;
      if (e.timer < tick) return true;
      e.timer -= tick;
      const amount = dps * tick * e.power;
      this.events.push({ type: 'drain', x: e.x, y: e.y, tx: at.col + 0.5, ty: at.row + 0.5 });
      e.hp = Math.min(e.maxHp, e.hp + amount * heal);
      this._damageBlock(at.col, at.row, amount * this._enrage());
      return true;
    }

    /**
     * 蓄力攻击的节拍：每 interval 秒一次，最后 windup 秒是蓄力，蓄力一开始就锁定 count 个目标。
     * near 是射程内的方块，空的就停住。蓄满的那一刻返回目标（方块和位置），平时返回 null
     */
    _windup(e, { interval, windup, count }, near, dt) {
      const wait = interval - windup;
      if (!near.length) {
        Object.assign(e, { charge: 0, timer: Math.min(e.timer, wait), marks: [], aims: [] });
        return null;
      }
      e.timer += dt;
      if (e.timer < wait) return null;
      let marks = this._found(e.marks);
      if (!e.charge || !marks.length) { // 锁住的全没了就重新挑
        if (!e.charge) this.events.push({ type: 'foeCharge', x: e.x, y: e.y, kind: e.kind });
        e.marks = this._pick(near, count).map((o) => o.b.id);
        marks = this._found(e.marks);
      }
      if (e.timer < interval) {
        e.charge = Math.max(1e-3, (e.timer - wait) / windup);
        e.aims = marks.map(this._middleOf);
        return null;
      }
      e.charge = e.timer = 0;
      e.aims = [];
      e.fired++;
      return marks;
    }

    /** 还在场上的那几块现在在哪 */
    _found(ids) { return ids.map((id) => this.board.find(id)).filter(Boolean); }

    /** 停在射程边上放追踪弹，每放一轮逼近一点，免得一直躲在火力外。返回 true 表示停着 */
    _siege(e, m, dt) {
      const reach = m.range + e.radius;
      const near = this._near(e.x, e.y, reach);
      (this._windup(e, m, near, dt) || []).forEach((o, i) => {
        this.foeShots.push({
          x: e.x, y: e.y, tx: o.col + 0.5, ty: o.row + 0.5, col: o.col, row: o.row, kind: e.kind,
          damage: m.damage * e.power, speed: m.speed, homing: true, target: o.block.id, age: 0, dx: -0.5, dy: i % 2 ? -0.87 : 0.87,
        });
        this.events.push({ type: 'foeLaunch', x: e.x, y: e.y, kind: e.kind });
      });
      if (e.charge) return true; // 蓄力时不动
      // 只看横着离墙多远：不管飞多高，都停在墙外，不会从头顶飘过去
      const gap = Math.min(...near.map((o) => e.x - o.col - 1));
      return gap <= Math.max(1.5, reach - e.fired * (m.creep || 0.6));
    }

    /** 给身边受伤的同伴回血 */
    _mendOthers(e, { range, interval, ratio }, dt) {
      e.mend -= dt;
      if (e.mend > 0) return;
      const hurt = this.enemies.filter((o) => o !== e && !o.dead && o.hp < o.maxHp && Math.hypot(o.x - e.x, o.y - e.y) <= range);
      if (!hurt.length) return;
      e.mend = interval;
      for (const o of hurt) o.hp = Math.min(o.maxHp, o.hp + o.maxHp * ratio);
      this.events.push({ type: 'foeHeal', x: e.x, y: e.y, range });
    }

    /** 给身边的同伴套满护膜。不套自己和同类，免得两只互相续个没完 */
    _shieldOthers(e, { range, interval, ratio }, dt) {
      e.aura -= dt;
      if (e.aura > 0) return;
      const near = this.enemies.filter((o) => !o.dead && !this.cfg.enemies[o.kind].aura && Math.hypot(o.x - e.x, o.y - e.y) <= range);
      if (!near.length) return;
      e.aura = interval;
      for (const o of near) o.shield = o.maxShield = Math.round(o.maxHp * ratio);
      this.events.push({ type: 'foeShield', x: e.x, y: e.y, range });
    }

    // ---------- 地面的 ----------

    /** 走到墙前停下，然后动手；会远程的隔几格就停。大家一起上，不排队 */
    _walk(e, c, wall, dt) {
      const far = c.shot || c.rays || c.volley;
      if (c.rays && this._shineOn(e, c.rays, dt)) return; // 照着的时候不走
      if (c.volley && this._pound(e, c.volley, dt)) return;
      // 会远程的停在射程里面一点点（正好卡在边上会因为小数误差够不着），每开一次火就逼近一点，免得一直躲在火力外；啃墙的站位稍微错开，免得完全重叠
      const gap = far ? Math.max(0.3, far.range - 0.1 - e.fired * (far.creep || 0.4)) : e.seed * 0.25;
      const stop = wall < 0 ? -1 : wall + 1 + e.radius + gap;
      if (e.x > stop && !e.charge) e.x = Math.max(stop, e.x - c.speed * dt); // 蓄力时不动
      e.biting = wall >= 0 && e.x <= stop;
      if (c.rays || c.volley) this._gaze(e, c, dt);
      else if (!e.biting) e.timer = e.charge = 0;
      else if (c.shot) this._shoot(e, c.shot, wall, dt);
      else if (c.burst) this._burn(e, c.burst, dt);
      else this._bite(e, wall, c, dt);
    }

    /** 朝某一列最上面的方块开火；random 的在射程内随便挑一块 */
    _shoot(e, shot, col, dt) {
      const top = col >= 0 && col < this.board.cols ? this.board.stacks[col].length - 1 : -1;
      if (top < 0) return;
      e.timer += dt;
      if (e.timer < shot.interval) return;
      e.timer = 0;
      e.fired++;
      let at = { col, row: top, tx: shot.range ? col + 1 : col + 0.5, ty: shot.range ? top + 0.5 : top + 1 };
      if (shot.random) {
        const [o] = this._pick(this._near(e.x, e.y, shot.range + e.radius), 1);
        if (o) at = { col: o.col, row: o.row, tx: o.col + 0.5, ty: o.row + 0.5 };
      }
      this.foeShots.push({ x: e.x, y: e.y, ...at, kind: e.kind, damage: shot.damage * e.power, speed: shot.speed });
    }

    /** 引信烧完就炸，范围内每块都吃满 */
    _burn(e, { fuse, radius, damage }, dt) {
      if (!e.charge) this.events.push({ type: 'foeCharge', x: e.x, y: e.y, kind: e.kind });
      e.charge = Math.min(1, e.charge + dt / fuse);
      if (e.charge < 1) return;
      e.dead = true;
      this.events.push({ type: 'burst', x: e.x, y: e.y, range: radius, kind: e.kind });
      this._hitAll(this._near(e.x, e.y, radius), () => damage * e.power * this._enrage());
    }

    /** 光束和连打的瞄准：射程内有方块就蓄力，蓄满锁定目标 */
    _gaze(e, c, dt) {
      const spec = c.rays || c.volley;
      const locked = this._windup(e, spec, this._near(e.x, e.y, spec.range + e.radius), dt);
      if (!locked) return;
      const marks = locked.map((o) => o.block.id);
      if (c.rays) {
        e.lit = marks;
        e.rayLeft = spec.time;
        this.events.push({ type: 'foeRay', x: e.x, y: e.y, kind: e.kind });
      } else {
        e.marks = marks;
        e.hits = spec.count;
        e.timer = spec.gap; // 第一下马上打
      }
    }

    /** 光束：锁住的几块一直照，方块没了那束就断。返回 true 表示还在照 */
    _shineOn(e, { time, dps }, dt) {
      if (!(e.rayLeft > 0)) return false;
      const tick = 0.3;
      const passed = Math.floor((time - e.rayLeft) / tick + 1e-6);
      e.rayLeft = Math.max(0, e.rayLeft - dt);
      const due = Math.floor((time - e.rayLeft) / tick + 1e-6) - passed;
      for (let i = 0; i < due; i++) this._hitAll(this._found(e.lit), () => dps * tick * e.power * this._enrage());
      const now = e.rayLeft > 0 ? this._found(e.lit) : [];
      e.lit = now.map((o) => o.block.id);
      e.rays = now.map(this._middleOf);
      if (!now.length) e.rayLeft = 0;
      return e.rayLeft > 0;
    }

    /** 一轮连打：在锁定的几块里轮流打，打没的跳过。返回 true 表示还没打完 */
    _pound(e, { gap, damage }, dt) {
      if (!(e.hits > 0)) return false;
      e.timer += dt;
      if (e.timer < gap) return true;
      e.timer -= gap;
      while (e.marks.length && !this.board.find(e.marks[0])) e.marks.shift();
      if (!e.marks.length) { e.hits = e.timer = 0; return false; }
      const { col, row } = this.board.find(e.marks[0]);
      e.marks.push(e.marks.shift());
      this.events.push({ type: 'strike', x: e.x, y: e.y, tx: col + 0.5, ty: row + 0.5, kind: e.kind });
      this._damageBlock(col, row, damage * e.power * this._enrage());
      if (--e.hits) return true;
      e.timer = 0;
      return false;
    }

    /** 最后防线：每局一次，推回敌人、削血、补满队列。只在简单模式里有 */
    _lastStand() {
      const { hpRatio, pushBack, stun, cut } = this.cfg.easy.lastStand;
      if (!this.settings.easy || this.lastStandUsed || this.baseHp <= 0 || this.baseHp > this.cfg.base.hp * hpRatio) return false;
      this.lastStandUsed = true;
      this.stats.lastStandAt = this.time;
      const front = this._wallFrom(this.board.cols - 1);
      for (const e of this.enemies) {
        e.x = Math.max(e.x, Math.min(this.board.cols + 0.7, Math.max(e.x + pushBack, front + 1.5)));
        this._interrupt(e);
        e.hp *= 1 - cut;
        e.shield = 0;
      }
      this.freezeLeft = Math.max(this.freezeLeft, stun);
      while (!this.queueFull) this._deal();
      this.events.push({ type: 'lastStand' });
      return true;
    }

    /** 啃正面最底下那块；带 sweep 的还会波及身边的 */
    _bite(e, col, c, dt) {
      e.timer += dt;
      if (e.timer < c.biteInterval) return;
      e.timer -= c.biteInterval;
      const harm = c.biteDamage * e.power * this._enrage();
      const front = this.board.get(col, 0);
      if (!c.sweep) { this._damageBlock(col, 0, harm); return; }
      const near = this._near(e.x, e.y, c.sweep.reach);
      if (front && !near.some((o) => o.b === front)) near.push({ b: front, col, row: 0 });
      this._hitAll(near, (o) => (o.b === front ? harm : harm * c.sweep.ratio));
    }

    /** 碰到方块就炸，伤害从中心往外减到 0；带黏液的把没炸掉的粘住 */
    _blast(e, c) {
      const { radius, damage } = c.blast;
      e.dead = true;
      e.diving = false;
      this.events.push({ type: 'blast', x: e.x, y: e.y, kind: e.kind, range: radius });
      const near = this._near(e.x, e.y, radius);
      this._hitAll(near, (o) => damage * e.power * this._enrage() * (1 - o.d / radius));
      if (!c.goo) return;
      for (const { b } of near) if (b.hp > 0) b.goo = Math.max(b.goo || 0, c.goo);
      this.events.push({ type: 'goo', x: e.x, y: e.y, range: radius });
    }

    /** 同时打好几块。从上往下算，免得下面的先没了、上面的掉下来躲过去 */
    _hitAll(list, harm) {
      for (const o of [...list].sort((p, q) => q.row - p.row)) this._damageBlock(o.col, o.row, harm(o));
    }

    _damageBlock(col, row, amount) {
      const b = this.board.get(col, row);
      if (!b) return;
      const { armor = 0 } = this.typeById[b.type];
      let harm = Math.max(amount * 0.25, amount - armor);
      b.hurt = 0.15;
      if (b.shield > 0) { // 护盾先挨
        const soaked = Math.min(b.shield, harm);
        b.shield -= soaked;
        harm -= soaked;
        if (b.shield <= 0) this.events.push({ type: 'shieldBreak', col, row, block: b });
      }
      b.hp -= harm;
      if (b.hp > 0) return;
      this.board.remove(col, row);
      if (!this.typeById[b.type].special) this.stats.lost++;
      if (this.settings.easy && !this.queueFull) this.dealTimer -= this.cfg.easy.supplyPerLoss;
      this.events.push({ type: 'blockBreak', col, row, block: b });
    }

    /** pierce：无视甲壳、减伤和护膜 */
    _damageEnemy(e, amount, pierce = false) {
      if (e.dead) return;
      if (e.stun > 0) amount *= 1 + e.expose;
      if (e.shield > 0 && !pierce) {
        // 护膜打破的那一下，多出来的伤害不会漏到血上：密集的小伤害比单发大伤害更会破膜
        e.shield -= amount;
        e.hurt = 0.12;
        if (e.shield <= 0) this._breakShield(e);
        return;
      }
      const { armor = 0, resist = 1, split } = this.cfg.enemies[e.kind];
      e.hp -= pierce ? amount : Math.max(amount * 0.25, amount - armor) * resist;
      e.hurt = 0.12;
      if (e.hp > 0) return;
      e.dead = true;
      this.stats.kills++;
      this.events.push({ type: 'kill', x: e.x, y: e.y, kind: e.kind, elite: e.elite });
      if (e.boss) this.events.push({ type: 'bossDown', x: e.x, y: e.y });
      for (let i = 0; split && i < split.count; i++) this.newborn.push(this._makeEnemy(split.kind, e.x + i * 0.35));
    }

    _breakShield(e) {
      e.shield = 0;
      this.events.push({ type: 'foeShieldBreak', x: e.x, y: e.y, radius: e.radius });
    }

    // ---------- 方块攻击 ----------

    /** 射程内能打的敌人，由近到远。where 是 'air'、'ground' 或不填 */
    _inRange(x, y, range, where) {
      return this.enemies
        .filter((e) => !e.dead && e.x <= this.board.cols + 0.3 && (!where || (where === 'air') === !!this.cfg.enemies[e.kind].fly))
        .map((e) => ({ e, d: Math.hypot(e.x - x, e.y - y) }))
        .filter((o) => o.d <= range)
        .sort((a, b) => a.d - b.d)
        .map((o) => o.e);
    }

    _updateBlocks(dt) {
      this.beams = [];
      this.board.forEach((b, col, row) => {
        if (b.hurt > 0) b.hurt -= dt;
        if (!b.level) return;
        if (b.goo > 0) { b.beams = null; return; }
        const t = this._statsOf(b);
        if (t.beam) { this._shine(b, t, col + 0.5, row + 0.5, dt); return; }
        if (t.intercept) this._intercept(b, t, col + 0.5, row + 0.5, dt);
        b.timer = Math.max(0, b.timer - dt);
        if (b.timer > 0) return;
        b.timer = this._act(b, t, col, row) ? t.cooldown : 0.1; // 没目标时隔一小会儿再找
      });
    }

    /** 方块在当前等级下的实际数值 */
    _statsOf(b) {
      const key = b.type + b.level;
      if (!this.levelStats[key]) {
        const t = this.typeById[b.type];
        const lv = this.cfg.levels[b.level];
        const boost = this._boost(b.type);
        const slow = (2 - boost) / lv.speed; // 强化加一成威力，就减一成冷却
        const reach = t.reach === undefined ? lv.range : t.reach * (b.level - 1);
        this.levelStats[key] = {
          ...t,
          count: b.level, // 几道光束、几架无人机
          targets: t.targets && t.targets + (b.level - 1) * 2,
          stock: t.stock && t.stock + b.level - 1,
          speed: t.speed && t.speed * (1 + (b.level - 1) * 0.3),
          cooldown: t.cooldown * (t.attack === 'drone' ? 2 - boost : slow), // 无人机加的是数量，出手不变快
          intercept: t.intercept && t.intercept * slow,
          damage: t.damage * lv.power * boost,
          amount: t.amount * lv.power * boost,
          range: (t.range + reach) * boost,
        };
      }
      return this.levelStats[key];
    }

    /** 执行一次攻击或修复；没有目标返回 false，不进入冷却 */
    _act(b, t, col, row) {
      const x = col + 0.5;
      const y = row + 0.5;
      if (t.attack === 'heal') return this._mend(b, t, x, y);
      if (t.attack === 'wall' || t.attack === 'drone') return false; // 无人机自己会动，见 _updateDrones
      if (t.attack === 'mine') return this._layMine(b, t, x, y);
      const targets = this._inRange(x, y, t.range, t.attack === 'flak' ? 'air' : null);
      if (!targets.length) return false;
      if (t.attack === 'gauss') {
        this._rail(t, x, y, targets.reduce((a, e) => (e.hp > a.hp ? e : a)));
      } else if (t.attack === 'emp') {
        return this._zap(t, x, y, targets);
      } else {
        this.shots.push({ x, y, target: targets[0], from: t, damage: t.damage, speed: t.speed, color: t.color, dx: 0, dy: 1 });
        this.events.push({ type: 'shoot', attack: t.attack });
      }
      return true;
    }

    /** 维修：修范围内伤得最重的一块，不修自己；没有要修的就一点点补基地 */
    _mend(b, t, x, y) {
      let worst = null;
      this.board.forEach((o, c, r) => {
        if (o === b || o.hp >= o.maxHp || Math.hypot(c + 0.5 - x, r + 0.5 - y) > t.range) return;
        if (!worst || o.hp / o.maxHp < worst.o.hp / worst.o.maxHp) worst = { o, tx: c + 0.5, ty: r + 0.5 };
      });
      if (!worst) {
        if (this.baseHp >= this.cfg.base.hp) return false;
        this.baseMend += t.base * this.cfg.levels[b.level].power * this._boost(b.type);
        if (this.baseMend >= 1) { this.baseMend--; this.baseHp++; }
        this.events.push({ type: 'heal', x, y, tx: -0.8, ty: 1.5, color: t.color });
        return true;
      }
      worst.o.hp = Math.min(worst.o.maxHp, worst.o.hp + t.amount);
      this.events.push({ type: 'heal', x, y, tx: worst.tx, ty: worst.ty, color: t.color });
      return true;
    }

    /** 激光：每道光束锁住一个目标持续照，照完或目标没了歇一会儿再找下一个 */
    _shine(b, t, x, y, dt) {
      b.beams = Array.from({ length: t.count }, (_, i) => (b.beams && b.beams[i]) || { target: null, left: 0, tick: 0, rest: 0 });
      for (const beam of b.beams) {
        if (!beam.target) {
          beam.rest -= dt;
          if (beam.rest > 0) continue;
          const near = this._inRange(x, y, t.range);
          const taken = b.beams.map((o) => o.target);
          const e = near.find((o) => !taken.includes(o)) || near[0];
          if (!e) { beam.rest = 0.1; continue; }
          Object.assign(beam, { target: e, left: t.beam.time, tick: 0 });
          this.events.push({ type: 'laser', x, y, tx: e.x, ty: e.y, color: t.color });
        }
        const e = beam.target;
        const lost = () => e.dead || Math.hypot(e.x - x, e.y - y) > t.range + e.radius;
        beam.left -= dt;
        beam.tick += dt;
        if (beam.tick >= t.beam.tick - 1e-9 && !lost()) { // 刚被挪走或目标被推远的，不能隔空再打一下
          beam.tick -= t.beam.tick;
          this._damageEnemy(e, t.damage * t.beam.tick);
        }
        if (lost() || beam.left <= 1e-9) Object.assign(beam, { target: null, rest: t.cooldown });
        else this.beams.push({ x, y, tx: e.x, ty: e.y, color: t.color, level: b.level });
      }
    }

    /** 高斯：瞄血最多的，一炮打穿整条直线；瞄准的吃满，路上的吃一部分 */
    _rail(t, x, y, aim) {
      const d = Math.hypot(aim.x - x, aim.y - y) || 1;
      const dx = (aim.x - x) / d;
      const dy = (aim.y - y) / d;
      for (const e of this.enemies) {
        const along = (e.x - x) * dx + (e.y - y) * dy;
        const off = Math.abs((e.x - x) * dy - (e.y - y) * dx);
        if (along >= 0 && along <= t.range && off <= e.radius + 0.1) this._damageEnemy(e, t.damage * (e === aim ? 1 : t.spill), true);
      }
      this.events.push({ type: 'rail', x, y, tx: x + dx * t.range, ty: y + dy * t.range, color: t.color });
    }

    /** 电磁：不扣血。先找有护膜的，再找能瘫痪的；都没有就先不放 */
    _zap(t, x, y, near) {
      const shielded = near.filter((e) => e.shield > 0);
      const hit = [...shielded, ...near.filter((e) => !(e.shield > 0) && !(e.immune > 0))].slice(0, t.targets);
      if (!hit.length) return false;
      for (const e of hit) {
        if (e.shield > 0) {
          // 巢主的护膜太厚，一次只削掉上限的一部分；别的一下清光
          e.shield -= e.boss ? e.maxShield * (t.bossStrip ?? 0.35) : e.shield;
          e.hurt = 0.12;
          if (e.shield <= 0) this._breakShield(e);
        }
        if (e.immune > 0) continue;
        e.stun = t.stun * (this.cfg.enemies[e.kind].heavy ? 0.5 : 1);
        e.immune = e.stun + t.immune;
        e.expose = t.expose;
        this._interrupt(e);
      }
      this.events.push({ type: 'emp', x, y, color: t.color, range: t.range, targets: hit.map((e) => ({ x: e.x, y: e.y })) });
      return true;
    }

    _updateShots(dt) {
      for (const s of this.shots) {
        if (s.target.dead) [s.target] = this._inRange(s.x, s.y, 6, s.from.attack === 'flak' ? 'air' : null);
        if (!s.target) { s.done = true; continue; }
        const dx = s.target.x - s.x;
        const dy = s.target.y - s.y;
        const d = Math.hypot(dx, dy);
        const step = s.speed * dt;
        if (d <= step + 0.15) {
          this._strike(s.target, s);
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

    /** 弹丸命中。等离子会溅射，打中的吃满，旁边的吃一部分 */
    _strike(e, { from, damage, color }) {
      const { x, y } = e;
      const hit = from.blast ? this.enemies.filter((o) => Math.hypot(o.x - x, o.y - y) <= from.blast + o.radius) : [e];
      for (const o of hit) this._damageEnemy(o, o === e ? damage : damage * from.spill);
      this.events.push(from.blast ? { type: 'splash', x, y, range: from.blast, color } : { type: 'hit', x, y, color });
    }

    /** 拦截射程内最近的一发敌弹，和平时的开火各算各的冷却 */
    _intercept(b, t, x, y, dt) {
      b.guard = Math.max(0, (b.guard || 0) - dt);
      if (b.guard > 0) return;
      const near = this.foeShots.filter((s) => !s.done && Math.hypot(s.x - x, s.y - y) <= t.range);
      if (!near.length) return;
      const shot = near.reduce((a, s) => (Math.hypot(s.x - x, s.y - y) < Math.hypot(a.x - x, a.y - y) ? s : a));
      shot.done = true;
      b.guard = t.intercept;
      this.stats.intercepted++;
      this.events.push({ type: 'intercept', x, y, tx: shot.x, ty: shot.y, color: t.color });
    }

    // ---------- 地雷和无人机 ----------

    /** 从某一列往左找，第一堵墙在哪列；没有是 -1 */
    _wallFrom(col) {
      while (col >= 0 && !this.board.isBlocked(col)) col--;
      return col;
    }

    /** 有地面怪就扔到它脚下，没有就提前布在墙外 */
    _layMine(b, t, x, y) {
      if (this.mines.filter((m) => m.owner === b.id).length >= t.stock) return false;
      const [e] = this._inRange(x, y, t.range, 'ground');
      const near = this._wallFrom(this.board.cols - 1) + 1.4;
      const far = Math.min(this.board.cols - 0.2, x + t.range);
      if (!e && far < near) return false; // 离墙外太远，够不着
      const flight = 0.55;
      let tx = near + this.rng() * (far - near);
      if (e) {
        // 还在走的要算提前量，不然雷全落在它身后，占满名额就再也不扔了
        const walking = !e.biting && !(this.freezeLeft > flight) && !(e.stun > flight);
        tx = walking ? Math.max(this._wallFrom(Math.floor(e.x)) + 1.3, e.x - this.cfg.enemies[e.kind].speed * flight) : e.x;
      }
      this.mines.push({ owner: b.id, x0: x, y0: y, x: tx, age: 0, flight, damage: t.damage, blast: t.blast, spill: t.spill, color: t.color });
      this.events.push({ type: 'shoot', attack: t.attack });
      return true;
    }

    _updateMines(dt) {
      for (const m of this.mines) {
        m.age += dt;
        if (m.age < m.flight) continue;
        const near = (reach) => this.enemies.filter((e) => !e.dead && !this.cfg.enemies[e.kind].fly && Math.abs(e.x - m.x) <= reach + e.radius);
        // 被踩到，或者有方块砸下来压住，就炸。踩到的那只吃满，旁边的吃一部分
        const [victim] = near(0.15);
        if (!victim && !this.board.isBlocked(Math.floor(m.x))) continue;
        m.done = true;
        for (const e of near(m.blast)) this._damageEnemy(e, e === victim ? m.damage : m.damage * m.spill);
        this.events.push({ type: 'mineBlast', x: m.x, y: 0.25, range: m.blast, color: m.color });
      }
      this.mines = this.mines.filter((m) => !m.done);
    }

    _updateDrones(dt) {
      const homes = new Map();
      const add = (b, x, y) => {
        if (b.level && this.typeById[b.type].attack === 'drone') homes.set(b.id, { x, y, t: this._statsOf(b), stuck: b.goo > 0 });
      };
      this.board.forEach((b, col, row) => add(b, col + 0.5, row + 0.5));
      for (const f of this.board.falling) add(f.block, f.col + 0.5, f.y + 0.5);
      if (!homes.size && !this.drones.length) return;

      this.drones = this.drones.filter((d) => homes.has(d.owner) && d.slot < homes.get(d.owner).t.count);
      for (const [owner, { x, y, t }] of homes) {
        for (let slot = 0; slot < t.count; slot++) {
          if (!this.drones.some((d) => d.owner === owner && d.slot === slot)) this.drones.push({ owner, slot, x, y, timer: 0, target: null, color: t.color });
        }
      }
      for (const d of this.drones) {
        const { x, y, t, stuck } = homes.get(d.owner);
        d.timer = Math.max(0, d.timer - dt);
        const far = (e) => Math.hypot(e.x - x, e.y - y) > t.range + 0.5;
        if (d.target && (stuck || d.target.dead || far(d.target))) d.target = null;
        if (!d.target && !stuck) {
          // 各追各的，没有空闲目标才扎堆
          const list = this._inRange(x, y, t.range);
          const taken = new Set(this.drones.filter((o) => o !== d).map((o) => o.target));
          d.target = list.find((e) => !taken.has(e)) || list[0] || null;
        }
        // 没目标就回来绕着方块转
        const a = this.time * 1.6 + d.slot * 2.1;
        const [gx, gy] = d.target ? [d.target.x, d.target.y] : [x + Math.cos(a) * 0.62, y + Math.sin(a) * 0.62];
        const dist = Math.hypot(gx - d.x, gy - d.y);
        const step = Math.min(dist, t.speed * dt);
        if (dist > 1e-3) {
          d.x += ((gx - d.x) / dist) * step;
          d.y += ((gy - d.y) / dist) * step;
        }
        if (d.target && dist < 0.35 && d.timer <= 0) {
          d.timer = t.cooldown;
          this._damageEnemy(d.target, t.damage);
          this.events.push({ type: 'cut', x: d.target.x, y: d.target.y, color: t.color });
        }
      }
    }

    /** 敌人的弹：飞到瞄准的位置，打中那一列当时最靠近的方块 */
    _updateFoeShots(dt) {
      for (const s of this.foeShots) {
        if (s.done) continue; // 已被拦下
        if (s.homing) { this._home(s, dt); continue; }
        const d = Math.hypot(s.tx - s.x, s.ty - s.y);
        const step = s.speed * dt;
        if (d > step) {
          s.x += ((s.tx - s.x) / d) * step;
          s.y += ((s.ty - s.y) / d) * step;
          continue;
        }
        s.done = true;
        this.events.push({ type: 'foeHit', x: s.tx, y: s.ty, kind: s.kind });
        const row = Math.min(s.row, this.board.stacks[s.col].length - 1);
        if (row >= 0) this._damageBlock(s.col, row, s.damage * this._enrage());
      }
      this.foeShots = this.foeShots.filter((s) => !s.done);
    }

    /** 追踪弹：朝目标拐弯，飞得越久拐得越急，不会绕着打转；目标没了找最近的方块 */
    _home(s, dt) {
      let at = this.board.find(s.target);
      if (!at) {
        [at] = this._near(s.x, s.y, 99);
        if (!at) { s.done = true; return; }
        s.target = at.b.id;
      }
      Object.assign(s, { col: at.col, row: at.row, tx: at.col + 0.5, ty: at.row + 0.5 });
      const d = Math.hypot(s.tx - s.x, s.ty - s.y) || 1;
      if (d <= 0.45 + s.speed * dt) {
        s.done = true;
        this.events.push({ type: 'foeHit', x: s.x, y: s.y, kind: s.kind });
        this._damageBlock(at.col, at.row, s.damage * this._enrage());
        return;
      }
      s.age += dt;
      const turn = Math.min(1, (3 + s.age * 6) * dt);
      const dx = s.dx + ((s.tx - s.x) / d - s.dx) * turn;
      const dy = s.dy + ((s.ty - s.y) / d - s.dy) * turn;
      const len = Math.hypot(dx, dy) || 1;
      s.dx = dx / len;
      s.dy = dy / len;
      s.x += s.dx * s.speed * dt;
      s.y += s.dy * s.speed * dt;
    }

    // ---------- 炸弹和轨道射线 ----------

    _updateSkills(dt) {
      const { bomb, ray } = this.cfg.skills;
      for (const b of this.bombs) {
        b.left -= dt;
        if (b.left > 0) continue;
        for (const e of this.enemies) {
          if (Math.hypot(e.x - b.x, e.y - b.y) <= bomb.radius + e.radius) this._damageEnemy(e, bomb.damage * this._skillPower());
        }
        this.events.push({ type: 'bombHit', x: b.x, y: b.y, range: bomb.radius });
      }
      this.bombs = this.bombs.filter((b) => b.left > 0);
      const r = this.rayNow;
      if (!r) return;
      const tick = 0.1;
      const passed = Math.floor((r.time - r.left) / tick + 1e-6);
      r.left = Math.max(0, r.left - dt);
      const due = Math.floor((r.time - r.left) / tick + 1e-6) - passed;
      if (due) {
        for (const e of this.enemies) {
          if (Math.abs(e.x - r.x) <= r.width / 2 + e.radius * 0.5) this._damageEnemy(e, ray.damage * tick * due * this._skillPower());
        }
      }
      if (r.left <= 0) this.rayNow = null;
    }

    // ---------- 棋盘事件 ----------

    _onBoardEvent(e) {
      if (e.type === 'merge') {
        e.block.maxHp = this._maxHp(e.block.type, e.level);
        e.block.hp = e.block.maxHp;
        e.block.timer = 0;
        e.block.beams = null;
        // 四合一送护盾；参与合成的方块身上原有的护盾取最厚的留下
        e.block.shield = Math.max(Math.round(e.block.maxHp * (e.tier.shield || 0)), ...[e.block, ...e.eaten].map((b) => b.shield || 0));
        this.stats[e.from ? 'upgraded' : 'activated']++;
        this.stats.merges[e.tier.count] = (this.stats.merges[e.tier.count] || 0) + 1;
        this.stats.maxLevel = Math.max(this.stats.maxLevel, e.level);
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
