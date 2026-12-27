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

  // ---------- 颜色和小工具 ----------

  const INK = '#140f2a'; // 统一的描边色
  const TILE = 1.7;      // 方块贴图边长（格），多出来的是发光边距

  const mixes = new Map();
  /** 两个 #rrggbb 按比例混合，结果有缓存 */
  function mix(a, b, k) {
    const key = a + b + k;
    if (!mixes.has(key)) {
      const ch = (c, i) => parseInt(c.slice(1 + i * 2, 3 + i * 2), 16);
      mixes.set(key, `#${[0, 1, 2].map((i) => Math.round(ch(a, i) + (ch(b, i) - ch(a, i)) * k).toString(16).padStart(2, '0')).join('')}`);
    }
    return mixes.get(key);
  }

  /** 固定种子的随机数，保证贴图每次画出来都一样 */
  function seeded(n) {
    let a = (n * 7919 + 13) >>> 0;
    return () => {
      a = (Math.imul(a, 1664525) + 1013904223) >>> 0;
      return a / 4294967296;
    };
  }

  function offscreen(w, h) {
    return Object.assign(document.createElement('canvas'), { width: Math.max(1, Math.ceil(w)), height: Math.max(1, Math.ceil(h)) });
  }

  // ---------- 方块贴图 ----------

  /**
   * 画一个方块，返回带发光边距的离屏画布（边长 px × TILE）。
   * px 是一格的像素数；tinted 时 0 级方块的图形用种类颜色，方便在队列里辨认。
   */
  function makeTile(type, level, px, tinted = false) {
    const c = offscreen(px * TILE, px * TILE);
    const ctx = c.getContext('2d');
    ctx.translate(c.width / 2, c.height / 2);
    ctx.scale(px, px); // 以下单位都是格，只有 shadowBlur 是像素
    const tank = type.attack === 'heal';
    if (level > 0) crystalTile(ctx, type, Math.min(5, level), px, tank);
    else stoneTile(ctx, type, tank, tinted);
    return c;
  }

  const box = (ctx, h, r) => { ctx.beginPath(); ctx.roundRect(-h, -h, h * 2, h * 2, r); };

  function linear(ctx, h, stops) {
    const g = ctx.createLinearGradient(-h * 0.5, -h, h * 0.5, h);
    stops.forEach((color, i) => g.addColorStop(i / (stops.length - 1), color));
    return g;
  }

  /** 四条梯形边：上、左受光，右、下背光 */
  function bevel(ctx, h, w, [top, left, right, bottom]) {
    const i = h - w;
    const side = (color, ...p) => {
      ctx.fillStyle = color;
      ctx.beginPath();
      for (let n = 0; n < 8; n += 2) ctx[n ? 'lineTo' : 'moveTo'](p[n], p[n + 1]);
      ctx.fill();
    };
    side(left, -h, -h, -i, -i, -i, i, -h, h);
    side(right, h, -h, i, -i, i, i, h, h);
    side(top, -h, -h, h, -h, i, -i, -i, -i);
    side(bottom, -h, h, h, h, i, i, -i, i);
  }

  /** 肉盾四角的包角和铆钉 */
  function armorCorners(ctx, h, plate, rivet) {
    for (const [sx, sy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
      ctx.fillStyle = plate;
      ctx.strokeStyle = INK;
      ctx.lineWidth = 0.025;
      ctx.beginPath();
      for (const [n, [x, y]] of [[1, 1], [0.32, 1], [0.32, 0.74], [0.74, 0.32], [1, 0.32]].entries()) ctx[n ? 'lineTo' : 'moveTo'](sx * h * x, sy * h * y);
      ctx.closePath(); ctx.fill(); ctx.stroke();
      ctx.fillStyle = rivet;
      ctx.beginPath(); ctx.arc(sx * h * 0.8, sy * h * 0.8, 0.036, 0, TAU); ctx.fill();
    }
  }

  function stoneTile(ctx, type, tank, tinted) {
    const h = tank ? 0.49 : 0.46;
    const rnd = seeded(type.id.length * 31 + type.id.charCodeAt(0) + type.id.charCodeAt(type.id.length - 1));
    ctx.save();
    box(ctx, h, tank ? 0.05 : 0.09);
    ctx.fillStyle = linear(ctx, h, tank ? ['#5b5974', '#3a3850'] : ['#4c4a63', '#33314a']);
    ctx.fill();
    ctx.clip();
    // 石面的麻点
    for (let i = 0; i < 26; i++) {
      ctx.fillStyle = i % 2 ? 'rgba(255,255,255,.07)' : 'rgba(8,5,24,.22)';
      const d = 0.02 + rnd() * 0.035;
      ctx.fillRect((rnd() - 0.5) * 0.9, (rnd() - 0.5) * 0.9, d * 1.6, d);
    }
    // 砖缝；中间留给图形
    ctx.strokeStyle = 'rgba(12,8,30,.5)';
    ctx.lineWidth = 0.03;
    ctx.beginPath();
    for (const [x, y, x2, y2] of [[-h, -0.12, -0.27, -0.12], [0.27, -0.12, h, -0.12], [-h, 0.17, -0.27, 0.17], [0.27, 0.17, h, 0.17], [0.1, -h, 0.1, -0.3], [-0.12, 0.3, -0.12, h]]) {
      ctx.moveTo(x, y); ctx.lineTo(x2, y2);
    }
    ctx.stroke();
    bevel(ctx, h, tank ? 0.1 : 0.065, ['#8f8caa', '#706d8b', '#29273c', '#1f1d30']);
    ctx.restore();
    if (tank) armorCorners(ctx, h, '#77748f', '#c3c0d6');
    // 图形刻在凹槽里
    ctx.fillStyle = 'rgba(14,10,32,.55)';
    ctx.beginPath(); ctx.arc(0, 0, 0.32, 0, TAU); ctx.fill();
    ctx.fillStyle = '#0f0b22';
    drawShape(ctx, type.shape, 0.015, 0.03, 0.26);
    ctx.fillStyle = tinted ? type.color : '#b3b0c8';
    drawShape(ctx, type.shape, 0, 0, 0.25);
    ctx.fillStyle = 'rgba(255,255,255,.22)';
    drawShape(ctx, type.shape, -0.01, -0.02, 0.14);
  }

  function crystalTile(ctx, type, level, px, tank) {
    const h = tank ? 0.485 : 0.455;
    const { color } = type;
    const light = mix(color, '#ffffff', 0.6);
    const deep = mix(color, '#0d0a1c', 0.6);
    const rim = level > 2 ? '#fff3c4' : color; // 3 级起换成亮金边
    ctx.shadowColor = color;
    ctx.shadowBlur = px * (0.12 + 0.07 * level);

    // 3 级起四边伸出晶刺，剪影就和低级不同
    if (level > 2) {
      ctx.fillStyle = light;
      for (let i = 0; i < 4; i++) {
        ctx.beginPath();
        ctx.moveTo(-0.15, -h + 0.03); ctx.lineTo(0, -h - (level > 3 ? 0.17 : 0.12)); ctx.lineTo(0.15, -h + 0.03);
        ctx.fill();
        ctx.rotate(TAU / 4);
      }
    }
    ctx.fillStyle = linear(ctx, h, [light, color, mix(color, '#0d0a1c', 0.35)]);
    box(ctx, h, tank ? 0.06 : 0.13); ctx.fill();
    ctx.shadowBlur = 0;

    // 晶体腔：等级越高越亮
    const i = h - (tank ? 0.1 : 0.055);
    const glow = ctx.createRadialGradient(0, 0, 0.05, 0, 0, i * 1.25);
    glow.addColorStop(0, mix('#0d0a1c', color, [0, 0.26, 0.6, 0.72, 0.8, 0.88][level]));
    glow.addColorStop(1, mix('#0d0a1c', color, [0, 0.05, 0.2, 0.26, 0.32, 0.4][level]));
    ctx.save();
    ctx.fillStyle = glow;
    box(ctx, i, 0.08); ctx.fill(); ctx.clip();
    // 切面
    ctx.fillStyle = 'rgba(255,255,255,.09)';
    ctx.beginPath(); ctx.moveTo(-i, -i); ctx.lineTo(i * 0.5, -i); ctx.lineTo(-i, i * 0.5); ctx.fill();
    ctx.strokeStyle = light;
    ctx.globalAlpha = 0.14 + level * 0.05;
    ctx.lineWidth = 0.02;
    ctx.beginPath();
    for (let n = 0; n < 4 + level * 2; n++) {
      const a = (n / (4 + level * 2)) * TAU + 0.4;
      ctx.moveTo(Math.cos(a) * 0.3, Math.sin(a) * 0.3); ctx.lineTo(Math.cos(a), Math.sin(a));
    }
    ctx.stroke();
    ctx.restore();

    // 2 级起加一圈亮线和四角卡扣
    if (level > 1) {
      ctx.strokeStyle = rim;
      ctx.lineWidth = level > 2 ? 0.045 : 0.03;
      box(ctx, i - 0.005, 0.08); ctx.stroke();
    }
    if (tank) armorCorners(ctx, h, level > 2 ? rim : level > 1 ? mix(color, '#ffffff', 0.4) : mix(color, '#0d0a1c', 0.5), level > 1 ? deep : light);
    else if (level > 1) {
      ctx.fillStyle = rim;
      for (let n = 0; n < 4; n++) {
        ctx.beginPath(); ctx.moveTo(h, h); ctx.lineTo(h - 0.24, h); ctx.lineTo(h, h - 0.24); ctx.fill();
        ctx.rotate(TAU / 4);
      }
    }
    if (level > 3) {
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = 0.022;
      for (let n = 4; n <= level; n++) { ctx.beginPath(); ctx.arc(0, 0, 0.33 + (n - 4) * 0.045, 0, TAU); ctx.stroke(); }
    }

    // 图形
    const r = 0.23 + Math.min(3, level) * 0.012;
    ctx.fillStyle = INK;
    drawShape(ctx, type.shape, 0, 0.015, r + 0.05);
    ctx.shadowBlur = px * 0.2;
    ctx.fillStyle = level > 2 ? light : color;
    drawShape(ctx, type.shape, 0, 0, r);
    ctx.shadowBlur = 0;
    ctx.fillStyle = level > 2 ? '#fff' : 'rgba(255,255,255,.5)';
    drawShape(ctx, type.shape, 0, 0, r * 0.55);

    // 左上角起的白点数就是等级
    const x0 = -h + 0.115;
    const y0 = -h + 0.115;
    ctx.fillStyle = INK;
    ctx.beginPath(); ctx.roundRect(x0 - 0.085, y0 - 0.085, 0.17 + (level - 1) * 0.135, 0.17, 0.085); ctx.fill();
    ctx.fillStyle = '#fff';
    for (let n = 0; n < level; n++) { ctx.beginPath(); ctx.arc(x0 + n * 0.135, y0, 0.055, 0, TAU); ctx.fill(); }
  }

  /** 裂纹：stage 1 是几条细缝，2 是贯穿的大裂 */
  function makeCrack(variant, stage, px) {
    const c = offscreen(px, px);
    const ctx = c.getContext('2d');
    const rnd = seeded(variant + 5);
    ctx.scale(px, px);
    ctx.beginPath(); ctx.roundRect(0.04, 0.04, 0.92, 0.92, 0.09); ctx.clip();
    const path = new Path2D();
    const line = (x, y, a, steps) => {
      path.moveTo(x, y);
      for (let i = 0; i < steps; i++) {
        a += (rnd() - 0.5) * 1.5;
        x += Math.cos(a) * 0.14;
        y += Math.sin(a) * 0.14;
        path.lineTo(x, y);
        if (stage > 1 && i === 1) { path.lineTo(x + Math.cos(a + 1.3) * 0.17, y + Math.sin(a + 1.3) * 0.17); path.moveTo(x, y); }
      }
    };
    const turn = rnd() * TAU;
    for (let i = 0; i < (stage > 1 ? 5 : 2); i++) {
      const a = turn + i * (stage > 1 ? TAU / 5 : 2.4);
      line(0.5 + Math.cos(a) * 0.52, 0.5 + Math.sin(a) * 0.52, a + Math.PI, 3);
    }
    ctx.lineJoin = 'round';
    ctx.save();
    ctx.translate(0.02, 0.025);
    ctx.strokeStyle = 'rgba(255,255,255,.45)';
    ctx.lineWidth = 0.03;
    ctx.stroke(path);
    ctx.restore();
    ctx.strokeStyle = '#0a0618';
    ctx.lineWidth = stage > 1 ? 0.045 : 0.035;
    ctx.stroke(path);
    return c;
  }

  /** 把方块贴图铺满画布；0 级的图形带种类颜色。type 为空则清空 */
  function drawTile(canvas, type, level = 0) {
    const size = Math.min(canvas.width, canvas.height);
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (!type) return;
    const tile = makeTile(type, level, size / (level > 0 ? 1.2 : 1.02), true);
    ctx.drawImage(tile, (canvas.width - tile.width) / 2, (canvas.height - tile.height) / 2);
  }

  // ---------- 敌人 ----------

  const paths = new Map();
  /** SVG 路径只解析一次 */
  function P(d) {
    if (!paths.has(d)) paths.set(d, new Path2D(d));
    return paths.get(d);
  }

  const palettes = new Map();
  function palette(color, hurt, frozen) {
    if (hurt) color = '#ffffff';
    else if (frozen) color = '#a9e4ff';
    if (!palettes.has(color)) {
      palettes.set(color, {
        base: color,
        light: mix(color, '#ffffff', 0.5),
        limb: mix(color, '#1a1236', color === '#ffffff' ? 0.1 : 0.25),
        dark: mix(color, '#1a1236', color === '#ffffff' ? 0.15 : 0.45),
      });
    }
    return palettes.get(color);
  }

  function solid(ctx, d, fill) {
    const p = P(d);
    ctx.fillStyle = fill;
    ctx.fill(p);
    ctx.stroke(p);
  }

  function dot(ctx, x, y, r, fill) {
    ctx.fillStyle = fill;
    ctx.beginPath(); ctx.arc(x, y, r, 0, TAU); ctx.fill();
  }

  /** 几条腿：xs 是腿根位置，脚落在 y=1；gait 是步态相位，null 表示站着 */
  function legs(ctx, xs, top, width, reach, color, gait) {
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.beginPath();
    xs.forEach((x, i) => {
      const a = gait === null ? 0 : gait + i * 2.2;
      const foot = x + (gait === null ? 0 : Math.cos(a) * reach);
      const lift = gait === null ? 0 : Math.max(0, Math.sin(a)) * 0.22;
      ctx.moveTo(x, top);
      ctx.lineTo((x + foot) / 2 - reach * 0.4, (top + 1) / 2 - lift);
      ctx.lineTo(foot, 1 - width / 2 - lift);
    });
    ctx.stroke();
    ctx.strokeStyle = INK;
    ctx.lineWidth = 0.1;
  }

  function hinged(ctx, x, y, angle, draw) {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle);
    draw();
    ctx.restore();
  }

  // 每种动作的基础角频率。画法里 t 的系数都是它的整数倍，动作才能首尾相接，烘成循环帧
  const FOE_RATE = { ground: 9, runner: 20, splitter: 4, spitter: 4, brute: 5, jelly: 4, bomber: 9 };
  const FOE_FRAMES = 12;
  const FOE_SIZE = 4; // 敌人贴图边长，以体型半径为单位

  /*
   * 每种敌人一个画法。坐标以体型半径为单位，朝左，地面怪的脚在 y=1。
   * o: { t, biting, eye }；c: { base, light, dark, limb }
   */
  const FOES = {
    // 背上长棘的楔形身体，前面一对带齿的长颚
    ground(ctx, c, { t, biting, eye }) {
      legs(ctx, [-0.35, 0.2, 0.75], 0.4, 0.24, 0.22, c.limb, biting ? null : t * 9);
      ctx.translate(0, -0.2);
      const open = biting ? 0.08 + 0.5 * Math.abs(Math.sin(t * 9)) : 0.16;
      hinged(ctx, -0.45, 0.15, -open * 0.5, () => solid(ctx, 'M0 .35L-.75 .3L-1.05 -.1L-.8 .02L-.66 -.12L-.5 .04L-.3 -.1L0 -.05Z', c.dark));
      hinged(ctx, -0.45, 0, open, () => solid(ctx, 'M0 -.5L-.6 -.42L-1.1 .08L-.8 0L-.68 .16L-.5 .02L-.34 .16L0 .1Z', c.light));
      solid(ctx, 'M-.6 .55L-.62 -.35L-.3 -.72L-.05 -.55L.12 -1.12L.4 -.55L.68 -.88L.8 -.3L1.2 -.32L1.05 .5L.6 .68Z', c.base);
      ctx.fillStyle = c.dark;
      ctx.fill(P('M-.55 .5L1.05 .45L.6 .66ZM.02 -.2L.35 -.3L.3 .3L0 .3ZM.5 -.25L.8 -.15L.75 .25L.48 .3Z'));
      ctx.fillStyle = eye;
      ctx.fill(P('M-.5 -.32L-.12 -.2L-.45 -.06Z'));
    },

    // 贴地的细长箭形，三对长腿，尾刺和触须朝后甩
    runner(ctx, c, { t, biting, eye }) {
      legs(ctx, [-0.55, 0.05, 0.6], 0.3, 0.17, 0.5, c.limb, biting ? null : t * 20);
      ctx.translate(0, -0.2);
      ctx.strokeStyle = c.light;
      ctx.lineWidth = 0.13;
      const sway = Math.sin(t * 20) * 0.1;
      ctx.beginPath();
      ctx.moveTo(-0.8, -0.05); ctx.quadraticCurveTo(-0.5, -0.9, 0.3, -0.85 + sway);
      ctx.stroke();
      ctx.strokeStyle = INK;
      ctx.lineWidth = 0.12;
      const jab = biting ? Math.max(0, Math.sin(t * 20)) * 0.25 : 0;
      ctx.save();
      ctx.translate(-jab, 0);
      solid(ctx, 'M-1.65 .3L-.7 -.28L.35 -.4L.95 -.2L1.85 -.6L1.2 .28L.4 .5L-.75 .52Z', c.base);
      ctx.fillStyle = c.dark;
      ctx.fill(P('M-.1 -.33L.12 -.36L.22 .5L0 .5ZM.55 -.33L.75 -.27L.8 .38L.62 .44Z'));
      dot(ctx, -0.85, 0.08, 0.16, eye);
      ctx.restore();
    },

    // 两个连在一起的半身，中间一道发光的裂缝，一鼓一鼓像要分开
    splitter(ctx, c, { t, biting, eye }) {
      legs(ctx, [-0.7, -0.3, 0.35, 0.75], 0.6, 0.22, 0.16, c.limb, biting ? null : t * 8);
      ctx.translate(0, -0.2);
      const gap = 0.07 + 0.06 * Math.sin(t * 4);
      ctx.fillStyle = c.light;
      ctx.fill(P('M-.3 -.5L.3 -.5L.25 .75L-.25 .75Z'));
      const half = 'M0 -.62L-.18 -.25L.03 .1L-.14 .42L0 .82L-.75 .8Q-1.2 .55 -1.12 -.2Q-1.02 -1.05 -.58 -1.08Q-.12 -1.08 0 -.62Z';
      ctx.save(); ctx.translate(gap, 0); ctx.scale(-1, 1); solid(ctx, half, c.dark); ctx.restore();
      hinged(ctx, -gap, 0, biting ? -0.12 * Math.abs(Math.sin(t * 8)) : 0, () => {
        solid(ctx, half, c.base);
        dot(ctx, -0.62, -0.42, 0.24, INK); dot(ctx, -0.66, -0.42, 0.14, eye);
        ctx.fillStyle = INK;
        ctx.fill(P('M-1.08 .15L-.45 .1L-.6 .32L-.75 .2L-.88 .36Z'));
      });
      dot(ctx, 0.55 + gap, -0.42, 0.24, INK); dot(ctx, 0.5 + gap, -0.42, 0.14, eye);
    },

    // 背着大酸囊，细脖子举着朝左上的喷口
    spitter(ctx, c, { t, biting, eye }) {
      legs(ctx, [-0.3, 0.25, 0.8], 0.5, 0.18, 0.2, c.limb, biting ? null : t * 8);
      ctx.translate(0, -0.2);
      const swell = 1 + 0.07 * Math.sin(t * (biting ? 8 : 4));
      ctx.lineCap = 'round';
      for (const [w, color] of [[0.52, INK], [0.32, c.dark]]) {
        ctx.strokeStyle = color; ctx.lineWidth = w;
        ctx.stroke(P('M.1 .4Q-.65 .35 -.55 -.6'));
      }
      ctx.strokeStyle = INK;
      ctx.lineWidth = 0.1;
      ctx.save();
      ctx.translate(0.45, 0.05); ctx.scale(swell, swell);
      solid(ctx, 'M-.75 .3Q-.8 -.85 .05 -.95Q.85 -.8 .8 .1Q.7 .65 .05 .65Q-.6 .65 -.75 .3Z', c.base);
      dot(ctx, 0.15, 0.1, 0.27, c.light); dot(ctx, -0.3, -0.25, 0.15, c.light); dot(ctx, 0.32, -0.42, 0.12, c.light);
      ctx.restore();
      hinged(ctx, -0.5, -0.65, biting ? Math.sin(t * 8) * 0.08 : 0, () => {
        solid(ctx, 'M.35 .22L.3 -.25L-.25 -.42L-.72 -.78L-1 -.2L-.45 .1L-.2 .32Z', c.base);
        solid(ctx, 'M-.72 -.82L-.9 -.7L-1.1 -.25L-1 -.12L-.85 -.25L-.65 -.68Z', c.dark);
        dot(ctx, -0.02, -0.08, 0.15, eye);
      });
    },

    // 方墩墩的大块头：叠甲、粗柱腿、低头顶角
    brute(ctx, c, { t, biting, eye }) {
      legs(ctx, [-0.5, 0.1, 0.7], 0.5, 0.4, 0.12, c.limb, biting ? null : t * 5);
      ctx.translate(0, -0.2);
      const steel = mix(c.base, '#4a4666', 0.6);
      solid(ctx, 'M-.85 .7L-.9 -.4L-.5 -.85L.7 -.95L1.12 -.4L1.12 .7Z', c.base);
      const ram = biting ? Math.max(0, Math.sin(t * 5)) * 0.2 : 0;
      ctx.save();
      ctx.translate(-ram, 0);
      solid(ctx, 'M-1.05 0L-1.5 -.72L-.72 -.28Z', '#fff4dc');
      solid(ctx, 'M-.5 -.35L-1.02 -.2L-1.28 .25L-1.15 .68L-.5 .72Z', c.dark);
      ctx.fillStyle = eye;
      ctx.fill(P('M-1.02 .02L-.68 .14L-.98 .26Z'));
      ctx.restore();
      solid(ctx, 'M.55 -1.02L1.2 -.5L1.22 .45L.72 .45Z', steel);
      solid(ctx, 'M.02 -1.1L.68 -1.05L.86 .45L.1 .5Z', steel);
      solid(ctx, 'M-.62 -1L.12 -1.12L.28 .5L-.58 .52Z', steel);
      ctx.fillStyle = c.light;
      ctx.fill(P('M-.6 -.98L.1 -1.08L.12 -.9L-.6 -.8ZM.16 -1.06L.66 -1.02L.68 -.86L.18 -.88Z'));
      for (const x of [-0.42, 0.3, 0.86]) dot(ctx, x, 0.28, 0.08, c.light);
    },

    // 花边伞盖加一束飘带，中间的引信一闪一闪
    jelly(ctx, c, { t }) {
      ctx.globalAlpha *= 0.18;
      dot(ctx, 0, 0, 1.5, c.base);
      ctx.globalAlpha /= 0.18;
      ctx.lineCap = 'round';
      ctx.strokeStyle = c.dark;
      ctx.lineWidth = 0.2;
      ctx.beginPath();
      for (let i = 0; i < 4; i++) {
        const x = -0.6 + i * 0.4;
        const w = Math.sin(t * 8 + i * 1.3) * 0.22;
        ctx.moveTo(x, 0.1);
        ctx.quadraticCurveTo(x + w, 0.6, x + 0.25 - w, 1.15);
      }
      ctx.stroke();
      ctx.strokeStyle = INK;
      ctx.lineWidth = 0.1;
      const squash = 1 + Math.sin(t * 4) * 0.07;
      ctx.save();
      ctx.scale(1 / squash, squash);
      solid(ctx, 'M-1.08 .22Q-1.1 -.95 0 -1Q1.1 -.95 1.08 .22Q.85 .48 .62 .2Q.4 .5 .2 .22Q0 .5 -.2 .22Q-.42 .5 -.64 .2Q-.85 .48 -1.08 .22Z', c.base);
      ctx.fillStyle = c.light;
      ctx.fill(P('M-.8 -.2Q-.72 -.75 -.15 -.82Q-.55 -.55 -.6 -.15Z'));
      ctx.restore();
      dot(ctx, 0.05, -0.2, 0.32, INK);
      dot(ctx, 0.05, -0.2, 0.17 + 0.07 * Math.sin(t * 8), '#fff6c8');
    },

    // 尖角大翼展，爪下吊着一颗弹
    bomber(ctx, c, { t, eye }) {
      const flap = Math.sin(t * 9);
      const wing = 'M.15 .1L.55 -.6L1.55 -.75L1.8 .25L1.38 .02L1.15 .42L.85 .1L.55 .48Z';
      for (const side of [1, -1]) {
        ctx.save();
        ctx.scale(side, 1);
        ctx.rotate(-flap * 0.38);
        solid(ctx, wing, side > 0 ? c.dark : c.base);
        ctx.restore();
      }
      dot(ctx, 0, 0.88, 0.38, INK);
      dot(ctx, 0, 0.88, 0.29, '#6a6590');
      dot(ctx, -0.1, 0.78, 0.09, '#fff');
      solid(ctx, 'M-.42 -.35L-.5 -1.02L-.1 -.65L.12 -.65L.42 -1L.42 -.3L.32 .4L0 .68L-.35 .4L-.72 .02Z', c.base);
      ctx.fillStyle = eye;
      ctx.fill(P('M-.5 -.25L-.18 -.12L-.45 .02ZM.22 -.25L-.02 -.12L.2 .02Z'));
    },
  };

  /** 没有专门画法的种类：一只带刺的漂浮晶核 */
  function unknownFoe(ctx, c, { t, eye }) {
    hinged(ctx, 0, 0, t * 0.8, () => solid(ctx, 'M0 -1.15L.32 -.55L1 -.58L.64 0L1 .58L.32 .55L0 1.15L-.32 .55L-1 .58L-.64 0L-1 -.58L-.32 -.55Z', c.base));
    dot(ctx, 0, 0, 0.42, INK);
    dot(ctx, -0.1, 0, 0.22, eye);
  }

  /** 画一只敌人，中心 (x, y)，体型半径 r。冰冻时想让动作停住，就传固定的 t */
  function drawFoe(ctx, kind, x, y, r, { color = '#cfc4ff', t = 0, biting = false, hurt = false, frozen = false, seed = 0 } = {}) {
    const c = palette(color, hurt, frozen);
    const eye = hurt ? '#ffffff' : frozen ? '#eefaff' : '#fff2a8';
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(r, r);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'butt';
    ctx.strokeStyle = INK;
    ctx.lineWidth = 0.1;
    (Object.hasOwn(FOES, kind) ? FOES[kind] : unknownFoe)(ctx, c, { t: t + seed * 7, biting, eye });
    ctx.restore();
  }

  /** 图鉴用：居中画一只静止的敌人 */
  function drawFoeIcon(canvas, kind, enemyConfig) {
    const { width: w, height: h } = canvas;
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, w, h);
    const wide = kind === 'bomber' || kind === 'runner' || kind === 'spitter';
    drawFoe(ctx, kind, w / 2, h / 2, Math.min(w, h) * (wide ? 0.26 : 0.34), { color: enemyConfig && enemyConfig.color, t: 0.1 });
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
      this.foeClock = 0; // 敌人动作的时钟，冰冻时停住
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
      this._bakeField();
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

    cached(key, make) {
      if (!this.sprites.has(key)) this.sprites.set(key, make());
      return this.sprites.get(key);
    }

    sprite(typeId, level) {
      return this.cached(typeId + level, () => makeTile(this.types[typeId], level, this.s * this.dpr));
    }

    /** 背景和基地外壳只在尺寸变化时画一次 */
    _bakeField() {
      const { s, w, h } = this;
      const { cols, rows } = this.cfg.grid;
      this.bg = offscreen(this.canvas.width, this.canvas.height);
      const ctx = this.bg.getContext('2d');
      ctx.scale(this.dpr, this.dpr);
      const rnd = seeded(42);
      const top = this.Y(rows);
      const ground = this.Y(0);
      const left = this.X(0);

      const sky = ctx.createLinearGradient(0, 0, 0, ground);
      sky.addColorStop(0, '#0e0b24');
      sky.addColorStop(0.6, '#1a1540');
      sky.addColorStop(1, '#2b1f52');
      ctx.fillStyle = sky;
      ctx.fillRect(0, 0, w, h);
      for (let i = 0; i < 70; i++) {
        ctx.fillStyle = `rgba(215,210,255,${0.12 + rnd() * 0.3})`;
        const d = s * (0.025 + rnd() * 0.035);
        ctx.fillRect(rnd() * w, rnd() * ground * 0.7, d, d);
      }

      // 远山，再压一层废墟剪影；都很暗，不和方块抢
      ctx.fillStyle = '#1b1541';
      ctx.beginPath(); ctx.moveTo(0, ground);
      for (let x = 0; x <= w + s; x += s * 1.3) ctx.lineTo(x, ground - s * (1.5 + rnd() * 1.7));
      ctx.lineTo(w + s, ground); ctx.fill();
      ctx.fillStyle = '#151034';
      ctx.beginPath(); ctx.moveTo(0, ground);
      for (let x = 0; x < w;) {
        const bw = s * (0.5 + rnd() * 0.9);
        const bh = s * (0.4 + rnd() * 1.3);
        ctx.lineTo(x, ground - bh); ctx.lineTo(x + bw * 0.6, ground - bh * (0.85 + rnd() * 0.3)); ctx.lineTo(x + bw, ground - bh * 0.8);
        ctx.lineTo(x + bw, ground - s * 0.25);
        x += bw + s * rnd() * 0.5;
        ctx.lineTo(x, ground - s * 0.25);
      }
      ctx.lineTo(w, ground); ctx.fill();

      // 列：隔列提亮，加细分隔线
      ctx.fillStyle = 'rgba(165,150,255,.055)';
      for (let c = 0; c < cols; c += 2) ctx.fillRect(this.X(c), top, s, ground - top);
      ctx.fillStyle = 'rgba(180,170,240,.11)';
      for (let c = 0; c <= cols; c++) ctx.fillRect(this.X(c) - 0.5, top, 1, ground - top);
      ctx.fillStyle = 'rgba(180,170,240,.045)';
      for (let r = 1; r < rows; r++) ctx.fillRect(left, this.Y(r) - 0.5, cols * s, 1);

      // 地面：石板和碎点
      const depth = h - ground;
      const soil = ctx.createLinearGradient(0, ground, 0, h);
      soil.addColorStop(0, '#453d6b');
      soil.addColorStop(1, '#1d1838');
      ctx.fillStyle = soil;
      ctx.fillRect(0, ground, w, depth);
      ctx.fillStyle = 'rgba(12,8,30,.55)';
      for (let x = -rnd() * s; x < w; x += s * (0.6 + rnd() * 0.8)) ctx.fillRect(x, ground, Math.max(1, s * 0.035), depth);
      for (let i = 0; i < 90; i++) {
        ctx.fillStyle = i % 2 ? 'rgba(255,255,255,.08)' : 'rgba(8,5,20,.35)';
        ctx.fillRect(rnd() * w, ground + rnd() * depth, s * 0.08, s * 0.035);
      }
      ctx.fillStyle = '#7d72ad';
      ctx.fillRect(0, ground, w, Math.max(1.5, s * 0.06));

      // 基地塔的外壳。能量芯的槽从 coreTop 到 coreBottom，逐帧再填
      const bx = s * 0.52;
      this.core = { x: s * 0.3, w: s * 0.44, top: top + s * 0.62, bottom: ground - s * 0.34 };
      const shell = ctx.createLinearGradient(s * 0.05, 0, s, 0);
      shell.addColorStop(0, '#6c6498');
      shell.addColorStop(0.45, '#48416f');
      shell.addColorStop(1, '#2a2549');
      ctx.fillStyle = shell;
      ctx.strokeStyle = INK;
      ctx.lineWidth = Math.max(1, s * 0.04);
      ctx.lineJoin = 'round';
      const outline = [[-0.47, 0], [-0.47, 0.28], [-0.36, 0.5], [-0.36, rows - 0.75], [-0.46, rows - 0.55], [-0.46, rows - 0.1], [-0.24, rows - 0.1], [-0.24, rows - 0.3],
        [-0.11, rows - 0.3], [-0.11, rows], [0.11, rows], [0.11, rows - 0.3], [0.24, rows - 0.3], [0.24, rows - 0.1], [0.46, rows - 0.1], [0.46, rows - 0.55], [0.36, rows - 0.75], [0.36, 0.5], [0.47, 0.28], [0.47, 0]];
      ctx.beginPath();
      outline.forEach(([x, y], i) => ctx[i ? 'lineTo' : 'moveTo'](bx + x * s, ground - y * s));
      ctx.closePath(); ctx.fill(); ctx.stroke();
      ctx.fillStyle = 'rgba(12,8,30,.5)';
      for (let y = 1; y < rows - 0.8; y += 0.62) ctx.fillRect(bx - s * 0.36, ground - y * s, s * 0.72, Math.max(1, s * 0.035));
      ctx.fillStyle = '#0c0820';
      ctx.beginPath(); ctx.roundRect(this.core.x - s * 0.05, this.core.top - s * 0.05, this.core.w + s * 0.1, this.core.bottom - this.core.top + s * 0.1, s * 0.12); ctx.fill();

      const coreGradient = (a, b, c) => {
        const g = this.ctx.createLinearGradient(this.core.x, 0, this.core.x + this.core.w, 0);
        g.addColorStop(0, a); g.addColorStop(0.45, b); g.addColorStop(1, c);
        return g;
      };
      this.coreFill = { ok: coreGradient('#7f8cff', '#f4f1ff', '#8f7bff'), low: coreGradient('#c81f3c', '#ffb3a8', '#c81f3c') };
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
          case 'kill': {
            const color = this._foeColor(e.kind);
            add(0.28, { kind: 'ring', x: e.x, y: e.y, range: 0.6, color });
            burst(e.x, e.y, color, 7, 3);
            burst(e.x, e.y, '#ffffff', 3, 2);
            break;
          }
          case 'foeHit': {
            const bomb = e.kind === 'bomber';
            const color = this._foeColor(e.kind);
            add(bomb ? 0.35 : 0.28, { kind: 'ring', x: e.x, y: e.y, range: bomb ? 0.8 : 0.45, color });
            if (bomb) burst(e.x, e.y, '#ffd08a', 5, 3.5);
            burst(e.x, e.y, color, bomb ? 6 : 9, bomb ? 3 : 2);
            break;
          }
          case 'blast':
            add(0.4, { kind: 'ring', x: e.x, y: e.y, range: 1, color: this._foeColor(e.kind) });
            burst(e.x, e.y, this._foeColor(e.kind), 10, 4.5);
            burst(e.x, e.y, '#fff1c9', 4, 3);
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
          case 'wave': this.banner = { text: `警报 · 第 ${e.wave + 1} 波来袭`, color: 'rgba(200,24,48,.85)', sub: this._freshText(e.fresh), age: 0 }; break;
          case 'lastStand':
            this.banner = { text: '最后防线启动！敌人被推回，队列已补满', color: 'rgba(28,110,190,.9)', age: 0 };
            add(0.8, { kind: 'ring', x: -0.5, y: 3, range: 12, color: '#bfe6ff' });
            break;
        }
      }
      if (this.fx.length > 400) this.fx.splice(0, this.fx.length - 400);
    }

    _foeColor(kind) {
      const c = this.cfg.enemies[kind];
      return (c && c.color) || '#efe9ff';
    }

    /** 横幅第二行：只有一种新敌人时带上说明，多种就只列名字 */
    _freshText(kinds = []) {
      const list = kinds.map((k) => this.cfg.enemies[k]).filter(Boolean);
      if (!list.length) return '';
      if (list.length > 1) return `新敌人：${list.map((c) => c.name).join('、')}`;
      return `新敌人：${list[0].name}${list[0].desc ? `——${list[0].desc}` : ''}`;
    }

    // ---------- 逐帧 ----------

    /** view: { aim: {col}|null, type, level, picked: blockId|null, moving } */
    draw(game, view, dt) {
      const { ctx, s } = this;
      this.clock += dt;
      if (!(game.freezeLeft > 0)) this.foeClock += dt;
      ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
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
        ctx.fillStyle = '#fff';
        ctx.beginPath(); ctx.arc(this.X(sh.x), this.Y(sh.y), s * 0.07, 0, TAU); ctx.fill();
      }
      for (const sh of game.foeShots) this._foeShot(sh);
      this._effects(dt);
      if (game.freezeLeft > 0) {
        ctx.fillStyle = 'rgba(150,220,255,.1)';
        ctx.fillRect(this.X(0), 0, this.w, this.h);
      }
      this._banner(dt);
    }

    _field(game) {
      const { ctx, s, core } = this;
      ctx.drawImage(this.bg, 0, 0, this.bg.width / this.dpr, this.bg.height / this.dpr);

      // 能量芯：高度就是剩余血量
      const ratio = Math.max(0, Math.min(1, game.baseHp / this.cfg.base.hp));
      const full = core.bottom - core.top;
      const low = ratio <= 0.35;
      if (ratio > 0) {
        const h = full * ratio;
        const y = core.bottom - h;
        ctx.fillStyle = low ? '#ff4d5e' : '#a99bff';
        ctx.globalAlpha = 0.16 + 0.06 * Math.sin(this.clock * (low ? 9 : 3));
        ctx.beginPath(); ctx.roundRect(core.x - s * 0.16, y - s * 0.12, core.w + s * 0.32, h + s * 0.24, s * 0.2); ctx.fill();
        ctx.globalAlpha = 1;
        ctx.fillStyle = low ? this.coreFill.low : this.coreFill.ok;
        ctx.beginPath(); ctx.roundRect(core.x, y, core.w, h, Math.min(h / 2, s * 0.09)); ctx.fill();
        ctx.fillStyle = 'rgba(255,255,255,.55)';
        for (let i = 0; i < 3; i++) { // 往上流动的能量环
          const k = (this.clock * 0.25 + i / 3) % 1;
          ctx.globalAlpha = Math.sin(k * Math.PI);
          ctx.fillRect(core.x, core.bottom - h * k - s * 0.02, core.w, Math.min(h * k, s * 0.05));
        }
        ctx.globalAlpha = 1;
      }
      // 最后防线还没用掉时，标出触发的血量线
      if (game.settings.rescue && !game.lastStandUsed) {
        const ly = core.bottom - full * this.cfg.rescue.lastStand.hpRatio;
        const [l, r] = [s * 0.08, s * 0.96];
        ctx.fillStyle = '#3fb0ff';
        ctx.strokeStyle = INK;
        ctx.lineWidth = Math.max(1, s * 0.04);
        ctx.beginPath();
        ctx.moveTo(l, ly - s * 0.13); ctx.lineTo(l + s * 0.2, ly - s * 0.035); ctx.lineTo(r - s * 0.2, ly - s * 0.035); ctx.lineTo(r, ly - s * 0.13);
        ctx.lineTo(r, ly + s * 0.13); ctx.lineTo(r - s * 0.2, ly + s * 0.035); ctx.lineTo(l + s * 0.2, ly + s * 0.035); ctx.lineTo(l, ly + s * 0.13);
        ctx.closePath(); ctx.stroke(); ctx.fill();
      }
    }

    _block(b, col, y) {
      const { ctx, s } = this;
      const size = s * TILE;
      const cx = this.X(col + 0.5);
      const cy = this.Y(y + 0.5);
      ctx.drawImage(this.sprite(b.type, b.level), cx - size / 2, cy - size / 2, size, size);
      const stage = b.hp < b.maxHp * 0.33 ? 2 : b.hp < b.maxHp * 0.66 ? 1 : 0;
      if (stage) {
        const v = b.id % 6;
        const crack = this.cached(`crack${stage}-${v}`, () => makeCrack(v, stage, s * this.dpr));
        ctx.drawImage(crack, cx - s / 2, cy - s / 2, s, s);
      }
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
      const size = s * TILE;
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
      const c = this.cfg.enemies[e.kind] || {};
      const t = this.foeClock;
      let x = this.X(e.x);
      let y = this.Y(e.y);
      if (c.fly) y += Math.sin(t * 4 + e.seed * TAU) * s * 0.06;
      else x += (e.seed - 0.5) * s * 0.22; // 几个叠在一起时稍微错开
      const size = e.radius * s * FOE_SIZE;
      ctx.drawImage(this._foeSprite(e, c.color, t, game.freezeLeft > 0), x - size / 2, y - size / 2, size, size);
      if (e.hp < e.maxHp) this._bar(x, y - e.radius * s * 1.15 - s * 0.12, s * 0.6, e.hp / e.maxHp, '#ff4d5e');
    }

    /** 敌人动作按帧烘成贴图，用到才画；几十只同屏时每只只是一次贴图 */
    _foeSprite(e, color, t, frozen) {
      const period = TAU / (FOE_RATE[e.kind] || 4.8); // 4.8：兜底画法有六重对称，转 60 度就是一圈
      const hurt = e.hurt > 0;
      const phase = ((t + e.seed * 7) / period) % 1;
      const steps = hurt ? 4 : FOE_FRAMES; // 闪白只有一瞬间，少画几帧
      const n = Math.floor(phase * steps);
      const key = `foe-${e.kind}-${n}-${hurt ? 'h' : frozen ? 'f' : ''}${e.biting ? 'b' : ''}`;
      return this.cached(key, () => {
        const r = e.radius * this.s * this.dpr;
        const c = offscreen(r * FOE_SIZE, r * FOE_SIZE);
        drawFoe(c.getContext('2d'), e.kind, c.width / 2, c.height / 2, c.width / FOE_SIZE, { color, t: (n / steps) * period, biting: e.biting, hurt, frozen });
        return c;
      });
    }

    /** 敌人的弹：炸弹带尾翼和闪烁的引信，其他都是拖着尾巴的液滴 */
    _foeShot(sh) {
      const { ctx, s } = this;
      const color = this._foeColor(sh.kind);
      ctx.save();
      ctx.translate(this.X(sh.x), this.Y(sh.y));
      ctx.rotate(Math.atan2(sh.y - sh.ty, sh.tx - sh.x)); // 飞行方向朝 +x
      ctx.scale(s, s);
      ctx.strokeStyle = INK;
      ctx.lineWidth = 0.05;
      ctx.lineJoin = 'round';
      if (sh.kind === 'bomber') {
        solid(ctx, 'M-.12 0L-.4 -.18L-.32 0L-.4 .18Z', color);
        dot(ctx, 0, 0, 0.21, INK);
        dot(ctx, 0, 0, 0.17, '#6a6590');
        ctx.fillStyle = color;
        ctx.fillRect(-0.045, -0.165, 0.09, 0.33);
        dot(ctx, -0.34, 0, 0.06 + 0.05 * Math.abs(Math.sin(this.clock * 18)), '#ffe28a');
      } else {
        ctx.globalAlpha = 0.55;
        dot(ctx, -0.42, 0.04, 0.06, color);
        dot(ctx, -0.58, -0.04, 0.04, color);
        ctx.globalAlpha = 1;
        solid(ctx, 'M.2 0Q.18 .17 0 .17Q-.12 .15 -.4 0Q-.12 -.15 0 -.17Q.18 -.17 .2 0Z', color);
        dot(ctx, 0.05, -0.04, 0.06, '#ffffff');
      }
      ctx.restore();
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
          const size = s * TILE * (1 - k * 0.6);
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
      const { age, sub, text, color } = this.banner;
      const life = sub ? 3 : 2; // 有新敌人要介绍时多留一会儿
      if (age > life) { this.banner = null; return; }
      const alpha = Math.min(1, (life - age) * 2);
      const mid = this.X(this.cfg.grid.cols / 2);
      const y = this.Y(this.cfg.grid.rows - 0.4);
      ctx.globalAlpha = alpha;
      ctx.fillStyle = color;
      ctx.fillRect(this.X(0), y - s * 0.4, this.cfg.grid.cols * s, s * 0.8);
      this._text(text, mid, y, s * 0.52, '#fff');
      if (sub) this._text(sub, mid, y + s * 0.68, Math.max(12, s * 0.38), '#ffe9a8');
      ctx.globalAlpha = 1;
    }
  }

  Object.assign(Renderer, { drawTile, drawFoeIcon });
  return Renderer;
})();
