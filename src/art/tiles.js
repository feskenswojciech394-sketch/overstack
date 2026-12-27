/*
 * 方块贴图。只负责画，不碰游戏状态。
 * 每块是一个厚外壳，正中一个深槽，槽里是几何核心；外壳两个颜色搭配，核心用霓虹色。
 * 0 级压暗、核心熄灭，激活后先是槽底一小颗，等级越高越撑满。这里只有工具和损伤，每种方块的画法在 blocks.js。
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
  const spin = (pts, q) => pts.map(([x, y]) => [[x, y], [-y, x], [-x, -y], [y, -x]][q]);
  const flip = (pts) => pts.map(([x, y]) => [-x, y]).reverse();

  // ---------- 画方块用的工具箱 ----------

  const SOCKET = 0.3;
  const REACH = [0.15, 0.135, 0.205, 0.285, 0.3, 0.315]; // 核心大小：1 级只是槽底一小颗，3 级撑满整个槽

  /** 没激活：保留自己的色相，压暗、降饱和，像断了电 */
  const asleep = (c) => {
    const [r, g, b] = rgb(c);
    const y = Math.round(r * 0.3 + g * 0.59 + b * 0.11);
    const grey = `#${[y, y, y].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
    return mix(mix(c, grey, 0.35), '#0b0f16', 0.3);
  };

  /** 每种方块的画法在 blocks.js，用这套工具画，所以光照和笔触是统一的 */
  function toolbox(ctx, type, level, px) {
    const on = level > 0;
    const tone = (c) => (on ? c : asleep(c));
    const k = {
      ctx, px, level, on, tone,
      casing: tone(type.casing || '#5a626c'),
      trim: tone(type.trim || '#8d949c'),
      color: type.color,
      INK, TAU, SOCKET, mix, alpha, lit, box, disc, arc, ngon, move, inset, spin, flip,
      path: (pts, r) => path(ctx, pts, r),
      slab: (pts, r, c, opt) => slab(ctx, px, pts, r, c, opt),
      pit: (pts, r, c, floor) => pit(ctx, px, pts, r, c, floor),
      seam: (pts, c, w) => seam(ctx, pts, c, w),
      bolt: (x, y, r, c) => bolt(ctx, px, x, y, r, c),
      inner: (pts, r, c, blur, dx, dy) => inner(ctx, px, pts, r, c, blur, dx, dy),
      /** 挖穿，露出背景；口子里留一道钢板厚度 */
      punch(pts, r, c) {
        path(ctx, pts, r);
        ctx.fillStyle = lit(c, -0.6);
        ctx.fill();
        ctx.save();
        ctx.clip();
        path(ctx, move(pts, 0.01, 0.028), r);
        ctx.globalCompositeOperation = 'destination-out';
        ctx.fill();
        ctx.restore();
        path(ctx, pts, r);
        ctx.lineJoin = 'round';
        ctx.strokeStyle = INK;
        ctx.lineWidth = 0.03;
        ctx.stroke();
      },
      /** 深槽加几何核心。shape(r) 返回大小为 r 的轮廓，round 是圆角占 r 的比例，spill 是漏到外壳上的光的强弱 */
      core(shape, round = 0, { lip = k.casing, socket = SOCKET, reach = REACH, spill = 1 } = {}) {
        const color = on ? type.color : mix(asleep(type.color), '#0b0f16', 0.62);
        const rim = 0.045;
        slab(ctx, px, inset(shape(socket), -rim), round * socket + (round ? rim : 0), lit(lip, -0.2), { line: 0.012, lift: 0.9 });
        const hole = shape(socket);
        pit(ctx, px, hole, round * socket, lip);
        const r = reach[level];
        if (!on) {
          slab(ctx, px, shape(r * 1.15), round * r, color, { line: 0.01, lift: 0.8 });
          slab(ctx, px, shape(r * 0.6), round * r * 0.6, lit(color, 0.16), { line: 0.001, lift: 0.5 });
          return;
        }
        glow(ctx, level, color, hole, round * socket, socket, r, spill);
        const deep = mix(color, '#12041c', 0.3);
        const steps = [[1, deep], [0.84, color], [0.56, mix(color, '#ffffff', 0.26)]];
        if (level > 1) steps.push([0.34, mix(color, '#ffffff', 0.5)]);
        if (level > 2) steps.splice(2, 0, [0.7, mix(color, '#12041c', 0.12)]);
        ctx.save();
        ctx.shadowColor = color;
        ctx.shadowBlur = px * (0.05 + level * 0.035);
        path(ctx, shape(r), round * r);
        ctx.fillStyle = color;
        ctx.fill();
        ctx.restore();
        for (const [n, c] of steps) {
          const p = shape(r * n);
          path(ctx, p, round * r * n);
          ctx.fillStyle = vertical(ctx, p, [mix(c, '#ffffff', 0.1), c, mix(c, '#12041c', 0.1)]);
          ctx.fill();
        }
        inner(ctx, px, shape(r), round * r, alpha('#ffffff', 0.5), 0.02, 0.004, 0.012);
      },
    };
    return k;
  }

  /** 核心的光先照亮槽壁，再漏一点到外壳上（只落在已经画了东西的地方） */
  function glow(ctx, level, color, hole, round, socket, r, strength) {
    ctx.save();
    path(ctx, hole, round);
    ctx.clip();
    const well = ctx.createRadialGradient(0, 0, r * 0.4, 0, 0, socket * 1.25);
    well.addColorStop(0, alpha(color, 0.34));
    well.addColorStop(1, alpha(color, 0.06));
    ctx.fillStyle = well;
    ctx.fillRect(-0.5, -0.5, 1, 1);
    ctx.restore();
    ctx.save();
    ctx.globalCompositeOperation = 'source-atop';
    const spill = ctx.createRadialGradient(0, 0, 0.18, 0, 0, 0.52 + level * 0.03);
    spill.addColorStop(0, alpha(color, (0.06 + level * 0.02) * strength));
    spill.addColorStop(1, alpha(color, 0));
    ctx.fillStyle = spill;
    ctx.fillRect(-0.6, -0.6, 1.2, 1.2);
    ctx.restore();
  }

  let BLOCKS = {};
  function draw(ctx, type, level, px) {
    const paint = BLOCKS[type.id] || BLOCKS.laser;
    if (paint) paint(toolbox(ctx, type, level, px));
  }

  // ---------- 缓存和对外接口 ----------

  let cache = new Map();
  const cached = (key, build) => {
    if (!cache.has(key)) cache.set(key, build());
    return cache.get(key);
  };

  function typeOf(id) {
    return CONFIG.blocks.find((b) => b.id === id) || { id: String(id), color: '#9aa7b4' };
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

  /** 把一张一格大的图裁成某种方块的轮廓 */
  function cut(layer, type, level, px) {
    const c = offscreen(px);
    const ctx = c.getContext('2d');
    ctx.drawImage(layer, 0, 0);
    ctx.globalCompositeOperation = 'destination-in';
    const tile = make(type, level, px);
    ctx.drawImage(tile, (px - tile.width) / 2, (px - tile.height) / 2);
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

  // ---------- 护盾 ----------

  /** 罩子的形状：比一格略大的圆角方 */
  function dome(ctx, r, c = 0.2) {
    ctx.beginPath();
    ctx.moveTo(-r + c, -r);
    for (const [x0, y0, x1, y1] of [[r, -r, r, r], [r, r, -r, r], [-r, r, -r, -r], [-r, -r, r, -r]]) ctx.arcTo(x0, y0, x1, y1, c);
    ctx.closePath();
  }
  function shieldCanvas(px, big) {
    const c = offscreen(big);
    const ctx = c.getContext('2d');
    ctx.setTransform(px, 0, 0, px, big / 2, big / 2);
    return [c, ctx];
  }
  function shieldFilm(px, big) {
    const [c, ctx] = shieldCanvas(px, big);
    for (const [w, a] of [[0.15, 0.1], [0.08, 0.2]]) { // 外圈散出去的光
      dome(ctx, 0.52);
      ctx.strokeStyle = `rgba(60,200,255,${a})`;
      ctx.lineWidth = w;
      ctx.stroke();
    }
    ctx.save();
    dome(ctx, 0.525);
    ctx.clip();
    const g = ctx.createRadialGradient(0, 0.04, 0.26, 0, 0, 0.74);
    g.addColorStop(0, 'rgba(70,205,255,.05)');
    g.addColorStop(0.45, 'rgba(80,215,255,.26)');
    g.addColorStop(0.75, 'rgba(120,235,255,.62)');
    g.addColorStop(1, 'rgba(200,250,255,.9)');
    ctx.fillStyle = g;
    ctx.fillRect(-1, -1, 2, 2);
    for (const [w, a] of [[0.16, 0.14], [0.1, 0.2], [0.05, 0.4]]) { // 贴边一层层亮起来
      dome(ctx, 0.525);
      ctx.strokeStyle = `rgba(130,238,255,${a})`;
      ctx.lineWidth = w;
      ctx.stroke();
    }
    // 左上的反光
    ctx.lineCap = 'round';
    ctx.strokeStyle = 'rgba(255,255,255,.85)';
    ctx.lineWidth = 0.045;
    ctx.beginPath(); ctx.arc(-0.24, -0.24, 0.2, Math.PI * 1.02, Math.PI * 1.42); ctx.stroke();
    ctx.lineWidth = 0.035;
    ctx.beginPath(); ctx.moveTo(-0.08, -0.443); ctx.lineTo(0.02, -0.443); ctx.stroke();
    ctx.restore();
    return c;
  }
  /** 膜消退到哪里：一道中间亮、两头淡的光 */
  function shieldLip(px) {
    const c = offscreen(px);
    c.height = Math.max(5, Math.round(px * 0.14));
    const ctx = c.getContext('2d');
    const h = c.height;
    const down = ctx.createLinearGradient(0, 0, 0, h);
    [[0, 0], [0.4, 0.45], [0.5, 1], [0.6, 0.45], [1, 0]].forEach(([k, a]) => down.addColorStop(k, `rgba(190,248,255,${a})`));
    ctx.fillStyle = down;
    ctx.fillRect(0, 0, px, h);
    ctx.globalCompositeOperation = 'destination-in';
    const across = ctx.createLinearGradient(0, 0, px, 0);
    [[0, 0], [0.12, 1], [0.88, 1], [1, 0]].forEach(([k, a]) => across.addColorStop(k, `rgba(0,0,0,${a})`));
    ctx.fillStyle = across;
    ctx.fillRect(0, 0, px, h);
    return c;
  }
  /** 膜上的六角网格，越靠边越清楚 */
  function shieldMesh(px, big) {
    const [c, ctx] = shieldCanvas(px, big);
    ctx.save();
    dome(ctx, 0.52);
    ctx.clip();
    ctx.strokeStyle = '#8df1ff';
    ctx.lineWidth = 0.02;
    const r = 0.135;
    for (let row = -5; row <= 5; row++) {
      for (let col = -4; col <= 4; col++) {
        const cx = (col + (row & 1 ? 0.5 : 0)) * r * Math.sqrt(3);
        const cy = row * r * 1.5;
        ctx.beginPath();
        for (let i = 0; i < 6; i++) ctx.lineTo(cx + Math.sin((i / 6) * TAU) * r, cy + Math.cos((i / 6) * TAU) * r);
        ctx.closePath();
        ctx.stroke();
      }
    }
    ctx.restore();
    ctx.globalCompositeOperation = 'destination-in';
    const g = ctx.createRadialGradient(0, 0, 0.2, 0, 0, 0.66);
    g.addColorStop(0, 'rgba(0,0,0,.1)');
    g.addColorStop(1, 'rgba(0,0,0,1)');
    ctx.fillStyle = g;
    ctx.fillRect(-1, -1, 2, 2);
    return c;
  }

  return {
    make,
    /** 登记画法：{ 方块 id: (工具箱) => 画 } */
    blocks(list) { BLOCKS = { ...BLOCKS, ...list }; cache = new Map(); },
    clear() { cache = new Map(); },

    /** 裂纹和烟熏，按方块自己的轮廓裁切。(x, y) 是方块中心，s 是一格边长 */
    drawDamage(ctx, x, y, s, { id, type, level, hp, maxHp }) {
      const stage = hp < maxHp * 0.33 ? 2 : 1;
      const v = Math.abs(id | 0) % VARIANTS;
      const live = level > 0;
      const frame = live && stage > 1 ? Math.floor(performance.now() / 110 + v * 1.7) % FRAMES : 0;
      const px = Math.max(1, Math.round(s * (ctx.getTransform().a || 1)));
      const layer = cached(`d${v}|${stage}|${frame}|${px}|${type}|${level}`, () => cut(cached(`w${v}|${stage}|${frame}|${px}|${live}`, () => wreck(v, stage, frame, px, live)), type, level, px));
      ctx.drawImage(layer, x - s / 2, y - s / 2, s, s);
    },

    /** 挨打时的白闪，形状和方块一样 */
    drawFlash(ctx, x, y, s, { type, level }) {
      const px = Math.max(1, Math.round(s * (ctx.getTransform().a || 1)));
      const layer = cached(`f${px}|${type}|${level}`, () => {
        const c = offscreen(px);
        const cc = c.getContext('2d');
        cc.fillStyle = '#ffffff';
        cc.fillRect(0, 0, px, px);
        return cut(c, type, level, px);
      });
      ctx.globalAlpha = 0.32;
      ctx.drawImage(layer, x - s / 2, y - s / 2, s, s);
      ctx.globalAlpha = 1;
    },

    /** 护盾：罩住整格的能量膜，边上亮、中间透。ratio 是剩余比例，膜从上往下消退，空掉的部分只剩暗边 */
    drawShield(ctx, x, y, s, { id = 0 }, ratio) {
      const px = Math.max(1, Math.round(s * (ctx.getTransform().a || 1)));
      const big = Math.ceil(px * 1.24);
      const film = cached(`s${px}`, () => shieldFilm(px, big));
      const mesh = cached(`h${px}`, () => shieldMesh(px, big));
      const w = (s * big) / px;
      const [left, top] = [x - w / 2, y - w / 2];
      const base = ctx.globalAlpha;
      const cut = Math.round(big * (1 - Math.min(1, Math.max(0.12, ratio)))); // 上面空掉多少
      const part = (img, from) => ctx.drawImage(img, 0, from, big, big - from, left, top + (from * w) / big, w, ((big - from) * w) / big);
      if (cut) {
        ctx.globalAlpha = base * 0.28;
        ctx.drawImage(film, 0, 0, big, cut, left, top, w, (cut * w) / big);
      }
      ctx.globalAlpha = base;
      part(film, cut);
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = base * (0.35 + 0.3 * Math.sin(performance.now() / 420 + (id % 7)));
      part(mesh, cut);
      ctx.globalAlpha = base;
      if (cut) { // 膜的上沿是一道亮线，看得出还剩多少
        const lip = cached(`l${px}`, () => shieldLip(px));
        ctx.drawImage(lip, x - s / 2, top + (cut * w) / big - (lip.height * s) / px / 2, s, (lip.height * s) / px);
      }
      ctx.globalCompositeOperation = 'source-over';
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
