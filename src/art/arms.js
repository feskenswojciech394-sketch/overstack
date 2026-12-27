/*
 * 武器放出去的东西：弹丸、地雷、飞锯、身上的火。只负责画，不碰游戏状态。
 * 每样先画成一张小贴图，之后每帧只贴图，手机上也不费劲。
 * 坐标是屏幕坐标，s 是一格边长；t 是秒，用来做动画。
 */
var Arms = (() => {
  const TAU = Math.PI * 2;
  const INK = '#05080d';
  const FIRES = 8;    // 火苗循环几帧
  const FIRE_PX = 44; // 火苗贴图里敌人半径画多大，边缘是虚的，放大缩小都看不出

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
    // 鱼叉：长杆、带倒刺的钢头，拖一道长光
    lance(g, color) {
      tail(g, -2.2, -0.2, 0.06, color);
      poly(g, [[-0.62, -0.028], [0.3, -0.028], [0.3, 0.028], [-0.62, 0.028]], STEEL(g, -0.03, 0.03), 0.022);
      poly(g, [[-0.6, -0.075], [-0.42, -0.075], [-0.36, 0], [-0.42, 0.075], [-0.6, 0.075], [-0.54, 0]], color, 0.022);
      poly(g, [[0.66, 0], [0.24, -0.15], [0.13, -0.17], [0.27, -0.03], [0.27, 0.03], [0.13, 0.17], [0.24, 0.15]], STEEL(g, -0.15, 0.15), 0.026);
      poly(g, [[0.6, 0], [0.3, -0.055], [0.34, 0]], '#ffffff');
    },
    // 机枪：短促的曳光
    guard(g, color) {
      tail(g, -0.62, 0.1, 0.055, color);
      poly(g, [[0.24, 0], [0.1, -0.055], [0.02, 0], [0.1, 0.055]], '#ffffff');
    },
    // 火焰：拖着火舌的火球
    burn(g) {
      for (const [len, w, c] of [[1.05, 0.19, '#c92f0c'], [0.85, 0.155, '#ff5f16'], [0.6, 0.115, '#ffa334'], [0.38, 0.07, '#fff0b8']]) {
        g.fillStyle = ramp(g, -len, 0, 0.2, 0, clear(c), c, c);
        g.beginPath();
        g.moveTo(-len, -w * 0.25);
        g.quadraticCurveTo(-len * 0.45, -w * 0.35, -len * 0.4, -w * 0.9);
        g.quadraticCurveTo(-0.1, -w * 1.15, 0.1, -w * 0.85);
        g.quadraticCurveTo(0.1 + w, 0, 0.1, w * 0.85);
        g.quadraticCurveTo(-0.1, w * 1.05, -len * 0.55, w * 0.75);
        g.quadraticCurveTo(-len * 0.5, w * 0.2, -len, w * 0.3);
        g.fill();
      }
    },
    // 导弹：尖头弹体、两片尾翼、尾喷
    missile(g, color) {
      tail(g, -0.95, -0.12, 0.09, color);
      poly(g, [[-0.16, -0.05], [-0.2, -0.16], [-0.06, -0.15], [0.06, -0.05], [0.06, 0.05], [-0.06, 0.15], [-0.2, 0.16], [-0.16, 0.05]], color, 0.024);
      poly(g, [[-0.14, -0.075], [0.22, -0.075], [0.42, 0], [0.22, 0.075], [-0.14, 0.075]], STEEL(g, -0.08, 0.08), 0.024);
      poly(g, [[0.2, -0.075], [0.42, 0], [0.2, 0.075], [0.25, 0]], color);
    },
    // 钉枪：一根带能量尾巴的短钉
    bolt(g, color) {
      tail(g, -0.72, 0, 0.08, color);
      poly(g, [[-0.08, -0.05], [0.12, -0.065], [0.4, 0], [0.12, 0.065], [-0.08, 0.05]], STEEL(g, -0.06, 0.06), 0.024);
      poly(g, [[-0.12, -0.11], [-0.04, -0.11], [-0.04, 0.11], [-0.12, 0.11]], color, 0.024);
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

  // ---------- 飞锯 ----------

  function blade(g, color, busy) {
    const saw = (r, dip, lean, n = 9) => Array.from({ length: n * 2 }, (_, i) => {
      const a = ((i + (i % 2 ? lean : 0)) / (n * 2)) * TAU;
      const d = i % 2 ? r * dip : r;
      return [Math.cos(a) * d, Math.sin(a) * d];
    });
    if (busy) { // 高速转起来：外圈一层虚影
      halo(g, 0, 0, 0.36, clear(color), clear(color), clear(color), `${color}88`, clear(color));
    }
    poly(g, saw(0.25, 0.74, 0.75), ramp(g, -0.2, -0.24, 0.2, 0.24, '#ffffff', '#a9bac6', '#56656f', '#c3d1da'), 0.03);
    g.strokeStyle = 'rgba(5,8,13,.55)';
    g.lineWidth = 0.016;
    g.beginPath(); g.arc(0, 0, 0.165, 0, TAU); g.stroke();
    // 三片镂空让转动看得出来
    for (let i = 0; i < 3; i++) {
      const a = (i / 3) * TAU;
      g.strokeStyle = INK;
      g.lineWidth = 0.05;
      g.beginPath(); g.arc(0, 0, 0.125, a, a + 1.1); g.stroke();
    }
    g.fillStyle = INK;
    g.beginPath(); g.arc(0, 0, 0.088, 0, TAU); g.fill();
    halo(g, 0, 0, 0.066, '#ffffff', color, color);
  }

  // ---------- 身上的火：单位是敌人半径，脚在 y = 0 ----------

  function blaze(g, frame) {
    const w = (frame / FIRES) * TAU;
    // [位置, 高度, 宽度]：两侧高、中间矮，露出身体
    const tongues = [[-0.82, 1.9, 0.3], [-0.42, 2.6, 0.34], [0.04, 2.25, 0.3], [0.46, 2.75, 0.34], [0.84, 1.8, 0.28]];
    for (const [k, c0, c1] of [[1, '#e8400c', '#ff6a18'], [0.72, '#ff7f1e', '#ffa530'], [0.42, '#ffc24a', '#fff3c4']]) {
      tongues.forEach(([x, tall, wide], i) => {
        const h = tall * (0.8 + 0.2 * Math.sin(w + i * 2.3)) * (0.5 + 0.5 * k);
        const lean = (i % 2 ? 0.2 : -0.2) + 0.2 * Math.sin(w + i * 1.7); // 火舌往两边卷，带一点 S 形
        const r = wide * k;
        const mid = -h * 0.55;
        g.fillStyle = ramp(g, 0, -0.6, 0, -h, c1, c0);
        g.beginPath();
        g.moveTo(x - r * 0.8, -0.35);
        g.bezierCurveTo(x - r * 1.7, mid * 0.9, x - lean * 0.5 - r * 0.7, mid * 1.25, x + lean, -h);
        g.bezierCurveTo(x + lean * 0.4 + r * 0.25, mid * 1.35, x + r * 1.7 - lean * 0.3, mid * 1.05, x + r * 0.8, -0.35);
        g.closePath();
        g.fill();
      });
    }
    // 下半截渐渐透明，身体和脚看得清
    g.globalCompositeOperation = 'destination-in';
    g.fillStyle = ramp(g, 0, -0.5, 0, -1.4, 'rgba(0,0,0,0)', 'rgba(0,0,0,.4)', 'rgba(0,0,0,.95)');
    g.fillRect(-1.6, -3.2, 3.2, 3.4);
    // 飞起来的火星
    g.globalCompositeOperation = 'source-over';
    for (let i = 0; i < 3; i++) {
      const k = (frame / FIRES + i / 3) % 1;
      halo(g, (i - 1) * 0.6 + 0.12 * Math.sin(w + i), -1.8 - k * 1.2, 0.1 * (1 - k * 0.6), '#fff0b8', '#ff8a24', '#ff5a1400');
    }
  }

  return {
    /** 弹丸。(dx, dy) 是飞行方向，屏幕坐标 */
    shot(ctx, attack, x, y, dx, dy, s, color) {
      const p = sprite(cell(ctx, s), `${SHOTS[attack] ? attack : 'bolt'}|${color}`, 3.1, 0.7, 2.3, 0.35, (g) => (SHOTS[attack] || SHOTS.bolt)(g, color));
      ctx.save();
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = 1;
      ctx.translate(x, y);
      ctx.rotate(Math.atan2(dy, dx));
      put(ctx, p, s);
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

    /** 飞锯：带齿的圆盘，追敌人时转得快 */
    drone(ctx, x, y, s, color, t, busy) {
      const p = sprite(cell(ctx, s), `saw|${color}|${busy}`, 0.76, 0.76, 0.38, 0.38, (g) => blade(g, color, busy));
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(t * (busy ? 23 : 6));
      put(ctx, p, s);
      ctx.restore();
    },

    /** 身上着火：r 是敌人半径，(x, y) 是脚边中点，left 是还剩几秒 */
    fire(ctx, x, y, r, t, seed, left) {
      const frame = Math.floor(t * 13 + seed * FIRES) % FIRES;
      const p = sprite(FIRE_PX, `fire|${frame}`, 3.2, 3.4, 1.6, 3.2, (g) => blaze(g, frame));
      ctx.save();
      ctx.globalAlpha = 0.85 * Math.min(1, left * 2);
      ctx.drawImage(p.img, x - 1.6 * r, y - 3.2 * r, p.w * r, p.h * r);
      ctx.restore();
    },
  };
})();
