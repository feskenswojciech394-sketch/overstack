/* 画面：只读取游戏状态，不修改。方块贴图预先画好缓存，避免手机上逐帧算发光。 */
var Renderer = (() => {
  const TAU = Math.PI * 2;
  const MARGIN = { left: 1.05, right: 0.4, top: 0.15, bottom: 0.4 }; // 单位：格

  function polygon(ctx, x, y, r, n, start = -Math.PI / 2, inner = 0) {
    const steps = inner ? n * 2 : n;
    for (let i = 0; i < steps; i++) {
      const a = start + (i / steps) * TAU;
      const rr = inner && i % 2 ? r * inner : r;
      ctx[i ? 'lineTo' : 'moveTo'](x + Math.cos(a) * rr, y + Math.sin(a) * rr);
    }
    ctx.closePath();
  }

  /** 把图形画成路径并填充 */
  function drawShape(ctx, shape, x, y, r) {
    ctx.beginPath();
    switch (shape) {
      case 'triangle': polygon(ctx, x, y + r * 0.15, r * 1.12, 3); break;
      case 'circle': ctx.arc(x, y, r * 0.88, 0, TAU); break;
      case 'diamond': polygon(ctx, x, y, r * 1.1, 4); break;
      case 'cross': {
        const a = r * 0.32;
        const b = r * 0.95;
        ctx.rect(x - a, y - b, a * 2, b * 2);
        ctx.rect(x - b, y - a, b - a, a * 2);
        ctx.rect(x + a, y - a, b - a, a * 2);
        break;
      }
      case 'square': ctx.rect(x - r * 0.75, y - r * 0.75, r * 1.5, r * 1.5); break;
      case 'pentagon': polygon(ctx, x, y, r, 5); break;
      case 'hexagon': polygon(ctx, x, y, r, 6, 0); break;
      case 'star': polygon(ctx, x, y, r * 1.15, 5, -Math.PI / 2, 0.45); break;
      case 'ring':
        ctx.arc(x, y, r * 0.95, 0, TAU);
        ctx.moveTo(x + r * 0.5, y);
        ctx.arc(x, y, r * 0.5, 0, TAU, true);
        break;
      case 'hourglass':
        ctx.moveTo(x - r * 0.8, y - r * 0.9); ctx.lineTo(x + r * 0.8, y - r * 0.9);
        ctx.lineTo(x - r * 0.8, y + r * 0.9); ctx.lineTo(x + r * 0.8, y + r * 0.9);
        ctx.closePath();
        break;
    }
    ctx.fill();
  }

  /** 队列和暂存格里的图标 */
  function drawIcon(canvas, type) {
    const size = canvas.width;
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, size, size);
    if (!type) return;
    ctx.fillStyle = type.color;
    drawShape(ctx, type.shape, size / 2, size / 2, size * 0.34);
  }

  class Renderer {
    constructor(canvas, config) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d');
      this.cfg = config;
      this.types = Object.fromEntries(config.blocks.map((t) => [t.id, t]));
      this.sprites = new Map();
      this.reset();
    }

    reset() {
      this.fx = [];
      this.clock = 0;
      this.banner = null;
    }

    /** 在给定空间里放下整个场地，返回画布的 CSS 尺寸 */
    resize(maxW, maxH, dpr) {
      const { cols, rows } = this.cfg.grid;
      const s = Math.max(8, Math.floor(Math.min(
        maxW / (cols + MARGIN.left + MARGIN.right),
        maxH / (rows + MARGIN.top + MARGIN.bottom),
      ) * dpr) / dpr);
      const w = s * (cols + MARGIN.left + MARGIN.right);
      const h = s * (rows + MARGIN.top + MARGIN.bottom);
      this.dpr = dpr;
      this.s = s;
      this.w = w;
      this.h = h;
      this.canvas.width = Math.round(w * dpr);
      this.canvas.height = Math.round(h * dpr);
      this.canvas.style.width = `${w}px`;
      this.canvas.style.height = `${h}px`;
      this.sprites.clear();
      return { w, h };
    }

    X(col) { return (MARGIN.left + col) * this.s; }
    Y(y) { return this.h - (MARGIN.bottom + y) * this.s; }

    /** 画布内坐标 → 格子；左右边缘外一点也算到最近的列，方便拇指操作 */
    cellAt(px, py) {
      const { cols, rows } = this.cfg.grid;
      if (px < 0 || py < 0 || px > this.w || py > this.h) return null;
      const col = Math.floor(px / this.s - MARGIN.left);
      const row = Math.floor((this.h - py) / this.s - MARGIN.bottom);
      return { col: Math.min(cols - 1, Math.max(0, col)), row: Math.min(rows - 1, Math.max(0, row)) };
    }

    // ---------- 贴图 ----------

    sprite(typeId, level) {
      const key = typeId + level;
      if (this.sprites.has(key)) return this.sprites.get(key);
      const t = this.types[typeId];
      const px = this.s * this.dpr;
      const c = document.createElement('canvas');
      c.width = c.height = Math.ceil(px * 1.7);
      const ctx = c.getContext('2d');
      const mid = c.width / 2;
      const half = px * 0.46;
      const body = () => { ctx.beginPath(); ctx.roundRect(mid - half, mid - half, half * 2, half * 2, px * 0.14); };
      const tank = t.attack === 'heal'; // 肉盾画双层框，一眼看出是硬的
      const innerFrame = (color) => {
        ctx.strokeStyle = color;
        ctx.lineWidth = px * 0.05;
        ctx.beginPath();
        ctx.roundRect(mid - half * 0.74, mid - half * 0.74, half * 1.48, half * 1.48, px * 0.05);
        ctx.stroke();
      };
      if (level > 0) {
        ctx.shadowColor = t.color;
        ctx.shadowBlur = px * (0.2 + 0.08 * Math.min(3, level));
        ctx.fillStyle = t.color;
        body(); ctx.fill();
        ctx.shadowBlur = 0;
        ctx.fillStyle = `rgba(13,10,28,${Math.max(0.4, 0.95 - level * 0.15)})`; // 等级越高底色越亮
        ctx.beginPath();
        ctx.roundRect(mid - half * 0.86, mid - half * 0.86, half * 1.72, half * 1.72, px * 0.09);
        ctx.fill();
        if (tank) innerFrame(t.color);
        ctx.shadowBlur = px * 0.22;
        ctx.fillStyle = t.color;
        drawShape(ctx, t.shape, mid, mid, px * 0.25);
        ctx.shadowBlur = 0;
        ctx.fillStyle = 'rgba(255,255,255,.45)';
        drawShape(ctx, t.shape, mid, mid, px * 0.13);
        // 左上角起的白点数就是等级
        ctx.fillStyle = '#fff';
        for (let i = 0; i < level; i++) {
          ctx.beginPath();
          ctx.arc(mid - half * 0.62 + i * px * 0.14, mid - half * 0.66, px * 0.052, 0, TAU);
          ctx.fill();
        }
      } else {
        ctx.fillStyle = '#34324a';
        body(); ctx.fill();
        ctx.lineWidth = px * 0.035;
        ctx.strokeStyle = '#5b5874';
        ctx.stroke();
        if (tank) innerFrame('#8582a0');
        ctx.fillStyle = '#a5a2bb';
        drawShape(ctx, t.shape, mid, mid, px * 0.25);
      }
      this.sprites.set(key, c);
      return c;
    }

    // ---------- 特效 ----------

    consume(events) {
      const add = (life, o) => this.fx.push({ ...o, life, age: 0 });
      const burst = (x, y, color, n, speed) => {
        for (let i = 0; i < n; i++) {
          const a = Math.random() * TAU;
          const v = speed * (0.4 + Math.random() * 0.6);
          add(0.45, { kind: 'spark', x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, color });
        }
      };
      for (const e of events) {
        switch (e.type) {
          case 'laser': add(0.14, { ...e, kind: 'beam' }); break;
          case 'pulse': add(0.4, { ...e, kind: 'ring' }); break;
          case 'heal': add(0.4, { ...e, kind: 'ring', range: 1.4 }); break;
          case 'hit': burst(e.x, e.y, e.color, 4, 2); break;
          case 'kill': burst(e.x, e.y, '#efe9ff', 9, 3); break;
          case 'blast':
            add(0.4, { kind: 'ring', x: e.x, y: e.y, range: 1, color: '#ff7ae0' });
            burst(e.x, e.y, '#ff7ae0', 14, 4.5);
            break;
          case 'blockBreak': burst(e.col + 0.5, e.row + 0.5, e.block.level ? this.types[e.block.type].color : '#8a87a3', 10, 3); break;
          case 'baseHit': add(0.5, { kind: 'baseHit' }); break;
          case 'merge': {
            const x = e.col + 0.5;
            const y = e.row + 0.5;
            for (const c of e.consumed) add(0.22, { kind: 'pull', x: c.col + 0.5, y: c.row + 0.5, tx: x, ty: y, type: e.block.type, level: e.level });
            add(0.45, { kind: 'ring', x, y, range: 1.3, color: e.color });
            burst(x, y, e.color, 12, 4);
            if (e.chain > 1) add(1.3, { kind: 'text', x, y: y + 0.6, text: `连锁 ×${e.chain}`, color: e.color, size: 0.6 + e.chain * 0.12 });
            else if (e.level > 1) add(1, { kind: 'text', x, y: y + 0.6, text: `升到 ${e.level} 级`, color: e.color, size: 0.55 });
            else if (e.air) add(0.9, { kind: 'text', x, y: y + 0.6, text: '空中合成', color: e.color, size: 0.45 });
            break;
          }
          case 'wave': this.banner = { text: `警报 · 第 ${e.wave + 1} 波来袭`, color: 'rgba(200,24,48,.85)', age: 0 }; break;
          case 'lastStand':
            this.banner = { text: '最后防线启动！敌人被推回，队列已补满', color: 'rgba(28,110,190,.9)', age: 0 };
            add(0.8, { kind: 'ring', x: -0.5, y: 3, range: 12, color: '#bfe6ff' });
            break;
        }
      }
      if (this.fx.length > 400) this.fx.splice(0, this.fx.length - 400);
    }

    // ---------- 逐帧 ----------

    /** view: { aim: {col}|null, type, level, picked: blockId|null, moving } */
    draw(game, view, dt) {
      const { ctx, s } = this;
      this.clock += dt;
      ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      ctx.clearRect(0, 0, this.w, this.h);
      this._field(game);
      if (view.aim) this._aim(game, view);
      game.board.forEach((b, col, row) => this._block(b, col, row));
      for (const f of game.board.falling) if (f.y < game.board.rows + 0.6) this._block(f.block, f.col, f.y);
      if (view.moving) this._moveHints(game, view);
      for (const e of game.enemies) this._enemy(e, game);
      for (const sh of game.shots) {
        ctx.strokeStyle = sh.color;
        ctx.lineWidth = s * 0.13;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(this.X(sh.x - sh.dx * 0.35), this.Y(sh.y - sh.dy * 0.35));
        ctx.lineTo(this.X(sh.x), this.Y(sh.y));
        ctx.stroke();
      }
      this._effects(dt);
      if (game.freezeLeft > 0) {
        ctx.fillStyle = 'rgba(150,220,255,.1)';
        ctx.fillRect(this.X(0), 0, this.w, this.h);
      }
      this._banner(dt);
    }

    _field(game) {
      const { ctx, s } = this;
      const { cols, rows } = this.cfg.grid;
      const top = this.Y(rows);
      const ground = this.Y(0);
      ctx.fillStyle = '#171330';
      ctx.fillRect(this.X(0), top, cols * s, ground - top);
      ctx.fillStyle = '#1c1839';
      for (let c = 0; c < cols; c += 2) ctx.fillRect(this.X(c), top, s, ground - top);
      ctx.strokeStyle = 'rgba(170,160,230,.09)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let r = 1; r < rows; r++) { ctx.moveTo(this.X(0), this.Y(r)); ctx.lineTo(this.X(cols), this.Y(r)); }
      ctx.stroke();
      ctx.fillStyle = '#4a4470';
      ctx.fillRect(0, ground, this.w, Math.max(2, s * 0.08));

      // 基地：一根能量柱，高度就是剩余血量
      const ratio = game.baseHp / this.cfg.base.hp;
      const x = s * 0.2;
      const w = s * 0.62;
      const color = ratio > 0.35 ? '#e8e2ff' : '#ff4d5e';
      ctx.fillStyle = '#26214a';
      ctx.beginPath(); ctx.roundRect(x, top, w, ground - top, s * 0.16); ctx.fill();
      if (ratio > 0) {
        const h = (ground - top) * ratio;
        ctx.globalAlpha = 0.16;
        ctx.fillStyle = color;
        ctx.beginPath(); ctx.roundRect(x - s * 0.12, ground - h - s * 0.1, w + s * 0.24, h + s * 0.1, s * 0.2); ctx.fill();
        ctx.globalAlpha = 1;
        ctx.beginPath(); ctx.roundRect(x, ground - h, w, h, s * 0.16); ctx.fill();
      }
      // 最后防线还没用掉时，标出触发的血量线
      if (game.settings.rescue && !game.lastStandUsed) {
        const ly = ground - (ground - top) * this.cfg.rescue.lastStand.hpRatio;
        ctx.fillStyle = '#3b9bf0';
        ctx.fillRect(x - s * 0.1, ly - s * 0.04, w + s * 0.2, s * 0.08);
      }
    }

    _block(b, col, y) {
      const { ctx, s } = this;
      const size = s * 1.7;
      const cx = this.X(col + 0.5);
      const cy = this.Y(y + 0.5);
      ctx.drawImage(this.sprite(b.type, b.level), cx - size / 2, cy - size / 2, size, size);
      if (b.hurt > 0) {
        ctx.fillStyle = 'rgba(255,255,255,.35)';
        ctx.fillRect(cx - s * 0.46, cy - s * 0.46, s * 0.92, s * 0.92);
      }
      if (b.hp < b.maxHp) this._bar(cx, cy + s * 0.38, s * 0.72, b.hp / b.maxHp, '#fff');
    }

    _bar(cx, y, w, ratio, color) {
      const { ctx, s } = this;
      const h = Math.max(2, s * 0.07);
      ctx.fillStyle = 'rgba(0,0,0,.6)';
      ctx.fillRect(cx - w / 2, y - h / 2, w, h);
      ctx.fillStyle = color;
      ctx.fillRect(cx - w / 2, y - h / 2, w * Math.max(0, ratio), h);
    }

    _aim(game, view) {
      const { ctx, s } = this;
      const { rows } = this.cfg.grid;
      const { col } = view.aim;
      const ok = game.board.canDrop(col);
      ctx.fillStyle = ok ? 'rgba(255,255,255,.1)' : 'rgba(255,77,94,.22)';
      ctx.fillRect(this.X(col), this.Y(rows), s, rows * s);
      if (!ok || !view.type) return;
      const p = game.board.preview(col, view.type, view.level);
      ctx.globalAlpha = p.merge ? 0.75 : 0.5;
      const size = s * 1.7;
      ctx.drawImage(this.sprite(view.type, view.level + (p.merge ? 1 : 0)), this.X(col + 0.5) - size / 2, this.Y(p.row + 0.5) - size / 2, size, size);
      ctx.globalAlpha = 1;
    }

    _moveHints(game, view) {
      const { ctx, s } = this;
      const found = view.picked && game.board.find(view.picked);
      ctx.strokeStyle = '#fff';
      ctx.globalAlpha = found ? 1 : 0.35 + 0.25 * Math.sin(this.clock * 6);
      ctx.lineWidth = Math.max(1.5, s * 0.06);
      const frame = (col, row) => ctx.strokeRect(this.X(col) + s * 0.06, this.Y(row + 1) + s * 0.06, s * 0.88, s * 0.88);
      if (found) frame(found.col, found.row);
      else game.board.forEach((b, col, row) => frame(col, row));
      ctx.globalAlpha = 1;
    }

    _enemy(e, game) {
      const { ctx, s } = this;
      const frozen = game.freezeLeft > 0;
      const t = frozen ? 0 : this.clock;
      const r = e.radius * s;
      const x = this.X(e.x);
      let y = this.Y(e.y);
      if (e.kind === 'jelly') {
        y += Math.sin(t * 4 + e.seed * TAU) * s * 0.06;
        const color = e.hurt > 0 ? '#fff' : frozen ? '#a9e4ff' : '#ff7ae0';
        ctx.fillStyle = color;
        ctx.globalAlpha = 0.2;
        ctx.beginPath(); ctx.arc(x, y, r * 1.5, 0, TAU); ctx.fill();
        ctx.globalAlpha = 1;
        ctx.beginPath(); ctx.arc(x, y, r, Math.PI, 0); ctx.closePath(); ctx.fill();
        ctx.strokeStyle = color;
        ctx.lineWidth = s * 0.06;
        ctx.lineCap = 'round';
        ctx.beginPath();
        for (let i = -1; i <= 1; i++) {
          const lx = x + i * r * 0.6;
          ctx.moveTo(lx, y);
          ctx.quadraticCurveTo(lx + Math.sin(t * 7 + i) * r * 0.4, y + r * 0.6, lx + r * 0.15, y + r * 1.05);
        }
        ctx.stroke();
      } else {
        // 贴地的棱角装甲，左侧一对会开合的颚；几个叠在一起时稍微错开
        const ox = x + (e.seed - 0.5) * s * 0.22;
        const open = e.biting ? 0.1 + 0.35 * Math.abs(Math.sin(t * 9 + e.seed * 9)) : 0.15;
        const path = (pts) => {
          ctx.beginPath();
          pts.forEach(([px, py], n) => ctx[n ? 'lineTo' : 'moveTo'](ox + px * r, y + py * r));
          ctx.closePath(); ctx.fill(); ctx.stroke();
        };
        ctx.fillStyle = e.hurt > 0 ? '#fff' : frozen ? '#a9e4ff' : '#cfc4ff';
        ctx.strokeStyle = '#171330';
        ctx.lineWidth = s * 0.04;
        ctx.lineJoin = 'round';
        path([[-0.45, 0.1], [-1.15, 0.05 - open], [-0.4, -0.5]]);
        path([[-0.45, 0.2], [-1.15, 0.35 + open * 0.6], [-0.4, 0.8]]);
        path([[-0.5, 0.95], [-0.5, -0.45], [0, -0.95], [0.45, -0.6], [0.65, -0.85], [1, 0.1], [1, 0.95]]);
        ctx.fillStyle = '#ff4d5e';
        ctx.fillRect(ox - r * 0.3, y - r * 0.3, r * 0.5, r * 0.2);
      }
      if (e.hp < e.maxHp) this._bar(x, y - r - s * 0.12, s * 0.6, e.hp / e.maxHp, '#ff4d5e');
    }

    _effects(dt) {
      const { ctx, s } = this;
      for (const f of this.fx) {
        f.age += dt;
        const k = Math.min(1, f.age / f.life);
        ctx.globalAlpha = 1 - k;
        if (f.kind === 'beam') {
          for (const [w, c] of [[0.24, f.color], [0.07, '#fff']]) {
            ctx.strokeStyle = c;
            ctx.lineWidth = s * w;
            ctx.beginPath(); ctx.moveTo(this.X(f.x), this.Y(f.y)); ctx.lineTo(this.X(f.tx), this.Y(f.ty)); ctx.stroke();
          }
        } else if (f.kind === 'ring') {
          ctx.strokeStyle = f.color;
          ctx.lineWidth = s * 0.14 * (1 - k) + 1;
          ctx.beginPath(); ctx.arc(this.X(f.x), this.Y(f.y), f.range * s * (0.25 + 0.75 * k), 0, TAU); ctx.stroke();
        } else if (f.kind === 'spark') {
          const r = s * 0.09 * (1 - k * 0.6);
          ctx.fillStyle = f.color;
          ctx.fillRect(this.X(f.x + f.vx * f.age) - r, this.Y(f.y + f.vy * f.age) - r, r * 2, r * 2);
        } else if (f.kind === 'pull') {
          const size = s * 1.7 * (1 - k * 0.6);
          const x = f.x + (f.tx - f.x) * k;
          const y = f.y + (f.ty - f.y) * k;
          ctx.drawImage(this.sprite(f.type, f.level), this.X(x) - size / 2, this.Y(y) - size / 2, size, size);
        } else if (f.kind === 'baseHit') {
          ctx.fillStyle = 'rgba(255,77,94,.6)';
          ctx.fillRect(0, 0, s * 1.05, this.h);
        } else if (f.kind === 'text') {
          ctx.globalAlpha = Math.min(1, (1 - k) * 2);
          this._text(f.text, this.X(f.x), this.Y(Math.min(this.cfg.grid.rows - 0.6, f.y + k * 0.8)), s * f.size, f.color);
        }
      }
      ctx.globalAlpha = 1;
      this.fx = this.fx.filter((f) => f.age < f.life);
    }

    _text(text, x, y, size, color) {
      const { ctx } = this;
      ctx.font = `800 ${size}px system-ui, "PingFang SC", "Noto Sans SC", sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const half = ctx.measureText(text).width / 2 + 4;
      const cx = Math.min(this.w - half, Math.max(half, x));
      ctx.lineJoin = 'round';
      ctx.lineWidth = size * 0.22;
      ctx.strokeStyle = '#0f0c20';
      ctx.strokeText(text, cx, y);
      ctx.fillStyle = color;
      ctx.fillText(text, cx, y);
    }

    _banner(dt) {
      if (!this.banner) return;
      const { ctx, s } = this;
      this.banner.age += dt;
      const a = this.banner.age;
      if (a > 2) { this.banner = null; return; }
      ctx.globalAlpha = Math.min(1, (2 - a) * 2);
      ctx.fillStyle = this.banner.color;
      const y = this.Y(6.4);
      ctx.fillRect(this.X(0), y - s * 0.45, this.cfg.grid.cols * s, s * 0.9);
      this._text(this.banner.text, this.X(this.cfg.grid.cols / 2), y, s * 0.55, '#fff');
      ctx.globalAlpha = 1;
    }
  }

  Renderer.drawIcon = drawIcon;
  return Renderer;
})();
