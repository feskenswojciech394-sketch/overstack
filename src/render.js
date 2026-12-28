/*
 * 画面合成：布局、瞄准提示、特效、弹道。只读取游戏状态，不修改。
 * 具体的美术分别在 src/art/：foes.js 敌人、tiles.js 方块、scene.js 场景和基地。
 */
var Renderer = (() => {
  const TAU = Math.PI * 2;
  const TILE = 1.7;  // 方块贴图边长（格），多出来的是发光边距
  const BASE = 1.9;  // 基地占的宽度（格）
  const EDGE = [0.3, 0.95]; // 左右再各留几格，基地和巢口都要露全
  const MERGE = '#ff9a3c'; // “能合成”的提示色，和队列里的“可合成”标记一致
  const SHIELD = '#8df1ff';
  const FOE_SHIELD = '#ffcf5a'; // 敌人的护膜，和我方护盾分开
  const FOE_HEAL = '#ff8ad0';   // 敌人回血，和我方维修的绿色分开
  const DANGER = '#ff5440';     // 马上要挨打的地方都用这个颜色圈出来
  const STRIKE = '#7fe9ff';     // 我方从天上打下来的：炸弹、轨道射线
  const MAX_FX = 360;      // 同时存在的特效上限
  const BACK_FPS = 20;     // 背景只有缓慢的雾和微光，不必每帧重画
  const FONT = 'system-ui, "PingFang SC", "Noto Sans SC", sans-serif';
  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;

  class Renderer {
    constructor(canvas, config) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d');
      this.cfg = config;
      this.types = Object.fromEntries(config.blocks.map((t) => [t.id, t]));
      this.glows = new Map();
      this.titleClock = 0;
      this.back = document.createElement('canvas');
      this.reset();
    }

    reset() {
      this.fx = [];
      this.clock = 0;
      this.backAt = -1; // 背景上次重画的时刻
      this.foeClock = 0; // 敌人动作的时钟，冰冻时停住
      this.banner = null;
      this.hit = 0;      // 基地受击，1 → 0
      this.hpGhost = null; // 基地血量慢半拍的残影
      this.toll = null;    // 正在飘的扣血数字
      this.shock = 0;    // 最后防线的冲击波，0 → 1，没触发时为 0
      this.shake = 0;
      this.bossHp = null;            // 血条上慢半拍的残影
      this.foeHeals = [];            // 刚给同伴回血的位置
      this.trails = new WeakMap();   // 追踪弹 → 走过的点
      this.flinches = new WeakMap(); // 敌人 → 上次白闪的时刻
      this.poses = new WeakMap();    // 敌人 → 自己的动作时钟和升降快慢
      this.falls = new WeakMap(); // 方块 → 塌落起点、画面落后多少、落地时刻，见 _pose
      this.cutAt = -1;   // 上次画无人机火花的时刻
      this.hints = { key: '', at: -1, cols: [] };
    }

    /** 画布铺满 w×h；pad 是四周被界面面板占掉的像素，场地放在剩下的空间里 */
    resize(w, h, dpr, pad) {
      const { cols, rows } = this.cfg.grid;
      const freeW = w - pad.left - pad.right;
      const freeH = h - pad.top - pad.bottom;
      const span = cols + BASE + EDGE[0] + EDGE[1];
      const s = Math.max(8, Math.floor(Math.min(freeW / span, freeH / (rows + 0.3)) * dpr) / dpr);
      const fieldW = span * s;
      Object.assign(this, { w, h, dpr, s, top: pad.top, fieldWidth: fieldW });
      this.fieldX = Math.round(pad.left + (freeW - fieldW) / 2 + (BASE + EDGE[0]) * s);
      this.groundY = Math.round(pad.top + freeH - Math.max(0.3 * s, (freeH - rows * s) * 0.4));
      this.canvas.width = Math.round(w * dpr);
      this.canvas.height = Math.round(h * dpr);
      this.back.width = this.canvas.width;
      this.back.height = this.canvas.height;
      this.backAt = -1;
      this.canvas.style.width = `${w}px`;
      this.canvas.style.height = `${h}px`;
      Foes.setScale(s, dpr);
      Tiles.clear();
      Scene.build({ w, h, dpr, s, fieldX: this.fieldX, fieldTop: this.groundY - rows * s, groundY: this.groundY, cols, rows });
    }

    X(col) { return this.fieldX + col * this.s; }
    Y(y) { return this.groundY - y * this.s; }

    /** 画布内坐标 → 格子；场地左右和上下多算半格，方便拇指操作 */
    cellAt(px, py) {
      const { cols, rows } = this.cfg.grid;
      const col = (px - this.fieldX) / this.s;
      const row = (this.groundY - py) / this.s;
      if (col < -0.5 || col > cols + 0.5 || row < -0.8 || row > rows + 0.6) return null;
      return { col: Math.min(cols - 1, Math.max(0, Math.floor(col))), row: Math.min(rows - 1, Math.max(0, Math.floor(row))) };
    }

    /** 画布内坐标 → 场地坐标，给炸弹和射线选落点用 */
    pointAt(px, py) {
      const { cols, rows } = this.cfg.grid;
      const x = (px - this.fieldX) / this.s;
      const y = (this.groundY - py) / this.s;
      if (x < -0.5 || x > cols + 0.8 || y < -0.8 || y > rows + 0.6) return null;
      return { x: Math.min(cols, Math.max(0, x)), y: Math.min(rows, Math.max(0, y)) };
    }

    cellCenter(col, row) { return { x: this.X(col + 0.5), y: this.Y(row + 0.5) }; }

    drawTitle(dt) {
      this.titleClock += dt;
      this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      Scene.drawTitle(this.ctx, this.w, this.h, this.titleClock);
    }

    // ---------- 特效 ----------

    consume(events) {
      const add = (life, o, delay = 0) => this.fx.push({ ...o, life, age: -delay });
      // 场面越乱火花越少，把名额留给看得懂的特效
      const burst = (x, y, color, n, speed, gravity = 0) => {
        const room = Math.min(1, Math.max(0, 2 - this.fx.length / (MAX_FX / 2))) * (calm ? 0.4 : 1);
        for (let i = 0; i < n * room; i++) {
          const a = Math.random() * TAU;
          const v = speed * (0.4 + Math.random() * 0.6);
          add(0.35 + Math.random() * 0.25, { kind: 'spark', x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, gravity, color });
        }
      };
      const flash = (x, y, size, color, life = 0.25) => add(life, { kind: 'flash', x, y, size, color });
      const ring = (x, y, range, color, life, o, delay) => add(life, { kind: 'wave', x, y, range, color, ...o }, delay);
      const crowded = (kind, n) => this.fx.filter((f) => f.kind === kind).length >= n; // 同类太多就省着画
      for (const e of events) {
        const color = e.color || this._foeColor(e.kind);
        switch (e.type) {
          case 'laser': flash(e.x, e.y, 1.3, e.color, 0.2); break; // 光束本身在 _beams 里逐帧画
          case 'intercept':
            add(0.14, { ...e, kind: 'beam', width: 0.5 });
            flash(e.tx, e.ty, 1.2, '#ffffff', 0.18);
            ring(e.tx, e.ty, 0.55, e.color, 0.28);
            burst(e.tx, e.ty, e.color, 5, 3.5);
            break;
          case 'cut':
            if (this.clock - this.cutAt < 0.05) break; // 无人机一多，火花只挑着画
            this.cutAt = this.clock;
            burst(e.x, e.y, '#ffe6b0', 3, 4, 8);
            break;
          case 'mineBlast':
            flash(e.x, e.y + 0.1, e.range * 2, '#ffb45a', 0.28);
            ring(e.x, 0, e.range, '#ffc46a', 0.35, { dome: true });
            burst(e.x, e.y, '#ffd27a', 8, 5, 9);
            add(0.4, { kind: 'dust', x: e.x, y: 0 });
            break;
          case 'shieldBreak':
            flash(e.col + 0.5, e.row + 0.5, 1.6, SHIELD, 0.22);
            ring(e.col + 0.5, e.row + 0.5, 0.95, SHIELD, 0.3);
            burst(e.col + 0.5, e.row + 0.5, SHIELD, 11, 4.5, 6);
            break;
          case 'rail': {
            // 打到场地边或地面为止
            const { cols } = this.cfg.grid;
            const cutX = e.tx > cols + 0.5 ? (cols + 0.5 - e.x) / (e.tx - e.x) : 1;
            const cutY = e.ty < 0 ? e.y / (e.y - e.ty) : 1;
            const k = Math.min(1, cutX, cutY);
            const [tx, ty] = [e.x + (e.tx - e.x) * k, e.y + (e.ty - e.y) * k];
            add(0.6, { kind: 'rail', x: e.x, y: e.y, tx, ty, color: e.color });
            flash(e.x, e.y, 2, e.color, 0.22);
            if (cutY === k && k < 1) { flash(tx, ty, 1.4, e.color, 0.3); add(0.35, { kind: 'dust', x: tx, y: 0 }); }
            break;
          }
          case 'splash':
            flash(e.x, e.y, e.range * (crowded('wave', 8) ? 0.9 : 1.4), e.color, 0.2);
            if (!crowded('wave', 14)) ring(e.x, e.y, e.range, e.color, 0.26, { thin: true });
            break;
          case 'emp':
            ring(e.x, e.y, e.range, e.color, 0.5, { thin: true, faint: true });
            flash(e.x, e.y, 1.8, e.color, 0.3);
            for (const q of e.targets) {
              if (crowded('arc', 18)) break;
              add(0.34, { kind: 'arc', x: e.x, y: e.y, tx: q.x, ty: q.y, color: e.color, seed: Math.random() * 99 });
              flash(q.x, q.y, 0.6, e.color, 0.22);
            }
            break;
          case 'foeShield': ring(e.x, e.y, e.range, FOE_SHIELD, 0.55, { thin: true }); flash(e.x, e.y, 1.8, FOE_SHIELD, 0.35); break;
          case 'foeShieldBreak':
            ring(e.x, e.y, e.radius * 2, FOE_SHIELD, 0.24);
            if (!crowded('shard', 30)) {
              for (let i = 0; i < (calm ? 3 : 7); i++) {
                const a = (i / 7) * TAU + Math.random() * 1.4;
                const r = e.radius * 1.2;
                add(0.4 + Math.random() * 0.2, { kind: 'shard', x: e.x + Math.cos(a) * r, y: e.y + Math.sin(a) * r, vx: Math.cos(a) * 2.6, vy: Math.sin(a) * 2.6 + 1, size: e.radius * (0.35 + Math.random() * 0.3), spin: a * 9, color: FOE_SHIELD });
              }
            }
            break;
          case 'heal': add(0.55, { ...e, kind: 'mend' }); flash(e.tx, e.ty, 1.3, e.color, 0.35); break;
          case 'hit':
            flash(e.x, e.y, 0.9, color);
            burst(e.x, e.y, color, 5, 3);
            break;
          case 'kill': add(this.cfg.enemies[e.kind]?.boss ? 2 : 0.6, { kind: 'death', foe: e.kind, elite: e.elite, x: e.x, y: e.y, grow: e.elite ? this.cfg.elite.scale : 1, seed: Math.random() }); break;
          case 'foeHit':
            flash(e.x, e.y, 1.2, color, 0.3);
            burst(e.x, e.y, color, 7, 2.5, 6);
            break;
          case 'blast':
            flash(e.x, e.y, 1 + (e.range || 1.1) * 1.5, color, 0.35);
            ring(e.x, e.y, e.range || 1.1, color, 0.4);
            burst(e.x, e.y, color, 12, 5, 5);
            break;
          case 'burst': // 甲虫自爆：贴地的半圆，范围就是伤到的范围
            flash(e.x, e.y + 0.2, e.range * 2.1, '#ffb347', 0.35);
            flash(e.x, e.y + 0.2, e.range, '#ffffff', 0.16);
            ring(e.x, 0, e.range, '#ffb347', 0.42, { dome: true });
            burst(e.x, e.y, '#ffd27a', 16, 6, 9);
            add(0.45, { kind: 'dust', x: e.x, y: 0 });
            if (!calm) this.shake = Math.max(this.shake, 0.3);
            break;
          case 'goo': {
            const slime = this._foeColor('slime');
            ring(e.x, e.y, e.range, slime, 0.4, { thin: true });
            for (let i = 0; i < (calm ? 4 : 11) && !crowded('glob', 40); i++) {
              const a = Math.random() * TAU;
              const v = 1.5 + Math.random() * 3;
              add(0.4 + Math.random() * 0.25, { kind: 'glob', x: e.x, y: e.y, vx: Math.cos(a) * v, vy: Math.sin(a) * v + 1.5, size: 0.07 + Math.random() * 0.08, color: slime });
            }
            break;
          }
          case 'dive': flash(e.x, e.y, 1.3, color, 0.2); break;
          case 'latch':
            flash(e.x, e.y, 1.1, color, 0.25);
            ring(e.x, e.y, 0.7, color, 0.3, { inward: true });
            break;
          case 'drain': if (!crowded('siphon', 14)) add(0.5, { ...e, kind: 'siphon', color: this._foeColor('leech') }); break;
          case 'foeCharge': ring(e.x, e.y, 0.9, color, 0.3, { inward: true, thin: true }); break;
          case 'foeLaunch':
            flash(e.x, e.y, 1.5, color, 0.25);
            burst(e.x, e.y, color, 5, 3);
            break;
          case 'foeRay': flash(e.x, e.y, 1.9, color, 0.25); break;
          case 'strike': {
            const from = this._muzzle({ ...e, radius: this.cfg.enemies[e.kind].radius });
            add(0.26, { ...from, kind: 'bolt', tx: e.tx, ty: e.ty, color, seed: Math.random() * 99 });
            flash(e.tx, e.ty, 1.9, color, 0.28);
            ring(e.tx, e.ty, 0.8, color, 0.3);
            burst(e.tx, e.ty, color, 6, 4.5, 8);
            if (!calm) this.shake = Math.max(this.shake, 0.22);
            break;
          }
          case 'foeHeal':
            this.foeHeals.push({ x: e.x, y: e.y, range: e.range, at: this.clock });
            ring(e.x, e.y, e.range, FOE_HEAL, 0.6, { thin: true });
            flash(e.x, e.y, 2, FOE_HEAL, 0.35);
            break;
          case 'boss': {
            const boss = Object.entries(this.cfg.enemies).find(([, c]) => c.boss);
            const [name, tone] = boss ? [boss[1].name, boss[1].color] : ['巢主', '#ffe14d'];
            this.banner = { small: '巢心醒了', text: `${name}现身`, color: tone, age: 0, life: 2.8, big: true };
            this.bossHp = null;
            for (let i = 0; i < (calm ? 1 : 3); i++) ring(e.x, e.y, 3 + i * 2, tone, 0.8, { thin: i > 0 }, i * 0.22);
            if (!calm) this.shake = 1.4;
            break;
          }
          case 'bossDown': {
            const tone = this._foeColor('boss');
            this.banner = { small: '脉冲通了', text: `${this.cfg.enemies.boss?.name || '巢主'}倒下`, color: STRIKE, age: 0, life: 2.6, big: true };
            // 先是一连串小爆炸，最后一下最大
            for (let i = 0; i < (calm ? 2 : 7); i++) {
              const [dx, dy] = [(Math.random() - 0.5) * 1.7, (Math.random() - 0.5) * 1.7];
              add(0.35, { kind: 'flash', x: e.x + dx, y: e.y + dy, size: 1.8, color: tone }, i * 0.13);
              ring(e.x + dx, e.y + dy, 0.8, tone, 0.3, {}, i * 0.13);
            }
            const end = calm ? 0.2 : 0.95;
            add(0.8, { kind: 'flash', x: e.x, y: e.y, size: 7, color: tone }, end);
            ring(e.x, e.y, 4, tone, 0.8, {}, end);
            ring(e.x, e.y, 8, '#ffffff', 1, { thin: true }, end + 0.1);
            for (let i = 0; i < (calm ? 4 : 16); i++) {
              const a = (i / 16) * TAU + Math.random();
              const v = 3 + Math.random() * 4;
              add(1.1, { kind: 'shard', x: e.x, y: e.y, vx: Math.cos(a) * v, vy: Math.sin(a) * v + 2, size: 0.16 + Math.random() * 0.2, spin: a * 9, color: tone }, end);
            }
            add(0.7, { kind: 'white', x: 0, y: 0, alpha: calm ? 0.2 : 0.6 }, end);
            if (!calm) this.shake = 1.5;
            break;
          }
          case 'bombDrop': add(e.time, { kind: 'shell', x: e.x, y: e.y, range: this.cfg.skills.bomb?.radius || 1.2, color: '#ffb347' }); break;
          case 'bombHit':
            flash(e.x, e.y, e.range * 2.7, '#ff9a3c', 0.4);
            flash(e.x, e.y, e.range * 1.5, '#ffffff', 0.18);
            ring(e.x, e.y, e.range, '#ffc46a', 0.42);
            burst(e.x, e.y, '#ffd27a', 18, 7, 9);
            if (e.y < 1.2) add(0.5, { kind: 'dust', x: e.x, y: 0 });
            if (!calm) this.shake = Math.max(this.shake, 0.45);
            break;
          case 'ray':
            add(0.4, { kind: 'flash', x: e.x, y: this.cfg.grid.rows, size: 4, color: STRIKE });
            if (!calm) this.shake = Math.max(this.shake, 0.5);
            break;
          case 'callWave':
            ring(this.cfg.grid.cols, 1, 2.6, '#ffb454', 0.5, { thin: true, inward: true });
            this._float(e.bonus ? `提前开战 · 补给 +${e.bonus}` : '提前开战', this.cfg.grid.cols - 3, 1.6, '#ffb454', 0.5);
            break;
          case 'land': add(0.3, { kind: 'dust', x: e.col + 0.5, y: e.row }); break;
          case 'blockBreak': {
            const c = this.types[e.block.type].color;
            flash(e.col + 0.5, e.row + 0.5, 1.6, e.block.level ? c : '#ffffff', 0.2);
            burst(e.col + 0.5, e.row + 0.5, '#9fb0b8', 8, 3.5, 9);
            if (e.block.level) burst(e.col + 0.5, e.row + 0.5, c, 5, 3, 9);
            break;
          }
          case 'baseHit':
            this.hit = 1;
            this.shake = 1;
            // 连着挨打时并成一个总数，不然几个数字叠在一起看不清
            if (!this.toll || this.toll.age > 0.6) this.fx.push(this.toll = { kind: 'text', sum: 0, x: -1.12, y: 3.2, half: 0.3, life: 1.1, color: '#ff5a68', size: 0.5 });
            this.toll.sum += e.toll;
            Object.assign(this.toll, { text: `−${this.toll.sum}`, age: 0 });
            break;
          case 'merge': {
            const x = e.col + 0.5;
            const y = e.row + 0.5;
            for (const c of e.consumed) add(0.22, { kind: 'pull', x: c.col + 0.5, y: c.row + 0.5, tx: x, ty: y, type: e.block.type, level: e.level });
            // 三档演出：三合一一圈；四合一再收拢一圈护盾；五合一加连线、光柱、双环和轻震
            const jump = e.tier.up > 1;
            flash(x, y, jump ? 3.6 : 2.6, e.color, 0.4);
            ring(x, y, jump ? 2.1 : 1.4, e.color, 0.45);
            burst(x, y, e.color, jump ? 22 : e.tier.shield ? 13 : 10, jump ? 6.5 : 4.5);
            if (e.tier.shield) {
              ring(x, y, 1.7, SHIELD, 0.32, { inward: true }, 0.06);
              flash(x, y, 1.9, SHIELD, 0.5);
            }
            if (jump) {
              for (const c of e.consumed) add(0.26, { kind: 'beam', x: c.col + 0.5, y: c.row + 0.5, tx: x, ty: y, color: e.color, width: 0.7 });
              if (!calm) {
                add(0.55, { kind: 'pillar', x, y, color: e.color }, 0.08);
                ring(x, y, 2.9, e.color, 0.5, { thin: true }, 0.12);
                this.shake = Math.max(this.shake, 0.45);
              }
            }
            const rank = jump ? `直升 ${e.level} 级` : e.level > 1 ? `${e.level} 级` : '';
            const parts = [e.chain > 1 && `连锁 ×${e.chain}`, rank, e.tier.shield && '护盾'].filter(Boolean);
            const text = parts.join(' · ') || (e.air ? '空中合成' : '');
            const size = Math.min(0.85, e.chain > 1 ? 0.5 + e.chain * 0.08 : jump ? 0.64 : 0.48);
            if (text) this._float(text, x, y + 0.95, jump ? '#ffffff' : e.tier.shield ? SHIELD : e.color, size);
            break;
          }
          case 'wave': this.banner = { text: `第 ${e.wave + 1} 次潮涌`, wave: e.wave, color: '#ff5a4a', age: 0 }; break;
          case 'lastStand':
            this.banner = { text: '反应堆脉冲', color: '#5fe6ff', age: 0 };
            this.shock = 0.001;
            this.shake = 1;
            break;
        }
      }
      if (this.fx.length > MAX_FX) this.fx.splice(0, this.fx.length - MAX_FX);
    }

    /** 飘字：和还没飘走的错开，不出场地 */
    _float(text, x, y, color, size) {
      const { rows, cols } = this.cfg.grid;
      const half = text.length * size * 0.42; // 中英混排的大致半宽
      const cx = Math.min(cols - half, Math.max(half, x));
      const live = this.fx.filter((f) => f.kind === 'text' && f.age < f.life * 0.7);
      const taken = (yy) => live.some((f) => Math.abs(f.x - cx) < half + f.half && Math.abs(f.y - yy) < 0.7);
      const top = rows - 0.9;
      let cy = Math.min(top, y);
      while (cy < top && taken(cy)) cy += 0.35;
      if (taken(cy)) for (cy = Math.min(top, y); cy > 0.5 && taken(cy);) cy -= 0.35;
      this.fx.push({ kind: 'text', x: cx, y: cy, half, text, color, size, life: 1.1, age: 0 });
    }

    _foeColor(kind) {
      const c = this.cfg.enemies[kind];
      return (c && c.color) || '#dff8ff';
    }

    /** 预先画好的一团光，按颜色缓存 */
    _glow(color, x, y, size, alpha = 1) {
      let g = this.glows.get(color);
      if (!g) {
        g = document.createElement('canvas');
        g.width = g.height = 64;
        const c = g.getContext('2d');
        const grad = c.createRadialGradient(32, 32, 0, 32, 32, 32);
        grad.addColorStop(0, '#fff');
        grad.addColorStop(0.18, color);
        grad.addColorStop(1, 'transparent');
        c.fillStyle = grad;
        c.fillRect(0, 0, 64, 64);
        // 渐变到透明时边缘会发黑，用同色按透明度再罩一遍
        c.globalCompositeOperation = 'source-in';
        c.globalAlpha = 1;
        const tint = c.createRadialGradient(32, 32, 0, 32, 32, 14);
        tint.addColorStop(0, '#fff');
        tint.addColorStop(1, color);
        c.fillStyle = tint;
        c.fillRect(0, 0, 64, 64);
        this.glows.set(color, g);
      }
      const { ctx, s } = this;
      ctx.globalAlpha = alpha;
      ctx.drawImage(g, this.X(x) - (size * s) / 2, this.Y(y) - (size * s) / 2, size * s, size * s);
    }

    // ---------- 逐帧 ----------

    /** view: { aim: {col}|null, type, level, picked: blockId|null, moving, skill: 'bomb'|'ray', at: {x,y}|null } */
    draw(game, view, dt) {
      const { ctx, s } = this;
      const { rows, cols } = this.cfg.grid;
      if (game !== this.game) { // 换了一局：先把这一关会出场的敌人画好备着
        this.game = game;
        Foes.setCast([...new Set(game.waves.flatMap((w) => Object.keys(w.enemies)))]);
      }
      this.clock += dt;
      if (!(game.freezeLeft > 0)) this.foeClock += dt;
      this.hit = Math.max(0, this.hit - dt * 2.5);
      this.shake = Math.max(0, this.shake - dt * 3);
      if (this.shock > 0) this.shock += dt / 0.9;
      if (this.shock >= 1) this.shock = 0;
      this.foeHeals = this.foeHeals.filter((h) => this.clock - h.at < 0.7);

      ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      const hpRatio = Math.max(0, game.baseHp / this.cfg.base.hp);
      const danger = Math.min(1, game.enemies.length / 25 + (1 - hpRatio) * 0.4);
      this._back();
      Scene.drawHive(ctx, this.clock, { danger, wave: Math.max(0, game.wave) });
      ctx.save();
      if (this.shake > 0 && !calm) ctx.translate(Math.sin(this.clock * 70) * this.shake * s * 0.08, Math.cos(this.clock * 57) * this.shake * s * 0.05);
      Scene.drawBase(ctx, this.clock, {
        hpRatio, hit: this.hit, jolt: calm ? 0 : this.hit, shock: this.shock,
        lastStandReady: game.settings.easy && !game.lastStandUsed,
      });

      if (view.type) this._reach(game, view);
      if (view.aim) this._aim(game, view);
      game.board.forEach((b, col, row) => this._block(b, col, row));
      for (const f of game.board.falling) if (f.y < rows + 0.6) this._block(f.block, f.col, f.y, f);
      this._links(game.board);
      // 护盾跟着方块一起压扁、回弹
      const guard = (b, col, y, fall) => {
        if (!(b.shield > 0)) return;
        const { lift, squash } = this._pose(b, y, fall);
        ctx.save();
        ctx.translate(this.X(col + 0.5), this.Y(y + lift + 0.5) + (s / 2) * squash);
        ctx.scale(1 + squash * 0.5, 1 - squash);
        Tiles.drawShield(ctx, 0, 0, s, b, b.shield / b.maxHp);
        ctx.restore();
      };
      ctx.globalAlpha = 0.8 + 0.2 * Math.sin(this.clock * 3);
      game.board.forEach((b, col, row) => guard(b, col, row));
      for (const f of game.board.falling) if (f.y < rows + 0.6) guard(f.block, f.col, f.y, f);
      ctx.globalAlpha = 1;
      for (const m of game.mines) {
        const k = Math.min(1, m.age / m.flight);
        const y = m.y0 + (0.02 - m.y0) * k + Math.sin(k * Math.PI) * 1.4;
        Arms.mine(ctx, this.X(m.x0 + (m.x - m.x0) * k), this.Y(y), s, m.color, this.clock + m.x, k);
      }
      if (view.moving) this._moveHints(game, view);
      if (view.type) this._matchHints(game, view);

      if (game.rayNow) this._skyRay(game.rayNow);
      this._threats(game);
      for (const e of game.enemies) this._enemy(e, game);
      Scene.drawHiveFront(ctx);
      this._foeRays(game.enemies);
      this._foeShots(game.foeShots);
      for (const d of game.drones) this._drone(d);
      this._beams(game.beams);
      this._shots(game);
      this._effects(dt);
      this._vitals(game, hpRatio, dt);
      ctx.restore();

      Scene.drawFront(ctx, this.clock);
      if (game.freezeLeft > 0) {
        ctx.fillStyle = 'rgba(120,215,255,.13)';
        ctx.fillRect(this.X(0), this.Y(rows), cols * s, rows * s);
      }
      if (view.skill) this._skillAim(view);
      if (game.boss) this._bossBar(game.boss, dt);
      this._banner(dt, game);
      if (view.aim && view.type) this._aimLabel(game, view);
    }

    /** 基地血量，机身上一条小血条。掉血时白色残影慢慢追上，告急时闪，左边缘泛红 */
    _vitals(game, ratio, dt) {
      const { ctx, w, h } = this;
      const hp = Math.max(0, game.baseHp);
      const { hp: max } = this.cfg.base;
      this.hpGhost = this.hpGhost === null ? hp : Math.max(hp, this.hpGhost - Math.max(1.2, (this.hpGhost - hp) * 1.6) * dt);
      const pulse = !(ratio > 0 && ratio <= 0.35) ? 0 : calm ? 0.4 : Math.pow(0.5 + 0.5 * Math.sin(this.clock * 6), 2);
      Scene.drawVitals(ctx, { k: hp / max, ghost: this.hpGhost / max, hit: this.hit, pulse });
      const red = Math.max(this.hit * 0.45, pulse * 0.22);
      if (red > 0.01) {
        const edge = ctx.createLinearGradient(0, 0, w * 0.16, 0);
        edge.addColorStop(0, `rgba(255,48,70,${red})`); edge.addColorStop(1, 'rgba(255,48,70,0)');
        ctx.fillStyle = edge; ctx.fillRect(0, 0, w * 0.16, h);
      }
    }

    _back() {
      if (this.clock - this.backAt >= 1 / BACK_FPS) {
        this.backAt = this.clock;
        const c = this.back.getContext('2d');
        c.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
        Scene.drawBack(c, this.clock);
      }
      this.ctx.drawImage(this.back, 0, 0, this.back.width / this.dpr, this.back.height / this.dpr);
    }

    /** 方块此刻的姿态：lift 画高几格，squash 压扁几成（负的是拉长）。只影响画面，不影响落点 */
    _pose(b, y, fall) {
      if (calm) return { lift: 0, squash: 0 };
      let f = this.falls.get(b);
      if (fall) {
        if (fall.kind === 'drop') { this.falls.set(b, { lag: 0 }); return { lift: 0, squash: -0.05 }; }
        if (!f || f.from === undefined || y > f.from) this.falls.set(b, f = { from: y, lag: 0 });
        const d = f.from - y;
        f.lag = 0.25 * d / (d + 0.25); // 塌落时先慢后快，像是松动了才掉
        return { lift: f.lag, squash: 0 };
      }
      if (!f) return { lift: 0, squash: 0 };
      if (f.at === undefined) this.falls.set(b, f = { at: this.clock, lag: f.lag }); // 上一帧还在掉，这一帧落定了
      const age = this.clock - f.at;
      if (age > 0.3) { this.falls.delete(b); return { lift: 0, squash: 0 }; }
      const t = Math.max(0, age - 0.04);
      return { lift: f.lag * Math.max(0, 1 - age / 0.05), squash: age < 0.04 ? 0.13 * age / 0.04 : 0.13 * Math.exp(-13 * t) * Math.cos(24 * t) };
    }

    _block(b, col, y, fall) {
      const { ctx, s } = this;
      const size = s * TILE;
      const cx = this.X(col + 0.5);
      const { lift, squash } = this._pose(b, y, fall);
      const cy = this.Y(y + lift + 0.5);
      const [bw, bh] = [size * (1 + squash * 0.5), size * (1 - squash)];
      ctx.drawImage(this._sprite(b.type, b.level), cx - bw / 2, cy - size / 2 + (s + size) / 2 * squash, bw, bh); // 压扁时脚下不动，贴图比格子大一圈
      if (b.hp < b.maxHp * 0.66) Tiles.drawDamage(ctx, cx, cy, s, b);
      if (b.goo > 0) {
        // 黏液越剩越少，顶上的浅绿条走完就能用了
        const { goo = 6, color } = this.cfg.enemies.slime || { color: '#5dff7a' };
        const left = Math.min(1, b.goo / goo);
        Arms.goo(ctx, cx, cy, s, color, left, this.clock, b.id, calm);
        this._bar(cx, cy - s * 0.42, s * 0.74, left, '#e4ffb8');
      }
      if (b.hurt > 0) Tiles.drawFlash(ctx, cx, cy, s, b);
      if (b.hp < b.maxHp) this._bar(cx, cy + s * 0.4, s * 0.7, b.hp / b.maxHp, '#e9fbff');
    }

    /** 相邻的同种同级之间亮一个接头，一眼看出哪些已经连上、还差几块 */
    _links(board) {
      const { ctx, s } = this;
      board.forEach((b, col, row) => {
        if (b.level >= board.maxLevel || b.goo > 0) return; // 被黏住的暂时连不上
        for (const [dx, dy] of [[1, 0], [0, 1]]) {
          const o = board.get(col + dx, row + dy);
          if (!o || o.type !== b.type || o.level !== b.level || o.goo > 0) continue;
          const x = this.X(col + 0.5 + dx / 2);
          const y = this.Y(row + 0.5 + dy / 2);
          // 一小段跨过接缝的亮条，正好落在两块外壳中点的缺口里
          ctx.lineCap = 'round';
          for (const [w, c] of [[0.13, '#05080d'], [0.055, b.level ? this.types[b.type].color : '#aeb5bc']]) {
            ctx.strokeStyle = c;
            ctx.lineWidth = s * w;
            ctx.beginPath();
            ctx.moveTo(x - dx * s * 0.05, y - dy * s * 0.05);
            ctx.lineTo(x + dx * s * 0.05, y + dy * s * 0.05);
            ctx.stroke();
          }
          ctx.lineCap = 'butt';
        }
      });
    }

    _sprite(type, level) {
      return Tiles.make(type, level, Math.round(this.s * this.dpr));
    }

    _bar(cx, y, w, ratio, color) {
      const { ctx, s } = this;
      const h = Math.max(2, s * 0.06);
      ctx.fillStyle = 'rgba(0,6,10,.75)';
      ctx.fillRect(cx - w / 2 - 0.5, y - h / 2 - 0.5, w + 1, h + 1);
      ctx.fillStyle = color;
      ctx.fillRect(cx - w / 2, y - h / 2, w * Math.max(0, ratio), h);
    }

    _aim(game, view) {
      const { ctx, s } = this;
      const { rows } = this.cfg.grid;
      const { col } = view.aim;
      const ok = game.board.canDrop(col);
      const x = this.X(col);
      const top = this.Y(rows);
      ctx.fillStyle = ok ? 'rgba(95,230,255,.12)' : 'rgba(255,70,80,.25)';
      ctx.fillRect(x, top, s, rows * s);
      ctx.fillStyle = ok ? 'rgba(95,230,255,.7)' : 'rgba(255,70,80,.8)';
      ctx.fillRect(x, top, 1.5, rows * s);
      ctx.fillRect(x + s - 1.5, top, 1.5, rows * s);
      if (!ok || !view.type) return;
      const p = game.board.preview(col, view.type, view.level, view.goo);
      const size = s * TILE;
      ctx.globalAlpha = p.merge ? 0.85 : 0.6;
      const level = view.level + (p.merge ? p.tier.up : 0);
      const [cx, cy] = [this.X(col + 0.5), this.Y(p.row + 0.5)];
      ctx.drawImage(this._sprite(view.type, level), cx - size / 2, cy - size / 2, size, size);
      if (p.merge && p.tier.shield) Tiles.drawShield(ctx, cx, cy, s, { type: view.type, level }, 1);
      ctx.globalAlpha = 1;
    }

    /** 射程：瞄准时画落下（或合成）之后的，挪动时画选中那块现在的。没激活的不画 */
    _reach(game, view) {
      let at = view.picked && game.board.find(view.picked);
      let { level } = view;
      if (view.aim) {
        at = game.board.preview(view.aim.col, view.type, level, view.goo);
        if (at && at.merge) level += at.tier.up;
      }
      const { attack, color } = this.types[view.type];
      if (!at || !level || attack === 'wall') return;
      const { ctx, s } = this;
      const { cols, rows } = this.cfg.grid;
      const { range } = game._statsOf({ type: view.type, level });
      ctx.save();
      ctx.beginPath();
      ctx.rect(this.X(0), this.Y(rows), cols * s, rows * s);
      ctx.clip();
      ctx.fillStyle = ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(1, s * 0.035);
      ctx.setLineDash([s * 0.22, s * 0.16]);
      ctx.beginPath();
      if (attack === 'mine') {
        // 雷只布在墙外的地上
        const wall = Math.max(game._wallFrom(cols - 1), view.aim ? at.col : -1) + 1;
        const end = Math.min(cols, at.col + 0.5 + range);
        if (end > wall) ctx.rect(this.X(wall), this.Y(0.3), (end - wall) * s, s * 0.3 - 1);
      } else {
        ctx.arc(this.X(at.col + 0.5), this.Y(at.row + 0.5), range * s, 0, TAU);
      }
      ctx.globalAlpha = attack === 'mine' ? 0.16 : 0.055;
      ctx.fill();
      ctx.globalAlpha = 0.5;
      ctx.stroke();
      ctx.restore();
    }

    /** 瞄准时写明这一下是几合一、多得什么。最后画，不会被方块和波次标题挡住 */
    _aimLabel(game, { aim, type, level, goo }) {
      const p = game.board.preview(aim.col, type, level, goo);
      const perk = p && p.merge && this._perk(p.tier);
      if (!perk) return;
      const { s } = this;
      const { cols, rows } = this.cfg.grid;
      const up = p.row < rows - 2; // 上面让给箭头，太高了就写在下面
      const x = Math.min(cols - 1.9, Math.max(1.9, aim.col + 0.5));
      this._tag(`${p.tier.count} 合 1 · ${perk}`, this.X(x), this.Y(p.row + 0.5) + s * (up ? -0.86 : 0.86), Math.max(12, s * 0.4), p.tier.shield ? SHIELD : MERGE);
    }

    /** 带深色底的小标签 */
    _tag(text, x, y, size, color, pad = 0.9) {
      const { ctx } = this;
      ctx.font = `800 ${size}px ${FONT}`;
      const w = ctx.measureText(text).width + size * pad;
      const h = size * 1.45;
      ctx.fillStyle = 'rgba(3,12,16,.84)';
      ctx.fillRect(x - w / 2, y - h / 2, w, h);
      ctx.fillStyle = color;
      ctx.fillRect(x - w / 2, y + h / 2 - 1.5, w, 1.5);
      this._text(text, x, y, size, color);
    }

    /** 这一档比三合一多了什么 */
    _perk(tier) { return tier.up > 1 ? `升 ${tier.up} 级` : tier.shield ? '带护盾' : ''; }

    /** 场上和手里这块同种同级的打上角标；放下就能合成的列，在顶上画箭头 */
    _matchHints(game, view) {
      const { ctx, s } = this;
      const { cols, rows } = this.cfg.grid;
      const beat = 0.5 + 0.5 * Math.sin(this.clock * 5);
      const key = `${view.type}${view.level}${view.picked}${view.goo > 0}`;
      if (key !== this.hints.key || this.clock - this.hints.at > 0.15) {
        const list = [];
        for (let col = 0; col < cols; col++) {
          const p = game.board.preview(col, view.type, view.level, view.goo);
          if (p && p.merge) list.push({ col, tier: p.tier });
        }
        this.hints = { key, at: this.clock, cols: list };
      }

      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = Math.max(1.5, s * 0.055);
      ctx.globalAlpha = 0.45 + 0.4 * beat;
      ctx.beginPath();
      game.board.forEach((b, col, row) => {
        if (b.type !== view.type || b.level !== view.level || b.goo > 0) return;
        const [l, t, r, d, n] = [this.X(col) + 1, this.Y(row + 1) + 1, this.X(col + 1) - 1, this.Y(row) - 1, s * 0.24];
        ctx.moveTo(l, t + n); ctx.lineTo(l, t); ctx.lineTo(l + n, t);
        ctx.moveTo(r - n, t); ctx.lineTo(r, t); ctx.lineTo(r, t + n);
        ctx.moveTo(r, d - n); ctx.lineTo(r, d); ctx.lineTo(r - n, d);
        ctx.moveTo(l + n, d); ctx.lineTo(l, d); ctx.lineTo(l, d - n);
      });
      ctx.stroke();

      const brow = Math.max(this.Y(rows), this.top + 22); // 箭头让开顶上的通讯条
      let tagged = -9;
      for (const { col, tier } of this.hints.cols) {
        const x = this.X(col + 0.5);
        const y = brow + s * (0.12 + 0.1 * beat);
        ctx.globalAlpha = tier.up > 1 ? 0.24 : tier.shield ? 0.18 : 0.12;
        ctx.fillStyle = MERGE;
        ctx.fillRect(this.X(col), this.Y(rows), s, rows * s);
        ctx.globalAlpha = 1;
        ctx.beginPath();
        for (let i = 0; i < tier.up; i++) { // 升几级就几道箭头
          const at = y + i * s * 0.22;
          ctx.moveTo(x - s * 0.3, at); ctx.lineTo(x, at + s * 0.16); ctx.lineTo(x + s * 0.3, at);
          ctx.lineTo(x + s * 0.3, at + s * (tier.up > 1 ? 0.13 : 0.18)); ctx.lineTo(x, at + s * (tier.up > 1 ? 0.29 : 0.36)); ctx.lineTo(x - s * 0.3, at + s * (tier.up > 1 ? 0.13 : 0.18));
          ctx.closePath();
        }
        ctx.fill();
        // 比三合一更划算的列，箭头下面写明
        const perk = this._perk(tier);
        if (!perk || (view.aim && view.aim.col === col) || (s < 40 && col - tagged < 2)) continue; // 格子小就隔列写，免得挤成一串
        tagged = col;
        this._tag(perk, x, brow + s * 0.92, Math.max(9, s * 0.25), tier.shield ? SHIELD : MERGE, 0.3);
      }
      ctx.globalAlpha = 1;
    }

    _moveHints(game, view) {
      const { ctx, s } = this;
      const found = view.picked && game.board.find(view.picked);
      ctx.strokeStyle = '#ffffff';
      ctx.globalAlpha = found ? 1 : 0.35 + 0.25 * Math.sin(this.clock * 6);
      ctx.lineWidth = Math.max(1.5, s * 0.06);
      const frame = (col, row) => ctx.strokeRect(this.X(col) + s * 0.05, this.Y(row + 1) + s * 0.05, s * 0.9, s * 0.9);
      if (found) frame(found.col, found.row);
      else game.board.forEach((b, col, row) => frame(col, row));
      ctx.globalAlpha = 1;
    }

    /** 受击白闪：连续挨打（激光照着、无人机贴着切）时隔一阵才闪一下，免得一直是白的 */
    _flinch(e) {
      const f = this.flinches.get(e) || { hurt: 0, at: -9 };
      if (e.hurt > f.hurt && this.clock - f.at > 0.4) f.at = this.clock;
      f.hurt = e.hurt;
      this.flinches.set(e, f);
      return this.clock - f.at < 0.1;
    }

    _enemy(e, game) {
      const { ctx, s } = this;
      const fly = !!this.cfg.enemies[e.kind].fly;
      // 刚出来的：地上的从洞里的黑处走出来，飞的从岩壁上的蛀孔钻出来。只影响画面
      const out = Math.min(1, Math.max(0, (this.cfg.grid.cols + 0.72 - e.x) / 0.8));
      const ease = out * out * (3 - 2 * out);
      const hole = fly && out < 1 ? Scene.burrow(e.y) : null;
      const x = this.X(hole ? this.cfg.grid.cols + hole.x + (e.x - this.cfg.grid.cols - hole.x) * ease : e.x);
      const y = this.Y(hole ? hole.y + (e.y - hole.y) * ease : e.y);
      const r = e.radius * s * (hole ? 0.4 + 0.6 * ease : 1);
      const lit = game.beams.some((b) => b.tx === e.x && b.ty === e.y); // 被激光照着的已经有火花，不再闪白
      // 每只有自己的动作时钟，瘫痪时停住；climb 是升降快慢，1 是往上窜得最猛
      const pose = this.poses.get(e) || { t: 0, at: this.foeClock, y: e.y, climb: 0 };
      this.poses.set(e, pose);
      const dt = this.foeClock - pose.at;
      if (dt > 0 && !(e.stun > 0)) {
        const rate = Math.max(-1, Math.min(1, (e.y - pose.y) / dt / 3));
        pose.climb += (rate - pose.climb) * (1 - Math.exp(-dt * 9));
        pose.t += dt;
      }
      pose.at = this.foeClock;
      pose.y = e.y;
      const look = {
        t: pose.t, seed: e.seed, bob: fly ? e.bob : undefined, walked: fly ? undefined : -e.x / e.radius, climb: pose.climb, biting: e.biting, hurt: !lit && this._flinch(e),
        frozen: game.freezeLeft > 0, hpRatio: Math.max(0, e.hp / e.maxHp),
        elite: !!e.elite, charge: e.charge || 0, diving: !!e.diving, latched: !!e.latched,
      };
      if (e.diving && !calm) this._diveTail(e, pose);
      // 从走变成啃（或反过来）时两个姿势叠着过渡一下，不硬切
      if (pose.biting === undefined) pose.biting = e.biting;
      if (pose.biting !== e.biting) { pose.biting = e.biting; pose.turned = this.foeClock; }
      const turn = pose.turned === undefined ? 1 : (this.foeClock - pose.turned) / 0.16;
      if (turn < 1) {
        ctx.globalAlpha = Math.min(1, 2 - turn * 2);
        Foes.draw(ctx, e.kind, x, y, r, { ...look, biting: !e.biting, hurt: false });
        ctx.globalAlpha = Math.min(1, turn * 2);
      }
      if (out < 1) ctx.globalAlpha = Math.min(1, ease * 1.6);
      Foes.draw(ctx, e.kind, x, y, r, look);
      ctx.globalAlpha = 1;
      if (e.shield > 0 && ease > 0.4) Foes.drawShield(ctx, x, y, r, e.shield / e.maxShield, this.clock, e.seed);
      if (e.stun > 0) Foes.drawStun(ctx, x, y, r, this.clock, e.seed);
      this._mended(e, x, y, r);
      if (e.boss || ease <= 0.4) return; // 巢主的血条在战场顶上；身子还藏在洞里的不画
      const top = y - r * 1.35 - s * 0.08;
      if (e.hp < e.maxHp) this._bar(x, top, s * 0.55, e.hp / e.maxHp, '#ff5a4a');
      if (e.shield > 0 && (e.hp < e.maxHp || e.shield < e.maxShield)) this._bar(x, top - s * 0.1, s * 0.55, e.shield / e.maxShield, FOE_SHIELD);
    }

    /** 俯冲时身后拖一道短光 */
    _diveTail(e, pose) {
      const { ctx, s } = this;
      const [vx, vy] = [e.x - (pose.px ?? e.x), e.y - (pose.py ?? e.y)];
      const d = Math.hypot(vx, vy);
      [pose.px, pose.py] = [e.x, e.y];
      if (d > 1e-4) pose.dir = [vx / d, vy / d];
      if (!pose.dir) return;
      const [x, y] = [this.X(e.x), this.Y(e.y)];
      const [ex, ey] = [this.X(e.x - pose.dir[0] * 1.3), this.Y(e.y - pose.dir[1] * 1.3)];
      const g = ctx.createLinearGradient(x, y, ex, ey);
      g.addColorStop(0, this._foeColor(e.kind));
      g.addColorStop(1, 'transparent');
      ctx.save();
      ctx.globalAlpha = 0.6;
      ctx.lineCap = 'round';
      ctx.strokeStyle = g;
      ctx.lineWidth = e.radius * s * 1.1;
      ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(ex, ey); ctx.stroke();
      ctx.restore();
    }

    /** 刚被同伴回过血：身上升起两个小十字 */
    _mended(e, x, y, r) {
      const h = this.foeHeals.find((o) => Math.hypot(o.x - e.x, o.y - e.y) <= o.range);
      if (!h) return;
      const { ctx, s } = this;
      const k = (this.clock - h.at) / 0.7;
      ctx.globalAlpha = Math.min(1, (1 - k) * 2);
      ctx.fillStyle = FOE_HEAL;
      for (const d of [-1, 1]) {
        const [px, py, a] = [x + d * r * 0.55, y - r * (0.5 + k * 1.1) - (d > 0 ? s * 0.12 : 0), s * 0.09];
        ctx.fillRect(px - a, py - a / 3, a * 2, a * 0.66);
        ctx.fillRect(px - a / 3, py - a, a * 0.66, a * 2);
      }
      ctx.globalAlpha = 1;
    }

    // ---------- 预警 ----------

    /** 光束、重击、追踪弹从身上哪里发出来，场地坐标。i 是第几束 */
    _muzzle(e, i = 0) {
      const spots = Foes.muzzle(e.kind);
      const [mx, my] = spots[i % spots.length];
      return { x: e.x + mx * e.radius, y: e.y - my * e.radius };
    }

    /** 瞄准圈：四段弧从外往里收，k 到 1 时正好合上，就是挨打的那一刻 */
    _reticle(x, y, k, size = 0.5) {
      const { ctx, s } = this;
      const r = s * size * (1.45 - 0.45 * k);
      const a0 = calm ? 0 : (1 - k) * 1.6;
      ctx.beginPath();
      for (let i = 0; i < 4; i++) {
        const a = a0 + (i * TAU) / 4 + 0.3;
        ctx.moveTo(this.X(x) + Math.cos(a) * r, this.Y(y) + Math.sin(a) * r);
        ctx.arc(this.X(x), this.Y(y), r, a, a + TAU / 4 - 0.6);
      }
      // 深色垫底，压在亮的方块上也看得清
      ctx.globalAlpha = 0.55; ctx.strokeStyle = '#1a0503'; ctx.lineWidth = Math.max(3, s * 0.12); ctx.stroke();
      ctx.globalAlpha = 0.55 + 0.45 * k; ctx.strokeStyle = DANGER; ctx.lineWidth = Math.max(1.5, s * 0.06); ctx.stroke();
      ctx.globalAlpha = 1;
    }

    /** 敌人蓄力时标出要打哪：自爆画范围，光束、追踪弹、重击画连线和瞄准圈 */
    _threats(game) {
      const { ctx, s } = this;
      const blink = calm ? 1 : 0.75 + 0.25 * Math.sin(this.clock * 22);
      ctx.save();
      for (const e of game.enemies) {
        const pounding = e.hits > 0; // 连打的时候瞄准圈还留着，看得出接下来打哪几块
        if (e.dead || !(e.charge > 0 || pounding)) continue;
        const c = this.cfg.enemies[e.kind];
        const k = pounding ? 1 : Math.min(1, e.charge);
        if (c.burst) {
          const R = c.burst.radius;
          const a = Math.asin(Math.min(1, e.y / R));
          const [x, y] = [this.X(e.x), this.Y(e.y)];
          ctx.fillStyle = ctx.strokeStyle = DANGER;
          ctx.globalAlpha = 0.12;
          ctx.beginPath(); ctx.arc(x, y, R * s, Math.PI - a, TAU + a); ctx.fill();
          ctx.globalAlpha = 0.24 * blink; // 里圈涨满就炸
          const a2 = Math.asin(Math.min(1, e.y / Math.max(e.y, R * k)));
          ctx.beginPath(); ctx.arc(x, y, R * k * s, Math.PI - a2, TAU + a2); ctx.fill();
          ctx.globalAlpha = 0.95 * blink;
          ctx.lineWidth = Math.max(1.5, s * 0.05);
          ctx.beginPath(); ctx.arc(x, y, R * s, Math.PI - a, TAU + a); ctx.stroke();
          continue;
        }
        const aims = pounding ? e.marks.map((id) => game.board.find(id)).filter(Boolean).map((o) => ({ x: o.col + 0.5, y: o.row + 0.5 })) : e.aims || [];
        aims.forEach((p, i) => {
          const from = this._muzzle(e, i);
          ctx.strokeStyle = DANGER;
          ctx.globalAlpha = (0.3 + 0.6 * k) * blink;
          ctx.lineWidth = Math.max(1, s * 0.03);
          ctx.setLineDash([s * 0.16, s * 0.12]);
          ctx.lineDashOffset = calm ? 0 : -this.clock * s * 2.5;
          ctx.beginPath(); ctx.moveTo(this.X(from.x), this.Y(from.y)); ctx.lineTo(this.X(p.x), this.Y(p.y)); ctx.stroke();
          ctx.setLineDash([]);
          this._reticle(p.x, p.y, k);
        });
        if (c.dive) { // 俯冲前先顿住发亮
          this._glow(this._foeColor(e.kind), e.x, e.y, 1.1 + 0.9 * k, 0.5 * k);
          ctx.globalAlpha = 1;
        }
      }
      ctx.restore();
    }

    /** 柱兽的光束：一只眼照一块，照着的地方一直冒火花 */
    _foeRays(enemies) {
      const live = enemies.filter((e) => !e.dead && e.rays && e.rays.length);
      if (!live.length) return;
      const { ctx, s } = this;
      const beat = calm ? 1 : 1 + 0.16 * Math.sin(this.clock * 41);
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.lineCap = 'round';
      for (const e of live) {
        const color = this._foeColor(e.kind);
        ctx.beginPath();
        e.rays.forEach((p, i) => {
          const from = this._muzzle(e, i);
          ctx.moveTo(this.X(from.x), this.Y(from.y));
          ctx.lineTo(this.X(p.x), this.Y(p.y));
        });
        for (const [w, c, a] of [[0.34, color, 0.22], [0.14, color, 0.85], [0.05, '#ffffff', 0.95]]) {
          ctx.globalAlpha = a;
          ctx.strokeStyle = c;
          ctx.lineWidth = Math.max(0.8, s * w * beat);
          ctx.stroke();
        }
        const tick = calm ? 0 : Math.floor(this.clock / 0.05);
        ctx.beginPath();
        e.rays.forEach((p, i) => {
          this._glow(color, p.x, p.y, 0.95 * beat, 0.8);
          const [x, y] = [this.X(p.x), this.Y(p.y)];
          for (let n = 0; n < 4; n++) {
            const a = (tick * 2.4 + i * 1.7 + n * 1.9) % TAU;
            const d = s * (0.24 + (((tick + n) * 0.618) % 1) * 0.24);
            ctx.moveTo(x + Math.cos(a) * s * 0.1, y + Math.sin(a) * s * 0.1);
            ctx.lineTo(x + Math.cos(a) * d, y + Math.sin(a) * d);
          }
        });
        ctx.globalAlpha = 0.9;
        ctx.strokeStyle = '#ffd9c8';
        ctx.lineWidth = Math.max(0.8, s * 0.03);
        ctx.stroke();
      }
      ctx.restore();
    }

    /** 敌弹。追踪弹拖一条越来越细的尾迹，还在它要打的那块上打个圈 */
    _foeShots(shots) {
      const { ctx, s } = this;
      for (const sh of shots) {
        let angle = Math.atan2(sh.y - sh.ty, sh.tx - sh.x);
        if (sh.homing) {
          if (sh.dx || sh.dy) angle = Math.atan2(-sh.dy, sh.dx);
          const trail = this.trails.get(sh) || [];
          this.trails.set(sh, trail);
          const last = trail[trail.length - 1];
          if (!last || Math.hypot(sh.x - last[0], sh.y - last[1]) > 0.14) trail.push([sh.x, sh.y]);
          if (trail.length > 12) trail.shift();
          ctx.save();
          ctx.globalCompositeOperation = 'lighter';
          ctx.lineCap = 'round';
          ctx.strokeStyle = this._foeColor(sh.kind);
          const pts = [...trail, [sh.x, sh.y]];
          for (let i = 1; i < pts.length; i++) {
            const k = i / pts.length;
            ctx.globalAlpha = 0.55 * k;
            ctx.lineWidth = Math.max(1, s * 0.17 * k);
            ctx.beginPath(); ctx.moveTo(this.X(pts[i - 1][0]), this.Y(pts[i - 1][1])); ctx.lineTo(this.X(pts[i][0]), this.Y(pts[i][1])); ctx.stroke();
          }
          ctx.restore();
          this._reticle(sh.tx, sh.ty, Math.max(0, Math.min(1, 1 - Math.hypot(sh.tx - sh.x, sh.ty - sh.y) / 5)), 0.44);
        }
        Foes.drawShot(ctx, sh.kind, this.X(sh.x), this.Y(sh.y), s, angle, this.clock);
      }
    }

    /** 选炸弹、射线落点：圈出能打到的范围；还没按下时整个场地轻轻亮一下边，提示点哪都行 */
    _skillAim({ skill, at }) {
      const { ctx, s } = this;
      const { cols, rows } = this.cfg.grid;
      ctx.save();
      ctx.strokeStyle = ctx.fillStyle = STRIKE;
      ctx.lineWidth = Math.max(1.5, s * 0.05);
      if (!at) {
        ctx.globalAlpha = calm ? 0.6 : 0.45 + 0.3 * Math.sin(this.clock * 5);
        ctx.setLineDash([s * 0.3, s * 0.2]);
        ctx.strokeRect(this.X(0), this.Y(rows), cols * s, rows * s);
      } else if (skill === 'ray') {
        const w = this.cfg.skills.ray.width * s;
        const [x, top] = [this.X(at.x) - w / 2, this.Y(rows)];
        ctx.globalAlpha = 0.18;
        ctx.fillRect(x, top, w, rows * s);
        ctx.globalAlpha = 0.9;
        ctx.fillRect(x, top, 1.5, rows * s);
        ctx.fillRect(x + w - 1.5, top, 1.5, rows * s);
      } else {
        const [x, y, r] = [this.X(at.x), this.Y(at.y), this.cfg.skills.bomb.radius * s];
        ctx.beginPath(); ctx.arc(x, y, r, 0, TAU);
        ctx.globalAlpha = 0.16; ctx.fill();
        ctx.globalAlpha = 0.95; ctx.stroke();
        ctx.beginPath();
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { ctx.moveTo(x + dx * r * 0.55, y + dy * r * 0.55); ctx.lineTo(x + dx * r * 1.2, y + dy * r * 1.2); }
        ctx.stroke();
      }
      ctx.restore();
    }

    /** 巢主血条：战场顶上一条，护膜在上、血在下，掉血时先露出一截白 */
    _bossBar(e, dt) {
      const { ctx, s } = this;
      const { cols, rows } = this.cfg.grid;
      const c = this.cfg.enemies[e.kind];
      const ratio = Math.max(0, e.hp / e.maxHp);
      this.bossHp = this.bossHp === null ? ratio : Math.max(ratio, this.bossHp - Math.max(0.12, (this.bossHp - ratio) * 2) * dt);
      const w = Math.min(cols * s * 0.56, 460);
      const h = Math.max(5, s * 0.13);
      const x = this.X(cols / 2) - w / 2 + s * 0.6;
      const y = Math.max(h * 1.4, this.Y(rows) - h * 0.4, this.top + 26); // 让开顶上的通讯条
      ctx.fillStyle = 'rgba(3,8,12,.82)';
      ctx.fillRect(x - 2, y - h * 0.55 - 2, w + 4, h * 1.55 + 4);
      const part = (yy, hh, k, color) => { ctx.fillStyle = color; ctx.fillRect(x, yy, w * Math.max(0, Math.min(1, k)), hh); };
      part(y, h, this.bossHp, '#ffffff');
      part(y, h, ratio, '#ff4a3c');
      part(y, h * 0.35, ratio, '#ff8a6a');
      if (e.shield > 0) part(y - h * 0.55, h * 0.42, e.shield / e.maxShield, FOE_SHIELD);
      ctx.fillStyle = 'rgba(3,8,12,.7)';
      for (const k of [0.25, 0.5, 0.75]) ctx.fillRect(x + w * k - 0.75, y, 1.5, h);
      const size = Math.max(11, s * 0.32);
      ctx.save();
      this._text(c.name, x - size * (c.name.length * 0.5 + 0.7), y + h * 0.25, size, c.color);
      ctx.restore();
    }

    /** 轨道射线：从天顶照下来一整列，开头张开、收尾变细 */
    _skyRay({ x, left, time, width }) {
      const { ctx, s } = this;
      const { rows } = this.cfg.grid;
      if (!this.rayStrip) {
        this.rayStrip = document.createElement('canvas');
        this.rayStrip.width = 128;
        this.rayStrip.height = 1;
        const c = this.rayStrip.getContext('2d');
        const g = c.createLinearGradient(0, 0, 128, 0);
        for (const [at, col] of [[0, `${STRIKE}00`], [0.16, `${STRIKE}40`], [0.24, `${STRIKE}d0`], [0.34, '#dffaff'], [0.5, '#ffffff'], [0.66, '#dffaff'], [0.76, `${STRIKE}d0`], [0.84, `${STRIKE}40`], [1, `${STRIKE}00`]]) g.addColorStop(at, col);
        c.fillStyle = g;
        c.fillRect(0, 0, 128, 1);
      }
      const open = Math.min(1, (time - left) / 0.18, left / 0.3);
      const beat = calm ? 1 : 1 + 0.05 * Math.sin(this.clock * 47);
      const w = Math.max(0.08, width * 1.9 * open) * beat * s; // 亮芯约等于实际宽度，外面一圈是柔光
      const cx = this.X(x);
      const top = Math.min(0, this.Y(rows + 1));
      const floor = this.Y(0);
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = 0.72;
      ctx.drawImage(this.rayStrip, cx - w / 2, top, w, floor - top);
      if (!calm) { // 往下冲的亮纹
        ctx.fillStyle = '#ffffff';
        for (let i = 0; i < 6; i++) {
          const k = (this.clock * 3.1 + i * 0.37) % 1;
          ctx.globalAlpha = 0.5 * open;
          ctx.fillRect(cx + (((i * 0.618) % 1) - 0.5) * width * 0.8 * s, top + (floor - top) * k, Math.max(1, s * 0.04), s * 0.9);
        }
      }
      this._glow(STRIKE, x, 0.05, (width * 2.2 + 0.6) * open * beat, 0.9);
      ctx.restore();
    }

    /** 逻辑里无人机是贴到敌人正中的；画的时候让它悬在上方来回摆，切割头对着敌人 */
    _drone(d) {
      const t = this.clock;
      let { x, y } = d;
      let a = Math.PI / 3; // 闲着时切割头垂向右下
      let busy = false;
      if (d.target) {
        const e = d.target;
        const near = Math.min(1, Math.max(0, (1.1 - Math.hypot(e.x - x, e.y - y)) / 0.8));
        const side = Math.PI / 2 + Math.sin(t * 2.3 + d.owner + d.slot * 2.1) * 1.15;
        const gap = e.radius + 0.34;
        x += Math.cos(side) * gap * near;
        y += Math.sin(side) * gap * near;
        a = Math.atan2(y - e.y, e.x - x);
        busy = near > 0.6;
      }
      Arms.drone(this.ctx, this.X(x), this.Y(y), this.s, d.color, t + d.slot, busy, a);
    }

    /** 激光照着的时候一直在。同一块的几道光照同一个目标时错开，看得出有几道 */
    _beams(beams) {
      if (!beams.length) return;
      const { ctx, s } = this;
      const same = new Map();
      const hits = new Map(); // 每个目标只点一次光，照的人再多也不糊
      const byLevel = new Map();
      for (const b of beams) {
        const end = `${b.tx},${b.ty}`;
        const key = `${b.x},${b.y},${end}`;
        const n = same.get(key) || 0;
        same.set(key, n + 1);
        const off = Math.ceil(n / 2) * (n % 2 ? 0.15 : -0.15);
        if (!byLevel.has(b.level)) byLevel.set(b.level, []);
        byLevel.get(b.level).push([this.X(b.x), this.Y(b.y + off * 0.5), this.X(b.tx), this.Y(b.ty + off)]);
        hits.set(end, b);
      }
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.lineCap = 'round';
      const { color } = beams[0];
      const beat = calm ? 1 : 1 + 0.14 * Math.sin(this.clock * 38);
      for (const [level, lines] of byLevel) {
        ctx.beginPath();
        for (const [x, y, tx, ty] of lines) { ctx.moveTo(x, y); ctx.lineTo(tx, ty); }
        const w = s * (0.8 + 0.14 * level) * beat;
        for (const [k, c, a] of [[0.2, color, 0.18], [0.08, color, 0.8], [0.028, '#ffffff', 0.9]]) {
          ctx.globalAlpha = a;
          ctx.strokeStyle = c;
          ctx.lineWidth = Math.max(0.8, w * k);
          ctx.stroke();
        }
      }
      // 命中处灼出的火花
      const tick = calm ? 0 : Math.floor(this.clock / 0.05);
      ctx.beginPath();
      let i = tick % 97;
      for (const b of hits.values()) {
        this._glow(color, b.tx, b.ty, 0.42 * beat, 0.5);
        for (let n = 0; n < 3; n++) {
          const a = ((i++ * 2.399) % 1.7) * (n % 2 ? 1 : -1) + Math.atan2(this.Y(b.y) - this.Y(b.ty), this.X(b.x) - this.X(b.tx));
          const d = s * (0.18 + ((i * 0.618) % 1) * 0.2);
          const [x, y] = [this.X(b.tx), this.Y(b.ty)];
          ctx.moveTo(x + Math.cos(a) * s * 0.08, y + Math.sin(a) * s * 0.08);
          ctx.lineTo(x + Math.cos(a) * d, y + Math.sin(a) * d);
        }
      }
      ctx.globalAlpha = 0.9;
      ctx.strokeStyle = '#ffd9c8';
      ctx.lineWidth = Math.max(0.8, s * 0.03);
      ctx.stroke();
      ctx.restore();
    }

    _shots(game) {
      const { ctx, s } = this;
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      for (const sh of game.shots) {
        const { attack } = sh.from;
        Arms.shot(ctx, attack, this.X(sh.x), this.Y(sh.y), sh.dx, -sh.dy, s, sh.color);
        if (attack !== 'guard') this._glow(sh.color, sh.x, sh.y, attack === 'plasma' ? 0.95 + 0.12 * Math.sin(this.clock * 30) : 0.4, 0.5); // 光团小而淡，别把弹体冲白
      }
      ctx.restore();
    }

    _effects(dt) {
      const { ctx, s } = this;
      ctx.save();
      for (const f of this.fx) {
        f.age += dt;
        if (f.age < 0) continue; // 延后出场的
        const k = Math.min(1, f.age / f.life);
        const fade = 1 - k;
        const x = this.X(f.x);
        const y = this.Y(f.y);
        ctx.globalCompositeOperation = 'lighter';
        ctx.globalAlpha = fade;
        if (f.kind === 'beam') {
          const [tx, ty] = [this.X(f.tx), this.Y(f.ty)];
          for (const [w, c, a] of [[0.36, f.color, 0.25], [0.16, f.color, 0.8], [0.06, '#ffffff', 1]]) {
            ctx.globalAlpha = fade * a;
            ctx.strokeStyle = c;
            ctx.lineWidth = s * w * (f.width || 1) * (0.5 + fade * 0.5);
            ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(tx, ty); ctx.stroke();
          }
        } else if (f.kind === 'wave') {
          // dome：贴地的爆炸只画上半圈；inward：往里收，收拢时最亮
          const r = f.range * s * (f.inward ? 1 - k * 0.66 : 1 - fade * fade * 0.85);
          const from = f.dome ? Math.PI : 0;
          const shown = f.inward ? 0.3 + 0.7 * k : fade;
          ctx.strokeStyle = f.color;
          ctx.fillStyle = f.color;
          if (!f.thin && !f.inward) {
            ctx.globalAlpha = shown * 0.12;
            ctx.beginPath(); ctx.arc(x, y, r, from, TAU); ctx.fill();
          }
          ctx.globalAlpha = shown * (f.faint ? 0.2 : f.thin ? 0.55 : 0.9);
          ctx.lineWidth = s * (f.thin ? 0.06 : 0.12) * shown + 1;
          ctx.beginPath(); ctx.arc(x, y, r, from, TAU); ctx.stroke();
        } else if (f.kind === 'glob') { // 黏液滴
          ctx.globalCompositeOperation = 'source-over';
          ctx.globalAlpha = Math.min(1, fade * 2.5) * 0.9;
          ctx.fillStyle = f.color;
          ctx.beginPath();
          ctx.arc(this.X(f.x + f.vx * f.age), this.Y(f.y + f.vy * f.age - 6 * f.age * f.age), f.size * s, 0, TAU);
          ctx.fill();
        } else if (f.kind === 'siphon') {
          // 几团能量从方块流进飞虱嘴里
          for (let i = 0; i < 4; i++) {
            const at = k * 1.5 - i * 0.16;
            if (at <= 0 || at >= 1) continue;
            const side = Math.sin(at * Math.PI) * (i % 2 ? 0.16 : -0.16);
            this._glow(f.color, f.tx + (f.x - f.tx) * at + side, f.ty + (f.y - f.ty) * at + side * 0.5, 0.42 - i * 0.05, 0.95);
          }
        } else if (f.kind === 'white') {
          ctx.globalCompositeOperation = 'source-over';
          ctx.globalAlpha = fade * fade * f.alpha;
          ctx.fillStyle = '#fff6d8';
          ctx.fillRect(-s, -s, this.w + s * 2, this.h + s * 2);
        } else if (f.kind === 'bolt') {
          this._arc(f, fade, 2.1);
        } else if (f.kind === 'shell') {
          // 落点先圈出来，炸弹越落越快
          const at = f.y + (1 - k * k) * (this.cfg.grid.rows + 1.2 - f.y);
          ctx.globalCompositeOperation = 'source-over';
          ctx.strokeStyle = STRIKE;
          ctx.globalAlpha = 0.85;
          ctx.lineWidth = Math.max(1.5, s * 0.05);
          ctx.setLineDash([s * 0.2, s * 0.14]);
          ctx.beginPath(); ctx.arc(x, y, f.range * s, 0, TAU); ctx.stroke();
          ctx.setLineDash([]);
          ctx.globalAlpha = 0.5;
          ctx.fillStyle = f.color;
          ctx.fillRect(x - s * 0.05, this.Y(at) - s * 1.3, s * 0.1, s);
          ctx.globalAlpha = 1;
          Arms.shell(ctx, x, this.Y(at), s, f.color);
        } else if (f.kind === 'rail') {
          this._rail(f, k);
        } else if (f.kind === 'arc') {
          this._arc(f, fade);
        } else if (f.kind === 'shard') {
          const px = this.X(f.x + f.vx * f.age);
          const py = this.Y(f.y + f.vy * f.age - 4 * f.age * f.age);
          const r = f.size * s;
          const a = f.spin + f.age * 9;
          ctx.fillStyle = f.color;
          ctx.beginPath();
          for (const [da, d] of [[0, 1], [2.2, 0.7], [3.7, 0.9]]) ctx.lineTo(px + Math.cos(a + da) * r * d, py + Math.sin(a + da) * r * d);
          ctx.fill();
        } else if (f.kind === 'pillar') {
          // 五合一：一道光从落点冲到场地顶上，越往上越淡
          const top = this.Y(this.cfg.grid.rows);
          const g = ctx.createLinearGradient(0, y, 0, top);
          g.addColorStop(0, f.color);
          g.addColorStop(1, 'transparent');
          ctx.fillStyle = g;
          for (const [w, a] of [[1, 0.45], [0.42, 0.8]]) {
            const wide = s * w * (0.35 + 0.65 * fade);
            ctx.globalAlpha = fade * a;
            ctx.fillRect(x - wide / 2, top, wide, y - top);
          }
        } else if (f.kind === 'mend') {
          // 一道光从维修块流向被修的那块，那边升起几个小十字
          const [tx, ty] = [this.X(f.tx), this.Y(f.ty)];
          ctx.strokeStyle = f.color;
          ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(tx, ty);
          ctx.globalAlpha = fade * 0.4;
          ctx.lineWidth = s * 0.16;
          ctx.stroke();
          ctx.globalAlpha = fade;
          ctx.lineWidth = s * 0.06;
          ctx.setLineDash([s * 0.18, s * 0.14]);
          ctx.lineDashOffset = -f.age * s * 4;
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.fillStyle = f.color;
          for (let i = 0; i < 3; i++) {
            const px = tx + (i - 1) * s * 0.3;
            const py = ty + s * (0.2 - k * 0.7) - (i % 2) * s * 0.2;
            const a = s * 0.1;
            ctx.fillRect(px - a, py - a / 3, a * 2, a * 0.66);
            ctx.fillRect(px - a / 3, py - a, a * 0.66, a * 2);
          }
        } else if (f.kind === 'flash') {
          this._glow(f.color, f.x, f.y, f.size * (0.6 + k * 0.4), fade);
        } else if (f.kind === 'spark') {
          const px = f.x + f.vx * f.age;
          const py = f.y + f.vy * f.age - (f.gravity * f.age * f.age) / 2;
          ctx.strokeStyle = f.color;
          ctx.lineWidth = s * 0.06 * fade + 0.5;
          ctx.beginPath();
          ctx.moveTo(this.X(px), this.Y(py));
          ctx.lineTo(this.X(px - f.vx * 0.05), this.Y(py - (f.vy - f.gravity * f.age) * 0.05));
          ctx.stroke();
        } else if (f.kind === 'dust') {
          ctx.globalAlpha = fade * 0.35;
          ctx.fillStyle = '#9fd8e0';
          ctx.fillRect(x - s * (0.5 + k * 0.35), y - s * 0.05 * fade, s * (1 + k * 0.7), s * 0.05 * fade + 0.5);
        } else {
          ctx.globalCompositeOperation = 'source-over';
          if (f.kind === 'death') {
            ctx.globalAlpha = 1;
            const c = this.cfg.enemies[f.foe];
            Foes.drawDeath(ctx, f.elite ? `${f.foe}+` : f.foe, x, y, (c ? c.radius : 0.3) * f.grow * s, k, f.seed);
          } else if (f.kind === 'pull') {
            const size = s * TILE * (1 - k * 0.6);
            ctx.drawImage(this._sprite(f.type, f.level), this.X(f.x + (f.tx - f.x) * k) - size / 2, this.Y(f.y + (f.ty - f.y) * k) - size / 2, size, size);
          } else if (f.kind === 'text') {
            ctx.globalAlpha = Math.min(1, fade * 2.5);
            const pop = calm ? 1 : 1 + 0.35 * Math.max(0, 1 - f.age / 0.14); // 刚出来时顿一下
            this._text(f.text, x, this.Y(f.y + k * 0.45), s * f.size * pop, f.color);
          }
        }
      }
      ctx.restore();
      this.fx = this.fx.filter((f) => f.age < f.life);
    }

    /** 高斯：先是一道粗亮的光束，随后沿途留下一圈圈磁轨纹 */
    _rail(f, k) {
      const { ctx, s } = this;
      const [x, y, tx, ty] = [this.X(f.x), this.Y(f.y), this.X(f.tx), this.Y(f.ty)];
      const len = Math.hypot(tx - x, ty - y) || 1;
      const beam = Math.max(0, 1 - k / 0.42);
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(Math.atan2(ty - y, tx - x));
      for (const [w, c, a] of [[0.85, f.color, 0.22], [0.4, f.color, 0.8], [0.17, '#ffffff', 1]]) {
        const h = s * w * (0.3 + 0.7 * beam);
        ctx.globalAlpha = beam * a;
        ctx.fillStyle = c;
        ctx.beginPath(); // 梭形，尽头收尖
        ctx.moveTo(0, -h * 0.35); ctx.lineTo(s * 0.5, -h / 2); ctx.lineTo(len * 0.86, -h / 2); ctx.lineTo(len, 0);
        ctx.lineTo(len * 0.86, h / 2); ctx.lineTo(s * 0.5, h / 2); ctx.lineTo(0, h * 0.35);
        ctx.fill();
      }
      ctx.globalAlpha = Math.min(1, (1 - k) * 1.3) * 0.75;
      ctx.strokeStyle = f.color;
      ctx.lineWidth = s * 0.045 * (1 - k) + 0.6;
      ctx.beginPath();
      const r = s * (0.16 + 0.16 * k);
      for (let d = s * 0.7; d < len - s * 0.2; d += s * 0.62) { ctx.moveTo(d + r * 0.4, 0); ctx.ellipse(d, 0, r * 0.4, r, 0, 0, TAU); }
      ctx.moveTo(0, 0); ctx.lineTo(len, 0);
      ctx.stroke();
      ctx.restore();
    }

    /** 电弧：折线每隔一小会儿换一次走向 */
    _arc(f, fade, thick = 1) {
      const { ctx, s } = this;
      const [x, y, tx, ty] = [this.X(f.x), this.Y(f.y), this.X(f.tx), this.Y(f.ty)];
      const len = Math.hypot(tx - x, ty - y) || 1;
      const [ux, uy] = [(tx - x) / len, (ty - y) / len];
      const n = Math.max(3, Math.round(len / (s * 0.42)));
      const jig = f.seed + (calm ? 0 : Math.floor(f.age / 0.06));
      const noise = (i) => { const v = Math.sin((i + 1) * 127.1 + jig * 311.7) * 43758.5453; return (v - Math.floor(v)) * 2 - 1; };
      ctx.lineJoin = 'round';
      ctx.beginPath();
      ctx.moveTo(x, y);
      for (let i = 1; i < n; i++) {
        const off = noise(i) * s * 0.24;
        const [px, py] = [x + ((tx - x) * i) / n - uy * off, y + ((ty - y) * i) / n + ux * off];
        ctx.lineTo(px, py);
        if (noise(i + 50) > 0.45) { // 岔出去的小枝
          const b = noise(i + 90) * s * 0.42;
          ctx.lineTo(px - uy * b + ux * s * 0.2, py + ux * b + uy * s * 0.2);
          ctx.moveTo(px, py);
        }
      }
      ctx.lineTo(tx, ty);
      for (const [w, c, a] of [[0.2, f.color, 0.3], [0.09, f.color, 0.9], [0.035, '#ffffff', 1]]) {
        ctx.globalAlpha = Math.min(1, fade * 1.6) * a;
        ctx.strokeStyle = c;
        ctx.lineWidth = Math.max(0.8, s * w * thick);
        ctx.stroke();
      }
    }

    _text(text, x, y, size, color) {
      const { ctx } = this;
      ctx.font = `800 ${size}px ${FONT}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.lineJoin = 'round';
      ctx.lineWidth = size * 0.2;
      ctx.strokeStyle = 'rgba(2,10,14,.85)';
      ctx.strokeText(text, x, y);
      ctx.fillStyle = color;
      ctx.fillText(text, x, y);
    }

    /** 波次标题：细线加文字，不铺底，不挡最高一行的敌人。上面小字是第几波，大字是这一波的主题 */
    _banner(dt, game) {
      if (!this.banner) return;
      const { ctx, s } = this;
      const { cols, rows } = this.cfg.grid;
      const b = this.banner;
      b.age += dt;
      const { age, color, life = 1.9 } = b;
      if (age > life) { this.banner = null; return; }
      if (b.wave !== undefined) {
        const { name } = game.waves[b.wave] || {};
        if (name) [b.small, b.text] = [b.text, name];
        delete b.wave;
      }
      const open = Math.min(1, age * 4);
      const x = this.X(cols / 2);
      const y = this.Y(rows - 2.2);
      const half = s * (b.big ? 6 : 4.5) * open;
      const tall = s * (b.big ? 0.95 : b.small ? 0.78 : 0.62);
      ctx.globalAlpha = Math.min(1, (life - age) * 2.5) * open;
      ctx.fillStyle = color;
      ctx.fillRect(x - half, y - tall, half * 2, 1.5);
      ctx.fillRect(x - half, y + tall, half * 2, 1.5);
      const pop = b.big && !calm ? 1 + 0.5 * Math.max(0, 1 - age / 0.25) : 1; // 巢主登场时砸进来
      if (b.small) this._text(b.small, x, y - s * (b.big ? 0.58 : 0.42), Math.max(11, s * 0.36), color);
      this._text(b.text, x, y + (b.small ? s * 0.22 : 0), s * (b.big ? 0.95 : 0.78) * pop, '#ffffff');
      ctx.globalAlpha = 1;
    }
  }

  return Renderer;
})();
