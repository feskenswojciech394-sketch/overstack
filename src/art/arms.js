/*
 * 武器放出去的东西：弹丸、地雷、无人机。只负责画，不碰游戏状态。
 * 每样先画成一张小贴图，之后每帧只贴图，手机上也不费劲。
 * 坐标是屏幕坐标，s 是一格边长；t 是秒，用来做动画。
 */
var Arms = (() => {
  const TAU = Math.PI * 2;
  const INK = '#05080d';

  let cache = new Map();
  let scale = 0; // 现在一格多少像素，变了就全部重画
  function cell(ctx, s) {
    const px = Math.max(8, Math.round(s * (ctx.getTransform().a || 1)));
    if (px !== scale) { cache = new Map(); scale = px; }
    return px;
  }
  /** w×h 的贴图，原点在 (ox, oy)，一个单位画成 px 像素 */
  function sprite(px, key, w, h, ox, oy, paint) {
    let hit = cache.get(key);
    if (!hit) {
      const img = document.createElement('canvas');
      img.width = Math.ceil(w * px);
      img.height = Math.ceil(h * px);
      const g = img.getContext('2d');
      g.setTransform(px, 0, 0, px, ox * px, oy * px);
      g.lineJoin = g.lineCap = 'round';
      paint(g);
      hit = { img, w: img.width / px, h: img.height / px, ox, oy };
      cache.set(key, hit);
    }
    return hit;
  }
  const put = (ctx, p, s) => ctx.drawImage(p.img, -p.ox * s, -p.oy * s, p.w * s, p.h * s);

  // ---------- 画图工具 ----------

  const clear = (c) => `${c}00`;
  function poly(g, pts, color, edge = 0) {
    g.beginPath();
    pts.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
    g.closePath();
    if (edge) { g.strokeStyle = INK; g.lineWidth = edge * 2; g.stroke(); }
    g.fillStyle = color;
    g.fill();
  }
  function ramp(g, x0, y0, x1, y1, ...stops) {
    const f = g.createLinearGradient(x0, y0, x1, y1);
    stops.forEach((c, i) => f.addColorStop(i / (stops.length - 1), c));
    return f;
  }
  function halo(g, x, y, r, ...stops) {
    const f = g.createRadialGradient(x, y, 0, x, y, r);
    stops.forEach((c, i) => f.addColorStop(i / (stops.length - 1), c));
    g.fillStyle = f;
    g.beginPath(); g.arc(x, y, r, 0, TAU); g.fill();
  }
  /** 尾焰：从 x0（尖、透明）到 x1（粗、亮） */
  function tail(g, x0, x1, w, color) {
    for (const [k, c] of [[1, color], [0.45, '#ffffff']]) {
      const from = x1 - (x1 - x0) * (k === 1 ? 1 : 0.6);
      poly(g, [[from, 0], [x1, -w * k], [x1, w * k]], ramp(g, from, 0, x1, 0, clear(c), c));
    }
  }
  const STEEL = (g, y0, y1) => ramp(g, 0, y0, 0, y1, '#f2f8fb', '#93a5b3', '#3a4653');

  // ---------- 弹丸：都朝右画，弹体在原点前面一点 ----------

  const SHOTS = {
    // 等离子：一团会发光的球，外面裹着一层流动的壳，拖短尾
    plasma(g, color) {
      tail(g, -0.7, -0.02, 0.13, color);
      halo(g, 0, 0, 0.3, `${color}cc`, `${color}55`, clear(color));
      halo(g, 0, 0, 0.165, '#ffffff', '#ffffff', color, color);
      g.strokeStyle = '#ffffff';
      g.lineWidth = 0.028;
      for (const [a, b] of [[-0.9, 0.7], [1.9, 3.6]]) { g.beginPath(); g.arc(0, 0, 0.19, a, b); g.stroke(); }
    },
    // 拦截：短促的曳光
    guard(g, color) {
      tail(g, -0.62, 0.1, 0.055, color);
      poly(g, [[0.24, 0], [0.1, -0.055], [0.02, 0], [0.1, 0.055]], '#ffffff');
    },
    // 防空导弹：尖头弹体、两片尾翼、尾喷
    flak(g, color) {
      tail(g, -0.95, -0.12, 0.09, color);
      poly(g, [[-0.16, -0.05], [-0.2, -0.16], [-0.06, -0.15], [0.06, -0.05], [0.06, 0.05], [-0.06, 0.15], [-0.2, 0.16], [-0.16, 0.05]], color, 0.024);
      poly(g, [[-0.14, -0.075], [0.22, -0.075], [0.42, 0], [0.22, 0.075], [-0.14, 0.075]], STEEL(g, -0.08, 0.08), 0.024);
      poly(g, [[0.2, -0.075], [0.42, 0], [0.2, 0.075], [0.25, 0]], color);
    },
  };

  // ---------- 地雷 ----------

  function mineBody(g, color) {
    // 三条爪子扎在地上，壳是压扁的六边形，肩上一圈警示色
    for (const d of [-1, 1]) poly(g, [[d * 0.13, -0.1], [d * 0.3, -0.02], [d * 0.3, 0.02], [d * 0.1, -0.02]], '#66747f', 0.02);
    const shell = [[-0.23, -0.05], [-0.17, -0.2], [0.17, -0.2], [0.23, -0.05], [0.18, 0.01], [-0.18, 0.01]];
    poly(g, shell, ramp(g, 0, -0.2, 0, 0.01, '#8fa0ac', '#4b5967', '#1d2630'), 0.028);
    poly(g, [[-0.208, -0.105], [-0.23, -0.05], [0.23, -0.05], [0.208, -0.105]], color);
    for (const x of [-0.14, -0.02, 0.1]) poly(g, [[x, -0.105], [x + 0.055, -0.105], [x + 0.03, -0.05], [x - 0.025, -0.05]], '#141b14');
    poly(g, [[-0.16, -0.2], [0.16, -0.2], [0.17, -0.18], [-0.17, -0.18]], '#dbe6ec');
    poly(g, [[-0.075, -0.2], [-0.055, -0.27], [0.055, -0.27], [0.075, -0.2]], '#2b3641', 0.024);
  }
  function mineLamp(g, color) {
    halo(g, 0, -0.27, 0.3, color, `${color}55`, clear(color));
    halo(g, 0, -0.275, 0.07, '#ffffff', '#ffffff', color);
  }

  // ---------- 无人机 ----------

  /** 圆环机身，一道横杠穿过去，两头是旋翼吊舱 */
  function hull(g, color) {
    poly(g, [[-0.3, -0.035], [0.3, -0.035], [0.3, 0.035], [-0.3, 0.035]], STEEL(g, -0.04, 0.04), 0.024);
    for (const d of [-1, 1]) poly(g, [[d * 0.24, -0.075], [d * 0.34, -0.075], [d * 0.36, 0.02], [d * 0.31, 0.085], [d * 0.25, 0.06]], ramp(g, 0, -0.08, 0, 0.09, '#dfe9ee', '#7d8f9c', '#33404c'), 0.024);
    const disc = (r, c) => { g.fillStyle = c; g.beginPath(); g.arc(0, 0, r, 0, TAU); g.fill(); };
    disc(0.195, INK);
    disc(0.17, ramp(g, -0.12, -0.15, 0.12, 0.15, '#ffffff', '#a6b7c3', '#4b5a66'));
    disc(0.112, INK);
    poly(g, [[-0.17, -0.026], [0.17, -0.026], [0.17, 0.026], [-0.17, 0.026]], color);
    halo(g, 0, 0, 0.075, '#ffffff', color, color);
  }
  /** 旋翼转起来的虚影，frame 让它一宽一窄 */
  function rotor(g, color, frame) {
    const w = frame ? 0.17 : 0.12;
    g.globalAlpha = 0.85;
    g.fillStyle = ramp(g, -w, 0, w, 0, clear('#eaf6fb'), '#eaf6fb', clear('#eaf6fb'));
    g.beginPath(); g.ellipse(0, 0, w, 0.022, 0, 0, TAU); g.fill();
    halo(g, 0, 0, 0.09, `${color}77`, clear(color));
  }
  /** 切割头：朝右画，转向目标 */
  function cutter(g, color, busy) {
    poly(g, [[0.12, -0.05], [0.2, -0.05], [0.2, 0.05], [0.12, 0.05]], '#55636f', 0.02);
    poly(g, [[0.2, -0.05], [0.36, 0], [0.2, 0.05]], busy ? '#ffffff' : '#c3d1da', 0.02);
    if (busy) halo(g, 0.35, 0, 0.17, '#ffffff', `${color}aa`, clear(color));
  }

  // ---------- 投下的炸弹 ----------

  /** 头朝下：钢壳弹体、一圈警示色、四片尾翼 */
  function shellBody(g, color) {
    for (const d of [-1, 1]) poly(g, [[d * 0.05, -0.26], [d * 0.24, -0.44], [d * 0.24, -0.26], [d * 0.13, -0.08]], '#5b6a77', 0.026);
    const hull = [[-0.12, -0.3], [0.12, -0.3], [0.2, -0.1], [0.2, 0.12], [0.1, 0.34], [0, 0.42], [-0.1, 0.34], [-0.2, 0.12], [-0.2, -0.1]];
    poly(g, hull, ramp(g, -0.2, 0, 0.2, 0, '#f4fafc', '#9fb1bd', '#4a5966', '#2a343e'), 0.03);
    poly(g, [[-0.2, -0.06], [0.2, -0.06], [0.2, 0.08], [-0.2, 0.08]], color);
    for (const x of [-0.17, -0.03, 0.11]) poly(g, [[x, -0.06], [x + 0.07, -0.06], [x + 0.03, 0.08], [x - 0.04, 0.08]], '#121a20');
    poly(g, [[-0.02, -0.42], [0.02, -0.42], [0.02, -0.28], [-0.02, -0.28]], '#dbe6ec', 0.02);
  }

  // ---------- 黏液 ----------

  // 每一档是一层从顶上挂下来的黏液：[横向位置, 挂到多低, 多宽]，越往后越薄
  const GOO = [
    [[-0.36, 0.3, 0.13], [-0.12, 0.06, 0.15], [0.12, 0.36, 0.12], [0.35, 0.14, 0.14]],
    [[-0.36, 0.08, 0.12], [-0.12, -0.12, 0.14], [0.12, 0.16, 0.11], [0.35, -0.04, 0.13]],
    [[-0.36, -0.16, 0.1], [-0.12, -0.26, 0.12], [0.12, -0.08, 0.09], [0.35, -0.22, 0.11]],
  ];
  function gooSheet(g, color, stage) {
    const drips = GOO[stage];
    const base = -0.3 - stage * 0.04; // 挂帘的根部
    const shape = (grow) => {
      g.beginPath();
      g.moveTo(-0.5 - grow, -0.4);
      g.quadraticCurveTo(-0.48, -0.56 - grow, -0.24, -0.53 - grow);
      g.quadraticCurveTo(0, -0.62 - grow, 0.22, -0.54 - grow);
      g.quadraticCurveTo(0.49, -0.56 - grow, 0.5 + grow, -0.4);
      g.lineTo(0.5 + grow, base);
      for (const [x, low, w] of [...drips].reverse()) {
        const h = w / 2 + grow;
        g.quadraticCurveTo(x + h, base + 0.02, x + h, Math.max(base + 0.05, low - h));
        g.arc(x, Math.max(base + 0.05, low - h), h, 0, Math.PI);
        g.quadraticCurveTo(x - h, base + 0.02, x - h - 0.05, base);
      }
      g.lineTo(-0.5 - grow, base);
      g.closePath();
    };
    shape(0.02); g.fillStyle = 'rgba(3,26,12,.6)'; g.fill();
    // 里面的方块要认得出来：越往下越透
    shape(0); g.save(); g.clip();
    g.fillStyle = ramp(g, 0, -0.58, 0, 0.4, `${color}f2`, `${color}b8`, `${color}8c`);
    g.fillRect(-0.6, -0.7, 1.2, 1.2);
    g.fillStyle = 'rgba(2,60,26,.3)';
    for (const [x, low, w] of drips) { g.beginPath(); g.ellipse(x + w * 0.2, low - w * 0.6, w * 0.26, w * 0.7, 0, 0, TAU); g.fill(); }
    g.restore();
    // 高光和气泡
    g.strokeStyle = 'rgba(255,255,255,.85)';
    g.lineWidth = 0.035;
    g.beginPath(); g.moveTo(-0.38, -0.46); g.quadraticCurveTo(-0.24, -0.5, -0.1, -0.47); g.stroke();
    g.fillStyle = 'rgba(255,255,255,.8)';
    for (const [x, low, w] of drips) { g.beginPath(); g.ellipse(x - w * 0.18, low - w * 0.7, w * 0.11, w * 0.24, 0, 0, TAU); g.fill(); }
    g.strokeStyle = 'rgba(235,255,240,.7)';
    g.lineWidth = 0.018;
    for (const [x, y, r] of [[0.2, -0.42, 0.045], [0.31, -0.36, 0.028], [-0.27, -0.33, 0.032]]) { g.beginPath(); g.arc(x, y, r, 0, TAU); g.stroke(); }
  }
  function gooDrop(g, color) {
    g.beginPath();
    g.moveTo(0, -0.13);
    g.quadraticCurveTo(0.075, 0, 0.06, 0.045);
    g.arc(0, 0.045, 0.06, 0, Math.PI);
    g.quadraticCurveTo(-0.075, 0, 0, -0.13);
    g.fillStyle = color; g.strokeStyle = 'rgba(3,26,12,.6)'; g.lineWidth = 0.03;
    g.stroke(); g.fill();
    g.fillStyle = 'rgba(255,255,255,.85)';
    g.beginPath(); g.arc(-0.02, 0.03, 0.017, 0, TAU); g.fill();
  }

  return {
    /** 弹丸。(dx, dy) 是飞行方向，屏幕坐标 */
    shot(ctx, attack, x, y, dx, dy, s, color) {
      const p = sprite(cell(ctx, s), `${attack}|${color}`, 1.6, 0.7, 1.05, 0.35, (g) => SHOTS[attack](g, color));
      ctx.save();
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = 1;
      ctx.translate(x, y);
      ctx.rotate(Math.atan2(dy, dx));
      put(ctx, p, s);
      ctx.restore();
    },

    /** 玩家投下的炸弹，头朝下，(x, y) 是弹体正中 */
    shell(ctx, x, y, s, color) {
      const p = sprite(cell(ctx, s), `shell|${color}`, 0.7, 1.05, 0.35, 0.54, (g) => shellBody(g, color));
      ctx.save();
      ctx.translate(x, y);
      put(ctx, p, s);
      ctx.restore();
    },

    /**
     * 盖在方块上的黏液，(x, y) 是方块正中。left 是还剩几成：越少挂得越短、越薄；still 时不往下滴。
     * seed 让相邻的方块左右相反、滴得不一样齐
     */
    goo(ctx, x, y, s, color, left, t, seed, still) {
      const px = cell(ctx, s);
      const stage = left > 0.6 ? 0 : left > 0.28 ? 1 : 2;
      const sheet = sprite(px, `goo|${color}|${stage}`, 1.12, 1.12, 0.56, 0.66, (g) => gooSheet(g, color, stage));
      const drop = sprite(px, `drop|${color}`, 0.24, 0.34, 0.12, 0.2, (g) => gooDrop(g, color));
      const flip = seed % 2 ? -1 : 1;
      ctx.save();
      ctx.translate(x, y);
      ctx.scale(flip, 1);
      ctx.globalAlpha = Math.min(1, 0.45 + left * 2.5);
      const sag = still ? 0 : 0.012 * Math.sin(t * 2.4 + seed);
      ctx.save();
      ctx.scale(1, 1 + sag); // 慢慢往下坠
      put(ctx, sheet, s);
      ctx.restore();
      if (!still) {
        for (let i = 0; i < 2; i++) {
          const [hx, low] = GOO[stage][(i * 2 + (seed % 3 ? 0 : 1)) % 4];
          const k = (t * 0.55 + i * 0.5 + seed * 0.37) % 1;
          const y0 = low - 0.02;
          const y1 = 0.5;
          if (y1 - y0 < 0.1) continue;
          ctx.save();
          ctx.globalAlpha *= k < 0.75 ? 1 : (1 - k) * 4;
          ctx.translate(hx * s, (y0 + (y1 - y0) * k * k) * s);
          put(ctx, drop, s);
          ctx.restore();
        }
      }
      ctx.restore();
    },

    /** 地雷：k 是抛射进度 0..1，落地后为 1。落地的贴着地面，灯一闪一闪 */
    mine(ctx, x, y, s, color, t, k) {
      const body = sprite(cell(ctx, s), `mine|${color}`, 0.8, 0.5, 0.4, 0.4, (g) => mineBody(g, color));
      const lamp = sprite(cell(ctx, s), `lamp|${color}`, 0.7, 0.7, 0.35, 0.62, (g) => mineLamp(g, color));
      ctx.save();
      ctx.translate(x, y);
      if (k < 1) ctx.rotate((1 - k) * -7);
      put(ctx, body, s);
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = 0.25 + 0.75 * Math.max(0, Math.sin(t * 6)) ** 2;
      put(ctx, lamp, s);
      ctx.restore();
    },

    /** 无人机：busy 是正贴着敌人切，a 是切割头朝向（屏幕角度） */
    drone(ctx, x, y, s, color, t, busy, a) {
      const px = cell(ctx, s);
      const body = sprite(px, `hull|${color}`, 0.8, 0.46, 0.4, 0.23, (g) => hull(g, color));
      const n = Math.floor(t * 22) % 2;
      const fan = sprite(px, `rotor|${color}|${n}`, 0.4, 0.2, 0.2, 0.1, (g) => rotor(g, color, n));
      const arm = sprite(px, `cutter|${color}|${busy}`, 0.6, 0.36, 0.06, 0.18, (g) => cutter(g, color, busy));
      ctx.save();
      ctx.translate(x, y + Math.sin(t * 5) * s * 0.02);
      ctx.save();
      ctx.rotate(a);
      put(ctx, arm, s);
      ctx.restore();
      ctx.rotate(Math.cos(a) * 0.22); // 往目标那边倾
      put(ctx, body, s);
      for (const d of [-1, 1]) {
        ctx.save();
        ctx.translate(d * 0.29 * s, -0.115 * s);
        put(ctx, fan, s);
        ctx.restore();
      }
      ctx.restore();
    },
  };
})();
