/*
 * 方块贴图。只负责画，不碰游戏状态。
 * 每块是一个金属外壳，正中嵌一个立体几何核心。种类看核心的形状和外壳纹理；
 * 0 级整块灰、核心熄灭，激活后核心发光，等级越高核心越大。路障是镂空钢架，不发光。
 * 坐标单位都是格，方块中心是原点，光从左上来。
 */
var Tiles = (() => {
  const TAU = Math.PI * 2;
  const PAD = 1.7;                       // 贴图边长（格），多出来的留给发光
  const INK = '#05080d';
  const LIGHT = [-0.56, -0.83];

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
  function outline(ctx, pts, style, width) {
    ctx.strokeStyle = style;
    ctx.lineWidth = width;
    trace(ctx, pts);
    ctx.stroke();
  }
  function polyline(ctx, pts, style, width) {
    ctx.strokeStyle = style;
    ctx.lineWidth = width;
    ctx.beginPath();
    pts.forEach(([x, y], i) => ctx[i ? 'lineTo' : 'moveTo'](x, y));
    ctx.stroke();
  }

  /** 左上亮、右下暗的渐变，按多边形外框铺 */
  function sheen(ctx, pts, c, k) {
    const xs = pts.map((p) => p[0]);
    const ys = pts.map((p) => p[1]);
    const x0 = Math.min(...xs);
    const x1 = Math.max(...xs);
    const g = ctx.createLinearGradient(x0 + (x1 - x0) * 0.2, Math.min(...ys), x0 + (x1 - x0) * 0.8, Math.max(...ys));
    g.addColorStop(0, lit(c, k));
    g.addColorStop(0.45, c);
    g.addColorStop(1, lit(c, -k * 1.3));
    return g;
  }

  /** 带斜面的凸起板，返回内缘 */
  function plate(ctx, pts, w, color, { edge = color, k = 0.35, power = 0.95, face } = {}) {
    const inner = inset(pts, w);
    ctx.lineJoin = 'round';
    normals(pts).forEach((n, i) => {
      const j = (i + 1) % pts.length;
      const d = n[0] * LIGHT[0] + n[1] * LIGHT[1];
      const c = lit(edge, d * power);
      trace(ctx, [pts[i], pts[j], inner[j], inner[i]]);
      ctx.fillStyle = ctx.strokeStyle = c;
      ctx.lineWidth = 0.006;
      ctx.fill();
      ctx.stroke();
    });
    fill(ctx, inner, face || sheen(ctx, inner, color, k));
    return inner;
  }

  // ---------- 几何核心 ----------

  const ngon = (n, r, start = -Math.PI / 2, inner = 0) => Array.from({ length: inner ? n * 2 : n }, (_, i) => {
    const a = start + (i / (inner ? n * 2 : n)) * TAU;
    const k = inner && i % 2 ? r * inner : r;
    return [Math.cos(a) * k, Math.sin(a) * k];
  });
  const cross = (r) => { const a = r * 0.36; return [[-a, -r], [a, -r], [a, -a], [r, -a], [r, a], [a, a], [a, r], [-a, r], [-a, a], [-r, a], [-r, -a], [-a, -a]]; };
  const middle = (pts) => [0, 1].map((k) => pts.reduce((n, p) => n + p[k], 0) / pts.length);

  /*
   * 核心都是立体的：切面宝石、球、圆环。r = 1 时的轮廓，twist 让台面错开半格，切出三角形的面。
   * case 是外壳的纹理和配件，每种不同但都压得很暗，不和核心抢。
   */
  const CORES = {
    laser: { pts: [[0, -1.12], [1.12, 0.84], [-1.12, 0.84]], table: 0.4, at: 0.05, skin: 'brushed', fit: 'tabs' },
    pulse: { ball: true, skin: 'turned', fit: 'quarters' },
    missile: { pts: [[0, -1.2], [1.02, 0], [0, 1.2], [-1.02, 0]], table: 0.5, twist: true, skin: 'weave', fit: 'gussets' },
    repair: { pts: cross(1.06), table: 0.5, skin: 'knurl', fit: 'studs' },
    nail: { pts: ngon(6, 1.05, 0), table: 0.55, twist: true, skin: 'brushed', fit: 'studs' },
    harpoon: { pts: ngon(5, 1.1), at: 0.02, table: 0.5, twist: true, skin: 'weave', fit: 'tabs' },
    gatling: { pts: [[-0.88, -0.88], [0.88, -0.88], [0.88, 0.88], [-0.88, 0.88]], table: 0.52, skin: 'turned', fit: 'gussets' },
    mortar: { pts: ngon(5, 1.2, -Math.PI / 2, 0.5), at: 0.02, table: 0.02, skin: 'knurl', fit: 'quarters' },
    saw: { ring: true, skin: 'brushed', fit: 'quarters' },
    flame: { pts: [[-0.86, -1], [0.86, -1], [0.26, 0], [0.86, 1], [-0.86, 1], [-0.26, 0]], table: 0.4, skin: 'weave', fit: 'studs' },
  };

  /** 切面体：外圈逐面打光，中间一块台面。shade(d) 把受光量 -1..1 变成颜色 */
  function gem(ctx, pts, { table, twist }, shade, edge) {
    const [cx, cy] = middle(pts);
    const top = pts.map((p, i) => {
      const q = pts[(i + 1) % pts.length];
      const [x, y] = twist ? [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2] : p;
      const k = twist ? table * 1.25 : table;
      return [cx + (x - cx) * k, cy + (y - cy) * k];
    });
    const n = pts.length;
    const face = (poly, dir, k = 1) => {
      const l = Math.hypot(...dir) || 1;
      const style = shade(((dir[0] * LIGHT[0] + dir[1] * LIGHT[1]) / l) * k);
      fill(ctx, poly, style);
      outline(ctx, poly, style, 0.006); // 盖住相邻面之间的细缝
    };
    pts.forEach((p, i) => {
      const j = (i + 1) % n;
      const out = [pts[j][1] - p[1], p[0] - pts[j][0]];
      if (twist) {
        face([p, pts[j], top[i]], out);
        face([pts[j], top[j], top[i]], [pts[j][0] - cx, pts[j][1] - cy], 0.55);
      } else face([p, pts[j], top[j], top[i]], out);
    });
    fill(ctx, top, shade(0.3));
    ctx.lineJoin = 'round';
    for (let i = 0; i < n; i++) polyline(ctx, twist ? [top[(i + n - 1) % n], pts[i], top[i]] : [pts[i], top[i]], edge, 0.009);
    outline(ctx, top, edge, 0.011);
  }

  function ball(ctx, r, shade) {
    const g = ctx.createRadialGradient(-r * 0.35, -r * 0.42, r * 0.05, -r * 0.1, -r * 0.12, r * 1.15);
    for (const [at, d] of [[0, 1], [0.3, 0.45], [0.62, -0.1], [0.88, -0.75], [1, -0.45]]) g.addColorStop(at, shade(d));
    fill(ctx, disc(0, 0, r), g);
  }

  function torus(ctx, r, shade) {
    const mid = r * 0.74;
    for (let i = 0; i < 7; i++) { // 由外到内一圈圈叠，中间最亮
      const k = 1 - i / 7;
      const g = ctx.createLinearGradient(-r, -r, r, r);
      g.addColorStop(0, shade(0.75 - k));
      g.addColorStop(0.5, shade(0.2 - k * 0.6));
      g.addColorStop(1, shade(-0.2 - k * 0.7));
      outline(ctx, disc(-0.03 * r * (1 - k), -0.03 * r * (1 - k), mid, 60), g, r * 0.54 * k);
    }
  }

  // ---------- 外壳 ----------

  /** 切角方块，四边中点有卡口 */
  const CASE = (() => {
    const [o, c, w, d] = [0.485, 0.06, 0.09, 0.028];
    const side = [[-o + c, -o], [-w, -o], [-w + d, -o + d], [w - d, -o + d], [w, -o], [o - c, -o]];
    return [0, 1, 2, 3].flatMap((q) => side.map(([x, y]) => [[x, y], [-y, x], [-x, -y], [y, -x]][q]));
  })();
  const spin = (pts, q) => pts.map(([x, y]) => [[x, y], [-y, x], [-x, -y], [y, -x]][q]);

  const SKINS = {
    /** 拉丝金属 */
    brushed(ctx) {
      const rnd = seeded(7);
      for (let i = 0; i < 90; i++) {
        const y = rnd() - 0.5;
        const x = rnd() * 0.8 - 0.6;
        polyline(ctx, [[x, y], [x + 0.2 + rnd() * 0.4, y]], rnd() > 0.5 ? 'rgba(255,255,255,.07)' : 'rgba(0,0,0,.16)', 0.008);
      }
    },
    /** 车床纹：一圈圈同心刀痕，再加两道锥形反光 */
    turned(ctx) {
      for (let r = 0.3; r < 0.7; r += 0.032) {
        outline(ctx, disc(0, 0, r, 60), 'rgba(0,0,0,.24)', 0.012);
        outline(ctx, disc(0, 0, r + 0.013, 60), 'rgba(255,255,255,.09)', 0.008);
      }
      for (const a of [-2.35, 0.79]) fill(ctx, [[0, 0], [Math.cos(a - 0.2), Math.sin(a - 0.2)], [Math.cos(a + 0.2), Math.sin(a + 0.2)]], 'rgba(255,255,255,.1)');
    },
    /** 碳纤维斜编 */
    weave(ctx) {
      const u = 0.062;
      for (let i = -9; i < 9; i++) for (let j = -9; j < 9; j++) {
        const lightCell = ((i + j) % 4 + 4) % 4 < 2;
        fill(ctx, box(i * u, j * u, (i + 0.92) * u, (j + 0.92) * u), lightCell ? 'rgba(255,255,255,.075)' : 'rgba(0,0,0,.2)');
      }
    },
    /** 滚花：细密的菱形凸点 */
    knurl(ctx) {
      const u = 0.075;
      for (let i = -8; i < 8; i++) for (let j = -8; j < 8; j++) {
        const x = (i + (j % 2 ? 0.5 : 0)) * u;
        const y = j * u;
        const h = u * 0.4;
        fill(ctx, [[x - h, y], [x, y - h], [x + h, y]], 'rgba(255,255,255,.1)');
        fill(ctx, [[x + h, y], [x, y + h], [x - h, y]], 'rgba(0,0,0,.26)');
      }
    },
  };

  /** 角上的配件，画在外壳表面 */
  const FITS = {
    tabs: () => [box(-0.43, -0.43, -0.26, -0.26, 0.02), box(0.26, -0.43, 0.43, -0.26, 0.02)],
    studs: () => [0, 1, 2, 3].map((q) => spin(box(-0.42, -0.42, -0.27, -0.27, 0.035), q)),
    gussets: () => [0, 1, 2, 3].map((q) => spin([[-0.44, -0.44], [-0.17, -0.44], [-0.44, -0.17]], q)),
    quarters: () => [0, 1, 2, 3].map((q) => spin([[-0.44, -0.44], [-0.2, -0.44], ...arc(0, 0, 0.415, -2.08, -2.63, 8), [-0.44, -0.2]], q)),
  };

  function screw(ctx, x, y, r) {
    fill(ctx, disc(x, y, r, 14), 'rgba(0,0,0,.6)');
    fill(ctx, disc(x - r * 0.15, y - r * 0.2, r * 0.6, 14), 'rgba(255,255,255,.28)');
  }

  // ---------- 组装 ----------

  const REACH = [0.265, 0.215, 0.275, 0.335, 0.35, 0.365]; // 核心大小：0 级是空槽的大小，越高级越撑满

  function draw(ctx, type, level, px) {
    if (type.attack === 'wall') { drawWall(ctx, type, level, px); return; }
    const { color } = type;
    const on = level > 0;
    const core = CORES[type.icon] || CORES.nail;
    const glow = (blur, style, paint) => {
      ctx.save();
      ctx.shadowColor = style;
      ctx.shadowBlur = px * blur;
      paint();
      ctx.restore();
    };
    const shape = (r) => (core.pts ? core.pts.map(([x, y]) => [x * r, y * r + (core.at || 0) * (r / 0.3)]) : disc(0, 0, r * 1.02, 48));

    // 外壳：没激活是中性灰，激活后染上种类色，但仍比核心暗得多
    if (on) glow(0.07 + level * 0.025, alpha(color, 0.7), () => fill(ctx, CASE, color));
    fill(ctx, CASE, INK);
    const metal = on ? mix(mix(color, '#7d8890', 0.3), '#0a0e13', 0.56 - level * 0.05) : '#63676c';
    const face = plate(ctx, inset(CASE, 0.012), 0.04, metal, { power: 0.75, k: 0.24 });
    ctx.save();
    trace(ctx, face);
    ctx.clip();
    SKINS[core.skin](ctx);
    ctx.restore();
    for (const p of FITS[core.fit]()) {
      fill(ctx, inset(p, -0.016), 'rgba(0,0,0,.55)');
      plate(ctx, p, 0.022, lit(metal, 0.16), { power: 0.9, k: 0.2 });
      const [x, y] = middle(core.fit === 'gussets' ? p : [p[0], p[Math.floor(p.length / 2)]]);
      screw(ctx, x, y, 0.024);
    }

    // 核心的槽：一圈抛光边，里面全黑
    const slot = shape(on ? Math.max(0.29, REACH[level]) : 0.29);
    fill(ctx, inset(slot, -0.075), 'rgba(0,0,0,.5)');
    plate(ctx, inset(slot, -0.06), 0.03, lit(metal, on ? 0.3 : 0.45), { power: 0.9, k: 0.3 });
    fill(ctx, inset(slot, -0.03), '#06080b');

    // 核心本体
    const r = REACH[level];
    const body = shape(r);
    const shade = on
      ? (d) => (d > 0 ? mix(color, '#ffffff', Math.min(0.7, d * 0.58 + level * 0.03)) : mix(color, '#1a0610', Math.min(0.62, -d * 0.55)))
      : (d) => mix('#2c3035', d > 0 ? '#8b9197' : '#101316', Math.min(1, Math.abs(d) * 0.75));
    const paint = () => {
      if (core.ball) ball(ctx, r * 1.02, shade);
      else if (core.ring) torus(ctx, r * 1.02, shade);
      else gem(ctx, body, core, shade, on ? alpha('#ffffff', 0.55) : 'rgba(200,206,212,.3)');
    };
    if (on) {
      if (!core.ring) glow(0.16 + level * 0.02, color, () => fill(ctx, body, color));
      else glow(0.14, color, () => outline(ctx, disc(0, 0, r * 0.75, 48), color, r * 0.4));
      paint();
      // 从核心漏到外壳上的光，和正中的高温点
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      const spill = ctx.createRadialGradient(0, 0, r * 0.5, 0, 0, 0.62);
      spill.addColorStop(0, alpha(color, 0.4));
      spill.addColorStop(1, alpha(color, 0));
      fill(ctx, CASE, spill);
      if (!core.ring) {
        const hot = ctx.createRadialGradient(0, 0, 0, 0, 0, r * 0.75);
        hot.addColorStop(0, alpha('#ffffff', 0.3 + level * 0.04));
        hot.addColorStop(1, alpha(color, 0));
        fill(ctx, disc(0, 0, r * 0.75), hot);
      }
      ctx.restore();
    } else paint();
    if (on) pips(ctx, level, px);
  }

  /*
   * 路障：不发光的结构钢，和模块不是一类东西。空隙是真的镂空。
   * 1 级交叉撑，2 级加横竖梁，3 级焊死成实心装甲板。
   */
  function drawWall(ctx, type, level, px) {
    const steel = level ? '#7e8488' : '#63676c';
    const paintIn = level ? type.color : '#7b8085';
    const beam = ([x0, y0], [x1, y1], w) => {
      const a = Math.atan2(y1 - y0, x1 - x0);
      const [dx, dy] = [(-Math.sin(a) * w) / 2, (Math.cos(a) * w) / 2];
      const p = [[x0 - dx, y0 - dy], [x1 - dx, y1 - dy], [x1 + dx, y1 + dy], [x0 + dx, y0 + dy]];
      fill(ctx, inset(p, -0.016), INK);
      plate(ctx, p, w * 0.2, steel, { power: 0.8, k: 0.15 });
    };
    const o = 0.485;
    if (level > 2) {
      fill(ctx, box(-o, -o, o, o, 0.06), INK);
      const p = plate(ctx, box(-o + 0.012, -o + 0.012, o - 0.012, o - 0.012, 0.055), 0.05, steel, { power: 0.8, k: 0.25 });
      ctx.save(); trace(ctx, p); ctx.clip(); SKINS.brushed(ctx); ctx.restore();
      const boss = box(-0.27, -0.27, 0.27, 0.27, 0.09);
      fill(ctx, inset(boss, -0.02), INK);
      gem(ctx, boss, { table: 0.55 }, (d) => lit(steel, d * 0.8 + 0.05), 'rgba(255,255,255,.35)');
    } else {
      beam([-0.4, -0.4], [0.4, 0.4], 0.13);
      beam([-0.4, 0.4], [0.4, -0.4], 0.13);
      if (level > 1) { beam([0, -0.42], [0, 0.42], 0.12); beam([-0.42, 0], [0.42, 0], 0.12); }
      // 外框
      ctx.save();
      ctx.beginPath();
      for (const q of [box(-o, -o, o, o, 0.05), box(-o + 0.15, -o + 0.15, o - 0.15, o - 0.15).reverse()]) { q.forEach(([x, y], i) => ctx[i ? 'lineTo' : 'moveTo'](x, y)); ctx.closePath(); }
      ctx.clip();
      fill(ctx, box(-o, -o, o, o), INK);
      plate(ctx, box(-o + 0.012, -o + 0.012, o - 0.012, o - 0.012, 0.045), 0.03, steel, { power: 0.8, k: 0.22 });
      SKINS.brushed(ctx);
      fill(ctx, box(-o + 0.13, -o + 0.13, o - 0.13, o - 0.13), INK);
      ctx.restore();
      // 中心节点板
      const hub = ngon(8, level > 1 ? 0.17 : 0.14, Math.PI / 8);
      fill(ctx, inset(hub, -0.018), INK);
      plate(ctx, hub, 0.03, paintIn, { power: 0.8, k: 0.25 });
    }
    // 四角涂装的角铁和螺栓
    for (let q = 0; q < 4; q++) {
      const g = spin([[-0.465, -0.42], [-0.42, -0.465], [-0.2, -0.465], [-0.2, -0.36], [-0.36, -0.2], [-0.465, -0.2]], q);
      fill(ctx, inset(g, -0.014), INK);
      plate(ctx, g, 0.022, paintIn, { power: 0.8, k: 0.25 });
      const [[x, y]] = spin([[-0.375, -0.375]], q);
      screw(ctx, x, y, 0.036);
    }
    screw(ctx, 0, 0, 0.045);
    if (level) pips(ctx, level, px);
  }

  /** 底边的等级灯：亮几盏就是几级 */
  function pips(ctx, level, px) {
    const [w, step, y] = [0.075, 0.115, 0.435];
    const total = (level - 1) * step + w;
    fill(ctx, box(-total / 2 - 0.035, y - 0.025, total / 2 + 0.035, y + 0.06, 0.02), INK);
    ctx.save();
    ctx.shadowColor = '#ffffff';
    ctx.shadowBlur = px * 0.04;
    for (let i = 0; i < level; i++) fill(ctx, box(-total / 2 + i * step, y, -total / 2 + i * step + w, y + 0.04), '#ffffff');
    ctx.restore();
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
    // 等级灯那一条擦干净，受损了也要能数清等级
    ctx.globalCompositeOperation = 'destination-out';
    ctx.shadowColor = '#000';
    ctx.shadowBlur = px * 0.05;
    fill(ctx, box(-0.25, 0.375, 0.25, 0.5), '#000');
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

    // 掉漆：露出底下的金属
    for (let i = 0; i < (stage > 1 ? 6 : 4); i++) {
      const a = rnd() * TAU;
      const d = 0.3 + rnd() * 0.08;
      const p = disc(Math.cos(a) * d, Math.sin(a) * d, 0.022 + rnd() * 0.035, 7).map(([x, y]) => [x + (rnd() - 0.5) * 0.05, y + (rnd() - 0.5) * 0.04]);
      fill(ctx, move(p, 0.005, 0.007), alpha('#ffffff', 0.28));
      fill(ctx, p, 'rgba(26,31,38,.92)');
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
    for (const k of cracks) fill(ctx, move(wedge(k, 0.002), 0.007, 0.01), alpha('#ffffff', 0.32));
    for (const k of cracks) fill(ctx, wedge(k, 0.003), INK);
    if (stage < 2) return;

    // 大裂口：边上崩掉一块，里面烧着
    const ha = [-2.4, -0.6, 2.75, -1.1, 0.35][variant]; // 避开底边的等级灯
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
      const tile = render(typeId, level, size / (level > 0 ? 1.16 : 1.01));
      ctx.drawImage(tile, (canvas.width - tile.width) / 2, (canvas.height - tile.height) / 2);
    },
  };
})();
