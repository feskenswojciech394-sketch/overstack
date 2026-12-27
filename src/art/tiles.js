/*
 * 方块贴图。只负责画，不碰游戏状态。
 * 每块是一个厚外壳，正中一个深槽，槽里是几何核心。外壳用压暗的灰调色，核心用霓虹色，两个颜色拉开；
 * 0 级整块灰、核心熄灭，激活后先是槽底一小颗，等级越高越撑满。路障是一整块暗钢，不发光。
 * 坐标单位都是格，方块中心是原点，光从左上来。
 */
var Tiles = (() => {
  const TAU = Math.PI * 2;
  const PAD = 1.7;                       // 贴图边长（格），多出来的留给发光
  const INK = '#05080d';

  // ---------- 颜色 ----------

  const rgb = (c) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
  const mix = (a, b, k) => {
    const p = rgb(a);
    const q = rgb(b);
    return `#${p.map((v, i) => Math.round(v + (q[i] - v) * k).toString(16).padStart(2, '0')).join('')}`;
  };
  const alpha = (c, a) => `rgba(${rgb(c).join(',')},${a})`;
  /** d 为 -1..1：背光到受光 */
  const lit = (c, d) => (d > 0 ? mix(c, '#ffffff', Math.min(1, d * 0.6)) : mix(c, '#03060b', Math.min(1, -d * 0.72)));

  function seeded(n) {
    let a = (n * 7919 + 13) >>> 0;
    return () => {
      a = (Math.imul(a, 1664525) + 1013904223) >>> 0;
      return a / 4294967296;
    };
  }

  function offscreen(size) {
    const c = document.createElement('canvas');
    c.width = c.height = Math.max(1, Math.ceil(size));
    return c;
  }

  // ---------- 形状 ----------

  const box = (x0, y0, x1, y1, c = 0) => (c
    ? [[x0 + c, y0], [x1 - c, y0], [x1, y0 + c], [x1, y1 - c], [x1 - c, y1], [x0 + c, y1], [x0, y1 - c], [x0, y0 + c]]
    : [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]);
  const arc = (x, y, r, a0 = 0, a1 = TAU, n = 40, ry = r) => Array.from({ length: n + 1 }, (_, i) => {
    const a = a0 + ((a1 - a0) * i) / n;
    return [x + Math.cos(a) * r, y + Math.sin(a) * ry];
  });
  const disc = (x, y, r, n = 40) => arc(x, y, r, 0, TAU * (1 - 1 / n), n - 1);
  const move = (pts, dx, dy) => pts.map(([x, y]) => [x + dx, y + dy]);

  /** 每条边的外法线（点按画布顺时针排列） */
  const normals = (pts) => pts.map(([x, y], i) => {
    const [x2, y2] = pts[(i + 1) % pts.length];
    const l = Math.hypot(x2 - x, y2 - y) || 1;
    return [(y2 - y) / l, (x - x2) / l];
  });

  /** 向内收 d；d 为负则向外扩 */
  function inset(pts, d) {
    const n = normals(pts);
    return pts.map(([x, y], i) => {
      const a = n[(i + pts.length - 1) % pts.length];
      const b = n[i];
      const k = d / Math.max(0.2, 1 + a[0] * b[0] + a[1] * b[1]);
      return [x - (a[0] + b[0]) * k, y - (a[1] + b[1]) * k];
    });
  }

  function trace(ctx, pts) {
    ctx.beginPath();
    pts.forEach(([x, y], i) => ctx[i ? 'lineTo' : 'moveTo'](x, y));
    ctx.closePath();
  }
  function fill(ctx, pts, style) {
    ctx.fillStyle = style;
    trace(ctx, pts);
    ctx.fill();
  }
  function polyline(ctx, pts, style, width) {
    ctx.strokeStyle = style;
    ctx.lineWidth = width;
    ctx.beginPath();
    pts.forEach(([x, y], i) => ctx[i ? 'lineTo' : 'moveTo'](x, y));
    ctx.stroke();
  }

  // ---------- 质感 ----------

  /** 圆角多边形路径 */
  function path(ctx, pts, r = 0, begin = true) {
    if (begin) ctx.beginPath();
    if (!r) { pts.forEach(([x, y], i) => ctx[i ? 'lineTo' : 'moveTo'](x, y)); ctx.closePath(); return; }
    const n = pts.length;
    const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    ctx.moveTo(...mid(pts[n - 1], pts[0]));
    pts.forEach((p, i) => {
      const a = pts[(i + n - 1) % n];
      const b = pts[(i + 1) % n];
      const room = Math.min(Math.hypot(p[0] - a[0], p[1] - a[1]), Math.hypot(p[0] - b[0], p[1] - b[1])) * 0.45;
      ctx.arcTo(p[0], p[1], ...mid(p, b), Math.min(r, room));
    });
    ctx.closePath();
  }

  /** 从边缘往里渗的光或影：在形状外面填一大圈，只留它投进来的影子 */
  function inner(ctx, px, pts, r, color, blur, dx, dy) {
    ctx.save();
    path(ctx, pts, r);
    ctx.clip();
    ctx.shadowColor = color;
    ctx.shadowBlur = blur * px;
    ctx.shadowOffsetX = dx * px;
    ctx.shadowOffsetY = dy * px;
    ctx.beginPath();
    ctx.rect(-2, -2, 4, 4);
    path(ctx, pts, r, false);
    ctx.fillStyle = '#000';
    ctx.fill('evenodd');
    ctx.restore();
  }

  function vertical(ctx, pts, stops) {
    const ys = pts.map((p) => p[1]);
    const g = ctx.createLinearGradient(-0.12, Math.min(...ys), 0.12, Math.max(...ys));
    stops.forEach((c, i) => g.addColorStop(i / (stops.length - 1), c));
    return g;
  }

  /** 凸起的厚板：粗黑轮廓，柔和的明暗，只在上沿有一线亮边 */
  function slab(ctx, px, pts, r, color, { line = 0.034, lift = 1 } = {}) {
    ctx.lineJoin = 'round';
    path(ctx, pts, r);
    ctx.strokeStyle = INK;
    ctx.lineWidth = line * 2;
    ctx.stroke();
    ctx.fillStyle = vertical(ctx, pts, [lit(color, 0.16 * lift), color, lit(color, -0.34 * lift)]);
    ctx.fill();
    inner(ctx, px, pts, r, alpha(INK, 0.6 * lift), 0.07, -0.022, -0.03);
    inner(ctx, px, pts, r, alpha(mix(color, '#ffffff', 0.55), 0.62 * lift), 0.022, 0.008, 0.016);
  }

  /** 凹进去的深槽：下沿接一线反光，上沿压一层影子 */
  function pit(ctx, px, pts, r, color, floor = '#07090d') {
    ctx.save();
    ctx.translate(0.004, 0.014);
    path(ctx, pts, r);
    ctx.strokeStyle = alpha(mix(color, '#ffffff', 0.45), 0.5);
    ctx.lineWidth = 0.016;
    ctx.stroke();
    ctx.restore();
    path(ctx, pts, r);
    ctx.fillStyle = floor;
    ctx.fill();
    inner(ctx, px, pts, r, alpha('#000000', 0.9), 0.07, 0.01, 0.035);
  }

  /** 刻线 */
  function seam(ctx, pts, color, w = 0.02) {
    ctx.lineCap = 'round';
    polyline(ctx, move(pts, 0.004, 0.012), alpha(mix(color, '#ffffff', 0.5), 0.3), w * 0.8);
    polyline(ctx, pts, alpha(INK, 0.85), w);
    ctx.lineCap = 'butt';
  }

  function bolt(ctx, px, x, y, r, color) {
    pit(ctx, px, disc(x, y, r, 20), 0, color, INK);
    slab(ctx, px, disc(x, y, r * 0.58, 18), 0, lit(color, 0.1), { line: 0.004 });
  }

  // ---------- 几何核心 ----------

  const ngon = (n, r, start = -Math.PI / 2, dip = 0) => Array.from({ length: dip ? n * 2 : n }, (_, i) => {
    const a = start + (i / (dip ? n * 2 : n)) * TAU;
    const k = dip && i % 2 ? r * dip : r;
    return [Math.cos(a) * k, Math.sin(a) * k];
  });
  const cross = (a) => [[-a, -1], [a, -1], [a, -a], [1, -a], [1, a], [a, a], [a, 1], [-a, 1], [-a, a], [-1, a], [-1, -a], [-a, -a]];
  const spin = (pts, q) => pts.map(([x, y]) => [[x, y], [-y, x], [-x, -y], [y, -x]][q]);
  const four = (f) => [0, 1, 2, 3].forEach(f);

  /*
   * pts 是 r = 1 时的核心轮廓，round 是圆角，at 是重心下移量，shell 是配哪种外壳。
   * 核心是一层层往上垒的台阶，等级越高垒得越大越多。
   */
  const CORES = {
    laser: { pts: [[0, -1.08], [1.12, 0.86], [-1.12, 0.86]], round: 0.24, at: 0.1, shell: 'mast' },
    pulse: { pts: disc(0, 0, 1, 48), shell: 'reactor' },
    missile: { pts: [[0, -1.2], [1.2, 0], [0, 1.2], [-1.2, 0]], round: 0.2, shell: 'hatch' },
    repair: { pts: cross(0.4), round: 0.13, shell: 'dock' },
    nail: { pts: ngon(6, 1.08, 0), round: 0.16, shell: 'mast' },
    harpoon: { pts: ngon(5, 1.12), round: 0.18, at: 0.05, shell: 'dock' },
    gatling: { pts: [[-0.9, -0.9], [0.9, -0.9], [0.9, 0.9], [-0.9, 0.9]], round: 0.2, shell: 'reactor' },
    mortar: { pts: ngon(5, 1.24, -Math.PI / 2, 0.55), round: 0.1, at: 0.06, shell: 'dock' },
    saw: { pts: ngon(8, 1.12, -Math.PI / 2, 0.72), round: 0.08, shell: 'hatch' },
    flame: { pts: [[-0.95, -1], [0.95, -1], [0.34, 0], [0.95, 1], [-0.95, 1], [-0.34, 0]], round: 0.16, shell: 'mast' },
  };

  // ---------- 外壳 ----------

  const O = 0.468; // 外壳半边长，留出黑轮廓

  /** 四边中点各有一个缺口的方壳，w 半宽，d 深 */
  const notched = (w, d, c = 0) => {
    const side = [...(c ? [[-O + c, -O]] : [[-O, -O]]), [-w - d, -O], [-w, -O + d], [w, -O + d], [w + d, -O], ...(c ? [[O - c, -O]] : [])];
    return [0, 1, 2, 3].flatMap((q) => spin(side, q));
  };

  /** 每种外壳都是同一个方块，只是缺口、压板、刻线的结构不同。都在槽外面，不和核心抢 */
  const SHELLS = {
    /** 尖塔：两块斜压板夹着中间，底部散热缝 */
    mast(ctx, px, c) {
      slab(ctx, px, notched(0.1, 0.035), 0.055, c);
      for (const m of [-1, 1]) {
        const p = [[m * 0.4, -0.4], [m * 0.15, -0.4], [m * 0.4, 0.06]];
        slab(ctx, px, m < 0 ? p : [...p].reverse(), 0.04, lit(c, 0.14), { line: 0.012 });
        bolt(ctx, px, m * 0.34, -0.335, 0.032, c);
        seam(ctx, [[m * O, 0.3], [m * 0.41, 0.3]], c, 0.026);
        seam(ctx, [[m * O, 0.23], [m * 0.41, 0.23]], c, 0.026);
      }
      pit(ctx, px, box(-0.13, 0.4, 0.13, 0.425), 0.012, c);
    },
    /** 反应堆：削角方壳，圆环压圈，一圈散热齿 */
    reactor(ctx, px, c) {
      slab(ctx, px, notched(0.055, 0.03, 0.09), 0.03, c);
      four((q) => {
        const p = spin([[-0.43, -0.34], [-0.34, -0.43], [-0.23, -0.43], ...arc(0, 0, 0.455, -2.06, -2.65, 8), [-0.43, -0.23]], q);
        slab(ctx, px, p, 0.012, lit(c, 0.1), { line: 0.01 });
      });
      slab(ctx, px, disc(0, 0, 0.395, 60), 0, lit(c, -0.12), { line: 0.012, lift: 0.8 });
      for (let i = 0; i < 24; i++) {
        const a = ((i + 0.5) / 24) * TAU;
        seam(ctx, [[Math.cos(a) * 0.355, Math.sin(a) * 0.355], [Math.cos(a) * 0.38, Math.sin(a) * 0.38]], c, 0.018);
      }
    },
    /** 舱盖：四角三角压板，菱形开口 */
    hatch(ctx, px, c) {
      slab(ctx, px, notched(0.07, 0.045), 0.05, lit(c, -0.25));
      four((q) => {
        slab(ctx, px, spin([[-0.445, -0.445], [-0.085, -0.445], [-0.445, -0.085]], q), 0.035, lit(c, 0.06), { line: 0.014 });
        const [[x, y]] = spin([[-0.362, -0.362]], q);
        bolt(ctx, px, x, y, 0.034, c);
        seam(ctx, spin([[-0.4, -0.225], [-0.225, -0.4]], q), c, 0.02);
      });
    },
    /** 船坞：四个厚角垫，中间十字通道一直通到边上 */
    dock(ctx, px, c) {
      slab(ctx, px, notched(0.12, 0.03), 0.05, lit(c, -0.38));
      four((q) => {
        slab(ctx, px, spin([[-0.445, -0.445], [-0.165, -0.445], [-0.165, -0.165], [-0.445, -0.165]], q), 0.05, lit(c, 0.08), { line: 0.014 });
        pit(ctx, px, spin([[-0.4, -0.4], [-0.29, -0.4], [-0.29, -0.365], [-0.365, -0.365], [-0.365, -0.29], [-0.4, -0.29]], q), 0.01, c);
      });
    },
  };

  // ---------- 组装 ----------

  const SOCKET = 0.3;
  const REACH = [0.15, 0.135, 0.205, 0.285, 0.3, 0.315]; // 核心大小：1 级只是槽底一小颗，3 级撑满整个槽
  const DEAD = '#565b62'; // 没激活时的外壳：石墨灰

  function draw(ctx, type, level, px) {
    if (type.attack === 'wall') { drawWall(ctx, type, level, px); return; }
    const on = level > 0;
    const core = CORES[type.icon] || CORES.nail;
    const casing = on ? type.casing || '#4d5560' : DEAD;
    const color = on ? type.color : '#3a3f45';
    const shape = (r) => core.pts.map(([x, y]) => [x * r, (y + (core.at || 0)) * r + (core.at ? 0.01 : 0)]);
    const round = (r) => (core.round || 0) * r;

    SHELLS[core.shell](ctx, px, casing);

    // 槽：一圈压边，里面是黑的
    const lip = inset(shape(SOCKET), -0.045);
    slab(ctx, px, lip, round(SOCKET) + 0.04, lit(casing, -0.2), { line: 0.012, lift: 0.9 });
    const hole = shape(SOCKET);
    pit(ctx, px, hole, round(SOCKET), casing);

    const r = REACH[level];
    if (!on) { // 熄灭的核心：槽底一块暗玻璃，勉强看得见
      slab(ctx, px, shape(r * 1.15), round(r), color, { line: 0.01, lift: 0.8 });
      slab(ctx, px, shape(r * 0.6), round(r * 0.6), lit(color, 0.16), { line: 0.001, lift: 0.5 });
      return;
    }

    // 光先照亮槽壁，再漏到外壳上
    ctx.save();
    path(ctx, hole, round(SOCKET));
    ctx.clip();
    const well = ctx.createRadialGradient(0, 0, r * 0.4, 0, 0, SOCKET * 1.25);
    well.addColorStop(0, alpha(color, 0.34));
    well.addColorStop(1, alpha(color, 0.06));
    ctx.fillStyle = well;
    ctx.fillRect(-0.5, -0.5, 1, 1);
    ctx.restore();
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    const spill = ctx.createRadialGradient(0, 0, 0.18, 0, 0, 0.52 + level * 0.03);
    spill.addColorStop(0, alpha(color, 0.05 + level * 0.045));
    spill.addColorStop(1, alpha(color, 0));
    ctx.fillStyle = spill;
    ctx.beginPath();
    ctx.arc(0, 0, 0.62, 0, TAU);
    ctx.fill();
    ctx.restore();

    // 核心：由深到浅的台阶，颜色一直保持饱和，不冲成白
    const deep = mix(color, '#12041c', 0.3);
    const steps = [[1, deep], [0.84, color], [0.56, mix(color, '#ffffff', 0.26)]];
    if (level > 1) steps.push([0.34, mix(color, '#ffffff', 0.5)]);
    if (level > 2) steps.splice(2, 0, [0.7, mix(color, '#12041c', 0.12)]);
    ctx.save();
    ctx.shadowColor = color;
    ctx.shadowBlur = px * (0.05 + level * 0.035);
    path(ctx, shape(r), round(r));
    ctx.fillStyle = color;
    ctx.fill();
    ctx.restore();
    for (const [k, c] of steps) {
      const p = shape(r * k);
      path(ctx, p, round(r * k));
      ctx.fillStyle = vertical(ctx, p, [mix(c, '#ffffff', 0.1), c, mix(c, '#12041c', 0.1)]);
      ctx.fill();
    }
    inner(ctx, px, shape(r), round(r), alpha('#ffffff', 0.5), 0.02, 0.004, 0.012);
  }

  /*
   * 路障：一整块厚重的深色钢，没有核心、不发光，和武器不是一类东西。只有铆钉和中心件是铜的。
   * 1 级是镂空的交叉梁，2 级空隙填上装甲板，3 级整面焊死、再压两层加强板。
   */
  function drawWall(ctx, type, level, px) {
    const c = level ? type.casing || '#4e4b4c' : DEAD;
    const brass = level ? '#c07a3c' : '#6b7077';
    /** 斜着扫过去的两道金属反光，只落在已经画好的钢面上 */
    const shine = (pts, r, k = 1) => {
      ctx.save();
      path(ctx, pts, r);
      ctx.clip();
      ctx.globalCompositeOperation = 'source-atop';
      const g = ctx.createLinearGradient(-0.42, -0.5, 0.42, 0.5);
      for (const [at, a] of [[0, 0.1], [0.2, 0], [0.3, 0.2], [0.4, 0.2], [0.41, 0.03], [0.46, 0.12], [0.5, 0.12], [0.51, 0], [1, 0]]) g.addColorStop(at, `rgba(214,226,238,${a * k})`);
      ctx.fillStyle = g;
      ctx.fillRect(-0.6, -0.6, 1.2, 1.2);
      ctx.restore();
    };
    const rivet = (x, y, r) => {
      pit(ctx, px, disc(x, y, r, 24), 0, c, INK);
      slab(ctx, px, disc(x, y, r * 0.66, 24), 0, brass, { line: 0.004 });
    };
    const oct = (a, b) => [[-b, -a], [b, -a], [a, -b], [a, b], [b, a], [-b, a], [-a, b], [-a, -b]];
    const body = box(-O, -O, O, O, 0.07);
    slab(ctx, px, body, 0.03, c);

    if (level < 3) {
      const gap = [[-0.235, -0.345], [0.235, -0.345], [0.055, -0.165], [-0.055, -0.165]];
      four((q) => {
        const g = spin(gap, q);
        if (level === 2) {
          pit(ctx, px, g, 0.03, c, INK);
          const p = inset(g, 0.024);
          slab(ctx, px, p, 0.02, lit(c, -0.2), { line: 0.004 });
          return;
        }
        // 先填上暗面当作钢板的厚度，再往下错开一点挖穿
        path(ctx, g, 0.03);
        ctx.fillStyle = lit(c, -0.6);
        ctx.fill();
        ctx.save();
        ctx.clip();
        path(ctx, move(g, 0.012, 0.03), 0.03);
        ctx.strokeStyle = INK;
        ctx.lineWidth = 0.014;
        ctx.stroke();
        ctx.globalCompositeOperation = 'destination-out';
        ctx.fill();
        ctx.restore();
        path(ctx, g, 0.03);
        ctx.strokeStyle = INK;
        ctx.lineWidth = 0.028;
        ctx.stroke();
      });
      shine(body, 0.03);
      // 中心节点
      slab(ctx, px, oct(0.125, 0.055), 0.015, lit(c, 0.12), { line: 0.02 });
      rivet(0, 0, 0.056);
    } else {
      shine(body, 0.03, 0.7);
      four((q) => seam(ctx, spin([[-0.33, -0.33], [-0.27, -0.27]], q), c, 0.024));
      slab(ctx, px, oct(0.385, 0.2), 0.03, lit(c, 0.05), { line: 0.024 });
      shine(oct(0.385, 0.2), 0.03);
      four((q) => { const [[x, y]] = spin([[0, -0.315]], q); pit(ctx, px, q % 2 ? box(x - 0.014, y - 0.09, x + 0.014, y + 0.09) : box(x - 0.09, y - 0.014, x + 0.09, y + 0.014), 0.012, c); });
      slab(ctx, px, oct(0.235, 0.115), 0.025, lit(c, 0.16), { line: 0.024 });
      shine(oct(0.235, 0.115), 0.025);
      slab(ctx, px, oct(0.115, 0.05), 0.012, brass, { line: 0.018 });
    }
    four((q) => { const [[x, y]] = spin([[-0.375, -0.375]], q); rivet(x, y, 0.046); });
  }

  // ---------- 缓存和对外接口 ----------

  let cache = new Map();
  const cached = (key, build) => {
    if (!cache.has(key)) cache.set(key, build());
    return cache.get(key);
  };

  function typeOf(id) {
    return CONFIG.blocks.find((b) => b.id === id) || { id: String(id), icon: 'nail', color: '#9aa7b4' };
  }

  function render(typeId, level, px) {
    const c = offscreen(px * PAD);
    const ctx = c.getContext('2d');
    ctx.translate(c.width / 2, c.height / 2);
    ctx.scale(px, px);
    draw(ctx, typeOf(typeId), Math.max(0, Math.min(5, level | 0)), px);
    return c;
  }

  const make = (typeId, level, px) => cached(`${typeId}|${level}|${px}`, () => render(typeId, level, px));

  // ---------- 损伤 ----------

  const VARIANTS = 5;
  const FRAMES = 4;

  function wreck(variant, stage, frame, px, live) {
    const c = offscreen(px);
    const ctx = c.getContext('2d');
    paintWreck(ctx, variant, stage, frame, px, live);
    return c;
  }

  function paintWreck(ctx, variant, stage, frame, px, live) {
    const rnd = seeded(variant * 17 + 5);
    ctx.scale(px, px);
    ctx.translate(0.5, 0.5);
    ctx.lineJoin = 'round';

    // 烟熏
    for (let i = 0; i < stage + 1; i++) {
      const a = rnd() * TAU;
      const sx = Math.cos(a) * 0.32;
      const sy = Math.sin(a) * 0.32;
      const soot = ctx.createRadialGradient(sx, sy, 0, sx, sy, 0.24);
      soot.addColorStop(0, `rgba(3,5,9,${stage > 1 ? 0.5 : 0.35})`);
      soot.addColorStop(1, 'rgba(3,5,9,0)');
      ctx.fillStyle = soot;
      ctx.beginPath(); ctx.arc(sx, sy, 0.24, 0, TAU); ctx.fill();
    }

    // 裂纹：从边缘往里走，越走越细
    const cracks = [];
    const n = stage > 1 ? 4 : 3;
    const base = rnd() * TAU;
    for (let i = 0; i < n; i++) {
      let a = base + (i / n) * TAU + rnd() * 0.5;
      let x = Math.cos(a) * 0.46;
      let y = Math.sin(a) * 0.46;
      a += Math.PI;
      const pts = [[x, y]];
      const steps = stage > 1 ? 7 : 5;
      for (let k = 0; k < steps; k++) {
        a += (rnd() - 0.5) * 1.7;
        const len = 0.04 + rnd() * 0.055;
        x += Math.cos(a) * len;
        y += Math.sin(a) * len;
        pts.push([x, y]);
      }
      cracks.push({ pts, w: stage > 1 ? 0.034 : 0.028 });
      const [bx, by] = pts[3];
      const b = a + (rnd() > 0.5 ? 1.1 : -1.1);
      cracks.push({ pts: [[bx, by], [bx + Math.cos(b) * 0.09, by + Math.sin(b) * 0.09], [bx + Math.cos(b + 0.5) * 0.15, by + Math.sin(b + 0.5) * 0.15]], w: 0.018 });
    }
    const wedge = ({ pts, w }, grow) => {
      const L = [];
      const R = [];
      pts.forEach(([x, y], i) => {
        const [px0, py0] = pts[Math.max(0, i - 1)];
        const [px1, py1] = pts[Math.min(pts.length - 1, i + 1)];
        const l = Math.hypot(px1 - px0, py1 - py0) || 1;
        const h = (w * (1 - i / pts.length) + 0.006) / 2 + grow;
        L.push([x - ((py1 - py0) / l) * h, y + ((px1 - px0) / l) * h]);
        R.unshift([x + ((py1 - py0) / l) * h, y - ((px1 - px0) / l) * h]);
      });
      return [...L, ...R];
    };
    for (const k of cracks) fill(ctx, move(wedge(k, 0.002), 0.005, 0.008), alpha('#ffffff', 0.18));
    for (const k of cracks) fill(ctx, wedge(k, 0.003), INK);
    if (stage < 2) return;

    // 大裂口：边上崩掉一块，里面烧着
    const ha = [-2.4, -0.6, 2.75, -1.1, 0.35][variant];
    const hx = Math.cos(ha) * 0.38;
    const hy = Math.sin(ha) * 0.38;
    const hole = disc(hx, hy, 0.105, 15).map(([x, y], i) => { const k = 0.72 + rnd() * 0.3 + (i % 3 ? 0 : 0.25); return [hx + (x - hx) * k, hy + (y - hy) * k]; });
    fill(ctx, move(hole, 0.009, 0.012), alpha('#ffffff', 0.45));
    fill(ctx, hole, INK);
    if (!live) return; // 没通电的灰块只破洞，不冒火
    const heat = ctx.createRadialGradient(hx, hy, 0, hx, hy, 0.14);
    const power = [1, 0.55, 0.85, 0.4][frame];
    heat.addColorStop(0, `rgba(255,170,70,${power})`);
    heat.addColorStop(0.5, `rgba(230,80,20,${power * 0.6})`);
    heat.addColorStop(1, 'rgba(120,20,0,0)');
    fill(ctx, move(hole, 0.01, 0.014), heat);

    // 电火花，每帧走线不同
    if (frame === 3) return;
    const sp = seeded(variant * 31 + frame * 7 + 3);
    ctx.lineCap = 'round';
    for (let i = 0; i < 2; i++) {
      let a = sp() * TAU;
      let x = hx;
      let y = hy;
      const bolt = [[x, y]];
      for (let k = 0; k < 4; k++) {
        a += (sp() - 0.5) * 2;
        x += Math.cos(a) * 0.06;
        y += Math.sin(a) * 0.06;
        bolt.push([x, y]);
      }
      polyline(ctx, bolt, 'rgba(255,170,60,.45)', 0.05);
      polyline(ctx, bolt, '#fff3cf', 0.018);
    }
  }

  return {
    make,
    clear() { cache = new Map(); },

    /** (x, y) 是方块中心，s 是一格边长 */
    drawDamage(ctx, x, y, s, hpRatio, id = 0, live = true) {
      if (!(hpRatio < 0.66)) return;
      const stage = hpRatio < 0.33 ? 2 : 1;
      const v = Math.abs(id | 0) % VARIANTS;
      const frame = live && stage > 1 ? Math.floor(performance.now() / 110 + v * 1.7) % FRAMES : 0;
      const px = Math.max(1, Math.round(s * (ctx.getTransform().a || 1)));
      ctx.drawImage(cached(`d${v}|${stage}|${frame}|${px}|${live}`, () => wreck(v, stage, frame, px, live)), x - s / 2, y - s / 2, s, s);
    },

    icon(canvas, typeId, level = 0) {
      const ctx = canvas.getContext('2d');
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      if (!typeId) return;
      const size = Math.min(canvas.width, canvas.height);
      const tile = render(typeId, level, size / (level > 0 ? 1.1 : 1.01));
      ctx.drawImage(tile, (canvas.width - tile.width) / 2, (canvas.height - tile.height) / 2);
    },
  };
})();
